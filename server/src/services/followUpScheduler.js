import { runForAllCompanies } from '../db/companies.js';
import { assessOutboundEligibility } from './outboundEligibility.js';
import { initiateSarvamOutboundCall } from './samvaad.js';

/**
 * Processes one persistent backend scheduling pass:
 * 1. Delivers due Follow-up Reminders into the application Notification Centre (never relies on browser timers).
 * 2. Executes explicitly enabled Optional Automated AI Callbacks with strict real-time eligibility,
 *    DNC, calling-hours, duplicate-prevention, and retry-limit checks.
 */
export async function runFollowUpSchedulerTick({ config, store, now = new Date(), initiateCallFn = initiateSarvamOutboundCall } = {}) {
  if (!store?.listFollowUps || !store?.updateFollowUp) {
    return { remindersTriggered: 0, autoCallbacksAttempted: 0, autoCallbacksBlocked: 0 };
  }

  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const all = await store.listFollowUps();

  let remindersTriggered = 0;
  let autoCallbacksAttempted = 0;
  let autoCallbacksBlocked = 0;

  for (const fu of all) {
    if (!['pending', 'scheduled', 'in_progress'].includes(fu.status)) continue;

    // 1. Persistent Follow-up Reminders (Section 18)
    if (
      fu.reminderPreference &&
      fu.reminderPreference !== 'none' &&
      fu.reminderStatus === 'scheduled' &&
      fu.reminderTriggerAtIso
    ) {
      const triggerMs = Date.parse(fu.reminderTriggerAtIso);
      if (Number.isFinite(triggerMs) && triggerMs <= nowMs) {
        const reminderKey = `rem:${fu.followUpId}:${fu.reminderTriggerAtIso}`;
        if (fu.reminderKey !== reminderKey) {
          await store.updateFollowUp(fu.followUpId, {
            reminderStatus: 'sent',
            reminderSentAt: nowIso,
            reminderKey
          });
          await store.createCallEvent?.({
            eventType: 'followup_reminder_triggered',
            source: 'followup_scheduler',
            status: 'processed',
            metadata: {
              followUpId: fu.followUpId,
              leadId: fu.leadId || '',
              assignedExecutive: fu.assignedExecutive || 'Unassigned',
              reminderPreference: fu.reminderPreference,
              scheduledDateIso: fu.scheduledDateIso || '',
              scheduledTime: fu.scheduledTime || ''
            }
          }).catch(() => {});
          remindersTriggered += 1;
        }
      }
    }

    // 2. Optional Automated AI Callback (Section 19 — DISABLED BY DEFAULT!)
    if (
      fu.autoCallbackEnabled === true &&
      fu.method === 'ai_callback' &&
      ['scheduled', 'retry_scheduled'].includes(fu.autoCallbackStatus) &&
      fu.autoCallbackNextRunAtIso
    ) {
      const runMs = Date.parse(fu.autoCallbackNextRunAtIso);
      if (!Number.isFinite(runMs) || runMs > nowMs) continue;

      const maxRetries = Math.min(5, Math.max(0, Number(fu.autoCallbackMaxRetries ?? 2)));
      const currentAttempts = Number(fu.autoCallbackAttempts || 0);
      if (currentAttempts > maxRetries) {
        await store.updateFollowUp(fu.followUpId, {
          autoCallbackStatus: 'failed',
          autoCallbackLastError: `Retry limit (${maxRetries}) exceeded.`
        });
        continue;
      }

      // Immediately validate eligibility right before dialing
      const eligibility = await assessOutboundEligibility({
        config,
        store,
        input: {
          leadId: fu.leadId || '',
          phone: fu.normalizedPhone || fu.phone || ''
        },
        actor: { userId: 'system-followup-scheduler', name: 'Follow-up Auto-Callback', role: 'admin' }
      }).catch((err) => ({
        eligible: false,
        code: err?.code || 'ELIGIBILITY_ERROR',
        reason: err?.message || 'Unable to verify customer calling eligibility.'
      }));

      const history = Array.isArray(fu.autoCallbackHistory) ? [...fu.autoCallbackHistory] : [];

      if (!eligibility.eligible) {
        const code = String(eligibility.code || '').toUpperCase();
        if (code === 'OUTSIDE_CALLING_HOURS') {
          // Defer gently without consuming a retry or dialing outside hours
          const deferredIso = new Date(nowMs + 30 * 60_000).toISOString();
          await store.updateFollowUp(fu.followUpId, {
            autoCallbackNextRunAtIso: deferredIso,
            autoCallbackLastError: 'Deferred: outside permitted calling hours.',
            autoCallbackHistory: [
              ...history.slice(-9),
              { at: nowIso, status: 'deferred_calling_hours', detail: eligibility.reason || 'Outside calling hours' }
            ]
          });
        } else {
          await store.updateFollowUp(fu.followUpId, {
            autoCallbackStatus: 'blocked',
            autoCallbackEnabled: false,
            autoCallbackLastError: eligibility.reason || `Blocked (${code})`,
            autoCallbackHistory: [
              ...history.slice(-9),
              { at: nowIso, status: 'blocked', code, detail: eligibility.reason || 'Customer not eligible for automated calling' }
            ]
          });
          autoCallbacksBlocked += 1;
        }
        continue;
      }

      // Atomic lock: mark in_progress before dialing to prevent duplicate execution
      await store.updateFollowUp(fu.followUpId, {
        autoCallbackStatus: 'in_progress',
        autoCallbackAttempts: currentAttempts + 1,
        autoCallbackLastError: '',
        autoCallbackHistory: [
          ...history.slice(-9),
          { at: nowIso, status: 'initiating', attemptNumber: currentAttempts + 1 }
        ]
      });

      try {
        const callRes = await initiateCallFn({
          config,
          store,
          input: {
            leadId: fu.leadId || '',
            followUpId: fu.followUpId,
            phone: fu.leadId ? '' : (fu.normalizedPhone || fu.phone || ''),
            customerName: fu.customerName || '',
            scriptId: fu.autoCallbackScriptId || ''
          },
          actor: { userId: 'system-followup-scheduler', name: 'Follow-up Auto-Callback', role: 'admin' }
        });
        const latest = await store.getFollowUp(fu.followUpId);
        const latestHist = Array.isArray(latest?.autoCallbackHistory) ? latest.autoCallbackHistory : [];
        await store.updateFollowUp(fu.followUpId, {
          autoCallbackStatus: 'in_progress',
          autoCallbackHistory: [
            ...latestHist.slice(-9),
            { at: new Date().toISOString(), status: 'initiated', callId: callRes?.call?.callId || '' }
          ]
        });
        autoCallbacksAttempted += 1;
      } catch (err) {
        const nextAttemptCount = currentAttempts + 1;
        const canRetry = nextAttemptCount <= maxRetries && !['DNC_BLOCKED', 'CONSENT_REVOKED', 'PROVIDER_CALL_RESTRICTED'].includes(String(err?.code || ''));
        const retryIso = canRetry ? new Date(Date.now() + 30 * 60_000).toISOString() : '';
        const latest = await store.getFollowUp(fu.followUpId);
        const latestHist = Array.isArray(latest?.autoCallbackHistory) ? latest.autoCallbackHistory : [];
        await store.updateFollowUp(fu.followUpId, {
          autoCallbackStatus: canRetry ? 'retry_scheduled' : 'failed',
          autoCallbackNextRunAtIso: retryIso,
          autoCallbackLastError: err?.message || 'Automated callback initiation failed.',
          autoCallbackHistory: [
            ...latestHist.slice(-9),
            { at: new Date().toISOString(), status: canRetry ? 'retry_scheduled' : 'failed', error: err?.message || 'Dial failed' }
          ]
        });
      }
    }
  }

  return { remindersTriggered, autoCallbacksAttempted, autoCallbacksBlocked };
}

export function startFollowUpScheduler({ config, store, intervalMs = 30_000 } = {}) {
  let stopped = false;
  let running = false;

  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      await runForAllCompanies(store, () => runFollowUpSchedulerTick({ config, store }));
    } catch (err) {
      console.warn(`[FOLLOWUP SCHEDULER] tick error: ${err?.message || 'unknown'}`);
    } finally {
      running = false;
    }
  };

  const startupTimer = setTimeout(() => { void tick(); }, 8_000);
  startupTimer.unref?.();
  const intervalTimer = setInterval(() => { void tick(); }, Math.max(5_000, intervalMs));
  intervalTimer.unref?.();

  return {
    tick,
    stop() {
      stopped = true;
      clearTimeout(startupTimer);
      clearInterval(intervalTimer);
    }
  };
}
