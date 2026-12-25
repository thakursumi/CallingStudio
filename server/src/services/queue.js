import { randomUUID } from 'node:crypto';
import { getTelephonyStatus } from './telephony.js';
import { initiateSarvamOutboundCall, syncSarvamAttempts } from './samvaad.js';
import { isValidPhoneNumber, normalizePhoneNumber } from '../utils/phone.js';
import { isWithinCallingHours } from '../utils/callingHours.js';
import { getOutboundContactPermission, readOutboundContacts } from './outboundEligibility.js';
import { activeApproved } from './scriptEngine.js';
import { getVerifiedLiveCompanyScript } from './companyAgentIdentity.js';
import { getCurrentPublishedCompanyScript } from './publishedCompanyScript.js';
import { offeringItems } from './companyProfile.js';
import { assertWorkspaceOperation } from './platformPolicy.js';
import { TERMINAL_CALL_STATUSES } from './callLifecycle.js';

const RETRYABLE_CALL_STATUSES = new Set(['no_answer', 'missed', 'unanswered', 'busy', 'unreachable', 'declined', 'rejected']);
const STALE_IN_PROGRESS_MS = 10 * 60_000; // 10 minutes max before releasing a stuck slot

export { isWithinCallingHours };

function summarizeQueueItems(items = [], existingStats = {}) {
  let queued = 0;
  let inProgress = 0;
  let completed = 0;
  let failed = 0;
  let dncSkipped = 0;
  for (const item of items) {
    if (item.status === 'queued') queued += 1;
    else if (item.status === 'in_progress') inProgress += 1;
    else if (item.status === 'completed') completed += 1;
    else if (item.status === 'blocked_dnc') dncSkipped += 1;
    else if (item.status === 'failed' || item.status?.startsWith('blocked_')) failed += 1;
  }
  return {
    total: items.length,
    queued,
    inProgress,
    completed,
    failed,
    hotLeads: existingStats?.hotLeads || 0,
    dncSkipped
  };
}

export async function createCampaignQueueManager(config, initialStore, options = {}) {
  let store = initialStore;
  let mode = store?.getMode?.()?.mode === 'mongodb' ? 'mongodb-persistent' : 'local-persistent';

  const dialGapMs = Number.isFinite(Number(options.dialGapMs)) ? Number(options.dialGapMs) : 15_000;
  const tickIntervalMs = Math.max(1000, Number(options.tickIntervalMs) || 8_000);
  const dialFn = options.dialFn || initiateSarvamOutboundCall;
  const syncAttemptsFn = options.syncAttemptsFn || syncSarvamAttempts;
  const workerId = options.workerId || `campaign-worker-${randomUUID()}`;
  const workerLeaseMs = Math.max(10_000, Number(options.workerLeaseMs) || 30_000);

  let workerTimer = null;
  let workerRunning = false;
  let tickInFlight = false;
  let lastDialByCampaign = new Map();
  let lastAttemptSyncAt = 0;
  let lastTickAt = '';
  let lastDialError = '';
  let managerRef = null;
  const checkExecution = async () => {
    if (typeof store.platformPolicy === 'function') {
      assertWorkspaceOperation(await store.platformPolicy('', true), 'campaigns', 'aiCalling');
    }
  };

  async function approvedScriptForCurrentCompany() {
    if (typeof store.companyContext !== 'function') return null;
    const providerConfig = store.resolveProviderConfig ? await store.resolveProviderConfig(config) : config;
    const customerAccount = providerConfig.providerAccountMode === 'customer_account';
    if (!customerAccount && (config.nodeEnv === 'test' || config.isTest === true)) {
      const context = await store.companyContext().catch(() => null);
      const record = context?.companyId ? store.registry?.getRecord(context.companyId) : null;
      return activeApproved(record?.scripts);
    }
    const current = customerAccount
      ? await getCurrentPublishedCompanyScript(store)
      : await getVerifiedLiveCompanyScript(store);
    return current ? {
      versionId: current.version.versionId,
      number: current.version.versionNumber,
      name: current.version.label
    } : null;
  }

  async function isCampaignServiceApproved(campaign) {
    if (typeof store.companyContext !== 'function') return true;
    const context = await store.companyContext().catch(() => null);
    const record = context?.companyId ? store.registry?.getRecord(context.companyId) : null;
    const approvedServices = offeringItems(record?.profile || {}, 'confirmed').map((item) => item.name.toLowerCase());
    return Boolean(campaign.serviceName && approvedServices.includes(String(campaign.serviceName).toLowerCase()));
  }

  async function reconcileInProgressItems(campaign, items) {
    const active = items.filter((i) => i.status === 'in_progress');
    if (active.length === 0) return false;

    // Periodically pull latest provider attempt statuses so completed/no_answer/busy calls free slots quickly
    const now = Date.now();
    if (now - lastAttemptSyncAt >= 20_000) {
      lastAttemptSyncAt = now;
      await syncAttemptsFn({ config, store, params: { limit: 30, paginate_all: false } }).catch(() => {});
    }

    let changed = false;
    for (const item of active) {
      let call = null;
      if (item.callId) call = await store.getCall(item.callId).catch(() => null);
      if (!call && item.attemptId) call = await store.getCallByAttemptId(item.attemptId).catch(() => null);

      const status = String(call?.status || '').toLowerCase();
      const startedMs = Date.parse(item.lastAttemptAt || call?.startedAt || '');
      const isStale = Number.isFinite(startedMs) && (now - startedMs) > STALE_IN_PROGRESS_MS;

      if (call && TERMINAL_CALL_STATUSES.has(status)) {
        if (status === 'completed' || status === 'ended') {
          await store.updateCampaignQueueItem(item.itemId, {
            status: 'completed',
            callOutcome: 'Completed',
            errorReason: call.durationSeconds ? `Completed (${Math.round(call.durationSeconds)}s)` : 'Completed'
          });
          changed = true;
        } else if (RETRYABLE_CALL_STATUSES.has(status) && item.attempts <= (campaign.maxRetries ?? 0)) {
          const delayMin = Math.max(1, Number(campaign.retryDelayMinutes) || 30);
          const nextIso = new Date(now + delayMin * 60_000).toISOString();
          const label = status === 'busy' ? 'Line busy' : 'No answer';
          await store.updateCampaignQueueItem(item.itemId, {
            status: 'queued',
            nextAttemptAt: nextIso,
            callOutcome: label,
            errorReason: `${label} — retry scheduled in ${delayMin}m (attempt ${item.attempts}/${(campaign.maxRetries ?? 0) + 1})`
          });
          changed = true;
        } else {
          const reason = call.failureReason || (status === 'busy' ? 'Line busy' : status === 'no_answer' || status === 'missed' ? 'No answer' : 'Call failed');
          await store.updateCampaignQueueItem(item.itemId, {
            status: 'failed',
            callOutcome: status,
            errorReason: reason
          });
          changed = true;
        }
      } else if (isStale) {
        await store.updateCampaignQueueItem(item.itemId, {
          status: 'failed',
          callOutcome: 'timeout',
          errorReason: 'Call status not reported within 10 minutes — inspect Call History.'
        });
        changed = true;
      }
    }
    return changed;
  }

  async function processRunningCampaign(campaign) {
    let items = await store.listQueueItems(campaign.campaignId);
    if (items.length === 0) return;

    const reconciled = await reconcileInProgressItems(campaign, items);
    if (reconciled) {
      items = await store.listQueueItems(campaign.campaignId);
    }

    // Re-check campaign status in case the user paused or cancelled mid-tick
    const freshCampaign = await store.getCampaign(campaign.campaignId);
    if (!freshCampaign || freshCampaign.status !== 'running') return;
    await checkExecution();

    const now = Date.now();
    const inProgressCount = items.filter((i) => i.status === 'in_progress').length;
    const queuedItems = items.filter((i) => i.status === 'queued');

    // Auto-complete campaign when nothing is queued or calling anymore
    if (queuedItems.length === 0 && inProgressCount === 0) {
      const finalStats = summarizeQueueItems(items, freshCampaign.stats);
      await store.updateCampaign(freshCampaign.campaignId, {
        status: 'completed',
        stats: finalStats
      });
      return;
    }

    // Check calling hours window
    const workspaceSettings = await store.getSettings().catch(() => ({}));
    const workingDays = Array.isArray(freshCampaign.workingDays)
      ? freshCampaign.workingDays
      : (workspaceSettings?.callingHours?.workingDays || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    const withinHours = isWithinCallingHours(
      freshCampaign.callingHoursStart || '09:30',
      freshCampaign.callingHoursEnd || '19:00',
      freshCampaign.timezone || workspaceSettings?.callingHours?.timezone || 'Asia/Kolkata',
      new Date(),
        workingDays,
        workspaceSettings?.callingHours || {}
    );
    if (!withinHours) {
      if (reconciled) {
        await store.updateCampaign(freshCampaign.campaignId, {
          stats: summarizeQueueItems(items, freshCampaign.stats)
        });
      }
      return;
    }

    // Legacy shared line uses one live version. Customer account outbound pins each company’s publication.
    if (typeof store.companyContext === 'function') {
      const ctx = await store.companyContext().catch(() => null);
      const providerConfig = store.resolveProviderConfig ? await store.resolveProviderConfig(config) : config;
      if (ctx && !ctx.isLive && providerConfig.providerAccountMode !== 'customer_account') {
        lastDialError = `${ctx.name}'s script is not live on the phone line (${ctx.liveName} is live).`;
        return;
      }
      const approved = await approvedScriptForCurrentCompany();
      if (!approved || approved.versionId !== campaign.scriptVersionId) {
        lastDialError = 'Campaign paused: its selected script is not the current approved company version.';
        await store.updateCampaign(campaign.campaignId, { status: 'paused' });
        return;
      }
      if (!await isCampaignServiceApproved(campaign)) {
        lastDialError = 'Campaign paused: its selected service is not in the company’s confirmed service catalog.';
        await store.updateCampaign(campaign.campaignId, { status: 'paused' });
        return;
      }
    }

    const maxConcurrent = Math.max(1, Math.min(5, Number(freshCampaign.maxConcurrentCalls) || 1));
    if (inProgressCount >= maxConcurrent || queuedItems.length === 0) {
      if (reconciled) {
        await store.updateCampaign(freshCampaign.campaignId, {
          stats: summarizeQueueItems(items, freshCampaign.stats)
        });
      }
      return;
    }

    // Respect inter-dial pacing gap so we never burst calls simultaneously
    const persistedLastDial = Date.parse(freshCampaign.lastDialAt || '');
    const lastDialAt = Math.max(lastDialByCampaign.get(freshCampaign.campaignId) || 0, Number.isFinite(persistedLastDial) ? persistedLastDial : 0);
    if (now - lastDialAt < dialGapMs) {
      if (reconciled) {
        await store.updateCampaign(freshCampaign.campaignId, {
          stats: summarizeQueueItems(items, freshCampaign.stats)
        });
      }
      return;
    }

    // Pick the first due queued item (respecting any retry backoff `nextAttemptAt`, preserving queue order)
    const orderedQueued = [...queuedItems].reverse(); // listQueueItems sorts createdAt desc; dial in original insertion order
    const nextItem = orderedQueued.find((item) => {
      if (!item.nextAttemptAt) return true;
      const dueAt = Date.parse(item.nextAttemptAt);
      return !Number.isFinite(dueAt) || dueAt <= now;
    });
    if (!nextItem) {
      if (reconciled) {
        await store.updateCampaign(freshCampaign.campaignId, {
          stats: summarizeQueueItems(items, freshCampaign.stats)
        });
      }
      return;
    }

    // Mark in_progress BEFORE calling Sarvam to prevent duplicate dials across restarts or ticks
    const startedAt = new Date().toISOString();
    const nextAttempts = (Number(nextItem.attempts) || 0) + 1;
    const claimed = await store.claimCampaignQueueItem(nextItem.itemId, {
      status: 'in_progress',
      attempts: nextAttempts,
      lastAttemptAt: startedAt,
      nextAttemptAt: '',
      errorReason: 'Dialing via Sarvam...'
    });
    if (!claimed) return;
    // Cancellation or pause may have landed while the item was being claimed.
    const beforeDial = await store.getCampaign(freshCampaign.campaignId);
    if (!beforeDial || beforeDial.status !== 'running' || beforeDial.isArchived) {
      await store.updateCampaignQueueItem(nextItem.itemId, {
        status: beforeDial?.status === 'cancelled' || beforeDial?.isArchived ? 'cancelled' : 'queued',
        attempts: Math.max(0, nextAttempts - 1),
        errorReason: beforeDial?.isArchived ? 'Archived campaign stopped before provider request.' : 'Campaign state changed before provider request.'
      });
      return;
    }
    await store.updateCampaign(freshCampaign.campaignId, { lastDialAt: startedAt });
    lastDialByCampaign.set(freshCampaign.campaignId, Date.now());

    try {
      await checkExecution();
      const dialResult = await dialFn({
        config,
        store,
        input: {
          leadId: nextItem.leadId,
          campaignId: freshCampaign.campaignId,
          ...(freshCampaign.scriptVersionId ? { scriptVersionId: freshCampaign.scriptVersionId } : {})
        },
        actor: { userId: 'campaign-auto-dialer', name: 'Campaign Auto-Dialer', role: 'admin' }
      });

      lastDialError = '';
      await store.updateCampaignQueueItem(nextItem.itemId, {
        status: 'in_progress',
        callId: dialResult.callId || dialResult.call?.callId || '',
        attemptId: dialResult.attemptId || '',
        callOutcome: 'Accepted',
        errorReason: 'Call request accepted by Sarvam — awaiting answer/completion'
      });
    } catch (err) {
      const code = String(err?.code || '').toUpperCase();
      const message = err?.message || 'Outbound call failed.';
      lastDialError = message;

      if (['CAMPAIGN_STATE_CHANGED', 'COMPANY_INACTIVE', 'PLATFORM_MAINTENANCE', 'PLATFORM_FEATURE_DISABLED', 'PLATFORM_STORAGE_UNAVAILABLE'].includes(code)) {
        const latest = await store.getCampaign(campaign.campaignId);
        await store.updateCampaignQueueItem(nextItem.itemId, {
          status: latest?.status === 'cancelled' ? 'cancelled' : 'queued',
          attempts: Math.max(0, nextAttempts - 1), errorReason: 'Campaign dispatch is paused.'
        });
        return;
      } else if (code === 'DNC_BLOCKED' || code === 'CONSENT_REVOKED') {
        await store.updateCampaignQueueItem(nextItem.itemId, {
          status: 'blocked_dnc',
          callOutcome: 'Do Not Call',
          errorReason: message
        });
      } else if (code === 'CONSENT_REQUIRED') {
        await store.updateCampaignQueueItem(nextItem.itemId, {
          status: 'blocked_no_consent',
          callOutcome: 'Consent Required',
          errorReason: message
        });
      } else if (code === 'INVALID_PHONE_NUMBER' || code === 'SELF_DIAL_BLOCKED' || code === 'LEAD_NOT_FOUND') {
        await store.updateCampaignQueueItem(nextItem.itemId, {
          status: 'blocked_invalid_phone',
          callOutcome: 'Invalid Phone',
          errorReason: message
        });
      } else if (code === 'OUTSIDE_CALLING_HOURS' || code === 'OUTBOUND_STORAGE_UNAVAILABLE' || code === 'COMPANY_SCRIPT_NOT_LIVE') {
        // Re-queue without consuming a failed slot
        await store.updateCampaignQueueItem(nextItem.itemId, {
          status: 'queued',
          attempts: Math.max(0, nextAttempts - 1),
          errorReason: message
        });
      } else if (code === 'TELEPHONY_NOT_CONNECTED') {
        await store.updateCampaignQueueItem(nextItem.itemId, {
          status: 'blocked_no_telephony',
          errorReason: message
        });
        await store.updateCampaign(freshCampaign.campaignId, { status: 'paused' });
      } else {
        await store.updateCampaignQueueItem(nextItem.itemId, {
          status: 'failed',
          callOutcome: code || 'failed',
          errorReason: message
        });
      }
    }

    const updatedItems = await store.listQueueItems(freshCampaign.campaignId);
    const updatedCampaign = await store.getCampaign(freshCampaign.campaignId);
    if (updatedCampaign) {
      const stats = summarizeQueueItems(updatedItems, updatedCampaign.stats);
      const nextStatus = updatedCampaign.status === 'running' && stats.queued === 0 && stats.inProgress === 0
        ? 'completed'
        : updatedCampaign.status;
      await store.updateCampaign(freshCampaign.campaignId, { status: nextStatus, stats });
    }
  }

  async function tickOnce() {
    if (tickInFlight) return { skipped: true };
    tickInFlight = true;
    lastTickAt = new Date().toISOString();
    try {
      let runningCount = 0;
      // Every company has its own campaigns; scan each one inside its own company context.
      const scan = async () => {
        try {
          await checkExecution();
        } catch (error) {
          if (error.code) return;
          throw error;
        }
        const campaigns = await store.listCampaigns();
        const due = campaigns.filter((c) => c.status === 'scheduled' && !c.isSample && !c.isArchived
          && Date.parse(c.scheduledAt || '') <= Date.now());
        for (const campaign of due) {
          const lease = await store.claimDueScheduledCampaign?.(campaign.campaignId, workerId, workerLeaseMs);
          if (!lease) continue;
          try {
            await managerRef?.prepareCampaignExecution(campaign.campaignId);
          } catch (err) {
            lastDialError = err?.message || 'Scheduled campaign could not be prepared.';
            await store.updateCampaign(campaign.campaignId, { status: 'failed' });
          } finally {
            await store.releaseCampaignWorkerLease?.(campaign.campaignId, workerId).catch(() => {});
          }
        }
        const running = campaigns.filter((c) => c.status === 'running' && !c.isSample && !c.isArchived);
        runningCount += running.length;
        for (const campaign of running) {
          const lease = await store.acquireCampaignWorkerLease?.(campaign.campaignId, workerId, workerLeaseMs);
          if (!lease) continue;
          try {
            await processRunningCampaign(campaign);
          } catch (err) {
            lastDialError = err?.message || 'Campaign dialer tick error';
            console.warn(`[CAMPAIGN DIALER] Campaign ${campaign.campaignId} tick error: ${lastDialError}`);
          } finally {
            await store.releaseCampaignWorkerLease?.(campaign.campaignId, workerId).catch(() => {});
          }
        }
      };
      if (typeof store.forEachCompany === 'function') await store.forEachCompany(scan);
      else await scan();
      return { ok: true, runningCount };
    } finally {
      tickInFlight = false;
    }
  }

  function startWorker({ store: nextStore } = {}) {
    if (nextStore) store = nextStore;
    if (workerRunning) return;
    workerRunning = true;
    // Run first tick shortly after startup/launch, then every `tickIntervalMs`
    const initial = setTimeout(() => {
      if (workerRunning) tickOnce().catch(() => {});
    }, 2000);
    initial.unref?.();
    workerTimer = setInterval(() => {
      if (workerRunning) tickOnce().catch(() => {});
    }, tickIntervalMs);
    workerTimer.unref?.();
  }

  function stopWorker() {
    workerRunning = false;
    if (workerTimer) {
      clearInterval(workerTimer);
      workerTimer = null;
    }
  }

  const manager = {
    setStore(nextStore) {
      if (nextStore) store = nextStore;
    },

    startWorker,
    stopWorker,
    tickOnce,

    getStatus: () => ({
      mode: store?.getMode?.()?.mode === 'mongodb' ? 'mongodb-persistent' : 'local-persistent',
      persistent: true,
      autoDialerActive: workerRunning,
      dialGapSeconds: Math.round(dialGapMs / 1000),
      lastTickAt,
      lastDialError
    }),

    async close() {
      stopWorker();
    },

    async inspectAudience(campaignInput) {
      const campaign = typeof campaignInput === 'string' ? await store.getCampaign(campaignInput) : campaignInput;
      if (!campaign) {
        const err = new Error('Campaign not found.');
        err.statusCode = 404;
        throw err;
      }
      const settings = await store.getSettings();
      const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
      const telephony = getTelephonyStatus(providerConfig, settings);
      const allLeads = await store.listLeads({ includeArchived: true });
      const leadMap = new Map(allLeads.map((l) => [l.leadId, l]));
      const workingDays = Array.isArray(campaign.workingDays)
        ? campaign.workingDays
        : (settings?.callingHours?.workingDays || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
      const withinHours = isWithinCallingHours(campaign.callingHoursStart, campaign.callingHoursEnd, campaign.timezone || settings?.callingHours?.timezone, new Date(), workingDays, settings?.callingHours || {});
      const contacts = await readOutboundContacts(store, {}).catch(() => null);
      const context = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
      const companyRecord = context?.companyId ? store.registry?.getRecord(context.companyId) : null;
      const legacyCutoffMs = Date.parse(companyRecord?.profile?.initialized?.legacyArchivedAt || '');
      const rows = [];
      const seenLeadIds = new Set();
      const seenPhones = new Set();
      let duplicateSkipped = 0;

      for (const leadId of campaign.leadIds || []) {
        if (seenLeadIds.has(leadId)) {
          duplicateSkipped += 1;
          rows.push({ leadId, status: 'duplicate', eligible: false, reason: 'Duplicate contact selection.' });
          continue;
        }
        seenLeadIds.add(leadId);

        const lead = leadMap.get(leadId);
        if (!lead) {
          rows.push({ leadId, status: 'blocked_missing_contact', eligible: false, reason: 'Contact is no longer available in this company workspace.' });
          continue;
        }
        const normalizedPhone = normalizePhoneNumber(lead.normalizedPhone || lead.phone);
        const hasValidPhone = isValidPhoneNumber(normalizedPhone);
        if (hasValidPhone && seenPhones.has(normalizedPhone)) {
          duplicateSkipped += 1;
          rows.push({ leadId, leadName: lead.name, leadPhone: lead.phone, status: 'duplicate', eligible: false, reason: 'Another selected contact has the same phone number.' });
          continue;
        }
        if (hasValidPhone) seenPhones.add(normalizedPhone);

        let status = 'queued';
        let reason = '';
        if (lead.archived) {
          status = 'blocked_missing_contact';
          reason = 'Archived contacts cannot be included in a live campaign.';
        } else if (!hasValidPhone) {
          status = 'blocked_invalid_phone';
          reason = 'Missing or invalid phone number — update the contact before calling.';
        } else {
          const permission = contacts ? getOutboundContactPermission(contacts, normalizedPhone, lead) : null;
          if (!permission) {
            status = 'blocked_no_consent';
            reason = 'Outbound permission records could not be checked.';
          } else if (permission.optOutStatus || permission.customerConflict) {
            status = 'blocked_dnc';
            reason = permission.customerConflict
              ? 'Conflicting customer phone details require review before calling.'
              : 'A company contact record contains a Do Not Call request or revoked permission.';
          } else if ((campaign.requireExplicitConsent || config.outboundRequireDocumentedConsent) && !permission.consentOnFile) {
            status = 'blocked_no_consent';
            reason = 'Documented calling permission is required before automated dialing.';
          } else if (normalizedPhone === normalizePhoneNumber(telephony.agentPhoneNumber)) {
            status = 'blocked_invalid_phone';
            reason = 'The customer phone matches the configured company calling number.';
          } else if (Number.isFinite(legacyCutoffMs)
              && Date.parse(lead.createdAt || '') < legacyCutoffMs
              && !(['confirmed', 'renewed'].includes(permission.latest?.action)
                && Date.parse(permission.latest?.recordedAt || '') >= legacyCutoffMs)) {
            status = 'blocked_no_consent';
            reason = 'This contact’s permission predates the current company profile; record fresh company-specific permission.';
          } else {
            if (!telephony.telephonyReady) {
              status = 'blocked_no_telephony';
              reason = 'The calling provider has not passed live outbound verification.';
            }
          }
        }

        rows.push({ leadId: lead.leadId, leadName: lead.name, leadPhone: lead.phone, status, eligible: status === 'queued', reason });
      }

      return {
        campaign,
        rows,
        withinHours,
        telephonyReady: telephony.telephonyReady,
        provider: { provider: telephony.provider, mode: telephony.mode, verified: telephony.verified, outboundReady: telephony.outboundReady },
        summary: {
          selected: rows.length,
          eligible: rows.filter((row) => row.eligible).length,
          blocked: rows.filter((row) => !row.eligible && row.status !== 'duplicate').length,
          duplicateSkipped,
          queued: rows.filter((row) => row.eligible).length,
          blockedDnc: rows.filter((row) => row.status === 'blocked_dnc').length,
          blockedConsent: rows.filter((row) => row.status === 'blocked_no_consent').length,
          blockedPhone: rows.filter((row) => row.status === 'blocked_invalid_phone').length,
          telephonyBlocked: rows.filter((row) => row.status === 'blocked_no_telephony').length,
          queueEngine: mode
        }
      };
    },

    async inspectCampaignAudience(campaignId) {
      return this.inspectAudience(campaignId);
    },

    async prepareCampaignExecution(campaignId) {
      await checkExecution();
      const campaign = await store.getCampaign(campaignId);
      if (!campaign) {
        const err = new Error('Campaign not found.');
        err.statusCode = 404;
        throw err;
      }
      if (campaign.isArchived) {
        const err = new Error('Archived campaigns cannot be launched. Create a new campaign with a current approved script.');
        err.statusCode = 409;
        throw err;
      }
      if (typeof store.companyContext === 'function') {
        const approved = await approvedScriptForCurrentCompany();
        if (!approved || approved.versionId !== campaign.scriptVersionId) {
          const err = new Error('Select the current approved company script before starting this campaign.');
          err.statusCode = 409;
          err.code = 'COMPANY_SCRIPT_NOT_APPROVED';
          throw err;
        }
        if (!await isCampaignServiceApproved(campaign)) {
          const err = new Error('Select a confirmed service from this company’s service catalog before starting the campaign.');
          err.statusCode = 409;
          err.code = 'COMPANY_SERVICE_NOT_APPROVED';
          throw err;
        }
      }
      const existingQueue = await store.listQueueItems(campaignId);
      if (campaign.status === 'running') {
        return { campaign, queueItems: existingQueue, telephonyReady: null, summary: { ...summarizeQueueItems(existingQueue, campaign.stats), idempotent: true, queueEngine: mode } };
      }
      if (existingQueue.some((item) => Number(item.attempts) > 0 || item.callId || item.status === 'in_progress' || item.status === 'completed')) {
        const err = new Error('This campaign already has call attempts. Use Resume to continue its existing queue.');
        err.statusCode = 409;
        throw err;
      }
      const inspection = await this.inspectCampaignAudience(campaignId);
      const queueItems = inspection.rows
        .filter((row) => row.leadId && row.status !== 'duplicate')
        .map((row) => ({
          itemId: `cqi-${randomUUID().slice(0, 8)}`,
          campaignId,
          leadId: row.leadId,
          leadName: row.leadName || '',
          leadPhone: row.leadPhone || '',
          status: row.status,
          attempts: 0,
          lastAttemptAt: '',
          nextAttemptAt: '',
          callId: '',
          attemptId: '',
          callOutcome: '',
          errorReason: row.reason || '',
          createdAt: new Date().toISOString()
        }));
      const queuedCount = queueItems.filter((item) => item.status === 'queued').length;
      const dncSkipped = queueItems.filter((item) => item.status === 'blocked_dnc').length;
      const consentSkipped = queueItems.filter((item) => item.status === 'blocked_no_consent').length;
      const invalidPhoneSkipped = queueItems.filter((item) => item.status === 'blocked_invalid_phone').length;
      const telephonyBlocked = queueItems.filter((item) => item.status === 'blocked_no_telephony').length;
      await store.replaceCampaignQueue(campaignId, queueItems);
      const nextStatus = queuedCount > 0 ? 'running' : 'paused';
      const updated = await store.updateCampaign(campaignId, {
        status: nextStatus,
        stats: {
          total: queueItems.length,
          queued: queuedCount,
          inProgress: 0,
          completed: campaign.stats?.completed || 0,
          failed: telephonyBlocked + consentSkipped + invalidPhoneSkipped,
          hotLeads: campaign.stats?.hotLeads || 0,
          dncSkipped
        }
      });

      // Kick off the first dial promptly when the auto-dialer worker is active
      if (nextStatus === 'running' && workerRunning) {
        const kick = setTimeout(() => tickOnce().catch(() => {}), 500);
        kick.unref?.();
      }

      return {
        campaign: updated,
        queueItems,
        withinCallingHours: inspection.withinHours,
        telephonyReady: inspection.telephonyReady,
        summary: {
          total: queueItems.length,
          queued: queuedCount,
          dncSkipped,
          consentSkipped,
          invalidPhoneSkipped,
          duplicateSkipped: inspection.summary.duplicateSkipped,
          telephonyBlocked,
          queueEngine: mode,
          withinCallingHours: inspection.withinHours
        }
      };
    },

    async resumeCampaign(campaignId) {
      await checkExecution();
      const existing = await store.getCampaign(campaignId);
      if (!existing) {
        const err = new Error('Campaign not found.');
        err.statusCode = 404;
        throw err;
      }
      if (existing.status === 'cancelled') {
        const err = new Error('Cancelled campaigns cannot be resumed. Duplicate or create a new campaign instead.');
        err.statusCode = 400;
        throw err;
      }
      if (existing.isArchived) {
        const err = new Error('Archived campaigns cannot be resumed. Create a new campaign with the current approved script.');
        err.statusCode = 409;
        throw err;
      }
      const approved = await approvedScriptForCurrentCompany();
      if (typeof store.companyContext === 'function' && (!approved || approved.versionId !== existing.scriptVersionId || !await isCampaignServiceApproved(existing))) {
        const err = new Error('This campaign no longer matches the company’s approved script and service configuration. Update or create a new campaign before resuming.');
        err.statusCode = 409;
        throw err;
      }
      const items = await store.listQueueItems(campaignId);
      if (items.length === 0 || items.every((item) => Number(item.attempts) === 0 && !item.callId && String(item.status).startsWith('blocked_'))) {
        return this.prepareCampaignExecution(campaignId);
      }
      const settings = await store.getSettings();
      const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
      const telephony = getTelephonyStatus(providerConfig, settings);
      const queuedCount = items.filter((i) => i.status === 'queued').length;
      if (!telephony.telephonyReady || queuedCount === 0) {
        const paused = await store.updateCampaign(campaignId, { status: 'paused' });
        return {
          campaign: paused,
          queueItems: items,
          telephonyReady: telephony.telephonyReady,
          resumed: false,
          summary: {
            total: items.length,
            queued: queuedCount,
            queueEngine: mode
          }
        };
      }
      const running = await store.updateCampaign(campaignId, { status: 'running' });
      if (workerRunning) {
        const kick = setTimeout(() => tickOnce().catch(() => {}), 500);
        kick.unref?.();
      }
      return {
        campaign: running,
        queueItems: items,
        telephonyReady: telephony.telephonyReady,
        resumed: true,
        summary: {
          total: items.length,
          queued: queuedCount,
          queueEngine: mode
        }
      };
    },

    async cancelCampaign(campaignId) {
      const existing = await store.getCampaign(campaignId);
      if (!existing) {
        const err = new Error('Campaign not found.');
        err.statusCode = 404;
        throw err;
      }
      await store.cancelCampaignQueue(campaignId);
      const items = await store.listQueueItems(campaignId);
      const updated = await store.updateCampaign(campaignId, {
        status: 'cancelled',
        stats: summarizeQueueItems(items, existing.stats)
      });
      return { campaign: updated, queueItems: items };
    }
  };
  managerRef = manager;
  return manager;
}
