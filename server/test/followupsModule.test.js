import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createDataStore } from '../src/db/store.js';
import { createApp } from '../src/app.js';
import {
  buildFollowUpOutboundContext,
  createOrUpdateFollowUpFromCallSummary,
  createOrUpdateFollowUpFromTransfer,
  parseRelativeCallbackRequest,
  reconcileFollowUpAfterCall
} from '../src/services/followUpService.js';
import { runFollowUpSchedulerTick } from '../src/services/followUpScheduler.js';

function makeConfig(tmpDir) {
  return {
    nodeEnv: 'test',
    isProd: false,
    isTest: true,
    port: 0,
    host: '127.0.0.1',
    clientOrigin: 'http://localhost:5173',
    clientOrigins: ['http://localhost:5173'],
    jwtSecret: 'test-followups-secret-1234567890',
    mongodbUri: '',
    sarvamApiKey: '',
    samvaadApiKey: '',
    n8nWebhookUrl: '',
    n8nWebhookSecret: '',
    recordingsDir: path.join(tmpDir, 'recordings'),
    recordingConsentRequired: true,
    callingHoursStart: '09:00',
    callingHoursEnd: '20:00'
  };
}

async function createTestServer() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm2w-followups-test-'));
  const config = makeConfig(tmpDir);
  const store = await createDataStore(config, {
    forceLocalStore: true,
    dataFilePath: path.join(tmpDir, 'db.json')
  });
  const queueManager = {
    getStatus: () => ({ mode: 'in-memory', running: false }),
    close: async () => {}
  };
  const { httpServer } = createApp({ config, store, queueManager, companyStoreOptions: { forceLocalStore: true }, companyDataDir: path.join(tmpDir, 'co') });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // Register admin & agent
  const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Sumit Admin', email: 'admin@m2w.test', password: 'Password123!' })
  });
  const setupJson = await setupRes.json();
  const adminToken = setupJson.token;
  return {
    baseUrl,
    store,
    config,
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    async close() {
      await new Promise((r) => httpServer.close(r));
      await store.close();
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  };
}

test('parseRelativeCallbackRequest resolves Hindi/Hinglish/English timing in IST without fabricating unconfirmed times', () => {
  // Reference: Wednesday 2026-11-25 14:00 IST (08:30Z)
  const refIso = '2026-11-25T08:30:00.000Z';

  const kalMorning = parseRelativeCallbackRequest({ statement: 'Kal morning mein call karna', referenceDateIso: refIso });
  assert.equal(kalMorning.scheduledDateIso, '2026-11-26');
  assert.equal(kalMorning.preferredTimeWindow, 'morning');
  assert.equal(kalMorning.scheduledTime, '');
  assert.equal(kalMorning.timeConfirmed, false);
  assert.equal(kalMorning.dateNeedsReview, true);
  assert.equal(kalMorning.originalCustomerStatement, 'Kal morning mein call karna');

  // Ambiguous AM/PM ("11 baje" without morning/night context)
  const sundayAmbiguous = parseRelativeCallbackRequest({ statement: 'Sunday ko 11 baje baat karna', referenceDateIso: refIso });
  assert.equal(sundayAmbiguous.scheduledDateIso, '2026-11-29');
  assert.equal(sundayAmbiguous.scheduledTime, '');
  assert.equal(sundayAmbiguous.timeConfirmed, false);
  assert.equal(sundayAmbiguous.dateNeedsReview, true);

  // Explicit morning context confirms 11:00 AM
  const sundayMorning = parseRelativeCallbackRequest({ statement: 'Sunday subah 11 baje baat karna', referenceDateIso: refIso });
  assert.equal(sundayMorning.scheduledDateIso, '2026-11-29');
  assert.equal(sundayMorning.scheduledTime, '11:00');
  assert.equal(sundayMorning.timeConfirmed, true);

  // Today evening 5 PM
  const todayEvening = parseRelativeCallbackRequest({ statement: 'Aaj sham 5 baje call karein', referenceDateIso: refIso });
  assert.equal(todayEvening.scheduledDateIso, '2026-11-25');
  assert.equal(todayEvening.scheduledTime, '17:00');
  assert.equal(todayEvening.timeConfirmed, true);
  assert.ok(todayEvening.scheduledAtIso);

  // Empty statement -> unscheduled
  const empty = parseRelativeCallbackRequest({ statement: '', referenceDateIso: refIso });
  assert.equal(empty.scheduledDateIso, '');
  assert.equal(empty.timeConfirmed, false);
});

test('Follow-ups API: schedule, duplicate guard, tabs/counts, calendar, reschedule, complete+chain, reopen, cancel, bulk, export, and customer profile sync', async () => {
  const srv = await createTestServer();
  try {
    await srv.store.clearSampleData();

    // Create two leads (one active, one DNC)
    const leadRes = await fetch(`${srv.baseUrl}/api/leads`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        name: 'Aarav Mehta',
        phone: '+919829400111',
        project: 'Bambora Farms',
        budget: '85 lakh',
        classification: 'HOT'
      })
    }).then((r) => r.json());
    const lead = leadRes.lead;

    const dncLeadRes = await fetch(`${srv.baseUrl}/api/leads`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        name: 'Opted Out Buyer',
        phone: '+919829400222',
        doNotCall: true,
        classification: 'DO_NOT_CALL'
      })
    }).then((r) => r.json());
    const dncLead = dncLeadRes.lead;

    // 1. Schedule a follow-up (today IST) — defaults autoCallbackEnabled to false
    const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const futureDate = '2099-05-10';
    const pastDate = '2026-01-10';

    const createRes = await fetch(`${srv.baseUrl}/api/followups`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        leadId: lead.leadId,
        serviceInterest: 'Custom Software Development',
        category: 'Proposal follow-up',
        reason: 'Discuss plot availability and brochure',
        followUpType: 'pricing_discussion',
        scheduledDateIso: futureDate,
        scheduledTime: '11:30',
        assignedExecutive: 'Sumit Admin',
        reminderPreference: '15m',
        notes: 'Customer asked for corner plot layout'
      })
    });
    assert.equal(createRes.status, 201);
    const { followUp: fu1 } = await createRes.json();
    assert.equal(fu1.status, 'scheduled');
    assert.equal(fu1.autoCallbackEnabled, false);
    assert.equal(fu1.timeConfirmed, true);
    assert.equal(fu1.schedulingState, 'upcoming');
    assert.equal(fu1.serviceInterest, 'Custom Software Development');
    assert.equal(fu1.category, 'Proposal follow-up');

    // Duplicate open task for same customer + project + purpose + date returns 409 DUPLICATE_FOLLOWUP
    const dupRes = await fetch(`${srv.baseUrl}/api/followups`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        leadId: lead.leadId,
        reason: 'Duplicate click',
        followUpType: 'pricing_discussion',
        scheduledDateIso: futureDate,
        scheduledTime: '11:30'
      })
    });
    assert.equal(dupRes.status, 409);
    const dupBody = await dupRes.json();
    assert.equal(dupBody.code, 'DUPLICATE_FOLLOWUP');

    // Cannot enable Automatic AI Callback on DNC customer
    const dncAutoRes = await fetch(`${srv.baseUrl}/api/followups`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        leadId: dncLead.leadId,
        reason: 'Should block auto callback',
        method: 'ai_callback',
        scheduledDateIso: futureDate,
        scheduledTime: '14:00',
        autoCallbackEnabled: true
      })
    });
    assert.equal(dncAutoRes.status, 409);

    // Create an overdue task + an unscheduled senior executive callback
    const overdueRes = await fetch(`${srv.baseUrl}/api/followups`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        leadId: lead.leadId,
        reason: 'Missed callback slot',
        followUpType: 'customer_callback',
        scheduledDateIso: pastDate,
        scheduledTime: '',
        allowDuplicate: true
      })
    }).then((r) => r.json());
    const fuOverdue = overdueRes.followUp;
    assert.equal(fuOverdue.schedulingState, 'overdue');
    assert.equal(fuOverdue.timeConfirmed, false);

    const execRes = await fetch(`${srv.baseUrl}/api/followups`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        leadId: lead.leadId,
        reason: 'Senior advisor rate approval',
        followUpType: 'senior_executive_callback',
        scheduledDateIso: '',
        allowDuplicate: true
      })
    }).then((r) => r.json());
    const fuExec = execRes.followUp;
    assert.equal(fuExec.schedulingState, 'unscheduled');
    assert.equal(fuExec.priority, 'high');
    assert.equal(fuExec.needsAttention, true);

    // Verify list counts & tabs without double counting
    const listAll = await fetch(`${srv.baseUrl}/api/followups?tab=needs_attention&limit=10`, { headers: srv.headers }).then((r) => r.json());
    assert.equal(listAll.summary.upcoming, 1);
    assert.equal(listAll.summary.overdue, 1);
    assert.equal(listAll.summary.unscheduled, 1);
    assert.equal(listAll.summary.seniorExecutive, 1);
    assert.equal(listAll.summary.needsAttention, 2); // fuOverdue + fuExec (not fu1 upcoming!)
    assert.equal(listAll.followUps.length, 2);

    const serviceFilter = await fetch(`${srv.baseUrl}/api/followups?serviceInterest=Custom%20Software%20Development`, { headers: srv.headers }).then((r) => r.json());
    assert.ok(serviceFilter.followUps.some((task) => task.followUpId === fu1.followUpId));

    // Verify Calendar feed separates timed, dateOnly, and unscheduled
    const cal = await fetch(`${srv.baseUrl}/api/followups/calendar`, { headers: srv.headers }).then((r) => r.json());
    assert.equal(cal.timedEvents.length, 1);
    assert.equal(cal.dateOnlyEvents.length, 1);
    assert.equal(cal.unscheduledQueue.length, 1);

    // Reschedule in place (preserves history & does not create duplicate)
    const resched = await fetch(`${srv.baseUrl}/api/followups/${fuOverdue.followUpId}/reschedule`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        scheduledDateIso: todayIst,
        scheduledTime: '16:00',
        reason: 'Customer asked for afternoon slot',
        note: 'Confirmed via WhatsApp'
      })
    }).then((r) => r.json());
    assert.equal(resched.followUp.scheduledDateIso, todayIst);
    assert.equal(resched.followUp.timeConfirmed, true);
    assert.equal(resched.followUp.rescheduleHistory.length, 1);

    // Complete with chained next follow-up (does NOT overwrite lead interest or mark converted!)
    const comp = await fetch(`${srv.baseUrl}/api/followups/${fu1.followUpId}/complete`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        completionOutcome: 'information_provided',
        completionNotes: 'Shared verified brochure and plot layout',
        scheduleNext: true,
        nextScheduledDateIso: '2099-05-15',
        nextScheduledTime: '12:00',
        nextReason: 'Confirm weekend site visit'
      })
    }).then((r) => r.json());
    assert.equal(comp.followUp.status, 'completed');
    assert.equal(comp.followUp.completionOutcome, 'information_provided');
    assert.ok(comp.nextFollowUp?.followUpId);

    // Verify customer profile synchronization & lead interest preserved
    const profileRes = await fetch(`${srv.baseUrl}/api/leads/${lead.leadId}`, { headers: srv.headers }).then((r) => r.json());
    assert.equal(profileRes.lead.classification, 'HOT');
    assert.ok(profileRes.followUps.length >= 4);
    assert.ok(profileRes.followUpSummary.latestCompletedFollowUp);

    // Reopen completed task
    const reopen = await fetch(`${srv.baseUrl}/api/followups/${fu1.followUpId}/reopen`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ reopenReason: 'Customer had one more question' })
    }).then((r) => r.json());
    assert.equal(reopen.followUp.status, 'scheduled');

    // Bulk assign + CSV export
    const bulkRes = await fetch(`${srv.baseUrl}/api/followups/bulk`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        followUpIds: [fu1.followUpId, fuExec.followUpId],
        action: 'assign_executive',
        assignedExecutive: 'Sumit Admin'
      })
    }).then((r) => r.json());
    assert.equal(bulkRes.updatedCount, 2);

    const csvRes = await fetch(`${srv.baseUrl}/api/followups/export?ids=${fu1.followUpId}`, { headers: srv.headers });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.match(csvText, /Customer Name,Phone Number,Project/);
    assert.match(csvText, /Aarav Mehta/);

    // Dashboard Analytics overview uses authoritative FollowUp counts
    const analytics = await fetch(`${srv.baseUrl}/api/analytics/overview`, { headers: srv.headers }).then((r) => r.json());
    assert.ok(analytics.combined.pendingFollowupTasks >= 3);
    assert.equal(analytics.combined.followupsNeeded, analytics.combined.pendingFollowupTasks);
  } finally {
    await srv.close();
  }
});

test('AI follow-up extraction, idempotency, transfer sync, unanswered-call protection, cross-customer context guard, and persistent scheduler', async () => {
  const srv = await createTestServer();
  try {
    await srv.store.clearSampleData();
    const leadA = await srv.store.createLead({
      name: 'Riya Kapoor',
      phone: '+919829400333',
      normalizedPhone: '+919829400333',
      project: 'Bambora Farms',
      budget: '90 lakh',
      classification: 'WARM'
    });
    const leadB = await srv.store.createLead({
      name: 'Other Customer',
      phone: '+919829400444',
      normalizedPhone: '+919829400444',
      project: 'Other Project'
    });

    // 1. Incomplete transcript MUST NOT create a follow-up
    const skipped = await createOrUpdateFollowUpFromCallSummary({
      store: srv.store,
      call: { callId: 'call-partial-1', startedAt: '2026-11-25T08:00:00.000Z' },
      summaryDoc: { callId: 'call-partial-1', analysisStatus: 'Transcript Unavailable' },
      structuredLeadData: { sales: { callbackRequested: true, interestLevel: 'UNKNOWN' }, property: {}, customer: {} },
      lead: leadA
    });
    assert.equal(skipped, null);

    // 2. Genuine callback extraction is idempotent across repeated calls
    const extractedPayload = {
      store: srv.store,
      call: { callId: 'call-riya-1', startedAt: '2026-11-25T08:00:00.000Z' },
      summaryDoc: { callId: 'call-riya-1', analysisStatus: 'Summary Ready', summaryText: 'Customer asked for callback tomorrow morning.' },
      structuredLeadData: {
        sales: {
          callbackRequested: true,
          preferredCallbackDateTime: 'Kal morning mein call karna',
          interestLevel: 'HOT',
          doNotCall: false
        },
        property: {},
        customer: { customerName: 'Riya Kapoor', phone: '+919829400333' }
      },
      lead: leadA
    };
    const fuFirst = await createOrUpdateFollowUpFromCallSummary(extractedPayload);
    const fuSecond = await createOrUpdateFollowUpFromCallSummary(extractedPayload);
    assert.ok(fuFirst?.followUpId);
    assert.equal(fuFirst.followUpId, fuSecond.followUpId);
    assert.equal(fuFirst.scheduledDateIso, '2026-11-26');
    assert.equal(fuFirst.preferredTimeWindow, 'morning');
    assert.equal(fuFirst.timeConfirmed, false);

    // 3. Cross-customer outbound context guard refuses to leak Riya's context onto leadB!
    const validCtx = buildFollowUpOutboundContext({ followUp: fuFirst, lead: leadA });
    assert.ok(validCtx);
    assert.equal(validCtx.agentVariables.followup_context, 'true');
    assert.match(validCtx.contextualGreeting, /Bambora Farms/);

    const leakedCtx = buildFollowUpOutboundContext({ followUp: fuFirst, lead: leadB });
    assert.equal(leakedCtx, null);

    // 4. Unanswered follow-up call MUST NOT mark follow-up completed!
    const reconciledNoAnswer = await reconcileFollowUpAfterCall({
      store: srv.store,
      call: { callId: 'out-attempt-1', followUpId: fuFirst.followUpId, status: 'no_answer', durationSeconds: 0, startedAt: '2026-11-26T05:00:00.000Z' }
    });
    assert.notEqual(reconciledNoAnswer.status, 'completed');
    assert.equal(reconciledNoAnswer.attempts.length, 1);
    assert.equal(reconciledNoAnswer.attempts[0].outcome, 'No answer');

    // 5. Failed transfer creates high-priority senior executive callback; connected transfer resolves it
    const trFu = await createOrUpdateFollowUpFromTransfer({
      store: srv.store,
      transfer: {
        transferId: 'tr-test-1',
        callId: 'call-riya-1',
        customerName: 'Riya Kapoor',
        customerPhone: '+919829400333',
        transferStatus: 'no_answer',
        callbackRequired: true,
        callbackStatus: 'pending',
        transferTriggerReason: 'Pricing approval needed'
      },
      lead: leadA
    });
    assert.equal(trFu.followUpType, 'senior_executive_callback');
    assert.equal(trFu.priority, 'high');

    const trConnected = await createOrUpdateFollowUpFromTransfer({
      store: srv.store,
      transfer: {
        transferId: 'tr-test-1',
        transferStatus: 'connected_to_executive',
        callbackRequired: false,
        transferConnectedAt: '2026-11-26T06:00:00.000Z'
      },
      lead: leadA
    });
    assert.equal(trConnected.status, 'completed');

    // 6. Persistent Reminder Scheduler triggers due reminder ONCE (no duplicates on second tick)
    const dueFu = await srv.store.createFollowUp({
      leadId: leadA.leadId,
      customerName: 'Riya Kapoor',
      phone: '+919829400333',
      normalizedPhone: '+919829400333',
      reason: 'Reminder test',
      status: 'scheduled',
      scheduledDateIso: '2026-11-25',
      scheduledTime: '15:00',
      scheduledAtIso: '2026-11-25T09:30:00.000Z',
      timeConfirmed: true,
      reminderPreference: '15m',
      reminderTriggerAtIso: '2026-11-25T09:15:00.000Z',
      reminderStatus: 'scheduled',
      assignedExecutive: 'Sumit Admin'
    });

    const tick1 = await runFollowUpSchedulerTick({
      config: srv.config,
      store: srv.store,
      now: new Date('2026-11-25T09:20:00.000Z')
    });
    assert.equal(tick1.remindersTriggered, 1);

    const tick2 = await runFollowUpSchedulerTick({
      config: srv.config,
      store: srv.store,
      now: new Date('2026-11-25T09:25:00.000Z')
    });
    assert.equal(tick2.remindersTriggered, 0);

    // Notification Centre exposes the triggered reminder
    const notifs = await fetch(`${srv.baseUrl}/api/notifications`, { headers: srv.headers }).then((r) => r.json());
    assert.ok(notifs.notifications.some((n) => n.category === 'followup_reminder' && n.followUpId === dueFu.followUpId));

    // 7. Customer opting into Do Not Call cancels open follow-ups automatically
    await createOrUpdateFollowUpFromCallSummary({
      store: srv.store,
      call: { callId: 'call-riya-dnc', startedAt: '2026-11-26T09:00:00.000Z' },
      summaryDoc: { callId: 'call-riya-dnc', analysisStatus: 'Summary Ready' },
      structuredLeadData: { sales: { doNotCall: true, interestLevel: 'DO_NOT_CALL' }, property: {}, customer: {} },
      lead: leadA
    });
    const afterDnc = await srv.store.getFollowUp(fuFirst.followUpId);
    assert.equal(afterDnc.status, 'cancelled');
    assert.equal(afterDnc.autoCallbackEnabled, false);
  } finally {
    await srv.close();
  }
});
