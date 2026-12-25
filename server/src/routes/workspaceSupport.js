import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { requireAuth, requireRole, validateZod } from '../middleware/auth.js';
import { writePlatformAudit } from '../services/platformAudit.js';
import { timestamp } from '../services/platformAdministration.js';
import { compareVersion, required, ticketInput } from '../validation/masterAdmin.js';
import { z } from 'zod';

const publicTicket = (row) => ({
  recordId: row.recordId,
  revision: row.revision,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  value: {
    subject: row.value.subject,
    category: row.value.category,
    priority: row.value.priority,
    status: row.value.status,
    messages: (row.value.messages || []).filter((message) => message.type !== 'note')
  }
});

export function createWorkspaceSupportRouter({ config, store, baseStore, registry }) {
  const router = Router();
  router.use(requireAuth(config, store), requireRole('admin', 'manager'));
  const audit = (req, action, resource) => writePlatformAudit(baseStore, config, req.user, {
    action, companyId: req.companyId, resource, requestId: randomUUID()
  });
  router.get('/tickets', async (req, res) => {
    const rows = await baseStore.listPlatformRecords('ticket', { companyId: req.companyId, limit: 100 });
    await audit(req, 'tickets.workspace_viewed', 'directory');
    res.json({ tickets: rows.map(publicTicket) });
  });
  router.post('/tickets', validateZod(ticketInput.omit({ companyId: true })), async (req, res) => {
    const { message, ...fields } = req.validated;
    const recordId = randomUUID();
    await audit(req, 'tickets.workspace_requested', recordId);
    const ticket = await baseStore.savePlatformRecord('ticket', recordId, req.companyId, {
      ...fields, company: registry.get(req.companyId).name, status: 'open', assigneeId: '', assignee: '',
      messages: [{ id: randomUUID(), type: 'customer', actor: req.user.name, at: timestamp(), text: message }]
    });
    res.status(201).json({ ticket: publicTicket(ticket) });
  });
  router.post('/tickets/:id/reply', validateZod(z.object({ message: required(4000), expectedRevision: compareVersion }).strict()), async (req, res) => {
    const current = await baseStore.getPlatformRecord('ticket', req.params.id);
    if (!current || current.companyId !== req.companyId) return res.status(404).json({ error: 'Support ticket not found.' });
    if (current.value.status === 'resolved') return res.status(409).json({ error: 'Open a new ticket for a resolved issue.' });
    await audit(req, 'tickets.workspace_replied', current.recordId);
    const messages = [...current.value.messages, {
      id: randomUUID(), type: 'customer', actor: req.user.name, at: timestamp(), text: req.validated.message
    }];
    const ticket = await baseStore.savePlatformRecord('ticket', current.recordId, req.companyId, {
      ...current.value, messages
    }, req.validated.expectedRevision);
    return res.json({ ticket: publicTicket(ticket) });
  });
  return router;
}
