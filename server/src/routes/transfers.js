import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { requireAuth, requireRole, validateZod } from '../middleware/auth.js';
import { updateTransferRecordSchema } from '../validation/schemas.js';
import { maskTransferRecordForRole } from '../services/callTransfer.js';
import { resolveDateRangeWindow, isIsoInIstRange } from '../utils/dateResolution.js';

function computeTransferDurationSeconds(tr) {
  const metaDur = Number(tr?.metadata?.forwardedDuration);
  if (Number.isFinite(metaDur) && metaDur > 0) return Math.round(metaDur);
  if (tr?.transferConnectedAt && tr?.transferEndedAt) {
    const start = new Date(tr.transferConnectedAt).getTime();
    const end = new Date(tr.transferEndedAt).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      return Math.round((end - start) / 1000);
    }
  }
  return null;
}

export function createTransfersRouter({ config, store }) {
  const router = Router();
  const auth = requireAuth(config, store);
  const managerOrAdmin = requireRole('admin', 'manager');

  router.get('/', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const rawSearch = req.query.q ? String(req.query.q).trim() : '';
    const preset = req.query.preset ? String(req.query.preset) : '';
    const dateFrom = req.query.dateFrom ? String(req.query.dateFrom) : '';
    const dateTo = req.query.dateTo ? String(req.query.dateTo) : '';
    const hasDateFilter = Boolean(preset && preset !== 'all') || Boolean(dateFrom) || Boolean(dateTo);
    const range = hasDateFilter ? resolveDateRangeWindow({ preset: preset || 'custom', dateFrom, dateTo }) : null;

    const allRows = await store.listTransfers({
      callDirection: req.query.direction ? String(req.query.direction) : undefined
    });
    const dateScoped = range
      ? allRows.filter((t) => isIsoInIstRange(t.transferAttemptedAt || t.createdAt, range))
      : allRows;

    const summary = {
      totalRequests: dateScoped.length,
      connected: dateScoped.filter((t) => t.transferStatus === 'connected_to_executive').length,
      failedOrUnanswered: dateScoped.filter((t) => ['no_answer', 'failed'].includes(t.transferStatus)).length,
      pendingConfirmation: dateScoped.filter((t) => ['requested', 'transfer_attempted', 'status_not_confirmed'].includes(t.transferStatus)).length,
      callbacksRequired: dateScoped.filter((t) => Boolean(t.callbackRequired) && t.callbackStatus !== 'completed').length
    };

    let filtered = dateScoped;
    if (req.query.transferStatus && req.query.transferStatus !== 'all') {
      const st = String(req.query.transferStatus);
      if (st === 'failed_or_unanswered') {
        filtered = filtered.filter((t) => ['no_answer', 'failed'].includes(t.transferStatus));
      } else if (st === 'pending_confirmation') {
        filtered = filtered.filter((t) => ['requested', 'transfer_attempted', 'status_not_confirmed'].includes(t.transferStatus));
      } else {
        filtered = filtered.filter((t) => t.transferStatus === st);
      }
    }
    if (req.query.callbackStatus) {
      filtered = filtered.filter((t) => t.callbackStatus === String(req.query.callbackStatus));
    }
    if (req.query.callbackRequired !== undefined) {
      const want = req.query.callbackRequired === 'true';
      filtered = filtered.filter((t) => Boolean(t.callbackRequired) === want);
    }
    if (rawSearch) {
      const needle = rawSearch.toLowerCase();
      const digitsNeedle = needle.replace(/\D/g, '');
      filtered = filtered.filter((t) => {
        const hay = [t.customerName, t.customerPhone, t.executiveName, t.transferTriggerReason, t.callId].join(' ').toLowerCase();
        if (hay.includes(needle)) return true;
        if (digitsNeedle.length >= 3) {
          return String(t.customerPhone || '').replace(/\D/g, '').includes(digitsNeedle);
        }
        return false;
      });
    }

    const total = filtered.length;
    const page = Math.max(1, Number(req.query.page || 1) || 1);
    const limit = Math.max(0, Math.min(200, Number(req.query.limit || 0) || 0));
    const totalPages = limit > 0 ? Math.max(1, Math.ceil(total / limit)) : 1;
    const safePage = Math.min(page, totalPages);
    const paged = limit > 0 ? filtered.slice((safePage - 1) * limit, safePage * limit) : filtered;

    return res.json({
      transfers: paged.map((t) => ({
        ...maskTransferRecordForRole(t, role),
        transferDurationSeconds: computeTransferDurationSeconds(t)
      })),
      total,
      page: safePage,
      limit: limit || total,
      totalPages,
      summary
    });
  });

  router.get('/:id', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    let transfer = await store.getTransfer(req.params.id);
    if (!transfer) {
      transfer = await store.getTransferByCallOrInteraction({ callId: req.params.id, interactionId: req.params.id });
    }
    if (!transfer) {
      return res.status(404).json({ error: 'Call transfer record not found.' });
    }
    return res.json({ transfer: maskTransferRecordForRole(transfer, role) });
  });

  router.patch('/:id', auth, managerOrAdmin, validateZod(updateTransferRecordSchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    const existing = await store.getTransfer(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Call transfer record not found.' });
    }

    const patch = { ...req.validated };
    if (patch.callbackStatus === 'completed' && patch.callbackRequired === undefined) {
      patch.callbackRequired = false;
    }

    const updated = await store.updateTransfer(existing.transferId, patch);
    if (updated?.callId) {
      await store.recordOrUpdateCall({
        callId: updated.callId,
        callbackRequired: Boolean(updated.callbackRequired),
        callbackStatus: updated.callbackStatus
      });
    }
    if (updated?.leadId && updated.callbackStatus === 'completed') {
      await store.updateLead(updated.leadId, { followUpStatus: 'completed' });
    }

    return res.json({ transfer: maskTransferRecordForRole(updated, role) });
  });

  // Resolve a grouped set of transfer callback records in one click (e.g. from Dashboard / Follow-ups)
  router.post('/resolve-group', auth, async (req, res) => {
    const ids = Array.isArray(req.body?.transferIds)
      ? req.body.transferIds.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 50)
      : [];
    const note = String(req.body?.notes || '').trim().slice(0, 1000);
    if (!ids.length) {
      return res.status(400).json({ error: 'Provide at least one transferId to resolve.' });
    }
    const updatedList = [];
    for (const id of ids) {
      const existing = await store.getTransfer(id);
      if (!existing) continue;
      const updated = await store.updateTransfer(existing.transferId, {
        callbackStatus: 'completed',
        callbackRequired: false,
        ...(note ? { notes: note } : {})
      });
      if (updated) {
        updatedList.push(updated);
        if (updated.callId) {
          await store.recordOrUpdateCall({
            callId: updated.callId,
            callbackRequired: false,
            callbackStatus: 'completed'
          });
        }
        if (updated.leadId) {
          await store.updateLead(updated.leadId, { followUpStatus: 'completed' });
        }
      }
    }
    return res.json({ ok: true, resolvedCount: updatedList.length });
  });

  router.get('/:id/recording', auth, managerOrAdmin, async (req, res) => {
    const transfer = await store.getTransfer(req.params.id);
    if (!transfer) {
      return res.status(404).json({ error: 'Call transfer record not found.' });
    }
    if (!transfer.forwardedRecordingPath) {
      return res.status(404).json({ error: 'Forwarded executive call recording is not available for this transfer.' });
    }
    const dir = path.resolve(config.recordingsDir);
    const fullPath = path.join(dir, path.basename(transfer.forwardedRecordingPath));
    try {
      const buf = await fs.readFile(fullPath);
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Content-Disposition', `inline; filename="${path.basename(transfer.forwardedRecordingPath)}"`);
      return res.send(buf);
    } catch {
      return res.status(404).json({ error: 'Forwarded executive audio file could not be found on disk.' });
    }
  });

  return router;
}
