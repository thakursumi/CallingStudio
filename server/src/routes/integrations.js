import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { requireAuth, requireRole, requireWorkspaceAdminSession, validateZod } from '../middleware/auth.js';
import {
  n8nCallbackPayloadSchema,
  n8nEventTriggerSchema,
  n8nServerConfigSchema,
  outboundCallSchema,
  outboundPreferenceSchema,
  sarvamMcpManualTokenSchema,
  sarvamOAuthStartSchema,
  updateSettingsSchema
} from '../validation/schemas.js';
import { testSarvamConnectivity } from '../services/sarvam.js';
import {
  applyCallAnalysisToCrm,
  assessWebhookTarget,
  classifyWebhookEndpoint,
  dispatchN8nWebhook,
  listN8nExecutions,
  listN8nWorkflows,
  loadLocalWorkflowTemplates,
  normalizeN8nApiBaseUrl,
  provisionMissingN8nWorkflows,
  toggleN8nWorkflowState,
  verifyAllN8nWorkflows,
  verifySingleN8nWorkflow,
  verifyWebhookSignature,
  verifyWebhookTimestamp,
  WORKFLOW_CATALOG
} from '../services/n8n.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const notificationReadSchema = z.object({
  ids: z.array(z.string().trim().min(1).max(180)).min(1).max(100),
  read: z.boolean()
});
const SERVER_ENV_PATH = path.resolve(__dirname, '../../.env');

function persistEnvUpdatesToServerEnv(updates = {}) {
  try {
    const existing = fs.existsSync(SERVER_ENV_PATH) ? fs.readFileSync(SERVER_ENV_PATH, 'utf8') : '';
    const lines = existing.split(/\r?\n/);
    const applied = new Set();
    const updatedLines = lines.map((line) => {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=/);
      if (!match) return line;
      const key = match[1];
      if (Object.prototype.hasOwnProperty.call(updates, key) && updates[key] !== undefined) {
        applied.add(key);
        return `${key}=${String(updates[key]).replace(/[\r\n]+/g, '').trim()}`;
      }
      return line;
    });
    for (const [key, val] of Object.entries(updates)) {
      if (val !== undefined && !applied.has(key)) {
        updatedLines.push(`${key}=${String(val).replace(/[\r\n]+/g, '').trim()}`);
      }
    }
    fs.writeFileSync(SERVER_ENV_PATH, `${updatedLines.join('\n').replace(/\n+$/, '')}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}
import { migrateLocalJsonToMongo } from '../db/migrateLocalToMongo.js';
import { diagnoseMongoConnectivity } from '../db/mongoHealth.js';
import { getTelephonyStatus, testTelephonyConnection } from '../services/telephony.js';
import { getCurrentPublishedCompanyScript } from '../services/publishedCompanyScript.js';
import {
  authorizedSarvamPhone,
  initiateSarvamOutboundCall,
  reconcileSarvamBillingStatusFromCalls,
  reconcileSarvamProviderData
} from '../services/samvaad.js';
import { buildCapabilityMatrix, runGranularSarvamVerification } from '../services/sarvamCapability.js';
import {
  buildPublicSarvamMcpAuthState,
  completeSarvamOAuthCallback,
  computeTokenExpiryIso,
  DEFAULT_SARVAM_MCP_URL,
  disconnectSarvamMcpAccount,
  normalizeSafeOrigin,
  sarvamOAuthCallbackCompany,
  refreshSarvamMcpAccessToken,
  startSarvamOAuthFlow
} from '../services/sarvamMcpOAuth.js';
import { verifySarvamMcpWorkspaceAndAgent } from '../services/sarvamMcp.js';
import { maskPhoneForRole, normalizeOutboundPhone } from '../utils/phone.js';
import { assessOutboundEligibility, changeOutboundPreference, publicOutboundEligibility } from '../services/outboundEligibility.js';

function createOAuthCallbackLimiter({ windowMs = 10 * 60 * 1000, maxHits = 30 } = {}) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || 'unknown';
    const entry = hits.get(key) || { count: 0, resetAt: now + windowMs };
    if (now > entry.resetAt) {
      entry.count = 0;
      entry.resetAt = now + windowMs;
    }
    entry.count += 1;
    hits.set(key, entry);
    if (entry.count > maxHits) {
      return res.status(429).json({
        error: 'Too many OAuth callback attempts. Please wait a few minutes and try again.',
        code: 'RATE_LIMITED'
      });
    }
    return next();
  };
}

function applyDatabaseReadiness(telephony, db, config = {}) {
  const databaseReady = Boolean(db?.mode === 'mongodb' && db?.verified !== false && db?.pingOk !== false);
  if (config.isTest || config.nodeEnv === 'test') {
    return { ...telephony, databaseReady: true, liveCallingReady: Boolean(telephony.telephonyReady) };
  }
  const liveCallingReady = databaseReady && Boolean(telephony.telephonyReady);
  return {
    ...telephony,
    providerVerified: Boolean(telephony.verified),
    databaseReady,
    liveCallingReady,
    telephonyReady: liveCallingReady,
    outboundReady: databaseReady && Boolean(telephony.outboundReady),
    inboundActive: databaseReady && Boolean(telephony.inboundActive),
    databaseBlocker: databaseReady ? '' : 'Verified MongoDB storage is unavailable; live calling is blocked until call records can be persisted.'
  };
}

function maskSettings(settings) {
  const safe = { ...settings };
  delete safe.companies;
  delete safe.defaultCompany;
  delete safe.legacyArchiveMigrations;
  delete safe.tenantMaintenance;
  if (safe.telephonyConfig) {
    const { sipPassword: _removed, ...rest } = safe.telephonyConfig;
    safe.telephonyConfig = {
      ...rest,
      callerId: String(rest.callerId || '').trim()
    };
  }
  if (safe.sarvamMcpAuth) {
    const {
      accessToken: _access,
      refreshToken: _refresh,
      oauthClients: _clients,
      ...restAuth
    } = safe.sarvamMcpAuth;
    safe.sarvamMcpAuth = {
      ...restAuth,
      hasAccessToken: Boolean(_access),
      hasRefreshToken: Boolean(_refresh)
    };
  }
  return safe;
}

export function createIntegrationsRouter({ config, store, queueManager }) {
  const router = Router();
  const auth = requireAuth(config, store);
  const workspaceAdminOnly = requireWorkspaceAdminSession(config, store);
  const adminOnly = requireRole('admin');
  const managerOrAdmin = requireRole('admin', 'manager');


  // Analytics
  router.get('/analytics/overview', auth, async (req, res) => {
    const overview = await store.getAnalyticsOverview({
      preset: req.query.preset ? String(req.query.preset) : undefined,
      dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
      dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
      direction: req.query.direction ? String(req.query.direction) : undefined,
      campaignId: req.query.campaignId ? String(req.query.campaignId) : undefined,
      agentId: req.query.agentId ? String(req.query.agentId) : undefined
    });
    res.json(overview);
  });

  router.post('/analytics/clear-sample', auth, managerOrAdmin, async (_req, res) => res.status(409).json({
    error: 'Unbacked sample cleanup is disabled.',
    code: 'AUDITED_CLEANUP_REQUIRED',
    actionHint: 'Run the database cleanup script in dry-run mode, then apply it only after reviewing its backed-up exact record list.'
  }));

  // Global Notifications & Action Centre
  router.get('/notifications', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const isAdmin = role === 'admin';
    const isManager = role === 'manager' || isAdmin;

    const [appointments, leads, proposals, events, settings, pendingTransfers, recentCalls, followUps, campaigns] = await Promise.all([
      store.listAppointments(),
      store.listLeads(),
      store.listPromptProposals({ status: 'pending' }),
      store.listCallEvents({ status: 'retry_pending' }),
      store.getSettings(),
      store.listTransfers ? store.listTransfers({ callbackRequired: true }) : Promise.resolve([]),
      store.listCalls ? store.listCalls({ channel: 'telecom' }) : Promise.resolve([]),
      store.listFollowUps ? store.listFollowUps() : Promise.resolve([]),
      store.listCampaigns ? store.listCampaigns() : Promise.resolve([])
    ]);

    const db = store.verifyHealth ? await store.verifyHealth() : store.getMode();
    const providerConfig = typeof store.resolveProviderConfig === 'function'
      ? await store.resolveProviderConfig(config)
      : config;
    const telephony = getTelephonyStatus(providerConfig, settings);
    const items = [];

    const normPhone = (val) => normalizeOutboundPhone(val) || String(val || '').replace(/\D/g, '').slice(-10);
    const leadByPhone = new Map();
    const leadById = new Map();
    for (const l of leads) {
      leadById.set(l.leadId, l);
      const np = normPhone(l.normalizedPhone || l.phone);
      if (np && !leadByPhone.has(np)) leadByPhone.set(np, l);
    }

    // 1. Group repeated unresolved human-transfer callbacks per customer (never hide separate customers)
    const transferGroups = new Map();
    for (const tr of (pendingTransfers || []).filter((t) => t.callbackStatus !== 'completed')) {
      const np = normPhone(tr.customerPhone);
      const key = np
        ? `ph:${np}`
        : (tr.leadId ? `lead:${tr.leadId}` : `name:${String(tr.customerName || tr.transferId).trim().toLowerCase()}`);
      const existing = transferGroups.get(key);
      if (!existing) {
        transferGroups.set(key, {
          key,
          latest: tr,
          transferIds: [tr.transferId],
          count: 1
        });
      } else {
        existing.transferIds.push(tr.transferId);
        existing.count += 1;
        const curTs = new Date(existing.latest.transferAttemptedAt || existing.latest.createdAt || 0).getTime();
        const nextTs = new Date(tr.transferAttemptedAt || tr.createdAt || 0).getTime();
        if (nextTs > curTs) existing.latest = tr;
      }
    }

    const handledCustomerKeys = new Set();

    // 0. Persistent Follow-up Reminders targeted to the assigned executive (or managers/admins)
    const nowMs = Date.now();
    const currentUserName = String(req.user?.name || '').trim().toLowerCase();
    const dueReminders = (followUps || []).filter((fu) => {
      if (!['pending', 'scheduled', 'in_progress'].includes(fu.status)) return false;
      const isDue = fu.reminderStatus === 'sent'
        || (fu.reminderStatus === 'scheduled' && fu.reminderTriggerAtIso && Date.parse(fu.reminderTriggerAtIso) <= nowMs);
      if (!isDue) return false;
      if (isManager) return true;
      const assigned = String(fu.assignedExecutive || '').trim().toLowerCase();
      return !assigned || assigned === 'unassigned' || assigned === currentUserName;
    });
    for (const fu of dueReminders.slice(0, 8)) {
      if (fu.leadId) handledCustomerKeys.add(`lead:${fu.leadId}`);
      const fnp = normPhone(fu.normalizedPhone || fu.phone);
      if (fnp) handledCustomerKeys.add(`ph:${fnp}`);
      items.push({
        id: `fu-rem-${fu.followUpId}`,
        audience: 'business',
        category: 'followup_reminder',
        actionType: 'followup_reminder',
        severity: fu.priority === 'high' ? 'urgent' : 'warning',
        title: `Follow-up reminder: ${fu.customerName || 'Customer'}`,
        detail: `${fu.reason || 'Scheduled callback'}${fu.scheduledDateIso ? ` · ${fu.scheduledDateIso}${fu.scheduledTime ? ` ${fu.scheduledTime}` : ''}` : ''}${fu.assignedExecutive && fu.assignedExecutive !== 'Unassigned' ? ` · ${fu.assignedExecutive}` : ''}`,
        actionLabel: 'Open Follow-up',
        route: `/followups?open=${encodeURIComponent(fu.followUpId)}`,
        entityId: fu.followUpId,
        followUpId: fu.followUpId,
        leadId: fu.leadId || '',
        phone: maskPhoneForRole(fu.phone || '', role),
        canCallBack: Boolean(fu.phone),
        createdAt: fu.reminderSentAt || fu.reminderTriggerAtIso || fu.updatedAt
      });
    }
    for (const grp of [...transferGroups.values()].slice(0, 8)) {
      const tr = grp.latest;
      const np = normPhone(tr.customerPhone);
      const matchedLead = (tr.leadId && leadById.get(tr.leadId)) || (np ? leadByPhone.get(np) : null);
      if (matchedLead?.leadId) handledCustomerKeys.add(`lead:${matchedLead.leadId}`);
      if (np) handledCustomerKeys.add(`ph:${np}`);
      const isUrgent = ['no_answer', 'failed', 'callback_required'].includes(tr.transferStatus);
      const displayName = tr.customerName || matchedLead?.name || maskPhoneForRole(tr.customerPhone, role) || 'Customer';
      const outcomeNote = tr.transferStatus === 'no_answer'
        ? 'Senior executive did not answer'
        : tr.transferStatus === 'failed'
          ? 'Call transfer did not connect'
          : 'Callback needed with senior executive';
      items.push({
        id: `transfer-grp-${tr.transferId}`,
        audience: 'business',
        category: 'human_transfer',
        actionType: 'transfer_callback',
        severity: isUrgent ? 'urgent' : 'warning',
        title: grp.count > 1
          ? `Callback requested: ${displayName} (${grp.count} requests)`
          : `Callback requested: ${displayName}`,
        detail: `${outcomeNote}${tr.transferTriggerReason ? ` · ${tr.transferTriggerReason}` : ''}`,
        actionLabel: 'View Call',
        route: `/calls/${tr.callId}`,
        entityId: tr.callId || tr.transferId,
        callId: tr.callId || '',
        leadId: matchedLead?.leadId || tr.leadId || '',
        phone: maskPhoneForRole(tr.customerPhone || matchedLead?.phone || '', role),
        canCallBack: Boolean((tr.customerPhone || matchedLead?.phone) && !matchedLead?.doNotCall),
        transferIds: grp.transferIds,
        groupedCount: grp.count,
        createdAt: tr.transferAttemptedAt || tr.createdAt
      });
    }

    // 2. Group repeated unconfirmed site visit requests for the same customer & same slot
    const pendingVisitsRaw = appointments.filter(
      (a) => !['cancelled', 'completed', 'confirmed'].includes(a.status) && !a.siteVisitConfirmed
    );
    const visitGroups = new Map();
    for (const appt of pendingVisitsRaw) {
      const np = normPhone(appt.leadPhone);
      const slot = String(appt.requestedTime || '').trim().toLowerCase();
      const key = `${np || appt.leadId || String(appt.leadName || '').toLowerCase()}::${slot}`;
      const existing = visitGroups.get(key);
      if (!existing) {
        visitGroups.set(key, { latest: appt, appointmentIds: [appt.appointmentId], count: 1 });
      } else {
        existing.appointmentIds.push(appt.appointmentId);
        existing.count += 1;
      }
    }
    for (const grp of [...visitGroups.values()].slice(0, 6)) {
      const appt = grp.latest;
      const np = normPhone(appt.leadPhone);
      const matchedLead = (appt.leadId && leadById.get(appt.leadId)) || (np ? leadByPhone.get(np) : null);
      items.push({
        id: `visit-${appt.appointmentId}`,
        audience: 'business',
        category: 'site_visit',
        actionType: 'confirm_visit',
        severity: 'warning',
        title: grp.count > 1
          ? `Confirm site visit: ${appt.leadName} (${grp.count} entries)`
          : `Confirm site visit: ${appt.leadName}`,
        detail: `${appt.requestedTime || 'Date needs confirmation'}${appt.leadPhone ? ` · ${maskPhoneForRole(appt.leadPhone, role)}` : ''}`,
        actionLabel: 'Review Visit',
        route: '/site-visits',
        entityId: appt.appointmentId,
        appointmentId: appt.appointmentId,
        appointmentIds: grp.appointmentIds,
        leadId: matchedLead?.leadId || appt.leadId || '',
        phone: maskPhoneForRole(appt.leadPhone || matchedLead?.phone || '', role),
        canCallBack: Boolean((appt.leadPhone || matchedLead?.phone) && !matchedLead?.doNotCall),
        groupedCount: grp.count,
        createdAt: appt.createdAt
      });
    }

    // 3. Upcoming confirmed site visits (today or next 7 days)
    const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const upcomingConfirmed = appointments.filter((a) => {
      if (a.status !== 'confirmed' && !a.siteVisitConfirmed) return false;
      if (a.status === 'completed' || a.status === 'cancelled') return false;
      const dateStr = String(a.confirmedDateIso || a.resolvedDateIso || '').slice(0, 10);
      if (!dateStr) return true;
      return dateStr >= todayIst;
    });
    for (const appt of upcomingConfirmed.slice(0, 4)) {
      const np = normPhone(appt.leadPhone);
      const matchedLead = (appt.leadId && leadById.get(appt.leadId)) || (np ? leadByPhone.get(np) : null);
      items.push({
        id: `upcoming-visit-${appt.appointmentId}`,
        audience: 'business',
        category: 'upcoming_visit',
        actionType: 'upcoming_visit',
        severity: 'info',
        title: `Upcoming site visit: ${appt.leadName}`,
        detail: `${appt.confirmedDateIso || appt.resolvedDateIso || appt.requestedTime}${appt.confirmedTimeSlot ? ` · ${appt.confirmedTimeSlot}` : ''}`,
        actionLabel: 'View Visit',
        route: '/site-visits?tab=upcoming',
        entityId: appt.appointmentId,
        appointmentId: appt.appointmentId,
        leadId: matchedLead?.leadId || appt.leadId || '',
        phone: maskPhoneForRole(appt.leadPhone || matchedLead?.phone || '', role),
        canCallBack: Boolean((appt.leadPhone || matchedLead?.phone) && !matchedLead?.doNotCall),
        createdAt: appt.confirmedAt || appt.createdAt
      });
    }

    // 4. Urgent customer follow-ups: HOT leads, NEEDS_HUMAN leads, or overdue/scheduled callbacks
    const urgentLeads = leads.filter((l) => {
      if (l.doNotCall || l.classification === 'DO_NOT_CALL') return false;
      if (l.followUpStatus === 'completed') return false;
      const np = normPhone(l.normalizedPhone || l.phone);
      if (handledCustomerKeys.has(`lead:${l.leadId}`) || (np && handledCustomerKeys.has(`ph:${np}`))) return false;
      const hasScheduledCallback = Boolean(String(l.callbackTime || '').trim());
      return l.classification === 'NEEDS_HUMAN' || (l.classification === 'HOT' && l.followUpStatus === 'pending') || hasScheduledCallback;
    });
    for (const lead of urgentLeads.slice(0, 8)) {
      const isHandoff = lead.classification === 'NEEDS_HUMAN';
      const isHot = lead.classification === 'HOT';
      const overdue = Boolean(lead.callbackTime && /^\d{4}-\d{2}-\d{2}/.test(lead.callbackTime) && lead.callbackTime.slice(0, 10) < todayIst);
      items.push({
        id: `lead-${lead.leadId}`,
        audience: 'business',
        category: isHandoff ? 'human_handoff' : (isHot ? 'hot_lead' : (overdue ? 'overdue_followup' : 'pending_followup')),
        actionType: 'lead_followup',
        severity: (isHandoff || overdue) ? 'urgent' : 'warning',
        title: isHandoff
          ? `Senior advisor requested: ${lead.name}`
          : overdue
            ? `Overdue follow-up: ${lead.name}`
            : isHot
              ? `Hot lead waiting for follow-up: ${lead.name}`
              : `Scheduled callback: ${lead.name}`,
        detail: `${maskPhoneForRole(lead.phone, role) || 'No phone'}${lead.callbackTime ? ` · Callback: ${lead.callbackTime}` : ''} · ${lead.requirementSummary || lead.project || 'Customer inquiry'}`,
        actionLabel: 'View Customer',
        route: `/leads?lead=${encodeURIComponent(lead.leadId)}`,
        entityId: lead.leadId,
        leadId: lead.leadId,
        phone: maskPhoneForRole(lead.phone || '', role),
        canCallBack: Boolean(lead.phone && !lead.doNotCall),
        createdAt: lead.updatedAt || lead.createdAt
      });
    }

    // 5. Recent missed/unanswered incoming customer calls not yet called back (last 14 days)
    const cutoffMs = Date.now() - 14 * 24 * 60 * 60 * 1000;
    const latestCompletedByPhone = new Map();
    for (const c of recentCalls) {
      if (c.status === 'completed') {
        const np = normPhone(c.normalizedPhone || c.userPhoneNumber);
        const ts = new Date(c.startedAt || c.createdAt || 0).getTime();
        if (np && ts > (latestCompletedByPhone.get(np) || 0)) {
          latestCompletedByPhone.set(np, ts);
        }
      }
    }
    const missedGroups = new Map();
    for (const c of recentCalls) {
      if (c.direction !== 'inbound') continue;
      if (!['missed', 'no_answer', 'unanswered', 'failed', 'busy', 'dropped'].includes(String(c.status || '').toLowerCase())) continue;
      const ts = new Date(c.startedAt || c.createdAt || 0).getTime();
      if (ts < cutoffMs) continue;
      const np = normPhone(c.normalizedPhone || c.userPhoneNumber);
      if (!np) continue;
      if ((latestCompletedByPhone.get(np) || 0) > ts) continue; // Already called back and connected
      const existing = missedGroups.get(np);
      if (!existing) {
        missedGroups.set(np, { latest: c, count: 1 });
      } else {
        existing.count += 1;
        if (ts > new Date(existing.latest.startedAt || existing.latest.createdAt || 0).getTime()) {
          existing.latest = c;
        }
      }
    }
    for (const [np, grp] of [...missedGroups.entries()].slice(0, 5)) {
      const c = grp.latest;
      const matchedLead = (c.leadId && leadById.get(c.leadId)) || leadByPhone.get(np);
      const displayName = matchedLead?.name || maskPhoneForRole(c.userPhoneNumber, role) || 'Incoming Caller';
      items.push({
        id: `missed-${c.callId}`,
        audience: 'business',
        category: 'missed_call',
        actionType: 'missed_call',
        severity: 'warning',
        title: grp.count > 1 ? `Missed customer calls: ${displayName} (${grp.count})` : `Missed customer call: ${displayName}`,
        detail: `${maskPhoneForRole(c.userPhoneNumber, role)} · Unanswered incoming call`,
        actionLabel: 'View Call',
        route: `/calls/${c.callId}`,
        entityId: c.callId,
        callId: c.callId,
        leadId: matchedLead?.leadId || c.leadId || '',
        phone: maskPhoneForRole(c.userPhoneNumber || '', role),
        canCallBack: Boolean(c.userPhoneNumber && !matchedLead?.doNotCall),
        groupedCount: grp.count,
        createdAt: c.startedAt || c.createdAt
      });
    }

    for (const call of recentCalls
      .filter((item) => item.direction === 'outbound' && ['failed', 'busy', 'rejected', 'error', 'dropped'].includes(String(item.status || '').toLowerCase()))
      .slice(0, 5)) {
      const matchedLead = (call.leadId && leadById.get(call.leadId)) || leadByPhone.get(normPhone(call.normalizedPhone || call.userPhoneNumber));
      items.push({
        id: `failed-call-${call.callId}`,
        audience: 'business',
        category: 'failed_call',
        actionType: 'failed_call',
        severity: 'warning',
        title: `Outbound call ${String(call.status || 'failed').replaceAll('_', ' ')}`,
        detail: `${matchedLead?.name || 'Customer'} · ${maskPhoneForRole(call.userPhoneNumber || '', role)}${call.errorMessage ? ` · ${call.errorMessage}` : ''}`,
        actionLabel: 'Review Call',
        route: `/calls/${call.callId}`,
        entityId: call.callId,
        callId: call.callId,
        leadId: matchedLead?.leadId || call.leadId || '',
        phone: maskPhoneForRole(call.userPhoneNumber || '', role),
        createdAt: call.endedAt || call.startedAt || call.createdAt
      });
    }

    for (const campaign of (campaigns || [])
      .filter((item) => !item.isSample && ['completed', 'failed'].includes(String(item.status || '').toLowerCase()))
      .slice(0, 5)) {
      items.push({
        id: `campaign-${campaign.campaignId}-${campaign.status}`,
        audience: 'business',
        category: 'campaign_completion',
        actionType: 'campaign_completion',
        severity: campaign.status === 'failed' ? 'warning' : 'info',
        title: campaign.status === 'failed' ? `Campaign failed: ${campaign.name}` : `Campaign completed: ${campaign.name}`,
        detail: `${Number(campaign.stats?.completed || 0)} completed calls · ${Number(campaign.stats?.failed || 0)} failed attempts`,
        actionLabel: 'View Campaign',
        route: `/campaigns?campaign=${encodeURIComponent(campaign.campaignId)}`,
        entityId: campaign.campaignId,
        campaignId: campaign.campaignId,
        createdAt: campaign.updatedAt || campaign.completedAt || campaign.createdAt
      });
    }

    // 6. Technical / Admin-only diagnostics (hidden in Simple Mode by audience: 'admin')
    if (isManager && proposals.length > 0) {
      items.push({
        id: 'proposals-pending',
        audience: 'admin',
        category: 'ai_improvement',
        severity: 'info',
        title: `${proposals.length} AI Script Improvement${proposals.length > 1 ? 's' : ''} awaiting review`,
        detail: 'Review suggested responses from recent conversations before applying.',
        actionLabel: 'Review Suggestions',
        route: '/agents',
        entityId: proposals[0]?.proposalId || '',
        createdAt: proposals[0]?.createdAt || ''
      });
    }

    if (events.length > 0) {
      items.push({
        id: 'events-retry',
        audience: 'admin',
        category: 'automation',
        severity: 'warning',
        title: `${events.length} follow-up sync${events.length > 1 ? 's' : ''} paused or retrying`,
        detail: isAdmin ? 'Open Automations or Integrations to inspect and retry failed webhook syncs.' : 'Your technical admin can retry pending automation syncs.',
        actionLabel: isAdmin ? 'Check Automations' : 'View Details',
        route: isAdmin ? '/automations' : '/settings',
        createdAt: events[0]?.createdAt || ''
      });
    }

    if (db.mode !== 'mongodb' || db.verified === false) {
      items.push({
        id: 'db-local-backup',
        audience: 'admin',
        category: 'storage',
        severity: 'warning',
        title: 'Customer database running on local backup storage',
        detail: isAdmin
          ? [db.summary || db.mongoError || 'MongoDB cloud storage is not currently connected.', db.actionHint, 'Local backup storage is active.'].filter(Boolean).join(' ')
          : 'Cloud database sync is temporarily unavailable. Contact your administrator.',
        actionLabel: isAdmin ? 'View Storage Status' : 'Settings',
        route: isAdmin ? '/integrations' : '/settings',
        createdAt: new Date().toISOString()
      });
    }

    if (!telephony.outboundReady) {
      items.push({
        id: 'telephony-outbound-blocked',
        audience: 'admin',
        category: 'calling',
        severity: 'warning',
        title: isAdmin ? `Outbound calling blocked${telephony.lastErrorCategory ? ` (${telephony.lastErrorCategory.replaceAll('_', ' ')})` : ''}` : 'Outbound calling requires admin review',
        detail: isAdmin ? (telephony.lastError || 'Verify the configured Sarvam calling number and published company script.') : 'Calling is temporarily unavailable for this workspace. Ask your administrator to check workspace calling readiness.',
        actionLabel: isAdmin ? 'Verify Calling' : 'Calling Status',
        route: isAdmin ? '/integrations' : '/outbound',
        createdAt: new Date().toISOString()
      });
    }

    const [announcements, supportTickets, welcome] = await Promise.all([
      store.listPlatformRecords('announcement', { limit: 250 }).catch(() => []),
      isManager ? store.listPlatformRecords('ticket', { companyId: req.companyId, limit: 30 }).catch(() => []) : [],
      store.getPlatformRecord('company_welcome', req.companyId).catch(() => null)
    ]);
    if (welcome?.value?.userId === req.user?.userId && welcome.value.message) items.unshift({
      id: `company-welcome:${req.companyId}`, audience: 'business', category: 'platform', severity: 'info',
      title: 'Workspace welcome', detail: welcome.value.message, createdAt: welcome.value.at, route: '/notices', actionLabel: 'Read welcome'
    });
    const matches = (values, value) => !values?.length || values.includes(value);
    for (const { recordId, revision, value } of announcements) {
      if (value.status !== 'published' || !matches(value.companyIds, req.companyId)
        || !matches(value.roles, req.companyRole) || value.planIds?.length) continue;
      items.push({
        id: `platform-announcement:${recordId}:${revision}`, audience: 'business',
        category: 'platform', severity: value.type === 'maintenance' ? 'warning' : 'info',
        title: value.title, detail: value.message, createdAt: value.publishedAt, route: '/notices', actionLabel: 'Read announcement'
      });
    }
    for (const { recordId, value } of supportTickets) {
      const reply = value.messages?.filter((entry) => entry.type === 'reply').at(-1);
      if (!reply) continue;
      items.push({
        id: `support-reply:${recordId}:${reply.id}`, audience: 'business', category: 'support', severity: 'info',
        title: `Support reply: ${value.subject}`, detail: 'Open the ticket to read the reply.',
        createdAt: reply.at, route: '/support', actionLabel: 'View Tickets'
      });
    }

    const readIds = new Set(req.userRecord?.notificationReadByCompany?.[req.companyId] || []);
    const notifications = items.map((item) => ({ ...item, isRead: readIds.has(item.id) }));
    const businessItems = notifications.filter((i) => i.audience === 'business');

    res.json({
      notifications,
      unreadCount: notifications.filter((item) => !item.isRead).length,
      businessCount: businessItems.length,
      summary: {
        pendingVisits: visitGroups.size,
        upcomingVisits: upcomingConfirmed.length,
        urgentLeads: urgentLeads.length,
        pendingTransfers: transferGroups.size,
        missedCalls: missedGroups.size,
        pendingProposals: isManager ? proposals.length : 0,
        retryPendingEvents: events.length
      }
    });
  });

  router.patch('/notifications/read', auth, validateZod(notificationReadSchema), async (req, res) => {
    if (!req.userRecord) return res.status(409).json({ error: 'Notification read state requires a persisted team account.', code: 'NOTIFICATION_STATE_UNAVAILABLE' });
    const companyId = req.companyId || 'company-m2w';
    const notificationReadByCompany = { ...(req.userRecord.notificationReadByCompany || {}) };
    const ids = new Set(Array.isArray(notificationReadByCompany[companyId]) ? notificationReadByCompany[companyId] : []);
    for (const id of req.validated.ids) {
      if (req.validated.read) ids.add(id); else ids.delete(id);
    }
    notificationReadByCompany[companyId] = [...ids].slice(-500);
    const updated = await store.updateUser(req.userRecord.userId, { notificationReadByCompany });
    req.userRecord = updated || req.userRecord;
    res.json({ ok: true, companyId, ids: req.validated.ids, read: req.validated.read });
  });

  // Settings
  router.get('/settings', auth, async (_req, res) => {
    const settings = await store.getSettings();
    res.json({ settings: maskSettings(settings) });
  });

  router.patch('/settings', auth, workspaceAdminOnly, managerOrAdmin, validateZod(updateSettingsSchema), async (req, res) => {
    if (req.validated.telephonyConfig && req.user?.role !== 'admin') {
      return res.status(403).json({ error: 'Only an administrator can update global provider routing.', code: 'ROLE_FORBIDDEN' });
    }
    const updated = await store.updateSettings(req.validated);
    res.json({ settings: maskSettings(updated) });
  });

  // Telephony
  router.get('/telephony/status', auth, async (_req, res) => {
    const [settings, db, providerConfig] = await Promise.all([
      store.getSettings(),
      store.verifyHealth ? store.verifyHealth() : Promise.resolve(store.getMode()),
      typeof store.resolveProviderConfig === 'function' ? store.resolveProviderConfig(config) : config
    ]);
    const status = applyDatabaseReadiness(getTelephonyStatus(providerConfig, settings), db, providerConfig);
    if (providerConfig.providerAccountMode === 'customer_account') {
      const current = await getCurrentPublishedCompanyScript(store);
      const version = current?.version;
      if (version) {
        status.publishedCompanyScript = {
          appVersion: version.sarvamAppVersion,
          scope: version.lastPublishResult.scope || '',
          name: version.editedConfig?.assistantName || current.agent.assistantName || '',
          voice: version.editedConfig?.voice || '',
          language: version.editedConfig?.primaryLanguage || '',
          ready: Boolean(status.publishedCompanyScript?.ready),
          workspaceVerified: Boolean(status.publishedCompanyScript?.workspaceVerified)
        };
      }
    }
    res.json(status);
  });

  router.patch('/telephony/config', auth, adminOnly, validateZod(updateSettingsSchema), async (req, res) => {
    const updated = await store.updateSettings({ telephonyConfig: req.validated.telephonyConfig || {} });
    const db = store.verifyHealth ? await store.verifyHealth() : store.getMode();
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    res.json(applyDatabaseReadiness(getTelephonyStatus(providerConfig, updated), db, providerConfig));
  });

  router.post('/telephony/test', auth, adminOnly, async (_req, res) => {
    const settings = await store.getSettings();
    const result = await testTelephonyConnection(config, settings, store);
    const db = store.verifyHealth ? await store.verifyHealth() : store.getMode();
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    const status = applyDatabaseReadiness(result.status, db, providerConfig);
    res.status(result.ok && status.telephonyReady ? 200 : 503).json({
      ...result,
      status,
      telephonyReady: status.telephonyReady,
      inboundActive: status.inboundActive,
      outboundReady: status.outboundReady,
      liveCallingReady: status.liveCallingReady
    });
  });

  // Reconcile billing against persisted provider-accepted outbound calls first; if none are newer
  // than the last HTTP 402, move to pending_recheck so the next approved live call confirms credits.
  router.post('/integrations/sarvam-billing/recheck', auth, workspaceAdminOnly, adminOnly, async (req, res) => {
    const nowIso = new Date().toISOString();
    const billingReconciliation = await reconcileSarvamBillingStatusFromCalls({ config, store, nowIso }).catch(() => ({
      changed: false,
      state: 'unknown'
    }));
    if (billingReconciliation.state !== 'available') {
      await store.updateSettings({
        sarvamBillingStatus: {
          state: 'pending_recheck',
          httpStatus: null,
          errorCategory: '',
          checkedAt: nowIso,
          clearedAt: nowIso,
          clearedBy: req.user?.email || req.user?.userId || 'admin',
          source: 'admin_billing_restored_notice',
          lastError: ''
        }
      });
    }
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    const latestSettings = await store.getSettings();
    const db = store.verifyHealth ? await store.verifyHealth() : store.getMode();
    const telephony = applyDatabaseReadiness(getTelephonyStatus(providerConfig, latestSettings), db, providerConfig);
    return res.json({
      ok: true,
      creditState: telephony.creditState,
      creditsAvailable: telephony.creditsAvailable,
      billingReconciliation,
      message: telephony.creditsAvailable
        ? `Cleared stale HTTP 402 using verified outbound call ${billingReconciliation.evidenceCallId || ''} (${billingReconciliation.observedAt || ''}).`
        : 'Billing state moved to pending re-verification. The next live outbound call will confirm credits directly with Sarvam.',
      telephony
    });
  });

  router.post('/integrations/verify-sarvam-voice', auth, workspaceAdminOnly, adminOnly, async (_req, res) => {
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    const verification = await runGranularSarvamVerification({ config: providerConfig, store });
    const latestSettings = await store.getSettings();
    const db = store.verifyHealth ? await store.verifyHealth() : store.getMode();
    const telephony = applyDatabaseReadiness(getTelephonyStatus(providerConfig, latestSettings), db, providerConfig);
    const capabilityMatrix = buildCapabilityMatrix({
      config: providerConfig,
      settings: latestSettings,
      db,
      telephony,
      mcpAuth: verification.mcpAuth
    });
    const statusCode = verification.connected ? 200 : (verification.missing?.length ? 400 : 502);
    return res.status(statusCode).json({
      ...verification,
      telephony,
      capabilityMatrix
    });
  });

  router.get('/integrations/capabilities', auth, adminOnly, async (_req, res) => {
    const [settings, mcpAuth] = await Promise.all([
      store.getSettings(),
      buildPublicSarvamMcpAuthState({ config, store })
    ]);
    const db = store.verifyHealth ? await store.verifyHealth() : store.getMode();
    const providerConfig = typeof store.resolveProviderConfig === 'function'
      ? await store.resolveProviderConfig(config)
      : config;
    const telephony = getTelephonyStatus(providerConfig, settings);
    return res.json({
      ok: true,
      checks: settings?.sarvamVoiceStatus?.checks || null,
      connectionHealth: settings?.sarvamVoiceStatus?.connectionHealth || (telephony.verified ? 'ready_for_calls' : 'unverified'),
      lastSuccessfulVerificationAt: settings?.sarvamVoiceStatus?.lastSuccessfulVerificationAt || telephony.verifiedAt || '',
      capabilities: buildCapabilityMatrix({ config: providerConfig, settings, db, telephony, mcpAuth })
    });
  });

  // Sarvam MCP OAuth 2.1 + PKCE Administrator Connection Routes
  const oauthCallbackLimiter = createOAuthCallbackLimiter();

  router.get('/integrations/sarvam-oauth/status', auth, adminOnly, async (req, res) => {
    const shouldProbe = req.query.probe === '1' || req.query.verify === '1' || req.query.probe === 'true';
    let workspaceVerification = null;

    if (shouldProbe) {
      workspaceVerification = await verifySarvamMcpWorkspaceAndAgent({ config, store });
      const currentSettings = await store.getSettings();
      if (currentSettings?.sarvamMcpAuth?.status === 'connected') {
        if (workspaceVerification.ok) {
          await store.updateSettings({
            sarvamMcpAuth: {
              verifiedWorkspace: workspaceVerification,
              lastVerifiedAt: new Date().toISOString(),
              lastError: ''
            }
          });
        } else if (workspaceVerification.error) {
          await store.updateSettings({
            sarvamMcpAuth: {
              lastError: workspaceVerification.error
            }
          });
        }
      }
    }

    const mcpAuth = await buildPublicSarvamMcpAuthState({ config, store });
    return res.json({
      ok: true,
      connected: Boolean(mcpAuth?.connected),
      status: mcpAuth?.status || 'disconnected',
      expiresAt: mcpAuth?.expiresAt || '',
      mcpAuth,
      workspaceVerification
    });
  });

  router.post('/integrations/sarvam-oauth/start', auth, adminOnly, validateZod(sarvamOAuthStartSchema), async (req, res) => {
    try {
      const originHeader = req.get('origin') || (req.get('host') ? `${req.protocol}://${req.get('host')}` : '');
      const requestHostOrigin = req.get('host') ? `${req.protocol}://${req.get('host')}` : '';
      const redirectOrigin = normalizeSafeOrigin(req.validated.redirectOrigin || originHeader, config);
      const callbackOrigin = !config.isProd && /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(redirectOrigin)
        ? redirectOrigin
        : config.publicWebhookBaseUrl || (config.isProd ? requestHostOrigin : '');
      const result = await startSarvamOAuthFlow({
        config,
        store,
        redirectOrigin,
        callbackOrigin,
        returnPath: req.validated.returnPath || '/agents',
        initiatedBy: req.user?.email || req.user?.name || 'Admin',
        initiatedByUserId: req.user?.userId || ''
      });
      return res.json(result);
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        error: err?.message || 'Unable to start Sarvam OAuth login flow.',
        code: err?.code || 'SARVAM_OAUTH_START_FAILED'
      });
    }
  });

  router.get('/integrations/sarvam-oauth/callback', oauthCallbackLimiter, async (req, res) => {
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const companyId = await sarvamOAuthCallbackCompany(state, { store });
    const complete = () => completeSarvamOAuthCallback({
      config,
      store,
      code: typeof req.query.code === 'string' ? req.query.code : '',
      state,
      error: typeof req.query.error === 'string' ? req.query.error : '',
      errorDescription: typeof req.query.error_description === 'string' ? req.query.error_description : '',
      iss: typeof req.query.iss === 'string' ? req.query.iss : '',
      verifyConnectionFn: async ({ accessToken }) => verifySarvamMcpWorkspaceAndAgent({
        config: store.resolveProviderConfig ? await store.resolveProviderConfig(config) : config,
        store,
        accessToken
      })
    });
    const result = await (companyId && store.runInCompany ? store.runInCompany(companyId, complete) : complete());

    const safeOrigin = normalizeSafeOrigin(result.returnOrigin, config);
    const safePath = result.returnPath === '/integrations' ? '/integrations' : '/agents';
    const targetUrl = new URL(safePath, safeOrigin);
    if (result.ok) {
      targetUrl.searchParams.set('sarvam_oauth', 'connected');
    } else {
      targetUrl.searchParams.set('sarvam_oauth', 'error');
      targetUrl.searchParams.set('reason', result.error || 'Sarvam authorization failed.');
    }
    return res.redirect(302, targetUrl.toString());
  });

  router.post('/integrations/sarvam-oauth/refresh', auth, adminOnly, async (_req, res) => {
    const refreshed = await refreshSarvamMcpAccessToken({ config, store, force: true });
    const mcpAuth = await buildPublicSarvamMcpAuthState({ config, store });
    if (!refreshed.ok) {
      if (refreshed.transient) {
        return res.status(503).json({
          ok: false,
          expired: false,
          transient: true,
          requiresSarvamSso: false,
          error: refreshed.error || 'Temporary error refreshing Sarvam session. Existing credentials were preserved.',
          mcpAuth
        });
      }
      return res.status(401).json({
        ok: false,
        expired: true,
        requiresSarvamSso: true,
        error: refreshed.error || 'Sarvam session expired. Click "Connect Sarvam Account" to sign in again.',
        mcpAuth
      });
    }
    const workspaceVerification = await verifySarvamMcpWorkspaceAndAgent({ config, store }).catch(() => null);
    return res.json({
      ok: true,
      refreshed: true,
      mcpAuth: await buildPublicSarvamMcpAuthState({ config, store }),
      workspaceVerification
    });
  });

  router.post('/integrations/sarvam-oauth/disconnect', auth, adminOnly, async (req, res) => {
    await disconnectSarvamMcpAccount({
      store,
      reason: `Disconnected by ${req.user?.email || req.user?.name || 'Admin'}.`
    });
    const mcpAuth = await buildPublicSarvamMcpAuthState({ config, store });
    return res.json({ ok: true, mcpAuth });
  });

  router.post('/integrations/sarvam-oauth/token', auth, adminOnly, validateZod(sarvamMcpManualTokenSchema), async (req, res) => {
    const accessToken = req.validated.accessToken;
    const verification = await verifySarvamMcpWorkspaceAndAgent({
      config,
      store,
      accessToken
    });
    if (!verification.ok) {
      return res.status(verification.workspaceMismatch ? 409 : 401).json({
        ok: false,
        requiresSarvamSso: Boolean(verification.requiresSarvamSso),
        workspaceMismatch: Boolean(verification.workspaceMismatch),
        error: verification.error || 'Could not verify Bearer token against Sarvam workspace.',
        workspaceVerification: verification
      });
    }

    const nowIso = new Date().toISOString();
    const expiresAt = computeTokenExpiryIso({ access_token: accessToken });
    await store.updateSettings({
      sarvamMcpAuth: {
        status: 'connected',
        authMethod: 'manual_bearer_token',
        mcpUrl: config?.sarvamMcpUrl || DEFAULT_SARVAM_MCP_URL,
        accessToken,
        refreshToken: '',
        tokenType: 'Bearer',
        obtainedAt: nowIso,
        expiresAt,
        lastVerifiedAt: nowIso,
        lastError: '',
        verifiedWorkspace: verification
      }
    });
    await store.logActivity({
      type: 'sarvam_oauth',
      title: 'Verified Sarvam publishing token',
      detail: `Verified workspace token for ${verification.appId || 'AI Voice Agent'} (${req.user?.email || 'Admin'}).`,
      entityId: 'sarvam-mcp-auth'
    });

    const mcpAuth = await buildPublicSarvamMcpAuthState({ config, store });
    return res.json({
      ok: true,
      mcpAuth,
      workspaceVerification: verification
    });
  });

  router.post('/telephony/outbound/eligibility', auth, validateZod(outboundCallSchema), async (req, res) => {
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    const callerPhone = authorizedSarvamPhone(providerConfig);
    const result = await assessOutboundEligibility({
      config: providerConfig, store, input: req.validated, actor: req.user, callerPhone
    });
    res.json(publicOutboundEligibility(result, req.user.role));
  });

  router.post('/telephony/outbound/preferences', auth, managerOrAdmin, validateZod(outboundPreferenceSchema), async (req, res) => {
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    const callerPhone = authorizedSarvamPhone(providerConfig);
    if (!callerPhone) return res.status(503).json({ error: 'Connect Sarvam and verify a calling number before changing outbound preferences.', code: 'TELEPHONY_NOT_CONNECTED' });
    const decision = await changeOutboundPreference({
      config: providerConfig, store, input: req.validated, actor: req.user, callerPhone
    });
    res.status(201).json({ decision });
  });

  // Double-click / retry guard: one outbound dial per destination at a time, and no repeat
  // of the same destination for a few seconds after Sarvam accepted it.
  const dialGuard = new Map();
  const DIAL_REPEAT_WINDOW_MS = 10_000;

  router.post('/telephony/outbound', auth, validateZod(outboundCallSchema), async (req, res) => {
    const guardKey = `${req.user?.userId || ''}|${normalizeOutboundPhone(req.validated.phone) || req.validated.leadId || ''}`;
    const guard = dialGuard.get(guardKey);
    if (guard && (guard.inFlight || Date.now() - guard.at < DIAL_REPEAT_WINDOW_MS)) {
      return res.status(409).json({
        error: 'A call to this number was just requested. Wait for its status before calling again.',
        code: 'CALL_ALREADY_IN_PROGRESS'
      });
    }
    if (!config.isTest && config.nodeEnv !== 'test') {
      const db = store.verifyHealth ? await store.verifyHealth() : store.getMode();
      const databaseReady = Boolean(db?.mode === 'mongodb' && db?.verified !== false && db?.pingOk !== false);
      if (!databaseReady) {
        return res.status(503).json({
          error: 'Live calling is blocked because verified MongoDB storage is unavailable.',
          code: 'DATABASE_UNAVAILABLE',
          telephonyReady: false,
          databaseReady: false
        });
      }
    }
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    const voiceApiKey = providerConfig.samvaadApiKey || providerConfig.sarvamAnalyticsApiKey;
    // Reject cleanly when Sarvam Voice Agents workspace credentials are not even configured
    if (!providerConfig.sarvamOrgId || !providerConfig.sarvamWorkspaceId || !voiceApiKey || !providerConfig.samvaadExpectedDeploymentId
      || (providerConfig.providerAccountMode === 'customer_account' && (!providerConfig.sarvamConnectionId || !providerConfig.sarvamAgentPhoneNumber))) {
      const settings = await store.getSettings();
      const status = getTelephonyStatus(providerConfig, settings);
      return res.status(503).json({
        error: `Sarvam Outbound Calling is Not Ready. Missing: ${status.missingRequirements.join(', ')}.`,
        code: 'TELEPHONY_NOT_CONNECTED',
        telephonyReady: false,
        telephony: status
      });
    }

    dialGuard.set(guardKey, { inFlight: true, at: Date.now() });
    try {
      const result = await initiateSarvamOutboundCall({ config, store, input: req.validated, actor: req.user });
      dialGuard.set(guardKey, { inFlight: false, at: Date.now() });
      return res.status(201).json({
        ...result,
        userPhoneNumber: maskPhoneForRole(result.userPhoneNumber, req.user.role),
        call: { ...result.call, userPhoneNumber: maskPhoneForRole(result.call.userPhoneNumber, req.user.role), normalizedPhone: maskPhoneForRole(result.call.normalizedPhone, req.user.role) }
      });
    } catch (err) {
      const ambiguous = err?.code === 'SARVAM_ACCEPTED_WITHOUT_ATTEMPT_ID'
        || /timeout|timed\s*out|abort|ECONNRESET|ETIMEDOUT|fetch\s+failed/i.test(String(err?.message || ''));
      if (ambiguous) {
        // Keep a repeat guard when provider outcome is ambiguous so users do not accidentally double-dial
        dialGuard.set(guardKey, { inFlight: false, at: Date.now() });
      } else {
        dialGuard.delete(guardKey);
      }
      return res.status(err?.statusCode || 502).json({
        error: err?.message || 'Sarvam Instant Outbound request failed.',
        code: err?.code || 'SARVAM_OUTBOUND_FAILED',
        errorCategory: err?.errorCategory || '',
        httpStatus: err?.httpStatus || null,
        ambiguous,
        telephonyReady: err?.code !== 'TELEPHONY_NOT_CONNECTED'
      });
    }
  });

  async function buildDataSyncHealth({ settings, db, events, calls, leads, customers, summaries, providerConfig = config }) {
    const [resolvedCalls, resolvedLeads, resolvedCustomers, resolvedSummaries] = await Promise.all([
      calls ? Promise.resolve(calls) : store.listCalls(),
      leads ? Promise.resolve(leads) : store.listLeads(),
      customers ? Promise.resolve(customers) : store.listCustomers(),
      summaries ? Promise.resolve(summaries) : store.listCallSummaries()
    ]);

    const realCalls = (resolvedCalls || []).filter((c) => !c.isSample);
    const realLeads = (resolvedLeads || []).filter((l) => !l.isSample);
    const realCustomers = (resolvedCustomers || []).filter((c) => !c.isSample);
    const realSummaries = (resolvedSummaries || []).filter((s) => !s.isSample);

    const latestCall = realCalls[0] || null;
    const latestLead = realLeads[0] || null;
    const allEvents = events || [];
    const pendingEvents = allEvents.filter((e) => e.status === 'retry_pending');
    const failedEvents = allEvents.filter((e) => e.status === 'failed');
    const latestSarvamEvent = allEvents.find((e) => e.source === 'samvaad_webhook' || e.source === 'samvaad_analytics_sync' || e.source === 'sarvam_attempts_sync');
    const latestN8nProcessedEvent = allEvents.find((e) => e.eventType === 'n8n_dispatch' && e.status === 'processed');

    const lastSarvamEventAt =
      settings?.sarvamVoiceStatus?.lastSarvamEventAt ||
      latestSarvamEvent?.createdAt ||
      latestCall?.startedAt ||
      '';
    const lastProviderReconciliationAt =
      settings?.sarvamVoiceStatus?.lastProviderReconciliationAt ||
      settings?.sarvamVoiceStatus?.lastSyncedAt ||
      settings?.sarvamVoiceStatus?.lastAttemptsSyncedAt ||
      '';
    const lastMongoWriteAt =
      db?.lastMongoWriteAt ||
      db?.lastWriteReadAt ||
      latestCall?.createdAt ||
      '';
    const lastLocalBackupWriteAt =
      db?.lastLocalBackupAt ||
      latestCall?.createdAt ||
      '';
    const primaryN8nUrlMatches =
      !settings?.n8nStatus?.workflows?.saveCallDetails?.webhookUrl ||
      String(settings.n8nStatus.workflows.saveCallDetails.webhookUrl).trim() === String(config.n8nWebhookUrl || '').trim();
    const lastN8nWebhookSuccessAt =
      latestN8nProcessedEvent?.processedAt ||
      latestN8nProcessedEvent?.createdAt ||
      (primaryN8nUrlMatches
        ? (settings?.n8nStatus?.workflows?.saveCallDetails?.checkedAt || settings?.n8nStatus?.checkedAt || '')
        : '');

    const analyticsConfigured = Boolean(
      (providerConfig.samvaadApiKey || providerConfig.sarvamAnalyticsApiKey) && providerConfig.sarvamOrgId && providerConfig.sarvamWorkspaceId
    );
    const reconciliationAgeMs = lastProviderReconciliationAt
      ? Math.max(0, Date.now() - new Date(lastProviderReconciliationAt).getTime())
      : Number.POSITIVE_INFINITY;
    const mongoExpectedButOffline = Boolean(config.mongodbUri && (db?.mode !== 'mongodb' || db?.verified === false));
    const syncError = settings?.sarvamVoiceStatus?.lastSyncError || '';

    let status = 'up_to_date';
    let statusLabel = 'Up to Date';
    let statusReason = 'Live CRM records, MongoDB, and local backup are synchronized.';

    if (mongoExpectedButOffline || failedEvents.length > 0 || Boolean(syncError)) {
      status = 'needs_attention';
      statusLabel = 'Needs Attention';
      statusReason = mongoExpectedButOffline
        ? 'MongoDB cloud connection needs attention; running on local backup.'
        : syncError
          ? `Provider sync reported an error: ${syncError}`
          : `${failedEvents.length} background event(s) failed and need review.`;
    } else if (pendingEvents.length > 0) {
      status = 'updating';
      statusLabel = 'Updating';
      statusReason = `${pendingEvents.length} background sync event(s) queued for delivery.`;
    } else if (analyticsConfigured && reconciliationAgeMs > 15 * 60_000) {
      status = 'delayed';
      statusLabel = 'Delayed';
      statusReason = 'Provider reconciliation has not completed within the last 15 minutes.';
    }

    return {
      status,
      statusLabel,
      statusReason,
      lastSarvamEventAt,
      lastProviderReconciliationAt,
      lastMongoWriteAt,
      lastLocalBackupWriteAt,
      lastN8nWebhookSuccessAt,
      latestCrmCallAt: latestCall?.startedAt || latestCall?.createdAt || '',
      latestCrmCallId: latestCall?.callId || '',
      latestCrmInteractionId: latestCall?.interactionId || latestCall?.attemptId || '',
      latestCrmCallDirection: latestCall?.direction || '',
      latestCrmLeadUpdatedAt: latestLead?.updatedAt || latestLead?.createdAt || '',
      totalCallsCount: realCalls.length,
      totalLeadsCount: realLeads.length,
      totalCustomersCount: realCustomers.length,
      totalSummariesCount: realSummaries.length,
      pendingEventsCount: pendingEvents.length,
      failedEventsCount: failedEvents.length,
      storageMode: db?.mode || 'json',
      mongoVerified: Boolean(db?.mode === 'mongodb' && db?.verified !== false),
      localBackupMirrored: Boolean(lastLocalBackupWriteAt),
      lastError: syncError || (mongoExpectedButOffline ? (db?.summary || db?.mongoError || '') : '')
    };
  }

  // Integrations Status & Live Tests
  router.get('/integrations/status', auth, adminOnly, async (_req, res) => {
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    const [settings, events, recordings, mcpAuth, calls, leads, customers, summaries] = await Promise.all([
      store.getSettings(),
      store.listCallEvents(),
      store.listRecordings(),
      buildPublicSarvamMcpAuthState({ config: providerConfig, store }),
      store.listCalls(),
      store.listLeads(),
      store.listCustomers(),
      store.listCallSummaries()
    ]);
    const db = store.verifyHealth ? await store.verifyHealth() : store.getMode();
    const queue = queueManager.getStatus();
    const telephony = applyDatabaseReadiness(getTelephonyStatus(providerConfig, settings), db, providerConfig);
    const dataSyncHealth = await buildDataSyncHealth({
      settings,
      db,
      events,
      calls,
      leads,
      customers,
      summaries,
      providerConfig
    });
    const modelVerified = Boolean(settings.sarvamModelStatus?.verified && providerConfig.sarvamApiKey);
    const wfChecks = settings.n8nStatus?.workflows || {};
    const callEndedAssessment = assessWebhookTarget(config.n8nWebhookUrl, config.isProd, 'N8N_WEBHOOK_URL', wfChecks.saveCallDetails);
    const followupAssessment = assessWebhookTarget(config.n8nFollowupWebhookUrl, config.isProd, 'N8N_FOLLOWUP_WEBHOOK_URL', wfChecks.qualifyInterestedLeads);
    const siteVisitAssessment = assessWebhookTarget(config.n8nSiteVisitWebhookUrl, config.isProd, 'N8N_SITE_VISIT_WEBHOOK_URL', wfChecks.notifyTeamOnSiteVisit);
    const campaignAssessment = assessWebhookTarget(config.n8nCampaignWebhookUrl, config.isProd, 'N8N_CAMPAIGN_WEBHOOK_URL', wfChecks.trackCampaignResults);
    const scheduleFollowupAssessment = assessWebhookTarget(config.n8nFollowupWebhookUrl, config.isProd, 'N8N_FOLLOWUP_WEBHOOK_URL', wfChecks.scheduleCustomerFollowups || wfChecks.qualifyInterestedLeads);
    const n8nConfigured = Boolean(callEndedAssessment.usable || followupAssessment.usable);
    const primaryCheckUrl = String(wfChecks.saveCallDetails?.webhookUrl || '').trim();
    const primaryStatusMatchesEnv = !primaryCheckUrl || primaryCheckUrl === String(config.n8nWebhookUrl || '').trim();
    const n8nVerified = Boolean(
      (callEndedAssessment.verified || (primaryStatusMatchesEnv && settings.n8nStatus?.verified)) &&
      n8nConfigured
    );
    const normalizedApiHost = normalizeN8nApiBaseUrl(config.n8nApiUrl);

    res.json({
      sarvam: {
        configured: Boolean(providerConfig.sarvamApiKey),
        verified: modelVerified,
        verifiedAt: settings.sarvamModelStatus?.checkedAt || '',
        lastError: settings.sarvamModelStatus?.lastError || '',
        chatModel: providerConfig.sarvamChatModel,
        analysisModel: providerConfig.sarvamAnalysisModel,
        sttModel: providerConfig.sarvamSttModel,
        ttsModel: providerConfig.sarvamTtsModel,
        ttsSpeaker: providerConfig.sarvamTtsSpeaker
      },
      samvaad: {
        expectedAppId: providerConfig.samvaadExpectedAppId || '',
        agentName: telephony.agentName,
        expectedDeploymentId: providerConfig.samvaadExpectedDeploymentId || '',
        deploymentName: telephony.deploymentName,
        agentPhoneNumber: telephony.agentPhoneNumber || '',
        orgId: providerConfig.sarvamOrgId || '',
        workspaceId: providerConfig.sarvamWorkspaceId || '',
        samvaadApiKeyVar: telephony.apiKeyVar,
        samvaadApiKeyConfigured: telephony.apiKeyConfigured,
        sarvamVoiceAuth: telephony.sarvamVoiceAuth,
        appVersion: telephony.appVersion,
        connectionId: telephony.connectionId,
        deploymentStatus: telephony.deploymentStatus,
        voiceAgentsVerified: telephony.verified,
        outboundReady: telephony.outboundReady,
        inboundActive: telephony.inboundActive,
        lastHttpStatus: telephony.lastHttpStatus,
        lastError: telephony.lastError,
        webhookSecretConfigured: Boolean(config.samvaadWebhookSecret),
        crmLookupTokenConfigured: Boolean(config.crmLookupToken),
        publicWebhookBaseUrl: config.publicWebhookBaseUrl || '',
        analyticsConfigured: Boolean((providerConfig.samvaadApiKey || providerConfig.sarvamAnalyticsApiKey) && providerConfig.sarvamOrgId && providerConfig.sarvamWorkspaceId),
        orgIdConfigured: Boolean(providerConfig.sarvamOrgId),
        workspaceIdConfigured: Boolean(providerConfig.sarvamWorkspaceId),
        storedRecordingsCount: recordings.filter((r) => r.status === 'stored').length,
        retryPendingEventsCount: events.filter((e) => e.status === 'retry_pending').length
      },
      n8n: {
        productionUrlConfigured: callEndedAssessment.usable,
        rawUrlConfigured: Boolean(config.n8nWebhookUrl),
        testUrlConfigured: Boolean(config.n8nWebhookTestUrl),
        followupWebhookConfigured: followupAssessment.usable,
        siteVisitWebhookConfigured: siteVisitAssessment.usable,
        campaignWebhookConfigured: campaignAssessment.usable,
        webhookSecretConfigured: Boolean(config.n8nWebhookSecret),
        apiHostUrl: normalizedApiHost,
        apiUrlConfigured: Boolean(normalizedApiHost),
        apiKeyConfigured: Boolean(config.n8nApiKey),
        apiConfigured: Boolean(normalizedApiHost && config.n8nApiKey),
        endpointType: classifyWebhookEndpoint(config.n8nWebhookUrl || config.n8nFollowupWebhookUrl),
        setupRequired: !callEndedAssessment.usable || !followupAssessment.usable || !siteVisitAssessment.usable || !campaignAssessment.usable,
        workflows: {
          saveCallDetails: callEndedAssessment,
          qualifyInterestedLeads: followupAssessment,
          notifyTeamOnSiteVisit: siteVisitAssessment,
          scheduleCustomerFollowups: scheduleFollowupAssessment,
          trackCampaignResults: campaignAssessment
        },
        callEndedWebhook: callEndedAssessment,
        verified: n8nVerified,
        verifiedAt: callEndedAssessment.lastTestedAt || (primaryStatusMatchesEnv ? (settings.n8nStatus?.checkedAt || '') : ''),
        lastError: callEndedAssessment.lastError || callEndedAssessment.reason || (primaryStatusMatchesEnv ? (settings.n8nStatus?.lastError || '') : '')
      },
      database: db,
      queue,
      telephony,
      mcpAuth,
      dataSyncHealth,
      sarvamChecks: settings?.sarvamVoiceStatus?.checks || null,
      connectionHealth: settings?.sarvamVoiceStatus?.connectionHealth || (telephony.verified ? 'ready_for_calls' : 'unverified'),
      lastSuccessfulVerificationAt: settings?.sarvamVoiceStatus?.lastSuccessfulVerificationAt || telephony.verifiedAt || '',
      capabilities: buildCapabilityMatrix({ config, settings, db, telephony, mcpAuth }),
      statusSummary: {
        sarvamModelApi: modelVerified ? 'Connected' : 'Not Connected',
        sarvamVoiceAgentsApi: telephony.verified ? 'Connected' : 'Not Connected',
        sarvamPublishing: mcpAuth.connected ? 'Connected' : (mcpAuth.expired ? 'Session Expired' : 'Not Connected'),
        sarvamNumber: telephony.agentPhoneNumber || '',
        inboundDeployment: telephony.verified && telephony.deploymentStatus === 'active' && telephony.isPhoneMatched ? 'Active' : 'Inactive',
        outboundCalling: telephony.outboundReady ? 'Ready' : 'Not Ready',
        mongodb: db.mode === 'mongodb' ? 'Connected' : 'Not Connected',
        n8n: n8nVerified ? 'Connected' : 'Not Connected',
        dataSync: dataSyncHealth.statusLabel
      }
    });
  });

  router.post('/integrations/sync-missing-records', auth, adminOnly, async (req, res) => {
    try {
      const providerReconciliation = await reconcileSarvamProviderData({
        config,
        store,
        includeRecordings: Boolean(req.body?.include_recordings),
        includeDebug: Boolean(req.body?.include_debug),
        triggerN8n: Boolean(req.body?.trigger_n8n)
      });
      const finalStoreSync = store.reconcileAndSyncStores
        ? await store.reconcileAndSyncStores()
        : null;

      const [settings, events, calls, leads, customers, summaries] = await Promise.all([
        store.getSettings(),
        store.listCallEvents(),
        store.listCalls(),
        store.listLeads(),
        store.listCustomers(),
        store.listCallSummaries()
      ]);
      const db = store.verifyHealth ? await store.verifyHealth() : store.getMode();
      const dataSyncHealth = await buildDataSyncHealth({
        settings,
        db,
        events,
        calls,
        leads,
        customers,
        summaries
      });

      const totalUpdated =
        (providerReconciliation.importedInteractions || 0) +
        (providerReconciliation.updatedAttempts || 0) +
        (providerReconciliation.backfilledSummaries || 0);
      const summaryDetail = `Scanned ${providerReconciliation.providerInteractionsScanned || 0} interactions & ${providerReconciliation.providerAttemptsScanned || 0} attempts (${providerReconciliation.importedInteractions || 0} interactions synced, ${providerReconciliation.updatedAttempts || 0} attempts reconciled, ${providerReconciliation.backfilledSummaries || 0} summaries backfilled). Total CRM calls: ${dataSyncHealth.totalCallsCount}.`;

      await store.logActivity({
        type: 'provider_reconciliation',
        title: 'Synchronized Sarvam provider calls & CRM database',
        detail: summaryDetail,
        entityId: dataSyncHealth.latestCrmCallId || 'crm-sync'
      });

      return res.json({
        ok: true,
        message: totalUpdated > 0
          ? `Synchronized ${totalUpdated} missing/updated record(s). ${summaryDetail}`
          : `All ${dataSyncHealth.totalCallsCount} CRM calls and ${dataSyncHealth.totalLeadsCount} leads are up to date with Sarvam and MongoDB.`,
        reconciliation: providerReconciliation,
        storeReconciliation: finalStoreSync,
        dataSyncHealth
      });
    } catch (err) {
      return res.status(err?.statusCode || 502).json({
        ok: false,
        error: err?.message || 'Unable to synchronize missing records from Sarvam and database stores.'
      });
    }
  });

  router.post('/integrations/test-sarvam', auth, adminOnly, async (_req, res) => {
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    const result = await testSarvamConnectivity(providerConfig);
    await store.updateSettings({
      sarvamModelStatus: {
        verified: Boolean(result.ok),
        checkedAt: new Date().toISOString(),
        lastError: result.ok ? '' : (result.error || 'Sarvam Model API connectivity failed.')
      }
    });
    res.status(result.ok ? 200 : result.configured ? 502 : 503).json(result);
  });

  router.post('/integrations/test-n8n', auth, adminOnly, async (req, res) => {
    const requestedKey = String(req.body?.workflowKey || 'saveCallDetails').trim();
    const key = WORKFLOW_CATALOG[requestedKey] ? requestedKey : 'saveCallDetails';
    const target = req.body?.target === 'test' ? 'test' : 'production';
    const result = await verifySingleN8nWorkflow({ key, config, store, target });
    if (!result.dispatched) {
      return res.status(503).json(result);
    }
    return res.status(result.ok ? 200 : 502).json({
      ...result,
      message: result.ok
        ? (result.responseSummary || 'n8n workflow verified with synthetic payload.')
        : result.error
    });
  });

  router.post('/n8n/verify-all', auth, adminOnly, async (_req, res) => {
    const summary = await verifyAllN8nWorkflows({ config, store });
    return res.json(summary);
  });

  router.get('/n8n/workflows', auth, adminOnly, async (_req, res) => {
    const [wfRes, execRes, settings] = await Promise.all([
      listN8nWorkflows({ config }),
      listN8nExecutions({ config, limit: 15 }),
      store.getSettings()
    ]);
    const hostBase = normalizeN8nApiBaseUrl(config.n8nApiUrl);
    const localTemplates = loadLocalWorkflowTemplates(hostBase).map((t) => ({
      file: t.file,
      name: t.name,
      nodeCount: t.nodeCount,
      webhookPath: t.webhookPath,
      productionUrl: t.productionUrl,
      testUrl: t.testUrl,
      matchedCrmKeys: t.matchedCrmKeys
    }));
    const wfChecks = settings.n8nStatus?.workflows || {};
    return res.json({
      ok: Boolean(wfRes.ok),
      apiConfigured: Boolean(wfRes.apiConfigured),
      apiHostUrl: hostBase,
      apiUrlConfigured: Boolean(hostBase),
      apiKeyConfigured: Boolean(config.n8nApiKey),
      code: wfRes.code || '',
      error: wfRes.error || '',
      workflows: wfRes.workflows || [],
      executions: execRes.executions || [],
      localTemplates,
      configuredWebhooks: {
        saveCallDetails: assessWebhookTarget(config.n8nWebhookUrl, config.isProd, 'N8N_WEBHOOK_URL', wfChecks.saveCallDetails),
        qualifyInterestedLeads: assessWebhookTarget(config.n8nFollowupWebhookUrl, config.isProd, 'N8N_FOLLOWUP_WEBHOOK_URL', wfChecks.qualifyInterestedLeads),
        notifyTeamOnSiteVisit: assessWebhookTarget(config.n8nSiteVisitWebhookUrl, config.isProd, 'N8N_SITE_VISIT_WEBHOOK_URL', wfChecks.notifyTeamOnSiteVisit),
        scheduleCustomerFollowups: assessWebhookTarget(config.n8nFollowupWebhookUrl, config.isProd, 'N8N_FOLLOWUP_WEBHOOK_URL', wfChecks.scheduleCustomerFollowups || wfChecks.qualifyInterestedLeads),
        trackCampaignResults: assessWebhookTarget(config.n8nCampaignWebhookUrl, config.isProd, 'N8N_CAMPAIGN_WEBHOOK_URL', wfChecks.trackCampaignResults)
      }
    });
  });

  router.get('/n8n/workflow-templates/:key', auth, adminOnly, async (req, res) => {
    const spec = WORKFLOW_CATALOG[req.params.key];
    if (!spec) {
      return res.status(404).json({ error: 'Unknown workflow template key.' });
    }
    const templates = loadLocalWorkflowTemplates(config.n8nApiUrl);
    const matched = templates.find((t) => t.file === spec.templateFile);
    if (!matched) {
      return res.status(404).json({ error: 'Workflow template file not found.' });
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${matched.file}"`);
    return res.send(JSON.stringify(matched.definition, null, 2));
  });

  router.post('/n8n/config', auth, adminOnly, validateZod(n8nServerConfigSchema), async (req, res) => {
    const body = req.validated;
    const envUpdates = {};

    if (body.n8nApiUrl !== undefined) {
      const normalized = normalizeN8nApiBaseUrl(body.n8nApiUrl);
      config.n8nApiUrl = normalized;
      envUpdates.N8N_API_URL = normalized;
    }
    if (body.n8nApiKey !== undefined && String(body.n8nApiKey).trim()) {
      config.n8nApiKey = String(body.n8nApiKey).trim();
      envUpdates.N8N_API_KEY = config.n8nApiKey;
    }
    if (body.n8nWebhookUrl !== undefined) {
      config.n8nWebhookUrl = String(body.n8nWebhookUrl).trim();
      envUpdates.N8N_WEBHOOK_URL = config.n8nWebhookUrl;
    }
    if (body.n8nWebhookTestUrl !== undefined) {
      config.n8nWebhookTestUrl = String(body.n8nWebhookTestUrl).trim();
      envUpdates.N8N_WEBHOOK_TEST_URL = config.n8nWebhookTestUrl;
    }
    if (body.n8nFollowupWebhookUrl !== undefined) {
      config.n8nFollowupWebhookUrl = String(body.n8nFollowupWebhookUrl).trim();
      envUpdates.N8N_FOLLOWUP_WEBHOOK_URL = config.n8nFollowupWebhookUrl;
    }
    if (body.n8nSiteVisitWebhookUrl !== undefined) {
      config.n8nSiteVisitWebhookUrl = String(body.n8nSiteVisitWebhookUrl).trim();
      envUpdates.N8N_SITE_VISIT_WEBHOOK_URL = config.n8nSiteVisitWebhookUrl;
    }
    if (body.n8nCampaignWebhookUrl !== undefined) {
      config.n8nCampaignWebhookUrl = String(body.n8nCampaignWebhookUrl).trim();
      envUpdates.N8N_CAMPAIGN_WEBHOOK_URL = config.n8nCampaignWebhookUrl;
    }

    if (Object.keys(envUpdates).length > 0 && !config.isTest) {
      persistEnvUpdatesToServerEnv(envUpdates);
    }

    const wfRes = await listN8nWorkflows({ config });
    return res.json({
      ok: true,
      apiHostUrl: normalizeN8nApiBaseUrl(config.n8nApiUrl),
      apiUrlConfigured: Boolean(normalizeN8nApiBaseUrl(config.n8nApiUrl)),
      apiKeyConfigured: Boolean(config.n8nApiKey),
      apiConnected: Boolean(wfRes.ok),
      apiError: wfRes.ok ? '' : (wfRes.error || ''),
      workflows: wfRes.workflows || [],
      message: wfRes.ok
        ? `Connected to n8n REST API (${wfRes.workflows.length} workflow(s) discovered).`
        : 'Saved n8n configuration on server.'
    });
  });

  router.post('/n8n/sync-workflows', auth, adminOnly, async (req, res) => {
    const activate = req.body?.activate !== false;
    const syncRes = await provisionMissingN8nWorkflows({ config, activate });
    if (!syncRes.ok && !syncRes.apiConfigured) {
      return res.status(400).json(syncRes);
    }
    const verifyRes = await verifyAllN8nWorkflows({ config, store });
    return res.status(syncRes.ok ? 200 : 502).json({
      ...syncRes,
      verification: verifyRes
    });
  });

  router.post('/n8n/workflows/:workflowId/toggle', auth, adminOnly, async (req, res) => {
    const active = Boolean(req.body?.active);
    const result = await toggleN8nWorkflowState({
      config,
      workflowId: req.params.workflowId,
      active
    });
    if (!result.ok) {
      return res.status(result.apiConfigured ? 502 : 400).json(result);
    }
    return res.json(result);
  });

  router.post('/integrations/check-mongodb', auth, adminOnly, async (_req, res) => {
    const current = store.getMode();
    if (!config.mongodbUri) {
      return res.status(400).json({
        ok: false,
        mode: current.mode,
        verified: false,
        pingOk: false,
        errorCategory: 'missing_uri',
        error: 'MONGODB_URI is not configured in server/.env.',
        actionHint: 'Add a valid MONGODB_URI in server/.env to enable MongoDB cloud storage.'
      });
    }

    const buildMongoUnreachablePayload = async (state, fallbackMessage) => {
      const networkDiag = await diagnoseMongoConnectivity({
        uri: config.mongodbUri,
        checkPublicIp: !config.isProd
      }).catch(() => null);
      const baseHint = state.actionHint || '';
      const enrichedHint =
        networkDiag?.outboundIpv4 && state.networkOrWhitelistLikely && !baseHint.includes(networkDiag.outboundIpv4)
          ? `${baseHint}${baseHint ? ' ' : ''}Current backend outbound IPv4: ${networkDiag.outboundIpv4}.`
          : baseHint;
      return {
        ok: false,
        mode: state.mode,
        verified: false,
        pingOk: false,
        writeReadVerified: false,
        errorCategory: state.errorCategory,
        error: state.summary || state.mongoError || fallbackMessage,
        actionHint: enrichedHint,
        networkOrWhitelistLikely: Boolean(state.networkOrWhitelistLikely),
        detail: state.detail || '',
        targetHost: state.targetHost || '',
        databaseName: state.databaseName || '',
        diagnostics: networkDiag,
        code: 'MONGODB_UNREACHABLE'
      };
    };

    if (current.mode === 'mongodb' && store.verifyHealth) {
      const checked = await store.verifyHealth({ forcePing: true });
      if (checked.mode === 'mongodb' && checked.verified) {
        return res.json({
          ok: true,
          mode: 'mongodb',
          verified: true,
          pingOk: true,
          writeReadVerified: Boolean(checked.writeReadVerified),
          pingLatencyMs: checked.lastPingLatencyMs,
          databaseName: checked.databaseName,
          targetHost: checked.targetHost,
          migration: checked.migration,
          message: 'Database: MongoDB Connected (verified via live ping and read/write probe).'
        });
      }
      return res.status(503).json(await buildMongoUnreachablePayload(checked, 'MongoDB ping failed.'));
    }

    if (store.reconnectMongo) {
      const result = await store.reconnectMongo({ force: true });
      if (result.ok && result.mode === 'mongodb') {
        return res.json({
          ok: true,
          mode: 'mongodb',
          verified: true,
          pingOk: true,
          writeReadVerified: Boolean(result.writeReadVerified),
          pingLatencyMs: result.lastPingLatencyMs,
          databaseName: result.databaseName,
          targetHost: result.targetHost,
          migrated: false,
          migrationReviewRequired: Boolean(result.migration?.migrationNeeded),
          migration: result.migration,
          switchedLiveStore: true,
          message: result.migration?.migrationNeeded
            ? 'Database: MongoDB Connected. Local and cloud data differences need review; no local records were migrated.'
            : 'Database: MongoDB Connected and verified via live ping and read/write probe.'
        });
      }
      return res.status(503).json(await buildMongoUnreachablePayload(result, 'Unable to connect to MongoDB.'));
    }

    try {
      const migrated = await migrateLocalJsonToMongo({
        mongodbUri: config.mongodbUri,
        includeSample: false,
        dryRun: true
      });
      return res.json({
        ok: true,
        mode: current.mode,
        migrated: false,
        migrationReviewRequired: Boolean(migrated.migrationNeeded),
        report: migrated.report,
        migration: migrated,
        message: migrated.migrationNeeded
          ? 'MongoDB Atlas is reachable. Local and cloud data differences need review; no records were migrated.'
          : 'MongoDB Atlas is reachable and no local migration changes were detected.'
      });
    } catch (err) {
      return res.status(503).json({
        ok: false,
        mode: current.mode,
        error: err?.message || 'Unable to connect to MongoDB.',
        code: 'MONGODB_UNREACHABLE'
      });
    }
  });

  async function recordWorkflowDispatchState(keys, url, result, summaryFallback = '') {
    const settings = await store.getSettings();
    const prevWorkflows = { ...(settings.n8nStatus?.workflows || {}) };
    const checkedAt = new Date().toISOString();
    for (const k of keys) {
      prevWorkflows[k] = {
        verified: Boolean(result.ok),
        executionState: result.executionState || (result.ok ? 'workflow_completed' : 'failed'),
        httpStatus: result.httpStatus ?? null,
        checkedAt,
        webhookUrl: url || '',
        lastError: result.ok ? '' : (result.error || 'n8n workflow dispatch failed.'),
        responseSummary: result.ok ? summaryFallback : ''
      };
    }
    await store.updateSettings({
      n8nStatus: {
        ...(settings.n8nStatus || {}),
        workflows: prevWorkflows
      }
    });
  }

  // Trigger Workflows B, C, D (gated by persisted Automation Preferences)
  router.post('/n8n/events/followup', auth, validateZod(n8nEventTriggerSchema), async (req, res) => {
    const settings = await store.getSettings();
    if (settings.automationPreferences?.qualifyInterestedLeads === false && !req.validated.test_mode) {
      return res.json({ ok: false, skipped: true, status: 'paused', error: 'Lead follow-up automation is currently paused in Settings.' });
    }
    const result = await dispatchN8nWebhook({
      config,
      url: config.n8nFollowupWebhookUrl,
      eventType: 'lead.followup',
      payload: req.validated || {}
    });
    await recordWorkflowDispatchState(
      ['qualifyInterestedLeads', 'scheduleCustomerFollowups'],
      config.n8nFollowupWebhookUrl,
      result,
      `Lead qualification & follow-up verified (${result.data?.classification || 'WARM'} -> ${result.data?.queueAction || 'queued'})`
    );
    res.status(result.ok ? 200 : result.dispatched ? 502 : 503).json(result);
  });

  router.post('/n8n/events/site-visit', auth, validateZod(n8nEventTriggerSchema), async (req, res) => {
    const settings = await store.getSettings();
    if (settings.automationPreferences?.notifyTeamOnSiteVisit === false && !req.validated.test_mode) {
      return res.json({ ok: false, skipped: true, status: 'paused', error: 'Site visit team notification automation is currently paused in Settings.' });
    }
    const result = await dispatchN8nWebhook({
      config,
      url: config.n8nSiteVisitWebhookUrl,
      eventType: 'appointment.site_visit_requested',
      payload: { ...(req.validated || {}), site_visit_confirmed: false }
    });
    await recordWorkflowDispatchState(
      ['notifyTeamOnSiteVisit'],
      config.n8nSiteVisitWebhookUrl,
      result,
      `Site visit coordinator alert verified (site_visit_confirmed: false)`
    );
    res.status(result.ok ? 200 : result.dispatched ? 502 : 503).json(result);
  });

  router.post('/n8n/events/campaign', auth, validateZod(n8nEventTriggerSchema), async (req, res) => {
    const settings = await store.getSettings();
    if (settings.automationPreferences?.trackCampaignResults === false && !req.validated.test_mode) {
      return res.json({ ok: false, skipped: true, status: 'paused', error: 'Campaign result tracking automation is currently paused in Settings.' });
    }
    const result = await dispatchN8nWebhook({
      config,
      url: config.n8nCampaignWebhookUrl,
      eventType: 'campaign.outcome',
      payload: req.validated || {}
    });
    await recordWorkflowDispatchState(
      ['trackCampaignResults'],
      config.n8nCampaignWebhookUrl,
      result,
      `Campaign outcome telemetry verified (${result.data?.outcome || 'logged'})`
    );
    res.status(result.ok ? 200 : result.dispatched ? 502 : 503).json(result);
  });

  const n8nCallbackLimiter = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: 'draft-8',
    legacyHeaders: false
  });
  const N8N_CALLBACK_MAX_BYTES = 256 * 1024;
  const N8N_REPLAY_RECORD_KIND = 'webhook_replay_guard';
  const N8N_REPLAY_TTL_MS = 24 * 60 * 60 * 1000;
  const inFlightReplayKeys = new Map();

  const sha256Hex = (value) => createHash('sha256').update(String(value || ''), 'utf8').digest('hex');

  async function claimWebhookReplayKey(key, metadata = {}) {
    const now = Date.now();
    const recordId = `n8n:${sha256Hex(key)}`;
    if (typeof store.getPlatformRecord === 'function' && typeof store.savePlatformRecord === 'function') {
      const existing = await store.getPlatformRecord(N8N_REPLAY_RECORD_KIND, recordId).catch(() => null);
      if (existing) {
        const exp = Date.parse(existing.value?.expiresAt || '');
        if (!Number.isFinite(exp) || exp > now) {
          return { accepted: false };
        }
        try {
          await store.savePlatformRecord(N8N_REPLAY_RECORD_KIND, recordId, metadata.companyId || '', {
            scope: 'n8n_callback',
            callId: metadata.callId || '',
            receivedAt: new Date(now).toISOString(),
            expiresAt: new Date(now + N8N_REPLAY_TTL_MS).toISOString()
          }, existing.revision);
          return { accepted: true };
        } catch (err) {
          if (err?.code === 'PLATFORM_RECORD_CONFLICT') return { accepted: false };
          throw err;
        }
      }
      try {
        await store.savePlatformRecord(N8N_REPLAY_RECORD_KIND, recordId, metadata.companyId || '', {
          scope: 'n8n_callback',
          callId: metadata.callId || '',
          receivedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + N8N_REPLAY_TTL_MS).toISOString()
        }, 0);
        return { accepted: true };
      } catch (err) {
        if (err?.code === 'PLATFORM_RECORD_CONFLICT') return { accepted: false };
        throw err;
      }
    }
    for (const [k, exp] of inFlightReplayKeys.entries()) {
      if (exp <= now) inFlightReplayKeys.delete(k);
    }
    if (inFlightReplayKeys.has(recordId)) return { accepted: false };
    inFlightReplayKeys.set(recordId, now + N8N_REPLAY_TTL_MS);
    return { accepted: true };
  }

  // Authenticated inbound callback from n8n workflows (fail-closed)
  router.post('/webhooks/n8n/callback', n8nCallbackLimiter, async (req, res) => {
    if (config.n8nEnabled === false) {
      return res.status(503).json({
        error: 'n8n callbacks are disabled while native backend workflows are active.',
        code: 'N8N_DISABLED'
      });
    }
    if (!config.n8nWebhookSecret || !String(config.n8nWebhookSecret).trim()) {
      return res.status(503).json({
        error: 'N8N_WEBHOOK_SECRET is not configured on the server.',
        code: 'N8N_WEBHOOK_SECRET_MISSING'
      });
    }
    const rawBody = req.rawBody ?? JSON.stringify(req.body || {});
    if (Buffer.byteLength(rawBody, 'utf8') > N8N_CALLBACK_MAX_BYTES) {
      return res.status(413).json({
        error: 'Webhook callback payload exceeds maximum allowed size (256 KB).',
        code: 'PAYLOAD_TOO_LARGE'
      });
    }

    const sig = String(req.headers['x-m2w-signature'] || '').trim();
    const ts = String(req.headers['x-m2w-timestamp'] || '').trim();
    if (!verifyWebhookTimestamp(ts)) {
      return res.status(401).json({
        error: 'Missing, expired, or invalid n8n webhook timestamp.',
        code: 'INVALID_WEBHOOK_TIMESTAMP'
      });
    }
    if (!verifyWebhookSignature(rawBody, sig, config.n8nWebhookSecret, { timestamp: ts })) {
      return res.status(401).json({
        error: 'Invalid or missing n8n webhook signature.',
        code: 'INVALID_WEBHOOK_SIGNATURE'
      });
    }

    const parsed = n8nCallbackPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'call_id is required in n8n callback payload.', issues: parsed.error.issues });
    }
    const payload = parsed.data;

    // Prevent unauthorized cross-company writes via spoofed X-Company-Id header
    const explicitHeaderCompany = String(req.headers['x-company-id'] || '').trim();
    const signedCompanyId = String(payload.company_id || '').trim();
    if ((explicitHeaderCompany && !signedCompanyId) || (signedCompanyId && signedCompanyId !== req.companyId)) {
      return res.status(403).json({
        error: 'Webhook company scope does not match the signed payload.',
        code: 'COMPANY_SCOPE_MISMATCH'
      });
    }

    // Persistent replay protection (blocks exact signature reuse even if timestamp header is swapped)
    const sigClaim = await claimWebhookReplayKey(`sig:${sig}`, { companyId: req.companyId, callId: payload.call_id });
    if (!sigClaim.accepted) {
      return res.status(409).json({
        error: 'Duplicate replayed webhook callback rejected.',
        code: 'REPLAY_DETECTED'
      });
    }
    const eventId = String(req.headers['x-m2w-event-id'] || payload.event_id || '').trim();
    if (eventId) {
      const evtClaim = await claimWebhookReplayKey(`evt:${eventId}`, { companyId: req.companyId, callId: payload.call_id });
      if (!evtClaim.accepted) {
        return res.status(409).json({
          error: 'Duplicate replayed webhook event ID rejected.',
          code: 'REPLAY_DETECTED'
        });
      }
    }

    const result = await applyCallAnalysisToCrm({
      store,
      analysis: {
        ...payload,
        site_visit_confirmed: false,
        whatsapp_consent: payload.interest_level === 'DO_NOT_CALL' ? false : Boolean(payload.whatsapp_consent)
      },
      callMeta: {
        callId: String(payload.call_id),
        transcript: typeof payload.transcript === 'string' ? payload.transcript : '',
        n8nDispatched: true,
        n8nExecutionStatus: 'callback_verified',
        analysisSource: 'n8n_sarvam',
        allowPrecomputedWithoutTranscript: true,
        isSample: false
      }
    });
    return res.json({
      ok: true,
      duplicate: result.duplicate,
      callId: result.call.callId,
      leadId: result.leadId || null,
      callSummaryId: result.callSummary?.summaryId || null
    });
  });

  return router;
}

