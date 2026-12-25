import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { requireAuth, requireRole, validateZod } from '../middleware/auth.js';
import {
  bulkFollowUpsSchema,
  cancelFollowUpSchema,
  completeFollowUpSchema,
  createFollowUpSchema,
  followUpNoteSchema,
  reopenFollowUpSchema,
  rescheduleFollowUpSchema,
  updateFollowUpSchema
} from '../validation/schemas.js';
import { maskPhoneForRole } from '../utils/phone.js';
import { isIsoInIstRange, resolveDateRangeWindow, toIstDateKey } from '../utils/dateResolution.js';
import { assessOutboundEligibility } from '../services/outboundEligibility.js';
import {
  buildFollowUpsCsv,
  canonicalPhoneKey,
  compareActionableFollowUps,
  computeFollowUpCounts,
  computeReminderTriggerIso,
  enrichFollowUpTask,
  istDateTimeToUtcIso,
  syncLegacyFollowUpsFromRecords
} from '../services/followUpService.js';

function maskFollowUpForRole(item, role = 'agent') {
  if (!item) return item;
  const copy = { ...item };
  delete copy._sort;
  if (role === 'admin' || role === 'manager') return copy;
  copy.phone = maskPhoneForRole(copy.phone, role);
  copy.normalizedPhone = maskPhoneForRole(copy.normalizedPhone, role);
  return copy;
}

async function syncLeadFromFollowUp(store, fu) {
  if (!fu?.leadId || !store?.getLead || !store?.updateLead) return;
  const lead = await store.getLead(fu.leadId);
  if (!lead) return;
  const allForLead = await store.listFollowUps({ leadId: fu.leadId });
  const openTasks = allForLead.filter((t) => ['pending', 'scheduled', 'in_progress'].includes(t.status));
  const nextScheduled = openTasks
    .filter((t) => t.scheduledDateIso)
    .sort((a, b) => String(a.scheduledAtIso || a.scheduledDateIso).localeCompare(String(b.scheduledAtIso || b.scheduledDateIso)))[0] || null;
  const patch = {};
  if (nextScheduled) {
    patch.callbackTime = `${nextScheduled.scheduledDateIso}${nextScheduled.scheduledTime ? ` ${nextScheduled.scheduledTime}` : ''}`;
    patch.followUpStatus = 'scheduled';
  } else if (openTasks.length > 0) {
    patch.followUpStatus = 'pending';
  } else if (fu.status === 'completed') {
    patch.followUpStatus = 'completed';
    patch.callbackTime = '';
  } else if (fu.status === 'cancelled') {
    patch.followUpStatus = 'cancelled';
    patch.callbackTime = '';
  }
  if (fu.assignedExecutive && fu.assignedExecutive !== 'Unassigned' && lead.assignedAgent === 'Unassigned') {
    patch.assignedAgent = fu.assignedExecutive;
  }
  if (Object.keys(patch).length > 0) {
    await store.updateLead(fu.leadId, patch);
  }
}

export function createFollowUpsRouter({ config, store }) {
  const router = Router();
  const auth = requireAuth(config, store);
  const managerOrAdmin = requireRole('admin', 'manager');

  async function loadEnrichedFollowUps({ syncLegacy = true } = {}) {
    if (syncLegacy) {
      await syncLegacyFollowUpsFromRecords({ store }).catch(() => {});
    }
    const [rawFollowUps, leads, customers, transfers, users] = await Promise.all([
      store.listFollowUps(),
      store.listLeads({ includeArchived: true }),
      store.listCustomers ? store.listCustomers() : Promise.resolve([]),
      store.listTransfers ? store.listTransfers() : Promise.resolve([]),
      store.listUsers ? store.listUsers() : Promise.resolve([])
    ]);

    const leadById = new Map(leads.map((l) => [l.leadId, l]));
    const leadByPhone = new Map();
    for (const l of leads) {
      const pk = canonicalPhoneKey(l.normalizedPhone || l.phone);
      if (pk && !leadByPhone.has(pk)) leadByPhone.set(pk, l);
    }
    const custById = new Map(customers.map((c) => [c.customerId, c]));
    const transferById = new Map(transfers.map((t) => [t.transferId, t]));

    const now = new Date();
    const enriched = rawFollowUps.map((fu) => {
      const pk = canonicalPhoneKey(fu.normalizedPhone || fu.phone);
      const lead = (fu.leadId && leadById.get(fu.leadId)) || (pk ? leadByPhone.get(pk) : null);
      const customer = (fu.customerId && custById.get(fu.customerId)) || null;
      const transfer = (fu.transferId && transferById.get(fu.transferId)) || null;
      return enrichFollowUpTask(fu, { lead, customer, transfer, now });
    });

    enriched.sort(compareActionableFollowUps);

    // Count duplicate open tasks for same customer + purpose (never auto-deleted)
    const dupBuckets = new Map();
    for (const item of enriched) {
      if (!['pending', 'scheduled', 'in_progress'].includes(item.status)) continue;
      const custKey = item.leadId || canonicalPhoneKey(item.normalizedPhone || item.phone);
      if (!custKey) continue;
      const k = `${custKey}::${item.followUpType}`;
      dupBuckets.set(k, (dupBuckets.get(k) || 0) + 1);
    }
    const duplicateGroupsCount = [...dupBuckets.values()].filter((n) => n > 1).length;

    const executiveSet = new Set();
    const serviceSet = new Set();
    for (const u of users) {
      if (u?.name) executiveSet.add(u.name);
    }
    for (const item of enriched) {
      if (item.assignedExecutive && item.assignedExecutive !== 'Unassigned') executiveSet.add(item.assignedExecutive);
      if (item.serviceInterest) serviceSet.add(item.serviceInterest);
    }

    return {
      enriched,
      summary: computeFollowUpCounts(enriched),
      duplicateGroupsCount,
      filterOptions: {
        executives: [...executiveSet].sort((a, b) => a.localeCompare(b)),
        services: [...serviceSet].sort((a, b) => a.localeCompare(b))
      }
    };
  }

  function applyQueryFilters(list, query = {}) {
    let out = [...list];
    const tab = String(query.tab || '').trim().toLowerCase();
    if (tab === 'needs_attention') {
      out = out.filter((t) => t.needsAttention);
    } else if (tab === 'today') {
      out = out.filter((t) => ['pending', 'scheduled', 'in_progress'].includes(t.status) && t.schedulingState === 'due_today');
    } else if (tab === 'overdue') {
      out = out.filter((t) => ['pending', 'scheduled', 'in_progress'].includes(t.status) && t.schedulingState === 'overdue');
    } else if (tab === 'upcoming') {
      out = out.filter((t) => ['pending', 'scheduled', 'in_progress'].includes(t.status) && t.schedulingState === 'upcoming');
    } else if (tab === 'unscheduled') {
      out = out.filter((t) => ['pending', 'scheduled', 'in_progress'].includes(t.status) && t.schedulingState === 'unscheduled');
    } else if (tab === 'senior_executive') {
      out = out.filter((t) => ['pending', 'scheduled', 'in_progress'].includes(t.status) && t.isSeniorExecutive);
    } else if (tab === 'completed') {
      out = out.filter((t) => t.status === 'completed');
    } else if (tab === 'cancelled') {
      out = out.filter((t) => t.status === 'cancelled');
    }

    const status = String(query.status || '').trim().toLowerCase();
    if (status && status !== 'all') {
      out = out.filter((t) => t.status === status);
    }
    const followUpType = String(query.followUpType || '').trim().toLowerCase();
    if (followUpType && followUpType !== 'all') {
      out = out.filter((t) => t.followUpType === followUpType);
    }
    const priority = String(query.priority || '').trim().toLowerCase();
    if (priority && priority !== 'all') {
      out = out.filter((t) => t.priority === priority);
    }
    const interest = String(query.interestLevel || '').trim().toUpperCase();
    if (interest && interest !== 'ALL') {
      out = out.filter((t) => t.interestLevel === interest);
    }
    const exec = String(query.assignedExecutive || '').trim().toLowerCase();
    if (exec && exec !== 'all') {
      if (exec === 'unassigned') out = out.filter((t) => !t.assignedExecutive || t.assignedExecutive === 'Unassigned');
      else out = out.filter((t) => String(t.assignedExecutive || '').toLowerCase() === exec);
    }
    const serviceInterest = String(query.serviceInterest || '').trim().toLowerCase();
    if (serviceInterest && serviceInterest !== 'all') {
      out = out.filter((t) => String(t.serviceInterest || '').toLowerCase() === serviceInterest);
    }
    const method = String(query.method || '').trim().toLowerCase();
    if (method && method !== 'all') {
      out = out.filter((t) => t.method === method);
    }
    const source = String(query.source || '').trim().toLowerCase();
    if (source && source !== 'all') {
      out = out.filter((t) => t.source === source);
    }
    if (query.humanRequestedOnly === 'true' || query.humanRequestedOnly === '1') {
      out = out.filter((t) => t.isSeniorExecutive);
    }

    const preset = String(query.preset || '').trim();
    const dateFrom = String(query.dateFrom || '').trim();
    const dateTo = String(query.dateTo || '').trim();
    if ((preset && preset !== 'all') || dateFrom || dateTo) {
      const range = resolveDateRangeWindow({ preset: preset || 'custom', dateFrom, dateTo });
      out = out.filter((t) => {
        const ref = t.scheduledDateIso || t.createdAt || t.updatedAt;
        return isIsoInIstRange(ref, range);
      });
    }

    const q = String(query.q || '').trim().toLowerCase();
    if (q) {
      const qDigits = q.replace(/\D/g, '');
      out = out.filter((t) => {
        const hay = [
          t.customerName,
          t.phone,
          t.serviceInterest,
          t.reason,
          t.originalCustomerStatement,
          t.assignedExecutive,
          t.followUpTypeLabel,
          ...(Array.isArray(t.notes) ? t.notes.map((n) => n.text) : [])
        ].join(' ').toLowerCase();
        if (hay.includes(q)) return true;
        if (qDigits.length >= 3) {
          return String(t.normalizedPhone || t.phone || '').replace(/\D/g, '').includes(qDigits);
        }
        return false;
      });
    }

    return out;
  }

  // GET /api/followups — Paginated, filtered, sorted task list + 6 overview counts + 7 tab counts
  router.get('/', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const { enriched, summary, duplicateGroupsCount, filterOptions } = await loadEnrichedFollowUps({ syncLegacy: true });
    const filtered = applyQueryFilters(enriched, req.query);

    const total = filtered.length;
    const rawLimit = Number(req.query.limit ?? 10);
    const limit = rawLimit === 0 ? Math.max(total, 1) : Math.max(1, Math.min(100, rawLimit || 10));
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(Math.max(1, Number(req.query.page || 1) || 1), totalPages);
    const paged = rawLimit === 0 ? filtered : filtered.slice((page - 1) * limit, page * limit);

    return res.json({
      followUps: paged.map((t) => maskFollowUpForRole(t, role)),
      total,
      page,
      limit,
      totalPages,
      summary,
      duplicateGroupsCount,
      filterOptions,
      timezone: 'Asia/Kolkata'
    });
  });

  // GET /api/followups/calendar — IST Day/Week/Month calendar feed
  router.get('/calendar', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const { enriched, summary } = await loadEnrichedFollowUps({ syncLegacy: true });
    const filtered = applyQueryFilters(enriched, { ...req.query, tab: 'all' });

    const timedEvents = [];
    const dateOnlyEvents = [];
    const unscheduledQueue = [];

    for (const item of filtered) {
      if (item.status === 'cancelled') continue;
      const safe = maskFollowUpForRole(item, role);
      if (!safe.scheduledDateIso) {
        if (['pending', 'scheduled', 'in_progress'].includes(safe.status)) {
          unscheduledQueue.push(safe);
        }
      } else if (safe.timeConfirmed && safe.scheduledTime) {
        timedEvents.push(safe);
      } else {
        dateOnlyEvents.push(safe);
      }
    }

    return res.json({
      timezone: 'Asia/Kolkata',
      todayIst: toIstDateKey(new Date()),
      timedEvents,
      dateOnlyEvents,
      unscheduledQueue,
      summary
    });
  });

  // GET /api/followups/duplicates — Authorised review of conflicting open follow-ups
  router.get('/duplicates', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const { enriched } = await loadEnrichedFollowUps({ syncLegacy: true });
    const buckets = new Map();
    for (const item of enriched) {
      if (!['pending', 'scheduled', 'in_progress'].includes(item.status)) continue;
      const custKey = item.leadId || canonicalPhoneKey(item.normalizedPhone || item.phone);
      if (!custKey) continue;
      const k = `${custKey}::${item.followUpType}`;
      const list = buckets.get(k) || [];
      list.push(maskFollowUpForRole(item, role));
      buckets.set(k, list);
    }
    const groups = [...buckets.entries()]
      .filter(([, list]) => list.length > 1)
      .map(([key, records]) => ({
        groupKey: key,
        customerName: records[0].customerName,
        phone: records[0].phone,
        followUpTypeLabel: records[0].followUpTypeLabel,
        count: records.length,
        records
      }));
    return res.json({ groups, totalGroups: groups.length });
  });

  // GET /api/followups/export — Formula-safe CSV export (supports selected ids or filtered query)
  router.get('/export', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const { enriched } = await loadEnrichedFollowUps({ syncLegacy: true });
    const idsParam = String(req.query.ids || '').trim();
    let rows = [];
    if (idsParam) {
      const idSet = new Set(idsParam.split(',').map((s) => s.trim()).filter(Boolean));
      rows = enriched.filter((t) => idSet.has(t.followUpId));
    } else {
      rows = applyQueryFilters(enriched, req.query);
    }
    const safeRows = rows.map((r) => maskFollowUpForRole(r, role));
    const csv = buildFollowUpsCsv(safeRows);
    const stamp = toIstDateKey(new Date());
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="followups-${stamp}.csv"`);
    return res.send(csv);
  });

  // POST /api/followups/sync — Safe idempotent sync with existing leads/transfers/missed calls
  router.post('/sync', auth, async (_req, res) => {
    const result = await syncLegacyFollowUpsFromRecords({ store });
    const { summary } = await loadEnrichedFollowUps({ syncLegacy: false });
    return res.json({ ok: true, ...result, summary });
  });

  // GET /api/followups/:id — Lazy-loaded complete follow-up details drawer payload
  router.get('/:id', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const raw = await store.getFollowUp(req.params.id);
    if (!raw) return res.status(404).json({ error: 'Follow-up task not found.' });

    const pk = canonicalPhoneKey(raw.normalizedPhone || raw.phone);
    const [lead, customer, transfer, allCalls, summaries, appointments] = await Promise.all([
      raw.leadId ? store.getLead(raw.leadId) : (pk && store.findLeadByPhone ? store.findLeadByPhone(pk) : null),
      raw.customerId ? store.getCustomer(raw.customerId) : (pk && store.findCustomerByPhone ? store.findCustomerByPhone(pk) : null),
      raw.transferId && store.getTransfer ? store.getTransfer(raw.transferId) : null,
      store.listCalls ? store.listCalls() : Promise.resolve([]),
      store.listCallSummaries ? store.listCallSummaries() : Promise.resolve([]),
      store.listAppointments ? store.listAppointments() : Promise.resolve([])
    ]);

    const enriched = maskFollowUpForRole(enrichFollowUpTask(raw, { lead, customer, transfer }), role);

    const customerCalls = allCalls
      .filter((c) => (
        (raw.callId && c.callId === raw.callId) ||
        (lead?.leadId && c.leadId === lead.leadId) ||
        (pk && canonicalPhoneKey(c.normalizedPhone || c.userPhoneNumber) === pk)
      ))
      .sort((a, b) => Date.parse(b.startedAt || 0) - Date.parse(a.startedAt || 0))
      .slice(0, 10)
      .map((c) => ({
        callId: c.callId,
        direction: c.direction,
        status: c.status,
        durationSeconds: c.durationSeconds || 0,
        startedAt: c.startedAt,
        aiSummary: c.aiSummary || '',
        interestClassification: c.interestClassification || 'UNKNOWN',
        followUpId: c.followUpId || '',
        userPhoneNumber: maskPhoneForRole(c.userPhoneNumber || '', role)
      }));

    const sourceCall = (raw.callId ? customerCalls.find((c) => c.callId === raw.callId) : null) || customerCalls[0] || null;
    const latestSummary = (sourceCall && summaries.find((s) => s.callId === sourceCall.callId))
      || summaries.find((s) => (lead?.leadId && s.leadId === lead.leadId) || (customer?.customerId && s.customerId === customer.customerId))
      || null;

    const customerAppointments = appointments
      .filter((a) => (lead?.leadId && a.leadId === lead.leadId) || (pk && canonicalPhoneKey(a.leadPhone) === pk))
      .slice(0, 5);

    return res.json({
      followUp: enriched,
      customerProfile: lead ? {
        leadId: lead.leadId,
        name: lead.name,
        phone: maskPhoneForRole(lead.phone, role),
        email: lead.email || '',
        project: lead.project || '',
        qualification: lead.qualification || {},
        budget: lead.budget || '',
        propertyType: lead.propertyType || '',
        requiredPlotSize: lead.requiredPlotSize || '',
        preferredLocation: lead.preferredPropertyLocation || lead.preferredLocation || lead.city || '',
        buyingPurpose: lead.buyingPurpose || '',
        purchaseTimeline: lead.purchaseTimeline || '',
        objections: lead.objections || [],
        requirementSummary: lead.requirementSummary || '',
        classification: lead.classification || 'WARM',
        assignedAgent: lead.assignedAgent || 'Unassigned',
        doNotCall: Boolean(lead.doNotCall || lead.classification === 'DO_NOT_CALL')
      } : null,
      previousConversation: latestSummary ? {
        callId: latestSummary.callId,
        summaryText: latestSummary.summaryText || '',
        callOutcome: latestSummary.callOutcome || '',
        sentiment: latestSummary.sentiment || '',
        interestLevel: latestSummary.interestLevel || 'UNKNOWN',
        objections: latestSummary.objections || [],
        nextActions: latestSummary.nextActions || [],
        analyzedAt: latestSummary.analyzedAt || latestSummary.updatedAt || ''
      } : (sourceCall ? {
        callId: sourceCall.callId,
        summaryText: sourceCall.aiSummary || '',
        callOutcome: sourceCall.status || '',
        sentiment: '',
        interestLevel: sourceCall.interestClassification || 'UNKNOWN',
        objections: [],
        nextActions: [],
        analyzedAt: sourceCall.startedAt || ''
      } : null),
      transfer: transfer ? {
        transferId: transfer.transferId,
        transferStatus: transfer.transferStatus,
        executiveName: transfer.executiveName,
        transferTriggerReason: transfer.transferTriggerReason,
        transferAttemptedAt: transfer.transferAttemptedAt,
        callbackRequired: Boolean(transfer.callbackRequired),
        callbackStatus: transfer.callbackStatus
      } : null,
      recentCalls: customerCalls,
      appointments: customerAppointments
    });
  });

  // POST /api/followups — Schedule a new follow-up task (never automatically initiates a call!)
  router.post('/', auth, validateZod(createFollowUpSchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    const actor = req.user?.name || req.user?.email || 'Team';
    const data = req.validated;

    let lead = data.leadId ? await store.getLead(data.leadId) : null;
    const pk = canonicalPhoneKey(data.phone || lead?.normalizedPhone || lead?.phone || '');
    if (!lead && pk && store.findLeadByPhone) {
      lead = await store.findLeadByPhone(pk);
    }

    const customerName = data.customerName || lead?.name || 'Customer';
    const phone = data.phone || lead?.phone || '';
    if (!lead && !pk) {
      return res.status(400).json({ error: 'Select an existing customer or enter a valid mobile number.' });
    }

    const effectiveDnc = Boolean(lead?.doNotCall || lead?.classification === 'DO_NOT_CALL');
    if (data.autoCallbackEnabled && effectiveDnc) {
      return res.status(409).json({
        error: 'Automatic AI Callback cannot be enabled for a customer marked Do Not Call.',
        code: 'DNC_BLOCKED'
      });
    }

    // Check duplicate open follow-up for same customer + project + purpose unless allowDuplicate is true
    const project = data.project || '';
    const serviceInterest = data.serviceInterest || (lead?.serviceInterests || []).join(', ');
    if (!data.allowDuplicate) {
      const existing = await store.listFollowUps();
      const dup = existing.find((t) => {
        if (!['pending', 'scheduled', 'in_progress'].includes(t.status)) return false;
        const sameCust = (lead?.leadId && t.leadId === lead.leadId) || (pk && canonicalPhoneKey(t.normalizedPhone || t.phone) === pk);
        const sameProj = String(t.project || '').toLowerCase() === String(project || '').toLowerCase();
        return sameCust && sameProj && t.followUpType === data.followUpType && (t.scheduledDateIso || '') === (data.scheduledDateIso || '');
      });
      if (dup) {
        return res.status(409).json({
          error: `An open "${dup.reason || dup.followUpType}" follow-up already exists for ${customerName}.`,
          code: 'DUPLICATE_FOLLOWUP',
          existingFollowUp: maskFollowUpForRole(enrichFollowUpTask(dup, { lead }), role)
        });
      }
    }

    const scheduledDateIso = data.scheduledDateIso || '';
    const scheduledTime = data.scheduledTime || '';
    const timeConfirmed = Boolean(scheduledDateIso && scheduledTime);
    const scheduledAtIso = timeConfirmed ? istDateTimeToUtcIso(scheduledDateIso, scheduledTime) : '';
    const status = scheduledDateIso ? 'scheduled' : 'pending';
    const reminderTriggerAtIso = computeReminderTriggerIso({
      scheduledDateIso,
      scheduledTime,
      scheduledAtIso,
      reminderPreference: data.reminderPreference,
      status
    });

    // Optional automated AI callback requires explicit opt-in AND a future confirmed schedule
    const enableAuto = Boolean(data.autoCallbackEnabled && data.method === 'ai_callback' && scheduledAtIso);
    const nowIso = new Date().toISOString();
    const notes = data.notes
      ? [{ noteId: `fnote-${randomUUID().slice(0, 8)}`, text: data.notes, author: actor, createdAt: nowIso }]
      : [];

    const created = await store.createFollowUp({
      leadId: lead?.leadId || data.leadId || '',
      customerId: lead?.customerId || data.customerId || '',
      callId: data.callId || '',
      customerName,
      phone,
      normalizedPhone: pk,
      project,
      serviceInterest,
      category: data.category || '',
      reason: data.reason || 'Scheduled customer callback',
      originalCustomerStatement: data.originalCustomerStatement || '',
      status,
      followUpType: data.followUpType,
      priority: data.priority,
      priorityManualOverride: data.priority !== 'normal',
      priorityReason: data.priorityReason || (data.priority === 'high' ? 'Marked high priority when scheduled' : ''),
      source: data.source || 'manual',
      method: data.method,
      scheduledDateIso,
      scheduledTime,
      preferredTimeWindow: data.preferredTimeWindow || '',
      scheduledAtIso,
      timeConfirmed,
      assignedExecutive: data.assignedExecutive || (lead?.assignedAgent && lead.assignedAgent !== 'Unassigned' ? lead.assignedAgent : actor),
      requestedExecutive: data.requestedExecutive || (data.followUpType === 'senior_executive_callback' ? 'Senior Sales Executive' : ''),
      reminderPreference: data.reminderPreference,
      reminderTriggerAtIso,
      reminderStatus: reminderTriggerAtIso ? 'scheduled' : 'none',
      autoCallbackEnabled: enableAuto,
      autoCallbackStatus: enableAuto ? 'scheduled' : 'disabled',
      autoCallbackScriptId: enableAuto ? (data.autoCallbackScriptId || '') : '',
      autoCallbackMaxRetries: data.autoCallbackMaxRetries ?? 2,
      autoCallbackNextRunAtIso: enableAuto ? scheduledAtIso : '',
      notes,
      createdBy: actor
    }, { requireAuthoritative: true });

    await syncLeadFromFollowUp(store, created);
    return res.status(201).json({
      followUp: maskFollowUpForRole(enrichFollowUpTask(created, { lead }), role)
    });
  });

  // PATCH /api/followups/:id — Update priority, executive, method, reminder, auto-callback toggle, etc.
  router.patch('/:id', auth, validateZod(updateFollowUpSchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    const existing = await store.getFollowUp(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Follow-up task not found.' });

    const data = req.validated;
    const patch = { ...data };
    if (data.priority !== undefined) {
      patch.priorityManualOverride = true;
      if (!data.priorityReason) {
        patch.priorityReason = `Priority set to ${data.priority} by ${req.user?.name || 'Team'}`;
      }
    }
    if (data.reminderPreference !== undefined) {
      const triggerIso = computeReminderTriggerIso({
        scheduledDateIso: existing.scheduledDateIso,
        scheduledTime: existing.scheduledTime,
        scheduledAtIso: existing.scheduledAtIso,
        reminderPreference: data.reminderPreference,
        status: data.status || existing.status
      });
      patch.reminderTriggerAtIso = triggerIso;
      patch.reminderStatus = triggerIso ? 'scheduled' : 'none';
      patch.reminderKey = '';
    }
    if (data.autoCallbackEnabled !== undefined) {
      if (data.autoCallbackEnabled) {
        const effMethod = data.method || existing.method;
        if (effMethod !== 'ai_callback') {
          return res.status(400).json({ error: 'Set follow-up method to AI Callback before enabling Automatic AI Callback.' });
        }
        if (!existing.scheduledAtIso) {
          return res.status(400).json({ error: 'Confirm a scheduled date and exact time before enabling Automatic AI Callback.' });
        }
        if (Date.parse(existing.scheduledAtIso) < Date.now()) {
          return res.status(409).json({ error: 'Cannot enable Automatic AI Callback on an overdue time. Reschedule to a future slot first.' });
        }
        const elig = await assessOutboundEligibility({
          config,
          store,
          input: { leadId: existing.leadId || '', phone: existing.normalizedPhone || existing.phone || '' },
          actor: req.user
        }).catch(() => ({ eligible: false, reason: 'Could not verify customer calling eligibility.' }));
        if (!elig.eligible && String(elig.code || '') !== 'OUTSIDE_CALLING_HOURS') {
          return res.status(409).json({ error: elig.reason || 'Customer is not eligible for automated AI callbacks.', code: elig.code || 'ELIGIBILITY_BLOCKED' });
        }
        patch.autoCallbackEnabled = true;
        patch.autoCallbackStatus = 'scheduled';
        patch.autoCallbackNextRunAtIso = existing.scheduledAtIso;
        patch.autoCallbackLastError = '';
      } else {
        patch.autoCallbackEnabled = false;
        patch.autoCallbackStatus = 'disabled';
        patch.autoCallbackNextRunAtIso = '';
      }
    }

    const updated = await store.updateFollowUp(existing.followUpId, patch, { requireAuthoritative: true });
    await syncLeadFromFollowUp(store, updated);
    const lead = updated.leadId ? await store.getLead(updated.leadId) : null;
    return res.json({ followUp: maskFollowUpForRole(enrichFollowUpTask(updated, { lead }), role) });
  });

  // POST /api/followups/:id/reschedule — Reschedule in-place with history (never duplicates!)
  router.post('/:id/reschedule', auth, validateZod(rescheduleFollowUpSchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    const actor = req.user?.name || req.user?.email || 'Team';
    const existing = await store.getFollowUp(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Follow-up task not found.' });

    const { scheduledDateIso, scheduledTime, preferredTimeWindow, reason, note, reminderPreference } = req.validated;
    const timeConfirmed = Boolean(scheduledDateIso && scheduledTime);
    const scheduledAtIso = timeConfirmed ? istDateTimeToUtcIso(scheduledDateIso, scheduledTime) : '';
    const nextReminderPref = reminderPreference || existing.reminderPreference || '15m';
    const reminderTriggerAtIso = computeReminderTriggerIso({
      scheduledDateIso,
      scheduledTime,
      scheduledAtIso,
      reminderPreference: nextReminderPref,
      status: 'scheduled'
    });
    const nowIso = new Date().toISOString();

    const rescheduleEntry = {
      previousDateIso: existing.scheduledDateIso || '',
      previousTime: existing.scheduledTime || '',
      newDateIso: scheduledDateIso,
      newTime: scheduledTime,
      reason: reason || '',
      note: note || '',
      rescheduledBy: actor,
      rescheduledAt: nowIso
    };
    const nextNotes = note
      ? [
          ...(existing.notes || []),
          { noteId: `fnote-${randomUUID().slice(0, 8)}`, text: `Rescheduled to ${scheduledDateIso}${scheduledTime ? ` ${scheduledTime}` : ''}${reason ? ` (${reason})` : ''}: ${note}`, author: actor, createdAt: nowIso }
        ]
      : (existing.notes || []);

    const autoEnabled = Boolean(existing.autoCallbackEnabled && scheduledAtIso && Date.parse(scheduledAtIso) > Date.now());
    const updated = await store.updateFollowUp(existing.followUpId, {
      status: 'scheduled',
      scheduledDateIso,
      scheduledTime,
      preferredTimeWindow: preferredTimeWindow || '',
      scheduledAtIso,
      timeConfirmed,
      dateNeedsReview: false,
      dateReviewReason: '',
      reminderPreference: nextReminderPref,
      reminderTriggerAtIso,
      reminderStatus: reminderTriggerAtIso ? 'scheduled' : 'none',
      reminderKey: '',
      autoCallbackEnabled: autoEnabled,
      autoCallbackStatus: autoEnabled ? 'scheduled' : (existing.autoCallbackEnabled ? 'cancelled' : 'disabled'),
      autoCallbackNextRunAtIso: autoEnabled ? scheduledAtIso : '',
      rescheduleHistory: [...(existing.rescheduleHistory || []), rescheduleEntry],
      notes: nextNotes
    }, { requireAuthoritative: true });

    await syncLeadFromFollowUp(store, updated);
    if (updated.leadId && note) {
      await store.addLeadNote(updated.leadId, {
        text: `Follow-up rescheduled to ${scheduledDateIso}${scheduledTime ? ` ${scheduledTime}` : ''}: ${note}`,
        author: actor
      }).catch(() => {});
    }

    const lead = updated.leadId ? await store.getLead(updated.leadId) : null;
    return res.json({ followUp: maskFollowUpForRole(enrichFollowUpTask(updated, { lead }), role) });
  });

  // POST /api/followups/:id/complete — Structured completion workflow + optional chained follow-up
  router.post('/:id/complete', auth, validateZod(completeFollowUpSchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    const actor = req.user?.name || req.user?.email || 'Team';
    const existing = await store.getFollowUp(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Follow-up task not found.' });

    const data = req.validated;
    const nowIso = new Date().toISOString();
    const nextNotes = data.completionNotes
      ? [
          ...(existing.notes || []),
          { noteId: `fnote-${randomUUID().slice(0, 8)}`, text: `Completed (${data.completionOutcome}): ${data.completionNotes}`, author: actor, createdAt: nowIso }
        ]
      : (existing.notes || []);

    const updated = await store.updateFollowUp(existing.followUpId, {
      status: 'completed',
      completedAt: nowIso,
      completedBy: actor,
      completionOutcome: data.completionOutcome,
      completionNotes: data.completionNotes || '',
      completedCallId: data.completedCallId || existing.completedCallId || '',
      reminderStatus: 'cancelled',
      autoCallbackEnabled: false,
      autoCallbackStatus: 'cancelled',
      notes: nextNotes
    }, { requireAuthoritative: true });

    // Resolve linked transfer records cleanly without overwriting customer interest or marking converted
    const transferIdsToResolve = [
      ...(existing.transferId ? [existing.transferId] : []),
      ...(Array.isArray(existing.transferIds) ? existing.transferIds : [])
    ];
    for (const tid of new Set(transferIdsToResolve)) {
      if (store.updateTransfer) {
        await store.updateTransfer(tid, {
          callbackStatus: 'completed',
          callbackRequired: false,
          ...(data.completionNotes ? { notes: data.completionNotes } : {})
        }).catch(() => {});
      }
    }

    let nextFollowUp = null;
    if (data.scheduleNext && data.nextScheduledDateIso) {
      const nextTimeConfirmed = Boolean(data.nextScheduledTime);
      const nextAtIso = nextTimeConfirmed ? istDateTimeToUtcIso(data.nextScheduledDateIso, data.nextScheduledTime) : '';
      const nextRem = computeReminderTriggerIso({
        scheduledDateIso: data.nextScheduledDateIso,
        scheduledTime: data.nextScheduledTime,
        scheduledAtIso: nextAtIso,
        reminderPreference: existing.reminderPreference || '15m',
        status: 'scheduled'
      });
      nextFollowUp = await store.createFollowUp({
        leadId: existing.leadId,
        customerId: existing.customerId,
        customerName: existing.customerName,
        phone: existing.phone,
        normalizedPhone: existing.normalizedPhone,
        project: existing.project,
        reason: data.nextReason || `Follow-up after: ${existing.reason || 'previous callback'}`,
        status: 'scheduled',
        followUpType: data.nextFollowUpType || existing.followUpType || 'customer_callback',
        priority: data.nextPriority || 'normal',
        source: 'manual',
        method: data.nextMethod || existing.method || 'human_executive_callback',
        scheduledDateIso: data.nextScheduledDateIso,
        scheduledTime: data.nextScheduledTime || '',
        scheduledAtIso: nextAtIso,
        timeConfirmed: nextTimeConfirmed,
        assignedExecutive: data.nextAssignedExecutive || existing.assignedExecutive || actor,
        reminderPreference: existing.reminderPreference || '15m',
        reminderTriggerAtIso: nextRem,
        reminderStatus: nextRem ? 'scheduled' : 'none',
        autoCallbackEnabled: false,
        autoCallbackStatus: 'disabled',
        createdBy: actor
      }, { requireAuthoritative: true });
    }

    await syncLeadFromFollowUp(store, nextFollowUp || updated);
    if (updated.leadId && data.completionNotes) {
      await store.addLeadNote(updated.leadId, {
        text: `Follow-up completed (${data.completionOutcome}): ${data.completionNotes}`,
        author: actor
      }).catch(() => {});
    }

    const lead = updated.leadId ? await store.getLead(updated.leadId) : null;
    return res.json({
      followUp: maskFollowUpForRole(enrichFollowUpTask(updated, { lead }), role),
      nextFollowUp: nextFollowUp ? maskFollowUpForRole(enrichFollowUpTask(nextFollowUp, { lead }), role) : null
    });
  });

  // POST /api/followups/:id/reopen — Reopen an incorrectly completed or cancelled follow-up
  router.post('/:id/reopen', auth, validateZod(reopenFollowUpSchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    const actor = req.user?.name || req.user?.email || 'Team';
    const existing = await store.getFollowUp(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Follow-up task not found.' });

    const { reopenReason, scheduledDateIso, scheduledTime } = req.validated;
    const nextDate = scheduledDateIso || existing.scheduledDateIso || '';
    const nextTime = scheduledDateIso ? (scheduledTime || '') : (existing.scheduledTime || '');
    const timeConfirmed = Boolean(nextDate && nextTime);
    const scheduledAtIso = timeConfirmed ? istDateTimeToUtcIso(nextDate, nextTime) : '';
    const status = nextDate ? 'scheduled' : 'pending';
    const reminderTriggerAtIso = computeReminderTriggerIso({
      scheduledDateIso: nextDate,
      scheduledTime: nextTime,
      scheduledAtIso,
      reminderPreference: existing.reminderPreference || '15m',
      status
    });
    const nowIso = new Date().toISOString();

    const updated = await store.updateFollowUp(existing.followUpId, {
      status,
      scheduledDateIso: nextDate,
      scheduledTime: nextTime,
      scheduledAtIso,
      timeConfirmed,
      reopenedAt: nowIso,
      reopenedBy: actor,
      reopenReason: reopenReason || 'Reopened by team member',
      reminderTriggerAtIso,
      reminderStatus: reminderTriggerAtIso ? 'scheduled' : 'none',
      reminderKey: '',
      notes: [
        ...(existing.notes || []),
        { noteId: `fnote-${randomUUID().slice(0, 8)}`, text: `Reopened: ${reopenReason || 'Requires further follow-up'}`, author: actor, createdAt: nowIso }
      ]
    }, { requireAuthoritative: true });

    await syncLeadFromFollowUp(store, updated);
    const lead = updated.leadId ? await store.getLead(updated.leadId) : null;
    return res.json({ followUp: maskFollowUpForRole(enrichFollowUpTask(updated, { lead }), role) });
  });

  // POST /api/followups/:id/cancel — Cancel follow-up and all pending reminders/auto-callbacks
  router.post('/:id/cancel', auth, validateZod(cancelFollowUpSchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    const actor = req.user?.name || req.user?.email || 'Team';
    const existing = await store.getFollowUp(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Follow-up task not found.' });

    const nowIso = new Date().toISOString();
    const reason = req.validated.cancellationReason || 'Cancelled by team member';
    const updated = await store.updateFollowUp(existing.followUpId, {
      status: 'cancelled',
      cancelledAt: nowIso,
      cancelledBy: actor,
      cancellationReason: reason,
      reminderStatus: 'cancelled',
      autoCallbackEnabled: false,
      autoCallbackStatus: 'cancelled',
      notes: [
        ...(existing.notes || []),
        { noteId: `fnote-${randomUUID().slice(0, 8)}`, text: `Follow-up cancelled: ${reason}`, author: actor, createdAt: nowIso }
      ]
    }, { requireAuthoritative: true });

    await syncLeadFromFollowUp(store, updated);
    const lead = updated.leadId ? await store.getLead(updated.leadId) : null;
    return res.json({ followUp: maskFollowUpForRole(enrichFollowUpTask(updated, { lead }), role) });
  });

  // POST /api/followups/:id/notes — Append note to follow-up and customer profile
  router.post('/:id/notes', auth, validateZod(followUpNoteSchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    const actor = req.user?.name || req.user?.email || 'Team';
    const existing = await store.getFollowUp(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Follow-up task not found.' });

    const note = {
      noteId: `fnote-${randomUUID().slice(0, 8)}`,
      text: req.validated.text,
      author: actor,
      createdAt: new Date().toISOString()
    };
    const updated = await store.updateFollowUp(existing.followUpId, {
      notes: [...(existing.notes || []), note]
    }, { requireAuthoritative: true });

    if (updated.leadId) {
      await store.addLeadNote(updated.leadId, { text: req.validated.text, author: actor }).catch(() => {});
    }
    const lead = updated.leadId ? await store.getLead(updated.leadId) : null;
    return res.status(201).json({ note, followUp: maskFollowUpForRole(enrichFollowUpTask(updated, { lead }), role) });
  });

  // POST /api/followups/bulk — Bulk Assign, Change Priority, Reschedule, Cancel (NEVER initiates bulk calls!)
  router.post('/bulk', auth, validateZod(bulkFollowUpsSchema), async (req, res) => {
    const actor = req.user?.name || req.user?.email || 'Team';
    const role = req.user?.role || 'agent';
    const { followUpIds, action, assignedExecutive, priority, scheduledDateIso, scheduledTime, reason, confirmOverrideAgreedTimes } = req.validated;

    if (action === 'assign_executive' && !assignedExecutive) {
      return res.status(400).json({ error: 'Select an executive to assign.' });
    }
    if (action === 'change_priority' && !priority) {
      return res.status(400).json({ error: 'Select a priority level.' });
    }
    if (action === 'reschedule' && !scheduledDateIso) {
      return res.status(400).json({ error: 'Select a target date to reschedule.' });
    }
    if (action === 'cancel' && !['admin', 'manager', 'agent'].includes(role)) {
      return res.status(403).json({ error: 'Not authorised to cancel follow-ups.' });
    }

    let updatedCount = 0;
    let skippedAgreedCount = 0;
    const nowIso = new Date().toISOString();

    for (const id of followUpIds) {
      const existing = await store.getFollowUp(id);
      if (!existing) continue;

      if (action === 'assign_executive') {
        const upd = await store.updateFollowUp(id, { assignedExecutive }, { requireAuthoritative: true });
        await syncLeadFromFollowUp(store, upd);
        updatedCount += 1;
      } else if (action === 'change_priority') {
        await store.updateFollowUp(id, {
          priority,
          priorityManualOverride: true,
          priorityReason: `Bulk priority update by ${actor}`
        }, { requireAuthoritative: true });
        updatedCount += 1;
      } else if (action === 'reschedule') {
        if (existing.timeConfirmed && existing.originalCustomerStatement && !confirmOverrideAgreedTimes) {
          skippedAgreedCount += 1;
          continue;
        }
        const tc = Boolean(scheduledTime);
        const atIso = tc ? istDateTimeToUtcIso(scheduledDateIso, scheduledTime) : '';
        const remIso = computeReminderTriggerIso({
          scheduledDateIso,
          scheduledTime: scheduledTime || '',
          scheduledAtIso: atIso,
          reminderPreference: existing.reminderPreference || '15m',
          status: 'scheduled'
        });
        const upd = await store.updateFollowUp(id, {
          status: 'scheduled',
          scheduledDateIso,
          scheduledTime: scheduledTime || '',
          scheduledAtIso: atIso,
          timeConfirmed: tc,
          reminderTriggerAtIso: remIso,
          reminderStatus: remIso ? 'scheduled' : 'none',
          reminderKey: '',
          rescheduleHistory: [
            ...(existing.rescheduleHistory || []),
            {
              previousDateIso: existing.scheduledDateIso || '',
              previousTime: existing.scheduledTime || '',
              newDateIso: scheduledDateIso,
              newTime: scheduledTime || '',
              reason: reason || 'Bulk reschedule',
              rescheduledBy: actor,
              rescheduledAt: nowIso
            }
          ]
        }, { requireAuthoritative: true });
        await syncLeadFromFollowUp(store, upd);
        updatedCount += 1;
      } else if (action === 'cancel') {
        const upd = await store.updateFollowUp(id, {
          status: 'cancelled',
          cancelledAt: nowIso,
          cancelledBy: actor,
          cancellationReason: reason || 'Bulk cancellation',
          reminderStatus: 'cancelled',
          autoCallbackEnabled: false,
          autoCallbackStatus: 'cancelled'
        }, { requireAuthoritative: true });
        await syncLeadFromFollowUp(store, upd);
        updatedCount += 1;
      }
    }

    return res.json({ ok: true, updatedCount, skippedAgreedCount });
  });

  return router;
}
