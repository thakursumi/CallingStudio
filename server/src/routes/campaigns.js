import { Router } from 'express';
import { requireAuth, requireRole, validateZod } from '../middleware/auth.js';
import { confirmCampaignLaunchSchema, createCampaignSchema, updateCampaignSchema } from '../validation/schemas.js';
import { maskPhoneForRole } from '../utils/phone.js';
import { getTelephonyStatus } from '../services/telephony.js';
import { offeringItems } from '../services/companyProfile.js';
import { campaignTemplatesFor, templateFor } from '../services/industryTemplates.js';
import { activeApproved } from '../services/scriptEngine.js';
import { getVerifiedLiveCompanyScript } from '../services/companyAgentIdentity.js';
import { getCurrentPublishedCompanyScript } from '../services/publishedCompanyScript.js';
import { sanitizeSpreadsheetCell } from '../services/callExport.js';

function csvCell(val) {
  const s = sanitizeSpreadsheetCell(val).replace(/\r?\n/g, ' ');
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function errorStatus(err) {
  return Number(err?.statusCode) || 500;
}

async function companyContext(store, registry) {
  const context = typeof store.companyContext === 'function' ? await store.companyContext() : null;
  const companyId = context?.companyId || '';
  const record = companyId ? registry?.getRecord(companyId) : null;
  const company = companyId ? registry?.get(companyId) : null;
  return { context, companyId, record, company };
}

async function approvedScript(store, registry, config) {
  if (typeof store.companyContext === 'function') {
    const providerConfig = store.resolveProviderConfig ? await store.resolveProviderConfig(config) : config;
    const customerAccount = providerConfig.providerAccountMode === 'customer_account';
    if (!customerAccount && (config.nodeEnv === 'test' || config.isTest === true)) {
      const { record } = await companyContext(store, registry);
      return activeApproved(record?.scripts);
    }
    const current = customerAccount
      ? await getCurrentPublishedCompanyScript(store)
      : await getVerifiedLiveCompanyScript(store);
    if (!current) return null;
    return {
      versionId: current.version.versionId,
      number: current.version.versionNumber,
      name: current.version.label,
      approvedAt: current.version.liveAt || current.version.updatedAt || current.version.createdAt || ''
    };
  }
  const { record } = await companyContext(store, registry);
  return activeApproved(record?.scripts);
}

async function campaignResults(store, campaignId, role) {
  const [items, leads, calls, appointments, followUps] = await Promise.all([
    store.listQueueItems(campaignId),
    store.listLeads({ includeArchived: true }),
    store.listCalls(),
    store.listAppointments?.() || Promise.resolve([]),
    store.listFollowUps?.() || Promise.resolve([])
  ]);
  const leadById = new Map(leads.map((lead) => [lead.leadId, lead]));
  const callById = new Map(calls.map((call) => [call.callId, call]));
  const callByCampaignLead = new Map();
  for (const call of calls.filter((entry) => entry.campaignId === campaignId)) {
    const key = call.leadId;
    const previous = callByCampaignLead.get(key);
    if (!previous || Date.parse(call.startedAt || '') > Date.parse(previous.startedAt || '')) callByCampaignLead.set(key, call);
  }
  const linkedAppointments = appointments || [];
  const linkedFollowUps = followUps || [];
  return items.map((item) => {
    const call = (item.callId ? callById.get(item.callId) : null) || callByCampaignLead.get(item.leadId) || null;
    const lead = leadById.get(item.leadId) || null;
    const appointment = linkedAppointments.find((entry) => entry.sourceCallId === item.callId || entry.leadId === item.leadId) || null;
    const followUp = linkedFollowUps.find((entry) => entry.leadId === item.leadId && !['completed', 'cancelled'].includes(entry.status)) || null;
    const intent = call?.analysis?.intent || call?.intent || call?.interestClassification || '';
    const qualified = call?.analysis?.qualified === true
      || call?.analysis?.is_qualified === true
      || ['HOT', 'WARM', 'QUALIFIED'].includes(String(call?.interestClassification || call?.analysis?.interest_level || '').toUpperCase());
    return {
      itemId: item.itemId,
      leadId: item.leadId,
      customer: item.leadName || lead?.name || 'Contact unavailable',
      phone: maskPhoneForRole(item.leadPhone || lead?.phone || '', role),
      attempts: Number(item.attempts || 0),
      status: item.status,
      durationSeconds: Number(call?.durationSeconds || call?.duration || 0),
      intent,
      aiOutcome: call?.analysis?.summary || call?.aiSummary || call?.summary || '',
      leadStatus: lead?.classification || '',
      qualified,
      followUp: followUp ? { followUpId: followUp.followUpId, status: followUp.status || 'open', scheduledAt: followUp.scheduledAtIso || '' } : null,
      appointment: appointment ? { appointmentId: appointment.appointmentId, status: appointment.status || '', requestedAt: appointment.requestedTime || '' } : null,
      call: call ? {
        callId: call.callId,
        status: call.status,
        startedAt: call.startedAt || call.createdAt || '',
        direction: call.direction || '',
        recordingAvailable: Boolean(call.recordingUrl || call.recordingId || call.hasRecording),
        transcriptAvailable: Boolean(call.transcriptText || call.transcriptId)
      } : null,
      errorReason: item.errorReason || ''
    };
  });
}

function summaryFromResults(rows) {
  const attemptedContacts = rows.filter((row) => row.attempts > 0 || row.call).length;
  const connectedRows = rows.filter((row) => {
    const status = String(row.call?.status || '').toLowerCase();
    return Boolean(row.call && (['connected', 'active', 'completed'].includes(status) || Number(row.durationSeconds) > 0));
  });
  const qualifiedLeadIds = new Set(rows.filter((row) => row.qualified).map((row) => row.leadId));
  const appointmentLeadIds = new Set(rows.filter((row) => row.appointment).map((row) => row.leadId));
  const attemptedCalls = rows.reduce((sum, row) => sum + row.attempts, 0);
  return {
    selected: rows.length,
    eligible: rows.filter((row) => ['queued', 'in_progress', 'completed', 'failed', 'cancelled'].includes(row.status)).length,
    queued: rows.filter((row) => row.status === 'queued').length,
    attempted: attemptedCalls,
    attemptedContacts,
    activeCalls: rows.filter((row) => row.status === 'in_progress').length,
    connected: connectedRows.length,
    completed: rows.filter((row) => row.status === 'completed').length,
    failed: rows.filter((row) => row.status === 'failed' || row.status.startsWith('blocked_')).length,
    qualifiedLeads: qualifiedLeadIds.size,
    appointments: appointmentLeadIds.size,
    connectionRate: attemptedContacts ? Number(((connectedRows.length / attemptedContacts) * 100).toFixed(1)) : 0,
    leadConversionRate: connectedRows.length ? Number(((qualifiedLeadIds.size / connectedRows.length) * 100).toFixed(1)) : 0,
    appointmentConversionRate: connectedRows.length ? Number(((appointmentLeadIds.size / connectedRows.length) * 100).toFixed(1)) : 0
  };
}

function analyticsFromResults(rows) {
  const summary = summaryFromResults(rows);
  const outcomes = new Map();
  const daily = new Map();
  for (const row of rows) {
    const outcome = String(row.call?.status || row.status || 'unknown');
    outcomes.set(outcome, (outcomes.get(outcome) || 0) + 1);
    const day = String(row.call?.startedAt || '').slice(0, 10);
    if (day) daily.set(day, (daily.get(day) || 0) + 1);
  }
  return {
    summary,
    progress: [
      { label: 'Selected', value: summary.selected },
      { label: 'Eligible', value: summary.eligible },
      { label: 'Attempted contacts', value: summary.attemptedContacts },
      { label: 'Connected', value: summary.connected },
      { label: 'Qualified', value: summary.qualifiedLeads },
      { label: 'Appointments', value: summary.appointments }
    ],
    outcomes: [...outcomes].map(([label, value]) => ({ label, value })),
    daily: [...daily].sort(([a], [b]) => a.localeCompare(b)).map(([date, calls]) => ({ date, calls })),
    definitions: {
      attempted: 'Sum of recorded queue item attempts.',
      attemptedContacts: 'Unique campaign contacts with at least one recorded attempt or linked call.',
      connected: 'Unique contacts linked to a provider call marked connected, active, or completed, or with positive recorded duration.',
      connectionRate: 'Connected unique contacts ÷ attempted unique contacts.',
      completed: 'Queue items whose provider call reached a terminal completed state.',
      qualifiedLeads: 'Unique contacts with an explicit qualified flag or a recorded HOT, WARM, or QUALIFIED disposition.',
      appointments: 'Unique contacts linked to a stored appointment record.',
      leadConversionRate: 'Qualified unique contacts ÷ connected unique contacts.',
      appointmentConversionRate: 'Appointment linked unique contacts ÷ connected unique contacts.'
    }
  };
}

function campaignMetrics(campaign, allItems, callById, callByCampaignLead) {
  const items = allItems.filter((item) => item.campaignId === campaign.campaignId);
  const connected = items.filter((item) => {
    const call = callById.get(item.callId) || callByCampaignLead.get(`${campaign.campaignId}|${item.leadId}`);
    const status = String(call?.status || '').toLowerCase();
    return Boolean(call && (['connected', 'active', 'completed'].includes(status) || Number(call.durationSeconds || 0) > 0));
  });
  const qualifiedLeadIds = new Set(items.filter((item) => {
    const call = callById.get(item.callId) || callByCampaignLead.get(`${campaign.campaignId}|${item.leadId}`);
    return call?.analysis?.qualified === true || call?.analysis?.is_qualified === true
      || ['HOT', 'WARM', 'QUALIFIED'].includes(String(call?.interestClassification || call?.analysis?.interest_level || '').toUpperCase());
  }).map((item) => item.leadId));
  const blocked = items.filter((item) => String(item.status).startsWith('blocked_')).length;
  const attemptedContacts = items.filter((item) => Number(item.attempts || 0) > 0 || item.callId).length;
  return {
    selected: campaign.leadIds?.length || 0,
    eligible: Math.max(0, items.length - blocked),
    queued: items.filter((item) => item.status === 'queued').length,
    attempted: items.reduce((sum, item) => sum + Number(item.attempts || 0), 0),
    attemptedContacts,
    connected: connected.length,
    completed: items.filter((item) => item.status === 'completed').length,
    failed: items.filter((item) => item.status === 'failed' || String(item.status).startsWith('blocked_')).length,
    qualifiedLeads: qualifiedLeadIds.size,
    connectionRate: attemptedContacts ? Number(((connected.length / attemptedContacts) * 100).toFixed(1)) : 0,
    leadConversionRate: connected.length ? Number(((qualifiedLeadIds.size / connected.length) * 100).toFixed(1)) : 0
  };
}

export function createCampaignsRouter({ config, store, queueManager, registry }) {
  const router = Router();
  const auth = requireAuth(config, store);
  const managerOnly = requireRole('admin', 'manager');

  router.get('/config', auth, async (_req, res) => {
    const { companyId, company, record } = await companyContext(store, registry);
    const settings = await store.getSettings();
    const profile = record?.profile || company?.profile || {};
    const template = templateFor(profile);
    const approved = await approvedScript(store, registry, config);
    const services = offeringItems(profile, 'confirmed').map((item) => item.name);
      const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
      return res.json({
        company: company ? { companyId, name: company.name, industry: company.profile?.industry || '', industryKey: company.industryKey || template.id } : null,
        services,
        templates: campaignTemplatesFor(profile),
        agents: (await store.listAgents()).filter((agent) => agent.active !== false).map(({ agentId, name, isDefault }) => ({ agentId, name, isDefault })),
        approvedScript: approved ? { versionId: approved.versionId, number: approved.number, name: approved.name, approvedAt: approved.approvedAt || '' } : null,
        provider: getTelephonyStatus(providerConfig, settings),
        queueEngine: queueManager.getStatus()
      });
  });

  router.get('/', auth, async (req, res) => {
    const campaigns = await store.listCampaigns();
    const includeArchived = String(req.query.includeArchived || '') === 'true';
    const filtered = includeArchived ? campaigns : campaigns.filter((campaign) => !campaign.isArchived);
    const [allItems, calls, settings] = await Promise.all([store.listQueueItems(), store.listCalls(), store.getSettings()]);
    const callById = new Map(calls.map((call) => [call.callId, call]));
    const callByCampaignLead = new Map();
    for (const call of calls.filter((entry) => entry.campaignId && entry.leadId)) {
      const key = `${call.campaignId}|${call.leadId}`;
      const previous = callByCampaignLead.get(key);
      if (!previous || Date.parse(call.startedAt || '') > Date.parse(previous.startedAt || '')) callByCampaignLead.set(key, call);
    }
    const visible = filtered.map((campaign) => ({ ...campaign, metrics: campaignMetrics(campaign, allItems, callById, callByCampaignLead) }));
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    res.json({ campaigns: visible, queueEngine: queueManager.getStatus(), provider: getTelephonyStatus(providerConfig, settings) });
  });

  router.post('/eligibility', auth, managerOnly, validateZod(createCampaignSchema), async (req, res) => {
    try {
      const preview = await queueManager.inspectAudience(req.validated);
      return res.json(preview);
    } catch (err) {
      return res.status(errorStatus(err)).json({ error: err.message });
    }
  });

  router.post('/', auth, managerOnly, validateZod(createCampaignSchema), async (req, res) => {
    const agent = await store.getAgent(req.validated.agentId);
    if (!agent || agent.active === false) return res.status(400).json({ error: 'Select an active AI agent from this company workspace.' });
    const { record } = await companyContext(store, registry);
    const approved = await approvedScript(store, registry, config);
    if (req.validated.scriptVersionId && (!approved || approved.versionId !== req.validated.scriptVersionId)) {
      return res.status(409).json({ error: 'The selected script is not the current approved version for this company.' });
    }
    const services = offeringItems(record?.profile || {}, 'confirmed').map((item) => item.name);
    if (req.validated.serviceName && !services.some((name) => name.toLowerCase() === req.validated.serviceName.toLowerCase())) {
      return res.status(400).json({ error: 'Select a service from this company’s confirmed service catalog.' });
    }
    const campaign = await store.createCampaign({
      ...req.validated,
      status: 'draft',
      scheduledAt: '',
      agentName: agent.name || 'Selected Agent',
      isSample: false,
      stats: { total: req.validated.leadIds.length, eligible: 0, queued: 0, attempted: 0, completed: 0, failed: 0, qualifiedLeads: 0, appointments: 0 }
    });
    await store.logActivity?.({ type: 'campaign', title: `Campaign draft created: ${campaign.name}`, entityId: campaign.campaignId, detail: req.user?.email || req.user?.name || '' });
    res.status(201).json({ campaign });
  });

  router.patch('/:id', auth, managerOnly, validateZod(updateCampaignSchema), async (req, res) => {
    if (req.validated.status !== undefined || req.validated.scheduledAt !== undefined) {
      return res.status(400).json({ error: 'Use the campaign schedule, launch, pause, resume, or stop action for status changes.' });
    }
    const patch = { ...req.validated };
    if (patch.agentId) {
      const agent = await store.getAgent(patch.agentId);
      if (!agent || agent.active === false) return res.status(400).json({ error: 'Select an active AI agent from this company workspace.' });
      patch.agentName = agent.name || '';
    }
    const campaign = await store.updateCampaign(req.params.id, patch);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    return res.json({ campaign });
  });

  router.post('/:id/validate', auth, managerOnly, async (req, res) => {
    try {
      const inspection = await queueManager.inspectCampaignAudience(req.params.id);
      return res.json(inspection);
    } catch (err) {
      return res.status(errorStatus(err)).json({ error: err.message });
    }
  });

  router.post('/:id/schedule', auth, managerOnly, async (req, res) => {
    const scheduledAt = String(req.body?.scheduledAt || '').trim();
    const confirm = req.body?.confirmScheduledExecution === true;
    const timestamp = Date.parse(scheduledAt);
    if (!confirm) return res.status(400).json({ error: 'Confirm the scheduled campaign and its selected contacts before saving the schedule.' });
    if (!Number.isFinite(timestamp) || timestamp <= Date.now()) return res.status(400).json({ error: 'Choose a schedule time in the future.' });
    const campaign = await store.getCampaign(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    if (campaign.isArchived) return res.status(409).json({ error: 'Archived campaigns cannot be scheduled.' });
    const approved = await approvedScript(store, registry, config);
    if (!approved || approved.versionId !== campaign.scriptVersionId) return res.status(409).json({ error: 'Select the current approved company script before scheduling.' });
    const { record } = await companyContext(store, registry);
    const services = offeringItems(record?.profile || {}, 'confirmed').map((item) => item.name.toLowerCase());
    if (!campaign.serviceName || !services.includes(String(campaign.serviceName).toLowerCase())) {
      return res.status(409).json({ error: 'Select a confirmed company service before scheduling.' });
    }
    const updated = await store.updateCampaign(req.params.id, { status: 'scheduled', scheduledAt: new Date(timestamp).toISOString() });
    await store.logActivity?.({ type: 'campaign', title: `Campaign scheduled: ${updated.name}`, entityId: updated.campaignId, detail: updated.scheduledAt });
    return res.json({ campaign: updated });
  });

  router.post('/:id/archive', auth, managerOnly, async (req, res) => {
    const campaign = await store.getCampaign(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    if (campaign.status === 'running') return res.status(409).json({ error: 'Pause or stop the running campaign before archiving it.' });
    const updated = await store.updateCampaign(req.params.id, {
      isArchived: true,
      archivedAt: campaign.archivedAt || new Date().toISOString(),
      archiveReason: String(req.body?.reason || 'Archived by company manager.').slice(0, 240)
    });
    await store.logActivity?.({ type: 'campaign', title: `Campaign archived: ${updated.name}`, entityId: updated.campaignId, detail: updated.archiveReason });
    return res.json({ campaign: updated });
  });

  router.get('/:id/queue', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const campaign = await store.getCampaign(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    const rawItems = await store.listQueueItems(req.params.id);
    const items = rawItems.map((item) => ({ ...item, leadPhone: maskPhoneForRole(item.leadPhone, role) }));
    const settings = await store.getSettings();
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    return res.json({ items, campaign, queueEngine: queueManager.getStatus(), provider: getTelephonyStatus(providerConfig, settings) });
  });

  router.get('/:id/results', auth, async (req, res) => {
    const campaign = await store.getCampaign(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    const role = req.user?.role || 'agent';
    const all = await campaignResults(store, req.params.id, role);
    const q = String(req.query.q || '').trim().toLowerCase();
    const status = String(req.query.status || '').trim();
    const filtered = all.filter((row) => (!status || row.status === status)
      && (!q || [row.customer, row.phone, row.intent, row.aiOutcome, row.leadStatus].join(' ').toLowerCase().includes(q)));
    const page = Math.max(1, Number(req.query.page || 1) || 1);
    const limit = Math.max(1, Math.min(200, Number(req.query.limit || 100) || 100));
    return res.json({ rows: filtered.slice((page - 1) * limit, page * limit), total: filtered.length, page, limit, summary: summaryFromResults(all) });
  });

  router.get('/:id/analytics', auth, async (req, res) => {
    const campaign = await store.getCampaign(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    const results = await campaignResults(store, req.params.id, req.user?.role || 'agent');
    return res.json(analyticsFromResults(results));
  });

  router.get('/:id/activity', auth, async (req, res) => {
    const campaign = await store.getCampaign(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    const activity = (await store.listActivities?.(250) || []).filter((entry) => entry.entityId === req.params.id);
    return res.json({ activity });
  });

  router.get('/:id', auth, async (req, res) => {
    const campaign = await store.getCampaign(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    const role = req.user?.role || 'agent';
    const rawItems = await store.listQueueItems(req.params.id);
    const items = rawItems.map((item) => ({ ...item, leadPhone: maskPhoneForRole(item.leadPhone, role) }));
    const results = await campaignResults(store, req.params.id, role);
    return res.json({ campaign, items, summary: summaryFromResults(results) });
  });

  router.post('/:id/start', auth, managerOnly, validateZod(confirmCampaignLaunchSchema), async (req, res) => {
    try {
      const campaign = await store.getCampaign(req.params.id);
      if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
      if (campaign.scheduledAt && Date.parse(campaign.scheduledAt) > Date.now()) {
        return res.status(409).json({ error: 'This campaign is scheduled for later. Start it after its scheduled time, or edit the schedule.' });
      }
      const result = await queueManager.prepareCampaignExecution(req.params.id);
      await store.logActivity?.({ type: 'campaign', title: `Campaign launch confirmed: ${campaign.name}`, entityId: campaign.campaignId, detail: `Confirmed by ${req.user?.email || req.user?.name || 'manager'}` });
      return res.json(result);
    } catch (err) {
      return res.status(errorStatus(err)).json({ error: err.message });
    }
  });

  router.post('/:id/pause', auth, managerOnly, async (req, res) => {
    const campaign = await store.getCampaign(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    const updated = await store.updateCampaign(req.params.id, { status: 'paused' });
    await store.logActivity?.({ type: 'campaign', title: `Campaign paused: ${campaign.name}`, entityId: campaign.campaignId });
    return res.json({ campaign: updated });
  });

  router.post('/:id/resume', auth, managerOnly, validateZod(confirmCampaignLaunchSchema), async (req, res) => {
    try {
      const result = await queueManager.resumeCampaign(req.params.id);
      if (result.resumed) await store.logActivity?.({ type: 'campaign', title: `Campaign resumed: ${result.campaign.name}`, entityId: result.campaign.campaignId });
      return res.json(result);
    } catch (err) {
      return res.status(errorStatus(err)).json({ error: err.message });
    }
  });

  router.post('/:id/cancel', auth, managerOnly, async (req, res) => {
    try {
      const result = await queueManager.cancelCampaign(req.params.id);
      await store.logActivity?.({ type: 'campaign', title: `Campaign stopped: ${result.campaign.name}`, entityId: result.campaign.campaignId });
      return res.json(result);
    } catch (err) {
      return res.status(errorStatus(err)).json({ error: err.message });
    }
  });

  router.get('/:id/export', auth, managerOnly, async (req, res) => {
    const campaign = await store.getCampaign(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    const rows = await campaignResults(store, req.params.id, req.user?.role || 'manager');
    const headers = ['customer', 'phone', 'attempts', 'status', 'durationSeconds', 'intent', 'aiOutcome', 'leadStatus', 'qualified', 'callId'];
    const lines = [headers.join(','), ...rows.map((row) => headers.map((header) => csvCell(header === 'callId' ? row.call?.callId : row[header])).join(','))];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="campaign-${campaign.campaignId}-results.csv"`);
    return res.send(`\uFEFF${lines.join('\r\n')}`);
  });

  return router;
}
