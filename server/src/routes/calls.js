import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import { requireAuth, requireRole, validateZod } from '../middleware/auth.js';
import {
  analyzeCallSchema,
  endBrowserCallSchema,
  regenerateCallSummarySchema,
  summaryCorrectionSchema,
  ttsRequestSchema
} from '../validation/schemas.js';
import { analyzeTranscriptWithSarvam, synthesizeSpeechRest } from '../services/sarvam.js';
import { getCompanyQualification } from '../services/qualification.js';
import { applyCallAnalysisToCrm, dispatchN8nWebhook } from '../services/n8n.js';
import {
  applySafeFollowupAutomation,
  buildStructuredLeadData,
  deriveCallOutcomeLabel,
  derivePendingTeamActions,
  generateAndPersistCallSummary,
  maskCallSummaryForRole,
  parseIndianBudgetRange
} from '../services/callSummary.js';
import { fetchSamvaadTranscript, normalizeSamvaadTranscript, reconcileSingleCallAttempt, syncActiveCallsStatus } from '../services/samvaad.js';
import { maskTransferRecordForRole } from '../services/callTransfer.js';
import {
  resolveCallDeliveryStatus,
  resolveCallIndividualInterest,
  resolveHumanTransferStatus
} from '../services/callClassification.js';
import {
  SARVAM_LIFECYCLE_CAPABILITIES,
  SARVAM_TERMINATION_CAPABILITY,
  isActiveCallStatus
} from '../services/callLifecycle.js';
import { companyRoleForUser, resolvePlatformRole } from '../middleware/auth.js';
import { runInCompany } from '../db/companies.js';
import { buildCallsCsv, buildCallsXlsxBuffer } from '../services/callExport.js';
import { maskPhoneForRole, normalizePhoneNumber } from '../utils/phone.js';
import { normalizePronunciationsMap, resolveAgentPronunciations } from '../utils/pronunciations.js';

function maskCallPhonesForRole(call, role) {
  if (!call) return call;
  return {
    ...call,
    userPhoneNumber: maskPhoneForRole(call.userPhoneNumber, role),
    agentPhoneNumber: maskPhoneForRole(call.agentPhoneNumber, role),
    normalizedPhone: maskPhoneForRole(call.normalizedPhone, role),
    callerNumber: maskPhoneForRole(call.callerNumber, role),
    calleeNumber: maskPhoneForRole(call.calleeNumber, role),
    transferDestination: call.transferDestination ? maskPhoneForRole(call.transferDestination, role) : ''
  };
}

export function createCallsRouter({ config, store }) {
  const router = Router();
  const auth = requireAuth(config, store);
  const scopedProviderConfig = () => (typeof store.resolveProviderConfig === 'function' ? store.resolveProviderConfig(config) : Promise.resolve(config));

  async function queryEnrichedCalls(req, { ignoreTabFilters = false } = {}) {
    const role = req.user?.role || 'agent';
    const rawStatus = req.query.status ? String(req.query.status).toLowerCase() : '';
    const rawInterest = req.query.interest ? String(req.query.interest).toLowerCase() : '';
    const rawCallInterest = req.query.callInterest ? String(req.query.callInterest).toUpperCase() : '';
    const rawRecordingFilter = req.query.recording ? String(req.query.recording).toLowerCase() : '';
    const rawTransferFilter = req.query.transferStatus ? String(req.query.transferStatus).toLowerCase() : '';
    const rawSearch = req.query.q ? String(req.query.q).trim() : '';
    const rawChannel = req.query.channel ? String(req.query.channel) : undefined;
    const rawDirection = req.query.direction ? String(req.query.direction) : undefined;
    const includeFull = req.query.includeFull === 'true';

    // Load date-scoped + channel-scoped calls first so summary cards & tab counts are 100% consistent
    const [scopedCalls, allSummaries, allLeads, allCustomers, allRecordings, allAppointments, allTransfers, settings, companyCtx] = await Promise.all([
      store.listCalls({
        channel: rawChannel,
        preset: req.query.preset ? String(req.query.preset) : undefined,
        dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
        dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined
      }),
      store.listCallSummaries(),
      store.listLeads({ includeArchived: true }),
      store.listCustomers(),
      store.listRecordings(),
      store.listAppointments ? store.listAppointments() : Promise.resolve([]),
      store.listTransfers ? store.listTransfers() : Promise.resolve([]),
      store.getSettings ? store.getSettings().catch(() => null) : Promise.resolve(null),
      typeof store.companyContext === 'function' ? store.companyContext().catch(() => null) : Promise.resolve(null)
    ]);
    const recordingsDir = path.resolve(config.recordingsDir || '');
    const recordingFileExists = (rec) => {
      if (!rec || rec.status !== 'stored' || !rec.storagePath || !recordingsDir) return false;
      try {
        return fs.existsSync(path.join(recordingsDir, path.basename(rec.storagePath)));
      } catch {
        return false;
      }
    };

    const summaryMap = new Map(allSummaries.map((s) => [s.callId, s]));
    const leadById = new Map(allLeads.map((l) => [l.leadId, l]));
    const leadByPhone = new Map();
    for (const l of allLeads) {
      const np = normalizePhoneNumber(l.normalizedPhone || l.phone || '');
      if (np && !leadByPhone.has(np)) leadByPhone.set(np, l);
    }
    const customerById = new Map(allCustomers.map((cu) => [cu.customerId, cu]));
    const customerByPhone = new Map();
    for (const cu of allCustomers) {
      const np = normalizePhoneNumber(cu.normalizedPhone || cu.phone || '');
      if (np && !customerByPhone.has(np)) customerByPhone.set(np, cu);
    }
    const recordingByCallId = new Map();
    for (const rec of allRecordings) {
      if (!rec.callId) continue;
      const prev = recordingByCallId.get(rec.callId);
      if (!prev || (rec.status === 'stored' && prev.status !== 'stored')) {
        recordingByCallId.set(rec.callId, rec);
      }
    }
    const transferByCallId = new Map();
    for (const tr of allTransfers) {
      if (tr.callId && !transferByCallId.has(tr.callId)) transferByCallId.set(tr.callId, tr);
    }
    const appointmentByCallId = new Map();
    for (const ap of allAppointments) {
      if (ap.sourceCallId && !appointmentByCallId.has(ap.sourceCallId)) {
        appointmentByCallId.set(ap.sourceCallId, ap);
      }
    }

    const enrichedAll = scopedCalls.map((c) => {
      const s = summaryMap.get(c.callId);
      const np = normalizePhoneNumber(c.normalizedPhone || c.userPhoneNumber || '');
      const linkedLead = (c.leadId && leadById.get(c.leadId)) || (np ? leadByPhone.get(np) : null);
      const linkedCustomer = (c.customerId && customerById.get(c.customerId)) || (np ? customerByPhone.get(np) : null);
      const rec = recordingByCallId.get(c.callId) || null;
      const tr = transferByCallId.get(c.callId) || null;
      const appt = appointmentByCallId.get(c.callId) || null;
      const maskedCall = maskCallPhonesForRole(c, role);
      const hasUsableText = Boolean(String(c.transcriptText || '').trim()) || (Array.isArray(c.transcriptTurns) && c.transcriptTurns.length > 0);
      const turnsList = Array.isArray(c.transcriptTurns) ? c.transcriptTurns : [];
      const customerTurnCount = turnsList.filter((t) => /customer|user|caller/i.test(String(t?.speaker || t?.role || ''))).length;
      const incompleteConversation = Boolean(hasUsableText && turnsList.length > 0 && customerTurnCount === 0);
      const transcriptNote = incompleteConversation
        ? 'AI greeting recorded; caller disconnected before speaking.'
        : (!hasUsableText ? 'No spoken transcript recorded for this call.' : '');
      const candidateName =
        s?.structuredLeadData?.customer?.customerName ||
        linkedLead?.name ||
        linkedCustomer?.name ||
        s?.structuredLeadData?.customerName ||
        '';
      const customerName = /^(unknown|not mentioned|unnamed|prospect)$/i.test(String(candidateName).trim())
        ? ''
        : String(candidateName).trim();
      const hasRecording = recordingFileExists(rec);
      const delivery = resolveCallDeliveryStatus(c);
      const individualInterest = resolveCallIndividualInterest(c, s);
      const transferInfo = resolveHumanTransferStatus(c, tr);
      const legacyInterest =
        s?.interestLevel ||
        s?.structuredLeadData?.sales?.interestLevel ||
        c.interestClassification ||
        linkedLead?.classification ||
        '';
      const sProp = s?.structuredLeadData?.property || {};
      const sSales = s?.structuredLeadData?.sales || {};
      const siteVisitRequested = Boolean(appt || sSales.siteVisitRequested || linkedLead?.siteVisitRequested);
      const followupRequired = Boolean(
        sSales.callbackRequested ||
        c.callbackRequired ||
        tr?.callbackRequired ||
        individualInterest.code === 'FOLLOW_UP' ||
        (linkedLead && linkedLead.followUpStatus === 'scheduled' && linkedLead.callbackTime)
      );

      // Strip large payload blobs from list responses unless includeFull=true
      const baseFields = includeFull
        ? maskedCall
        : (() => {
            const {
              transcriptTurns: _tTurns,
              transcriptText: _tText,
              analysis: _an,
              finalAgentVariables: _fav,
              outputAgentVariables: _oav,
              ...slim
            } = maskedCall;
            return slim;
          })();

      return {
        ...baseFields,
        companyId: c.companyId || companyCtx?.companyId || req.companyId || '',
        companyName: companyCtx?.name || '',
        customerName,
        customerId: c.customerId || linkedCustomer?.customerId || '',
        leadId: c.leadId || linkedLead?.leadId || '',
        doNotCall: Boolean(linkedLead?.doNotCall || linkedCustomer?.doNotCall || linkedLead?.classification === 'DO_NOT_CALL'),
        callDeliveryStatus: delivery.code,
        callDeliveryLabel: delivery.label,
        callInterest: individualInterest.code,
        callInterestLabel: individualInterest.label,
        leadInterest: linkedLead?.classification || '',
        interestClassification: legacyInterest,
        humanTransferStatus: transferInfo.code,
        humanTransferLabel: transferInfo.label,
        transferRequested: Boolean(c.transferRequested || tr),
        transferId: tr?.transferId || c.transferId || '',
        hasRecording,
        recordingId: rec?.recordingId || '',
        recordingStatus: rec?.status || '',
        playbackUrl: hasRecording ? `/api/recordings/${rec.recordingId}/audio` : '',
        summaryId: s?.summaryId || c.summaryId || '',
        summaryStatus: s?.analysisStatus || c.summaryStatus || (hasUsableText && c.aiSummary ? 'Summary Ready' : 'Transcript Unavailable'),
        transcriptStatus: s?.transcriptStatus || c.transcriptStatus || (incompleteConversation ? 'incomplete' : (hasUsableText ? 'available' : 'unavailable')),
        incompleteConversation,
        transcriptNote,
        sentiment: s?.sentiment || c.sentiment || 'Unavailable',
        callOutcome: s?.callOutcome || c.callOutcome || '',
        aiSummary: s?.summaryText || c.aiSummary || '',
        budgetText: sProp.budgetText || linkedLead?.budget || '',
        preferredLocation: sProp.preferredPropertyLocation || linkedLead?.preferredPropertyLocation || linkedLead?.location || '',
        propertyType: sProp.propertyType || linkedLead?.propertyType || '',
        requiredPlotSize: sProp.requiredPlotSize || linkedLead?.requiredPlotSize || '',
        buyingPurpose: sProp.buyingPurpose || linkedLead?.buyingPurpose || '',
        siteVisitRequested,
        siteVisitStatus: appt ? appt.status : (siteVisitRequested ? 'Requested' : ''),
        followupRequired,
        followupStatusLabel: linkedLead?.callbackTime
          ? `Scheduled (${linkedLead.callbackTime})`
          : (followupRequired ? 'Follow-up Required' : ''),
        adminEdited: Boolean(s?.adminEdited),
        _searchText: `${c.transcriptText || ''}`
      };
    });

    // Summary counts strictly matching the active date range & channel scope
    const summary = {
      totalCalls: enrichedAll.length,
      incomingCalls: enrichedAll.filter((c) => c.direction === 'inbound').length,
      outgoingCalls: enrichedAll.filter((c) => c.direction === 'outbound').length,
      completedCalls: enrichedAll.filter((c) => c.callDeliveryStatus === 'completed').length,
      recordingsCount: enrichedAll.filter((c) => c.hasRecording).length,
      allRecordingRecordsCount: enrichedAll.filter((c) => Boolean(c.recordingId)).length,
      transfersCount: enrichedAll.filter((c) => c.humanTransferStatus !== 'not_requested').length,
      lastSyncedAt:
        settings?.sarvamVoiceStatus?.lastSyncedAt ||
        settings?.sarvamVoiceStatus?.lastProviderReconciliationAt ||
        settings?.sarvamVoiceStatus?.lastSarvamEventAt ||
        ''
    };

    let filtered = enrichedAll;

    if (!ignoreTabFilters) {
      if (rawDirection) {
        filtered = filtered.filter((c) => c.direction === rawDirection);
      }
      if (req.query.transferredOnly === 'true' || req.query.transferred === 'true') {
        filtered = filtered.filter((c) => c.humanTransferStatus !== 'not_requested');
      }
      if (rawTransferFilter && rawTransferFilter !== 'all') {
        filtered = filtered.filter((c) => c.humanTransferStatus === rawTransferFilter || c.transferStatus === rawTransferFilter);
      }
      if (req.query.classification) {
        const cls = String(req.query.classification).toUpperCase();
        filtered = filtered.filter((c) => String(c.interestClassification || '').toUpperCase() === cls || c.callInterest === cls);
      }
      if (rawCallInterest && rawCallInterest !== 'ALL') {
        filtered = filtered.filter((c) => c.callInterest === rawCallInterest);
      }
      if (rawStatus && rawStatus !== 'all') {
        if (rawStatus === 'unsuccessful') {
          const UNSUCCESSFUL = new Set(['missed', 'no_answer', 'busy', 'failed', 'cancelled']);
          filtered = filtered.filter((c) => UNSUCCESSFUL.has(c.callDeliveryStatus));
        } else {
          filtered = filtered.filter((c) => c.callDeliveryStatus === rawStatus || String(c.status || '').toLowerCase() === rawStatus);
        }
      }
      if (rawInterest === 'interested') {
        filtered = filtered.filter((c) => ['HOT', 'WARM'].includes(c.callInterest) || ['HOT', 'WARM'].includes(String(c.interestClassification || '').toUpperCase()));
      } else if (rawInterest === 'not_interested') {
        filtered = filtered.filter((c) => ['NOT_INTERESTED', 'DO_NOT_CALL'].includes(c.callInterest) || ['NOT_INTERESTED', 'COLD', 'DO_NOT_CALL'].includes(String(c.interestClassification || '').toUpperCase()));
      }
      if (req.query.hasRecording === 'true' || rawRecordingFilter === 'available') {
        filtered = filtered.filter((c) => c.hasRecording);
      } else if (rawRecordingFilter === 'unavailable') {
        filtered = filtered.filter((c) => !c.hasRecording);
      }
      if (req.query.followupRequired === 'true') {
        filtered = filtered.filter((c) => c.followupRequired);
      }
      if (req.query.siteVisitRequested === 'true') {
        filtered = filtered.filter((c) => c.siteVisitRequested);
      }
      if (rawSearch) {
        const needle = rawSearch.toLowerCase();
        const digitsNeedle = needle.replace(/\D/g, '');
        filtered = filtered.filter((c) => {
          const textMatch = [
            c.customerName,
            c.callId,
            c.interactionId,
            c.attemptId,
            c.userPhoneNumber,
            c.agentPhoneNumber,
            c.callerNumber,
            c.calleeNumber,
            c.agentName,
            c.scriptName,
            c.aiSummary,
            c._searchText
          ].join(' ').toLowerCase().includes(needle);
          if (textMatch) return true;
          if (digitsNeedle.length >= 3) {
            const phoneDigits = String(c.userPhoneNumber || c.normalizedPhone || '').replace(/\D/g, '');
            return phoneDigits.includes(digitsNeedle);
          }
          return false;
        });
      }
    }

    // Sorting (date or duration, default newest first)
    const sortBy = String(req.query.sortBy || 'date').toLowerCase();
    const sortOrder = String(req.query.sortOrder || 'desc').toLowerCase() === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      if (sortBy === 'duration') {
        const diff = (Number(a.durationSeconds || 0) - Number(b.durationSeconds || 0)) * sortOrder;
        if (diff !== 0) return diff;
      }
      const ta = new Date(a.startedAt || a.createdAt || 0).getTime();
      const tb = new Date(b.startedAt || b.createdAt || 0).getTime();
      return (ta - tb) * sortOrder;
    });

    const sanitized = filtered.map(({ _searchText, ...rest }) => rest);
    return { rows: sanitized, summary };
  }

  router.get('/', auth, async (req, res) => {
    const { rows, summary } = await queryEnrichedCalls(req);
    const page = Math.max(1, Number(req.query.page || 1) || 1);
    const limit = Math.max(0, Math.min(200, Number(req.query.limit || 0) || 0));
    const total = rows.length;
    const totalPages = limit > 0 ? Math.max(1, Math.ceil(total / limit)) : 1;
    const safePage = Math.min(page, totalPages);
    const calls = limit > 0 ? rows.slice((safePage - 1) * limit, safePage * limit) : rows;
    res.json({ calls, total, page: safePage, limit: limit || total, totalPages, summary });
  });

  // Authorised Call History Export (CSV & Excel .xlsx with formula-injection protection)
  router.get('/export', auth, async (req, res) => {
    const format = String(req.query.format || 'csv').toLowerCase();
    const scope = String(req.query.scope || 'filtered').toLowerCase();
    const selectedIds = req.query.callIds
      ? new Set(String(req.query.callIds).split(',').map((x) => x.trim()).filter(Boolean))
      : null;

    const { rows } = await queryEnrichedCalls(req, { ignoreTabFilters: scope === 'all' });
    const exportRows = scope === 'selected' && selectedIds && selectedIds.size > 0
      ? rows.filter((r) => selectedIds.has(r.callId))
      : rows;

    const dateTag = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    if (format === 'xlsx' || format === 'excel') {
      const buf = await buildCallsXlsxBuffer(exportRows);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="call-history-${dateTag}.xlsx"`);
      return res.send(buf);
    }

    const csv = buildCallsCsv(exportRows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="call-history-${dateTag}.csv"`);
    return res.send(csv);
  });

  /**
   * GET /api/calls/active
   * Returns all active (non-terminal) calls across every company the authenticated user
   * is authorized to access, plus optional recently-tracked terminal callIds for refresh
   * and reconnect reconciliation. Strictly read-only, zero hardcoded company names.
   */
  router.get('/active', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const userRecord = req.userRecord || req.user || null;
    const isPlatformAdmin = resolvePlatformRole(userRecord, config) === 'master_admin';
    const globalRole = userRecord?.role || req.user?.globalRole || role;
    const includeRecentIds = String(req.query.includeRecentIds || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 12);
    const recentIdSet = new Set(includeRecentIds);
    const recordingsDir = path.resolve(config.recordingsDir || '');
    const recordingExists = (rec) => {
      if (!rec || rec.status !== 'stored' || !rec.storagePath || !recordingsDir) return false;
      try {
        return fs.existsSync(path.join(recordingsDir, path.basename(rec.storagePath)));
      } catch {
        return false;
      }
    };

    const serializeTrackedCall = async (call, companyMeta) => {
      const [lead, customer, rec, callSummary, tr, appointments] = await Promise.all([
        call.leadId ? store.getLead(call.leadId).catch(() => null) : Promise.resolve(null),
        call.customerId ? store.getCustomer(call.customerId).catch(() => null) : Promise.resolve(null),
        store.getRecordingByCallId(call.callId).catch(() => null),
        store.getCallSummaryByCallId ? store.getCallSummaryByCallId(call.callId).catch(() => null) : Promise.resolve(null),
        store.getTransferByCallOrInteraction
          ? store.getTransferByCallOrInteraction({ callId: call.callId, interactionId: call.interactionId }).catch(() => null)
          : Promise.resolve(null),
        store.listAppointments
          ? store.listAppointments({
              sourceCallId: call.callId,
              ...(call.customerId ? { customerId: call.customerId } : {}),
              ...(call.leadId ? { leadId: call.leadId } : {}),
              matchOr: true
            }).catch(() => [])
          : Promise.resolve([])
      ]);
      const transcript = await store.getTranscriptByCallId(call.callId).catch(() => null);
      const masked = maskCallPhonesForRole(call, role);
      const hasRecording = recordingExists(rec);
      const turns = transcript?.turns?.length ? transcript.turns : (call.transcriptTurns || []);
      const hasTranscript = Boolean(String(transcript?.fullText || call.transcriptText || '').trim()) || turns.length > 0;
      const customerTurns = turns.filter((t) => /customer|user|caller/i.test(String(t?.speaker || t?.role || ''))).length;
      const incompleteConversation = Boolean(hasTranscript && turns.length > 0 && customerTurns === 0);
      const individualInterest = resolveCallIndividualInterest(call, callSummary);
      const candidateName =
        callSummary?.structuredLeadData?.customer?.customerName ||
        lead?.name ||
        customer?.name ||
        call.customerName ||
        '';
      const customerName = /^(unknown|not mentioned|unnamed|prospect)$/i.test(String(candidateName).trim())
        ? ''
        : String(candidateName).trim();
      const appointment = (appointments || []).find(
        (a) => a.sourceCallId === call.callId || (call.leadId && a.leadId === call.leadId) || (call.customerId && a.customerId === call.customerId)
      ) || null;
      const summaryText = String(callSummary?.summaryText || call.aiSummary || '').trim();
      const summaryReady = Boolean(summaryText) && !/awaiting webhook|has not answered yet|awaiting provider status sync/i.test(summaryText);

      return {
        callId: masked.callId,
        attemptId: masked.attemptId || '',
        interactionId: masked.interactionId || '',
        companyId: masked.companyId || companyMeta.companyId || '',
        companyName: companyMeta.name || '',
        customerAccountId: masked.customerAccountId || companyMeta.customerAccountId || '',
        agentId: masked.agentId || '',
        agentName: masked.agentName || companyMeta.agentName || '',
        direction: masked.direction || 'outbound',
        channel: masked.channel || 'samvaad_outbound',
        status: masked.status || 'initiated',
        providerStatus: masked.providerStatus || '',
        connectivityStatus: masked.connectivityStatus || masked.channelInfo?.connectivity_status || '',
        endedBy: masked.endedBy || masked.channelInfo?.ended_by || '',
        lastSyncedAt: masked.lastSyncedAt || '',
        scriptId: masked.scriptId || '',
        scriptName: masked.scriptName || '',
        scriptVersionId: masked.scriptVersionId || '',
        appId: masked.appId || '',
        appVersion: masked.appVersion || '',
        deploymentId: masked.deploymentId || '',
        userPhoneNumber: masked.userPhoneNumber || '',
        agentPhoneNumber: masked.agentPhoneNumber || '',
        customerId: masked.customerId || customer?.customerId || '',
        leadId: masked.leadId || lead?.leadId || '',
        customerName,
        startedAt: masked.startedAt || masked.createdAt || '',
        answeredAt: masked.answeredAt || '',
        connectedAt: masked.connectedAt || masked.answeredAt || '',
        endedAt: masked.endedAt || '',
        durationSeconds: Number(masked.durationSeconds || 0),
        failureReason: masked.failureReason || '',
        providerEndReason: masked.providerEndReason || '',
        transferStatus: tr?.transferStatus || masked.transferStatus || '',
        transferRequested: Boolean(masked.transferRequested || tr),
        hasRecording,
        recordingId: rec?.recordingId || '',
        recordingStatus: rec?.status || '',
        playbackUrl: hasRecording ? `/api/recordings/${rec.recordingId}/audio` : '',
        hasTranscript,
        transcriptStatus: callSummary?.transcriptStatus || masked.transcriptStatus || (incompleteConversation ? 'incomplete' : (hasTranscript ? 'available' : 'unavailable')),
        incompleteConversation,
        summaryStatus: callSummary?.analysisStatus || masked.summaryStatus || (summaryReady ? 'Summary Ready' : 'processing'),
        summaryReady,
        aiSummary: summaryText,
        callOutcome: callSummary?.callOutcome || masked.callOutcome || '',
        callInterest: individualInterest.code,
        callInterestLabel: individualInterest.label,
        followupRequired: Boolean(
          callSummary?.structuredLeadData?.sales?.callbackRequested ||
          masked.callbackRequired ||
          tr?.callbackRequired ||
          individualInterest.code === 'FOLLOW_UP'
        ),
        appointment: appointment ? {
          appointmentId: appointment.appointmentId,
          status: appointment.status,
          requestedTime: appointment.requestedTime || '',
          confirmedDateIso: appointment.confirmedDateIso || ''
        } : null,
        termination: SARVAM_TERMINATION_CAPABILITY
      };
    };

    try {
      const wantSync = req.query.sync === '1' || req.query.sync === 'true';
      const forceSync = req.query.force === '1' || req.query.force === 'true';
      let activeSync = null;
      if (wantSync) {
        activeSync = await syncActiveCallsStatus({ config, store, bypassCooldown: forceSync }).catch((err) => ({
          ok: false,
          error: err?.message || 'Provider status check failed'
        }));
      }
      const companies = [];
      if (store.registry?.list) {
        await store.registry.refresh?.().catch(() => {});
        for (const comp of store.registry.list()) {
          if (comp.archived || comp.platformStatus === 'pending_approval') continue;
          const compRole = companyRoleForUser(
            userRecord,
            globalRole,
            comp.companyId,
            comp.customerAccountId || '',
            isPlatformAdmin
          );
          if (compRole) companies.push(comp);
        }
      } else {
        const ctx = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
        companies.push({
          companyId: ctx?.companyId || req.companyId || '',
          name: ctx?.name || '',
          agentName: ctx?.agentName || '',
          customerAccountId: ctx?.customerAccountId || ''
        });
      }

      const activeCalls = [];
      const recentCalls = [];
      const seenCallIds = new Set();

      // Bounded age window (24h) prevents stale abandoned records from resurfacing forever
      const maxActiveAgeMs = 24 * 60 * 60 * 1000;
      const nowMs = Date.now();

      for (const comp of companies) {
        const runner = store.registry?.list && comp.companyId ? (fn) => runInCompany(comp.companyId, fn) : (fn) => fn();
        await runner(async () => {
          const calls = await store.listCalls({ limit: 50 }).catch(() => []);
          for (const call of calls) {
            if (!call || call.isSample || call.channel === 'browser_mic' || call.channel === 'browser_text') continue;
            if (seenCallIds.has(call.callId)) continue;
            const startedMs = Date.parse(call.startedAt || call.createdAt || '');
            const isRecentActive = isActiveCallStatus(call.status) && (!Number.isFinite(startedMs) || nowMs - startedMs <= maxActiveAgeMs);
            const isRequestedRecent = recentIdSet.has(call.callId);
            if (!isRecentActive && !isRequestedRecent) continue;
            seenCallIds.add(call.callId);
            const serialized = await serializeTrackedCall(call, comp);
            if (isRecentActive) activeCalls.push(serialized);
            else recentCalls.push(serialized);
          }
        });
      }

      activeCalls.sort((a, b) => Date.parse(b.startedAt || '') - Date.parse(a.startedAt || ''));

      return res.json({
        calls: activeCalls,
        recentCalls,
        activeCount: activeCalls.length,
        activeSync,
        lastProviderSyncAt: activeSync?.syncedAt || '',
        lifecycleCapabilities: {
          ...SARVAM_LIFECYCLE_CAPABILITIES,
          completionWebhookConfigured: Boolean(config.sarvamOutboundWebhookId),
          completionWebhookMode: config.sarvamOutboundWebhookId ? 'sarvam_webhook_id' : 'analytics_polling_fallback'
        },
        syncedAt: new Date().toISOString()
      });
    } catch (err) {
      return res.status(500).json({ error: 'Unable to load active calls right now.' });
    }
  });

  /**
   * POST /api/calls/:id/refresh
   * Scoped reconciliation for ONE existing call attempt against Sarvam Analytics.
   * Never initiates a new outbound call.
   */
  router.post('/:id/refresh', auth, async (req, res) => {
    try {
      const role = req.user?.role || 'agent';
      const compCtx = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
      const companyMeta = {
        companyId: compCtx?.companyId || req.companyId || '',
        name: compCtx?.name || '',
        agentName: compCtx?.agentName || '',
        customerAccountId: compCtx?.customerAccountId || ''
      };
      const result = await reconcileSingleCallAttempt({ config, store, callId: req.params.id });
      const call = result.call;
      const masked = maskCallPhonesForRole(call, role);
      const [lead, customer, rec, callSummary, tr, transcript, appointments] = await Promise.all([
        call.leadId ? store.getLead(call.leadId).catch(() => null) : Promise.resolve(null),
        call.customerId ? store.getCustomer(call.customerId).catch(() => null) : Promise.resolve(null),
        store.getRecordingByCallId(call.callId).catch(() => null),
        store.getCallSummaryByCallId ? store.getCallSummaryByCallId(call.callId).catch(() => null) : Promise.resolve(null),
        store.getTransferByCallOrInteraction
          ? store.getTransferByCallOrInteraction({ callId: call.callId, interactionId: call.interactionId }).catch(() => null)
          : Promise.resolve(null),
        store.getTranscriptByCallId(call.callId).catch(() => null),
        store.listAppointments
          ? store.listAppointments({
              sourceCallId: call.callId,
              ...(call.customerId ? { customerId: call.customerId } : {}),
              ...(call.leadId ? { leadId: call.leadId } : {}),
              matchOr: true
            }).catch(() => [])
          : Promise.resolve([])
      ]);
      const recordingsDir = path.resolve(config.recordingsDir || '');
      const hasRecording = Boolean(
        rec && rec.status === 'stored' && rec.storagePath && recordingsDir
        && fs.existsSync(path.join(recordingsDir, path.basename(rec.storagePath)))
      );
      const turns = transcript?.turns?.length ? transcript.turns : (call.transcriptTurns || []);
      const hasTranscript = Boolean(String(transcript?.fullText || call.transcriptText || '').trim()) || turns.length > 0;
      const customerTurns = turns.filter((t) => /customer|user|caller/i.test(String(t?.speaker || t?.role || ''))).length;
      const incompleteConversation = Boolean(hasTranscript && turns.length > 0 && customerTurns === 0);
      const individualInterest = resolveCallIndividualInterest(call, callSummary);
      const candidateName =
        callSummary?.structuredLeadData?.customer?.customerName ||
        lead?.name ||
        customer?.name ||
        call.customerName ||
        '';
      const customerName = /^(unknown|not mentioned|unnamed|prospect)$/i.test(String(candidateName).trim())
        ? ''
        : String(candidateName).trim();
      const appointment = (appointments || []).find(
        (a) => a.sourceCallId === call.callId || (call.leadId && a.leadId === call.leadId) || (call.customerId && a.customerId === call.customerId)
      ) || null;
      const summaryText = String(callSummary?.summaryText || call.aiSummary || '').trim();
      const summaryReady = Boolean(summaryText) && !/awaiting webhook|has not answered yet|awaiting provider status sync/i.test(summaryText);

      return res.json({
        ok: true,
        foundInProvider: result.foundInProvider,
        updated: result.updated,
        syncedAt: result.syncedAt,
        providerOutcome: result.providerOutcome || '',
        note: result.note || '',
        call: {
          callId: masked.callId,
          attemptId: masked.attemptId || '',
          interactionId: masked.interactionId || '',
          companyId: masked.companyId || companyMeta.companyId || '',
          companyName: companyMeta.name || '',
          customerAccountId: masked.customerAccountId || companyMeta.customerAccountId || '',
          agentId: masked.agentId || '',
          agentName: masked.agentName || companyMeta.agentName || '',
          direction: masked.direction || 'outbound',
          channel: masked.channel || 'samvaad_outbound',
          status: masked.status || 'initiated',
          providerStatus: masked.providerStatus || '',
          connectivityStatus: masked.connectivityStatus || masked.channelInfo?.connectivity_status || '',
          endedBy: masked.endedBy || masked.channelInfo?.ended_by || '',
          providerEndReason: masked.providerEndReason || '',
          lastSyncedAt: masked.lastSyncedAt || result.syncedAt,
          scriptId: masked.scriptId || '',
          scriptName: masked.scriptName || '',
          scriptVersionId: masked.scriptVersionId || '',
          appId: masked.appId || '',
          appVersion: masked.appVersion || '',
          deploymentId: masked.deploymentId || '',
          userPhoneNumber: masked.userPhoneNumber || '',
          agentPhoneNumber: masked.agentPhoneNumber || '',
          customerId: masked.customerId || customer?.customerId || '',
          leadId: masked.leadId || lead?.leadId || '',
          customerName,
          startedAt: masked.startedAt || masked.createdAt || '',
          answeredAt: masked.answeredAt || '',
          connectedAt: masked.connectedAt || masked.answeredAt || '',
          endedAt: masked.endedAt || '',
          durationSeconds: Number(masked.durationSeconds || 0),
          failureReason: masked.failureReason || '',
          transferStatus: tr?.transferStatus || masked.transferStatus || '',
          transferRequested: Boolean(masked.transferRequested || tr),
          hasRecording,
          recordingId: rec?.recordingId || '',
          recordingStatus: rec?.status || '',
          playbackUrl: hasRecording ? `/api/recordings/${rec.recordingId}/audio` : '',
          hasTranscript,
          transcriptStatus: callSummary?.transcriptStatus || masked.transcriptStatus || (incompleteConversation ? 'incomplete' : (hasTranscript ? 'available' : 'unavailable')),
          incompleteConversation,
          summaryStatus: callSummary?.analysisStatus || masked.summaryStatus || (summaryReady ? 'Summary Ready' : 'processing'),
          summaryReady,
          aiSummary: summaryText,
          callOutcome: callSummary?.callOutcome || masked.callOutcome || '',
          callInterest: individualInterest.code,
          callInterestLabel: individualInterest.label,
          followupRequired: Boolean(
            callSummary?.structuredLeadData?.sales?.callbackRequested ||
            masked.callbackRequired ||
            tr?.callbackRequired ||
            individualInterest.code === 'FOLLOW_UP'
          ),
          appointment: appointment ? {
            appointmentId: appointment.appointmentId,
            status: appointment.status,
            requestedTime: appointment.requestedTime || '',
            confirmedDateIso: appointment.confirmedDateIso || ''
          } : null,
          termination: SARVAM_TERMINATION_CAPABILITY
        }
      });
    } catch (err) {
      const status = err?.statusCode || 502;
      return res.status(status).json({ error: err?.message || 'Unable to refresh call status from Sarvam right now.' });
    }
  });

  router.get('/:id', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const call = await store.getCall(req.params.id);
    if (!call) return res.status(404).json({ error: 'Call record not found.' });
    const [lead, customer, transcript, recording, events, appointments, transfer, callSummary, companyCtx] = await Promise.all([
      call.leadId ? store.getLead(call.leadId) : Promise.resolve(null),
      call.customerId ? store.getCustomer(call.customerId) : Promise.resolve(null),
      store.getTranscriptByCallId(call.callId),
      store.getRecordingByCallId(call.callId),
      store.listCallEvents({ callId: call.callId }),
      store.listAppointments
        ? store.listAppointments({
            sourceCallId: call.callId,
            ...(call.customerId ? { customerId: call.customerId } : {}),
            ...(call.leadId ? { leadId: call.leadId } : {}),
            matchOr: true
          })
        : Promise.resolve([]),
      store.getTransferByCallOrInteraction
        ? store.getTransferByCallOrInteraction({ callId: call.callId, interactionId: call.interactionId })
        : Promise.resolve(null),
      store.getCallSummaryByCallId ? store.getCallSummaryByCallId(call.callId) : Promise.resolve(null),
      typeof store.companyContext === 'function' ? store.companyContext().catch(() => null) : Promise.resolve(null)
    ]);
    const memory = customer?.customerId && store.getMemoryByCustomerId
      ? await store.getMemoryByCustomerId(customer.customerId)
      : null;
    const appointment = (appointments || []).find(
      (a) => (call.leadId && a.leadId === call.leadId) || (call.customerId && a.customerId === call.customerId) || a.sourceCallId === call.callId
    ) || null;
    const detailTurns = transcript?.turns?.length ? transcript.turns : (call.transcriptTurns || []);
    const detailHasText = Boolean(String(transcript?.fullText || call.transcriptText || '').trim()) || detailTurns.length > 0;
    const detailCustomerTurns = detailTurns.filter((t) => /customer|user|caller/i.test(String(t?.speaker || t?.role || ''))).length;
    const detailIncomplete = Boolean(detailHasText && detailTurns.length > 0 && detailCustomerTurns === 0);
    const recordingsDir = path.resolve(config.recordingsDir || '');
    const recordingExistsOnDisk = Boolean(
      recording && recording.status === 'stored' && recording.storagePath && recordingsDir
      && fs.existsSync(path.join(recordingsDir, path.basename(recording.storagePath)))
    );
    return res.json({
      call: {
        ...maskCallPhonesForRole(call, role),
        connectivityStatus: call.connectivityStatus || call.channelInfo?.connectivity_status || '',
        endedBy: call.endedBy || call.channelInfo?.ended_by || '',
        lastSyncedAt: call.lastSyncedAt || '',
        companyId: call.companyId || companyCtx?.companyId || req.companyId || '',
        companyName: companyCtx?.name || '',
        incompleteConversation: detailIncomplete,
        transcriptNote: detailIncomplete ? 'AI greeting recorded; caller disconnected before speaking.' : ''
      },
      callSummary: maskCallSummaryForRole(callSummary, role),
      transfer: maskTransferRecordForRole(transfer, role),
      lead: lead ? { ...lead, phone: maskPhoneForRole(lead.phone, role), normalizedPhone: maskPhoneForRole(lead.normalizedPhone, role) } : null,
      customer: customer ? {
        ...customer,
        phone: maskPhoneForRole(customer.phone, role),
        normalizedPhone: maskPhoneForRole(customer.normalizedPhone, role)
      } : null,
      memory: memory ? {
        ...memory,
        normalizedPhone: maskPhoneForRole(memory.normalizedPhone, role)
      } : null,
      appointment,
      transcript,
      recording: recording ? { ...recording, fileAvailable: recordingExistsOnDisk } : null,
      events,
      termination: SARVAM_TERMINATION_CAPABILITY
    });
  });

  router.get('/:id/summary', auth, async (req, res) => {
    const role = req.user?.role || 'agent';
    const call = await store.getCall(req.params.id);
    if (!call) return res.status(404).json({ error: 'Call record not found.' });
    const callSummary = await store.getCallSummaryByCallId(call.callId);
    if (!callSummary) return res.status(404).json({ error: 'Call summary not found yet.' });
    return res.json({ callSummary: maskCallSummaryForRole(callSummary, role) });
  });

  router.post('/:id/regenerate-summary', auth, rateLimit({ windowMs: 60_000, limit: 15, standardHeaders: 'draft-8', legacyHeaders: false }), validateZod(regenerateCallSummarySchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    const providerConfig = await scopedProviderConfig();
    let call = await store.getCall(req.params.id);
    if (!call) return res.status(404).json({ error: 'Call record not found.' });

    const [existingTranscript, customer, lead] = await Promise.all([
      store.getTranscriptByCallId(call.callId),
      call.customerId ? store.getCustomer(call.customerId) : Promise.resolve(null),
      call.leadId ? store.getLead(call.leadId) : Promise.resolve(null)
    ]);

    let turns = existingTranscript?.turns?.length ? existingTranscript.turns : (call.transcriptTurns || []);
    let fullText = String(existingTranscript?.fullText || call.transcriptText || '').trim();

    if (!fullText && req.validated.fetchRemoteTranscript && call.interactionId && (providerConfig.samvaadApiKey || providerConfig.sarvamAnalyticsApiKey)) {
      try {
        const fetched = await fetchSamvaadTranscript({
          apiKey: providerConfig.samvaadApiKey || providerConfig.sarvamAnalyticsApiKey,
          orgId: providerConfig.sarvamOrgId,
          workspaceId: providerConfig.sarvamWorkspaceId,
          appId: call.appId || providerConfig.samvaadExpectedAppId,
          interactionId: call.interactionId
        });
        const rawTranscriptPayload = fetched?.interaction_transcript
          || fetched?.original_transcript
          || fetched?.messages
          || fetched?.transcript
          || fetched?.transcript_turns
          || fetched?.turns
          || fetched;
        if (rawTranscriptPayload) {
          const normalized = normalizeSamvaadTranscript(rawTranscriptPayload, call.startedAt);
          if (normalized.fullText) {
            turns = normalized.turns;
            fullText = normalized.fullText;
            await store.upsertTranscript({
              callId: call.callId,
              interactionId: call.interactionId || undefined,
              customerId: call.customerId || '',
              source: 'sarvam_analytics_refetch',
              turns: normalized.rawTurns,
              fullText: normalized.fullText,
              isSample: Boolean(call.isSample)
            });
            const recRes = await store.recordOrUpdateCall({
              callId: call.callId,
              transcriptText: normalized.fullText,
              transcriptTurns: normalized.turns
            });
            call = recRes.call || call;
          }
        }
      } catch {
        // Keep regeneration resilient even if remote transcript lookup fails
      }
    }

    const result = await generateAndPersistCallSummary({
      config,
      store,
      call,
      customer,
      lead,
      transcriptText: fullText,
      turns,
      precomputedAnalysis: null,
      mode: req.validated.mode,
      webhookTarget: req.validated.webhookTarget,
      source: req.validated.mode === 'n8n' ? 'n8n_sarvam' : 'manual_regenerate',
      isRegenerate: true
    });

    const [updatedCall, updatedLead] = await Promise.all([
      store.getCall(call.callId),
      (result.lead?.leadId || call.leadId) ? store.getLead(result.lead?.leadId || call.leadId) : Promise.resolve(null)
    ]);

    return res.status(result.ok ? 200 : 502).json({
      ok: result.ok,
      error: result.error || '',
      callSummary: maskCallSummaryForRole(result.summary, role),
      call: maskCallPhonesForRole(updatedCall || call, role),
      lead: updatedLead ? { ...updatedLead, phone: maskPhoneForRole(updatedLead.phone, role) } : null,
      appointment: result.appointment || null
    });
  });

  router.patch('/:id/summary-corrections', auth, requireRole('admin'), validateZod(summaryCorrectionSchema), async (req, res) => {
    const role = req.user?.role || 'agent';
    const call = await store.getCall(req.params.id);
    if (!call) return res.status(404).json({ error: 'Call record not found.' });

    let existingSummary = await store.getCallSummaryByCallId(call.callId);
    if (!existingSummary) {
      const [customer, lead] = await Promise.all([
        call.customerId ? store.getCustomer(call.customerId) : Promise.resolve(null),
        call.leadId ? store.getLead(call.leadId) : Promise.resolve(null)
      ]);
      const baseStructured = buildStructuredLeadData({
        analysis: call.analysis || null,
        customer,
        lead,
        call,
        transcriptAssessment: { usableForAnalysis: Boolean(call.transcriptText || call.analysis) }
      });
      existingSummary = await store.upsertCallSummary({
        callId: call.callId,
        interactionId: call.interactionId || '',
        customerId: call.customerId || '',
        leadId: call.leadId || '',
        transcript: call.transcriptText || '',
        transcriptTurns: call.transcriptTurns || [],
        transcriptStatus: call.transcriptText ? 'available' : 'unavailable',
        summaryText: call.aiSummary || '',
        originalAiOutput: {
          summaryText: call.aiSummary || '',
          interestLevel: baseStructured.sales.interestLevel,
          sentiment: baseStructured.sales.sentiment,
          callOutcome: baseStructured.sales.callOutcome,
          objections: baseStructured.sales.objections,
          nextActions: baseStructured.sales.nextActions,
          pendingTeamActions: baseStructured.sales.pendingTeamActions,
          structuredLeadData: baseStructured
        },
        structuredLeadData: baseStructured,
        interestLevel: baseStructured.sales.interestLevel,
        sentiment: baseStructured.sales.sentiment,
        callOutcome: baseStructured.sales.callOutcome,
        objections: baseStructured.sales.objections,
        nextActions: baseStructured.sales.nextActions,
        pendingTeamActions: baseStructured.sales.pendingTeamActions,
        analysisStatus: call.aiSummary ? 'Summary Ready' : 'Transcript Unavailable',
        analysisSource: 'bootstrap_before_edit',
        isSample: Boolean(call.isSample)
      });
    }

    const { reason, summaryText, customer: customerPatch, property: propertyPatch, sales: salesPatch } = req.validated;

    let normalizedPropertyPatch = propertyPatch ? { ...propertyPatch } : undefined;
    if (normalizedPropertyPatch && 'budgetText' in normalizedPropertyPatch) {
      const parsedBudget = parseIndianBudgetRange(normalizedPropertyPatch.budgetText || '');
      normalizedPropertyPatch = {
        ...normalizedPropertyPatch,
        budgetText: parsedBudget.budgetText,
        budgetMin: parsedBudget.budgetMin,
        budgetMax: parsedBudget.budgetMax,
        budgetCurrency: parsedBudget.budgetCurrency
      };
    }

    const baseSales = existingSummary.structuredLeadData?.sales || {};
    let normalizedSalesPatch = salesPatch ? { ...salesPatch } : undefined;
    if (normalizedSalesPatch) {
      const mergedSales = { ...baseSales, ...normalizedSalesPatch };
      const isDnc = Boolean(mergedSales.doNotCall || mergedSales.interestLevel === 'DO_NOT_CALL');
      if (isDnc) {
        normalizedSalesPatch.doNotCall = true;
        normalizedSalesPatch.interestLevel = 'DO_NOT_CALL';
        normalizedSalesPatch.whatsappConsent = false;
        normalizedSalesPatch.siteVisitRequested = false;
        normalizedSalesPatch.siteVisitConfirmed = false;
        normalizedSalesPatch.callbackRequested = false;
        normalizedSalesPatch.brochureRequested = false;
      } else {
        normalizedSalesPatch.siteVisitConfirmed = false;
      }
      const effectiveSales = { ...baseSales, ...normalizedSalesPatch };
      const effectiveProp = { ...(existingSummary.structuredLeadData?.property || {}), ...(normalizedPropertyPatch || {}) };
      normalizedSalesPatch.callOutcome = deriveCallOutcomeLabel(effectiveSales);
      normalizedSalesPatch.pendingTeamActions = derivePendingTeamActions(effectiveSales, effectiveProp);
    }

    const corrected = await store.applyCallSummaryAdminCorrection(call.callId, {
      patch: {
        ...(summaryText !== undefined ? { summaryText } : {}),
        ...(customerPatch ? { customer: customerPatch } : {}),
        ...(normalizedPropertyPatch ? { property: normalizedPropertyPatch } : {}),
        ...(normalizedSalesPatch ? { sales: normalizedSalesPatch } : {})
      },
      editor: req.user,
      reason
    });

    const synced = await applySafeFollowupAutomation({
      store,
      call,
      summaryDoc: corrected,
      structuredLeadData: corrected.structuredLeadData,
      forceOverwriteLeadFields: true
    });

    await store.createCallEvent({
      callId: call.callId,
      interactionId: call.interactionId || '',
      customerId: synced.customer?.customerId || call.customerId || '',
      eventType: 'call_summary_admin_corrected',
      source: 'admin_override',
      status: 'processed',
      metadata: {
        summaryId: corrected.summaryId,
        editedBy: req.user?.name || req.user?.email || 'Administrator',
        reason
      }
    });

    const updatedCall = await store.getCall(call.callId);
    return res.json({
      ok: true,
      callSummary: maskCallSummaryForRole(corrected, role),
      call: maskCallPhonesForRole(updatedCall || call, role),
      lead: synced.lead ? { ...synced.lead, phone: maskPhoneForRole(synced.lead.phone, role) } : null,
      customer: synced.customer ? { ...synced.customer, phone: maskPhoneForRole(synced.customer.phone, role) } : null,
      appointment: synced.appointment || null
    });
  });

  router.post('/browser-session', auth, async (req, res) => {
    const providerConfig = await scopedProviderConfig();
    const agent = await store.getAgent(req.body?.agentId);
    const direction = req.body?.direction === 'outbound' ? 'outbound' : 'inbound';
    const callId = `voice-${randomUUID().slice(0, 10)}`;
    const call = {
      callId,
      agentId: agent?.agentId || 'agent-default',
      agentName: agent?.name || 'AI Voice Agent',
      direction,
      channel: 'browser_mic',
      status: 'active',
      startedAt: new Date().toISOString(),
      ephemeral: true
    };
    res.status(201).json({
      call,
      wsPath: '/ws/voice',
      sarvamConfigured: Boolean(providerConfig.sarvamApiKey)
    });
  });

  router.post('/end-session', auth, validateZod(endBrowserCallSchema), async (req, res) => {
    const providerConfig = await scopedProviderConfig();
    const { callId, direction, durationSeconds, transcriptText, agentId } = req.validated;
    const agent = await store.getAgent(agentId);
    let analysis = null;

    if (transcriptText.length >= 10 && providerConfig.sarvamApiKey) {
      try {
        const qualCtx = getCompanyQualification({ store });
        analysis = await analyzeTranscriptWithSarvam({
          apiKey: providerConfig.sarvamApiKey,
          model: providerConfig.sarvamAnalysisModel,
          transcript: transcriptText,
          direction,
          call_id: callId,
          duration_seconds: durationSeconds,
          qualificationFields: qualCtx.fields,
          companyName: qualCtx.companyName,
          industry: qualCtx.industry
        });
      } catch {
        // Keep session end resilient even if optional analysis fails
      }
    }

    const endedAt = new Date().toISOString();
    const call = {
      callId,
      agentId: agent?.agentId || 'agent-default',
      agentName: agent?.name || 'AI Voice Agent',
      direction,
      channel: 'browser_mic',
      status: 'completed',
      endedAt,
      durationSeconds,
      aiSummary: analysis?.summary || (transcriptText ? 'Practice conversation completed.' : 'Practice conversation ended before a transcript was available.'),
      interestClassification: analysis?.interest_level || 'UNKNOWN',
      ephemeral: true
    };
    return res.json({
      call,
      callSummary: null,
      analysis,
      persisted: false
    });
  });

  router.post('/tts', auth, rateLimit({ windowMs: 60_000, limit: 25, standardHeaders: 'draft-8', legacyHeaders: false }), validateZod(ttsRequestSchema), async (req, res) => {
    try {
      const providerConfig = await scopedProviderConfig();
      const { agentId, pronunciations: rawPronunciations, ...ttsParams } = req.validated;
      let effectivePronunciations = null;
      if (rawPronunciations !== undefined) {
        effectivePronunciations = normalizePronunciationsMap(rawPronunciations);
      } else {
        const agent = await store.getAgent(agentId || undefined);
        effectivePronunciations = resolveAgentPronunciations(agent?.pronunciations);
      }
      const result = await synthesizeSpeechRest({
        apiKey: providerConfig.sarvamApiKey,
        ...ttsParams,
        pronunciations: effectivePronunciations
      });
      return res.json(result);
    } catch (err) {
      return res.status(err.statusCode || 502).json({ error: err.message });
    }
  });

  router.post('/analyze', auth, rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false }), validateZod(analyzeCallSchema), async (req, res) => {
    const providerConfig = await scopedProviderConfig();
    const { transcript, direction, call_id, duration_seconds, from_number, to_number, mode, webhookTarget } = req.validated;
    const callId = call_id || `call-import-${randomUUID()}`;

    // Idempotency check if this exact call_id already has a completed analysis
    const existing = await store.getCall(callId);
    if (existing?.analysis && !existing.isSample) {
      return res.json({
        ...existing.analysis,
        duplicate: true,
        analysis_source: existing.n8nExecutionStatus || 'cached'
      });
    }

    const targetUrl = webhookTarget === 'test' ? config.n8nWebhookTestUrl : config.n8nWebhookUrl;
    let analysis = null;
    let analysisSource = '';
    let n8nDispatched = false;
    let n8nStatus = 'not_sent';

    if (mode !== 'direct' && targetUrl) {
      const n8nRes = await dispatchN8nWebhook({
        config,
        url: targetUrl,
        eventType: 'call.completed',
        payload: { transcript, direction, call_id: callId, duration_seconds, from_number, to_number }
      });
      n8nDispatched = Boolean(n8nRes.dispatched);
      n8nStatus = n8nRes.status;

      if (n8nRes.ok && n8nRes.data && typeof n8nRes.data === 'object') {
        analysis = n8nRes.data;
        analysisSource = 'n8n';
      } else if (mode === 'n8n') {
        return res.status(502).json({
          error: n8nRes.error || 'n8n call analysis failed.',
          n8nStatus
        });
      }
    } else if (mode === 'n8n' && !targetUrl) {
      return res.status(503).json({ error: 'Set N8N_WEBHOOK_URL in server/.env' });
    }

    if (!analysis) {
      if (!providerConfig.sarvamApiKey) {
        return res.status(503).json({
          error: n8nDispatched
            ? `n8n webhook unreachable (${n8nStatus}) and SARVAM_API_KEY is missing for direct Sarvam fallback.`
            : 'SARVAM_API_KEY is missing in server/.env (and no active n8n webhook succeeded).'
        });
      }
      try {
        const qualCtx = getCompanyQualification({ store });
        analysis = await analyzeTranscriptWithSarvam({
          apiKey: providerConfig.sarvamApiKey,
          model: providerConfig.sarvamAnalysisModel,
          transcript,
          direction,
          call_id: callId,
          duration_seconds,
          from_number,
          to_number,
          qualificationFields: qualCtx.fields,
          companyName: qualCtx.companyName,
          industry: qualCtx.industry
        });
        analysisSource = 'sarvam_direct';
      } catch (err) {
        return res.status(err.statusCode || 502).json({ error: err.message });
      }
    }

    const crmResult = await applyCallAnalysisToCrm({
      store,
      analysis,
      callMeta: {
        callId,
        channel: 'imported_transcript',
        transcript,
        fromNumber: from_number,
        n8nDispatched,
        n8nExecutionStatus: analysisSource === 'n8n' ? 'succeeded' : n8nStatus,
        isSample: false
      }
    });

    return res.json({
      ...analysis,
      analysis_source: analysisSource,
      n8n_status: n8nStatus,
      lead_id: crmResult.leadId || null,
      appointment_id: crmResult.appointment?.appointmentId || null,
      duplicate: crmResult.duplicate
    });
  });

  return router;
}

