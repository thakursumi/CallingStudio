import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { assertWorkspaceOperation } from '../services/platformPolicy.js';
import { rateLimit } from 'express-rate-limit';
import { requireAuth, requireRole, validateZod } from '../middleware/auth.js';
import { maskPhoneForRole } from '../utils/phone.js';
import { isIsoInIstRange, resolveDateRangeWindow } from '../utils/dateResolution.js';
import { runForAllCompanies } from '../db/companies.js';
import {
  onStartLookupSchema,
  samvaadAnalyticsSyncSchema,
  samvaadWebhookSchema
} from '../validation/samvaadSchemas.js';
import {
  authenticateCrmLookup,
  authenticateSamvaadWebhook,
  ingestSamvaadInteraction,
  lookupCustomerMemoryOnStart,
  retryPendingN8nEvents,
  syncSamvaadAnalyticsHistory,
  syncSarvamAttempts,
  validateSamvaadIdentity
} from '../services/samvaad.js';

export function createSamvaadRouter({ config, store }) {
  const router = Router();
  const auth = requireAuth(config, store);

  const webhookLimiter = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: 'draft-8',
    legacyHeaders: false
  });

  const onStartLimiter = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false
  });

  const syncLimiter = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `${req.companyId || 'default'}:${req.user?.userId || 'anon'}`
  });

  const syncAttemptsLimiter = rateLimit({
    windowMs: 60_000,
    limit: 15,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `${req.companyId || 'default'}:${req.user?.userId || 'anon'}`
  });

  const recordingAccessRoles = requireRole('admin', 'manager', 'agent');
  const syncManagerOrAdmin = requireRole('admin', 'manager');

  /**
   * Phase 2 — Secure Sarvam Samvaad Inbound Webhook Endpoint
   * POST /api/webhooks/samvaad
   */
  router.post('/webhooks/samvaad', webhookLimiter, async (req, res) => {
    const authRes = authenticateSamvaadWebhook(req, config);
    if (!authRes.ok) {
      return res.status(authRes.statusCode).json({ error: authRes.error });
    }
    if (req.unresolvedSarvamCompany) {
      return res.status(409).json({ error: 'No company owns this Sarvam deployment.' });
    }

    const parsed = samvaadWebhookSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid Sarvam Samvaad webhook payload.',
        details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
      });
    }

    const baseProviderConfig = typeof store.resolveProviderConfig === 'function'
      ? await store.resolveProviderConfig(config) : config;
    let providerConfig = baseProviderConfig;
    if (!providerConfig.samvaadExpectedAppId || !providerConfig.sarvamAgentPhoneNumber) {
      const routeRows = typeof store.listPlatformRecords === 'function'
        ? await store.listPlatformRecords('inbound_calling_route').catch(() => [])
        : [];
      const matchedRoute = routeRows.find((r) => r.value?.defaultCompanyId === req.companyId)
        || (parsed.data.interaction_id
          ? (await store.getPlatformRecord?.('inbound_call_context', String(parsed.data.interaction_id)).catch(() => null))
          : null);
      const rVal = matchedRoute?.value || {};
      if (rVal.callingNumber || rVal.appId || rVal.deploymentId) {
        providerConfig = {
          ...providerConfig,
          samvaadExpectedAppId: providerConfig.samvaadExpectedAppId || rVal.appId || '',
          samvaadExpectedDeploymentId: providerConfig.samvaadExpectedDeploymentId || rVal.deploymentId || '',
          sarvamAgentPhoneNumber: providerConfig.sarvamAgentPhoneNumber || rVal.callingNumber || '',
          telephonyCallerId: providerConfig.telephonyCallerId || rVal.callingNumber || ''
        };
      }
    }
    const identityRes = validateSamvaadIdentity(parsed.data, providerConfig);
    if (!identityRes.ok) {
      return res.status(identityRes.statusCode).json({ error: identityRes.error });
    }

    const result = await ingestSamvaadInteraction({
      config: providerConfig,
      store,
      payload: parsed.data,
      source: 'samvaad_webhook',
      triggerN8n: true,
      fetchRecordingIfPermitted: true
    });

    try {
      const currentSettings = await store.getSettings();
      await store.updateSettings({
        sarvamVoiceStatus: {
          ...(currentSettings?.sarvamVoiceStatus || {}),
          lastSarvamEventAt: new Date().toISOString(),
          lastSarvamEventInteractionId: result.call?.interactionId || result.call?.attemptId || ''
        }
      });
    } catch {
      // Non-blocking settings timestamp update
    }

    return res.status(200).json({
      ok: true,
      duplicate: result.duplicate,
      forwardedLegReconciled: Boolean(result.forwardedLegReconciled),
      callId: result.call.callId,
      interactionId: result.call.interactionId || '',
      attemptId: result.call.attemptId || '',
      status: result.call.status || '',
      call: {
        callId: result.call.callId,
        userPhoneNumber: result.call.userPhoneNumber || '',
        transferRequested: Boolean(result.call.transferRequested),
        transferStatus: result.call.transferStatus || ''
      },
      transfer: result.transfer
        ? {
            ...result.transfer,
            destinationPhone: result.transfer.destinationPhone
              ? maskPhoneForRole(result.transfer.destinationPhone, 'agent')
              : ''
          }
        : null,
      customerId: result.customer?.customerId || result.customerId,
      leadId: result.lead?.leadId || result.leadId,
      recordingStatus: result.recording?.status || result.recordingStatus || 'unavailable',
      n8nStatus: result.duplicate ? 'duplicate_skipped' : result.n8n?.status
    });
  });

  /**
   * Phase 5 — Authenticated CRM Lookup for Sarvam Samvaad `on_start` API Tool
   * Supports both POST JSON body and GET query parameters with CRM_LOOKUP_TOKEN header auth.
   */
  const handleOnStartLookup = async (req, res) => {
    const authRes = authenticateCrmLookup(req, config);
    if (!authRes.ok) {
      return res.status(authRes.statusCode).json({ error: authRes.error });
    }
    if (req.unresolvedSarvamCompany) {
      return res.status(409).json({ error: 'CRM lookup requires a known Sarvam call or deployment.' });
    }
    if (typeof store.platformPolicy === 'function') {
      assertWorkspaceOperation(await store.platformPolicy('', true), 'aiCalling');
    }

    const rawInput = req.method === 'GET' ? req.query : (req.body || {});
    const parsed = onStartLookupSchema.safeParse(rawInput);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid CRM lookup parameters.',
        details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
      });
    }

    const profile = await lookupCustomerMemoryOnStart({ store, input: parsed.data });
    const interactionId = String(parsed.data.interaction_id || parsed.data.interactionId || '').trim();
    if (interactionId && req.companyId && typeof store.savePlatformRecord === 'function') {
      const existingCtx = await store.getPlatformRecord('inbound_call_context', interactionId).catch(() => null);
      if (!existingCtx?.value?.companyId) {
        const routeRows = typeof store.listPlatformRecords === 'function'
          ? await store.listPlatformRecords('inbound_calling_route').catch(() => [])
          : [];
        const matchedRoute = routeRows.find((r) => r.value?.defaultCompanyId === req.companyId);
        await store.savePlatformRecord('inbound_call_context', interactionId, req.companyId, {
          interactionId,
          companyId: req.companyId,
          scriptVersionId: matchedRoute?.value?.scriptVersionId || '',
          appVersion: matchedRoute?.value?.verifiedAppVersion ?? null,
          callingNumber: matchedRoute?.value?.callingNumber || String(parsed.data.agent_phone_number || ''),
          deploymentId: matchedRoute?.value?.deploymentId || String(parsed.data.deployment_id || ''),
          appId: matchedRoute?.value?.appId || String(parsed.data.app_id || ''),
          capturedAt: new Date().toISOString(),
          source: 'on_start'
        }, existingCtx?.revision || 0).catch(() => {});
      }
    }
    return res.json({
      ...profile,
      company_id: req.companyId || '',
      routing_context_saved: Boolean(interactionId && req.companyId)
    });
  };

  router.post('/crm/on-start', onStartLimiter, handleOnStartLookup);
  router.get('/crm/on-start', onStartLimiter, handleOnStartLookup);

  /**
   * Phase 4 — Authenticated Customer, Persistent Memory, Recordings & Call Events Routes
   */
  router.get('/customers', auth, async (req, res) => {
    const page = Math.max(1, Number(req.query.page || 1) || 1);
    const requestedLimit = Number(req.query.limit || 0) || 0;
    const limit = requestedLimit > 0 ? Math.min(500, Math.max(1, requestedLimit)) : 200;
    const filters = {
      classification: req.query.classification ? String(req.query.classification) : undefined,
      q: req.query.q ? String(req.query.q) : undefined,
      page,
      limit
    };
    const paged = typeof store.listCustomersPaginated === 'function'
      ? await store.listCustomersPaginated(filters)
      : (() => store.listCustomers(filters).then((items) => ({
          items: items.slice((page - 1) * limit, page * limit),
          total: items.length,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(items.length / limit)),
          hasMore: page * limit < items.length
        })))();
    const customers = paged.items || [];
    const customerIds = customers.map((c) => c.customerId).filter(Boolean);
    const memories = await store.listMemories(customerIds.length ? { customerIds } : {});
    const memoryByCust = new Map(memories.map((m) => [m.customerId, m]));
    const role = req.user?.role || 'agent';
    const enriched = customers.map((c) => {
      const mem = memoryByCust.get(c.customerId);
      return {
        ...c,
        phone: maskPhoneForRole(c.phone, role),
        normalizedPhone: maskPhoneForRole(c.normalizedPhone, role),
        memory: mem ? { ...mem, normalizedPhone: maskPhoneForRole(mem.normalizedPhone, role) } : null,
        interactionCount: mem?.interactionCount ?? c.totalCalls ?? 0
      };
    });
    res.json({
      customers: enriched,
      total: paged.total ?? enriched.length,
      page: paged.page ?? page,
      limit: paged.limit ?? limit,
      totalPages: paged.totalPages ?? 1,
      hasMore: Boolean(paged.hasMore)
    });
  });

  router.get('/customers/:id', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const customer = await store.getCustomer(req.params.id);
    if (!customer) return res.status(404).json({ error: 'Customer not found.' });

    const [memory, lead, calls, recordings] = await Promise.all([
      store.getMemoryByCustomerId(customer.customerId),
      customer.leadId ? store.getLead(customer.leadId) : store.findLeadByPhone(customer.normalizedPhone),
      store.listCalls({ customerId: customer.customerId }),
      store.listRecordings({ customerId: customer.customerId })
    ]);
    const customerAppts = await store.listAppointments({
      customerId: customer.customerId,
      ...(lead?.leadId ? { leadId: lead.leadId, matchOr: true } : {})
    });

    return res.json({
      customer: {
        ...customer,
        phone: maskPhoneForRole(customer.phone, role),
        normalizedPhone: maskPhoneForRole(customer.normalizedPhone, role)
      },
      memory: memory ? { ...memory, normalizedPhone: maskPhoneForRole(memory.normalizedPhone, role) } : null,
      lead: lead ? { ...lead, phone: maskPhoneForRole(lead.phone, role), normalizedPhone: maskPhoneForRole(lead.normalizedPhone, role) } : null,
      calls: calls.map((c) => ({ ...c, userPhoneNumber: maskPhoneForRole(c.userPhoneNumber, role), agentPhoneNumber: maskPhoneForRole(c.agentPhoneNumber, role) })),
      recordings,
      appointments: customerAppts.map((a) => ({ ...a, leadPhone: maskPhoneForRole(a.leadPhone, role) }))
    });
  });

  router.get('/recordings', auth, recordingAccessRoles, async (req, res) => {
    const role = req.user?.role || 'agent';
    const rawSearch = req.query.q ? String(req.query.q).trim() : '';
    const directionFilter = req.query.direction ? String(req.query.direction) : '';
    const statusFilter = req.query.status ? String(req.query.status) : '';
    const channelFilter = req.query.channel ? String(req.query.channel) : '';
    const preset = req.query.preset ? String(req.query.preset) : '';
    const dateFrom = req.query.dateFrom ? String(req.query.dateFrom) : '';
    const dateTo = req.query.dateTo ? String(req.query.dateTo) : '';
    const hasDateFilter = Boolean(preset && preset !== 'all') || Boolean(dateFrom) || Boolean(dateTo);
    const range = hasDateFilter ? resolveDateRangeWindow({ preset: preset || 'custom', dateFrom, dateTo }) : null;

    const [recordings, calls, customers, leads] = await Promise.all([
      store.listRecordings(),
      store.listCalls(),
      store.listCustomers(),
      store.listLeads({ includeArchived: true })
    ]);
    const callById = new Map(calls.map((c) => [c.callId, c]));
    const custById = new Map(customers.map((c) => [c.customerId, c]));
    const leadById = new Map(leads.map((l) => [l.leadId, l]));

    // Only keep recordings linked to valid existing calls and deduplicate per callId
    const byCallId = new Map();
    for (const rec of recordings) {
      const call = callById.get(rec.callId);
      if (!call) continue;
      if (channelFilter === 'telecom' && call.channel !== 'samvaad_inbound' && call.channel !== 'samvaad_outbound') {
        continue;
      }
      const prev = byCallId.get(rec.callId);
      if (!prev || (rec.status === 'stored' && prev.status !== 'stored')) {
        byCallId.set(rec.callId, { rec, call });
      }
    }

    const recordingsDir = path.resolve(config.recordingsDir || '');
    let enriched = [...byCallId.values()].map(({ rec, call }) => {
      const customer = custById.get(rec.customerId || call.customerId);
      const lead = leadById.get(call.leadId);
      const rawPhone = call.userPhoneNumber || customer?.phone || lead?.phone || '';
      const fileExists = Boolean(rec.status === 'stored' && rec.storagePath && recordingsDir && existsSync(path.join(recordingsDir, path.basename(rec.storagePath))));
      const hasAudio = fileExists;
      const candidateName = lead?.name || customer?.name || '';
      const customerName = /^(unknown|not mentioned|unnamed|prospect)$/i.test(String(candidateName).trim()) ? '' : String(candidateName).trim();
      return {
        ...rec,
        customerName,
        leadId: call.leadId || '',
        phone: maskPhoneForRole(rawPhone, role),
        direction: call.direction || 'inbound',
        channel: call.channel || '',
        durationSeconds: Number(rec.durationSeconds || call.durationSeconds || 0),
        startedAt: call.startedAt || rec.createdAt,
        hasAudio,
        playbackUrl: hasAudio ? `/api/recordings/${rec.recordingId}/audio` : '',
        downloadUrl: hasAudio ? `/api/recordings/${rec.recordingId}/audio?download=1` : ''
      };
    });

    if (range) {
      enriched = enriched.filter((r) => isIsoInIstRange(r.startedAt || r.createdAt, range));
    }

    const counts = {
      total: enriched.length,
      stored: enriched.filter((r) => r.hasAudio).length,
      blocked: enriched.filter((r) => r.status === 'blocked_no_consent').length
    };

    if (directionFilter && directionFilter !== 'all') {
      enriched = enriched.filter((r) => r.direction === directionFilter);
    }
    if (statusFilter && statusFilter !== 'all') {
      if (statusFilter === 'playable' || statusFilter === 'stored') {
        enriched = enriched.filter((r) => r.hasAudio);
      } else {
        enriched = enriched.filter((r) => r.status === statusFilter);
      }
    }
    if (rawSearch) {
      const needle = rawSearch.toLowerCase();
      const digitsNeedle = needle.replace(/\D/g, '');
      enriched = enriched.filter((r) => {
        if ([r.customerName, r.phone, r.callId, r.recordingId].join(' ').toLowerCase().includes(needle)) return true;
        if (digitsNeedle.length >= 3) {
          return String(r.phone || '').replace(/\D/g, '').includes(digitsNeedle);
        }
        return false;
      });
    }

    enriched.sort((a, b) => new Date(b.startedAt || 0).getTime() - new Date(a.startedAt || 0).getTime());

    const total = enriched.length;
    const page = Math.max(1, Number(req.query.page || 1) || 1);
    const limit = Math.max(0, Math.min(200, Number(req.query.limit || 0) || 0));
    const totalPages = limit > 0 ? Math.max(1, Math.ceil(total / limit)) : 1;
    const safePage = Math.min(page, totalPages);
    const paged = limit > 0 ? enriched.slice((safePage - 1) * limit, safePage * limit) : enriched;

    res.json({ recordings: paged, total, page: safePage, limit: limit || total, totalPages, counts });
  });

  router.get('/recordings/:id/audio', auth, recordingAccessRoles, async (req, res) => {
    const recording = await store.getRecording(req.params.id);
    if (!recording) return res.status(404).json({ error: 'Recording not found.' });

    const settings = await store.getSettings();
    const requireConsent = settings.requireExplicitRecordingConsent ?? config.recordingConsentRequired;
    if (requireConsent && !recording.consentGranted) {
      return res.status(403).json({ error: 'Recording playback blocked: explicit customer recording consent was not granted.' });
    }
    if (recording.status !== 'stored' || !recording.storagePath) {
      return res.status(404).json({ error: 'Audio file is not stored locally for this call.' });
    }

    const dir = path.resolve(config.recordingsDir);
    const fullPath = path.join(dir, path.basename(recording.storagePath));
    try {
      const audioBytes = await fs.readFile(fullPath);
      const totalLength = audioBytes.byteLength;
      res.setHeader('Content-Type', recording.mimeType || 'audio/wav');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, max-age=300');
      if (req.query.download === '1' || req.query.download === 'true') {
        const ext = (recording.mimeType || '').includes('mpeg') ? 'mp3' : 'wav';
        res.setHeader('Content-Disposition', `attachment; filename="call-${recording.callId || recording.recordingId}.${ext}"`);
      }
      const rangeHeader = String(req.headers.range || '');
      const rangeMatch = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
      if (rangeMatch) {
        const start = rangeMatch[1] ? Number(rangeMatch[1]) : 0;
        const end = rangeMatch[2] ? Math.min(Number(rangeMatch[2]), totalLength - 1) : totalLength - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalLength || start > end) {
          res.setHeader('Content-Range', `bytes */${totalLength}`);
          return res.status(416).end();
        }
        const chunk = audioBytes.subarray(start, end + 1);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalLength}`);
        res.setHeader('Content-Length', String(chunk.byteLength));
        return res.status(206).send(chunk);
      }
      res.setHeader('Content-Length', String(totalLength));
      return res.send(audioBytes);
    } catch {
      return res.status(404).json({ error: 'Stored recording file could not be read from disk.' });
    }
  });

  router.get('/events', auth, async (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100) || 100));
    const events = await store.listCallEvents({
      status: req.query.status ? String(req.query.status) : undefined,
      eventType: req.query.eventType ? String(req.query.eventType) : undefined,
      interactionId: req.query.interactionId ? String(req.query.interactionId) : undefined,
      limit
    });
    res.json({ events: events.slice(0, limit) });
  });

  router.post('/integrations/samvaad/sync', auth, syncManagerOrAdmin, syncLimiter, validateZod(samvaadAnalyticsSyncSchema), async (req, res) => {
    try {
      const report = await runForAllCompanies(store, () => syncSamvaadAnalyticsHistory({ config, store, params: req.validated }));
      return res.json(report);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        error: err?.message || 'Samvaad Analytics sync failed.',
        httpStatus: err?.httpStatus || null
      });
    }
  });

  // Read-only reconciliation of provider call results into the CRM; calling users (admin/manager/agent)
  // may refresh call attempts with per-company+user rate limiting (script publishing stays admin/manager only).
  router.post('/integrations/samvaad/sync-attempts', auth, recordingAccessRoles, syncAttemptsLimiter, validateZod(samvaadAnalyticsSyncSchema), async (req, res) => {
    try {
      const report = await runForAllCompanies(store, () => syncSarvamAttempts({ config, store, params: req.validated }));
      return res.json(report);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        error: err?.message || 'Samvaad Attempts sync failed.',
        httpStatus: err?.httpStatus || null
      });
    }
  });

  router.post('/integrations/retry-events', auth, requireRole('admin'), async (_req, res) => {
    const report = await retryPendingN8nEvents({ config, store });
    res.json({ ok: true, ...report });
  });

  return router;
}

