import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';

async function createTestServer(overrides = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm2w-ux-test-'));
  const dataFilePath = path.join(tmpDir, 'db.json');
  const config = {
    nodeEnv: 'test',
    isProd: false,
    host: '127.0.0.1',
    port: 0,
    clientOrigin: 'http://localhost:5173',
    sarvamApiKey: '',
    sarvamChatModel: 'sarvam-105b',
    sarvamAnalysisModel: 'sarvam-105b',
    sarvamSttModel: 'saaras:v4',
    sarvamTtsModel: 'bulbul:v4-flash',
    sarvamTtsSpeaker: 'priya',
    mongodbUri: '',
    redisUrl: '',
    jwtSecret: 'test-jwt-secret-key-minimum-32-chars!!',
    jwtSecretFromEnv: true,
    allowDevAuth: true,
    n8nWebhookUrl: '',
    n8nWebhookTestUrl: '',
    n8nFollowupWebhookUrl: '',
    n8nSiteVisitWebhookUrl: '',
    n8nCampaignWebhookUrl: '',
    n8nWebhookSecret: 'test-webhook-secret',
    telephonyProvider: 'sarvam_samvaad',
    telephonyCallerId: '+14155550100',
    samvaadExpectedAppId: 'app-test-voice-001',
    samvaadExpectedDeploymentId: 'deployment-test-001',
    sarvamOrgId: 'org-test',
    sarvamWorkspaceId: 'ws-test',
    samvaadApiKey: '',
    sarvamAnalyticsApiKey: '',
    dataRetentionDays: 90,
    recordingConsentRequired: true,
    ...overrides
  };

  const store = await createDataStore(config, { dataFilePath, forceLocalStore: true });
  const queueManager = await createCampaignQueueManager(config, store);
  const { httpServer } = createApp({ config, store, queueManager });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    store,
    async close() {
      await new Promise((resolve) => httpServer.close(resolve));
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  };
}

async function authHeaders(baseUrl) {
  const res = await fetch(`${baseUrl}/api/auth/dev-session`, { method: 'POST' });
  const json = await res.json();
  return { Authorization: `Bearer ${json.token}`, 'Content-Type': 'application/json' };
}

test('Dashboard analytics separates imported uncontacted leads from contacted cohorts, counts busy/no_answer, and hides technical activity logs', async () => {
  const srv = await createTestServer();
  try {
    await srv.store.clearSampleData();
    // 1. Seed 12 imported uncontacted leads (with default WARM & pending followUpStatus)
    for (let i = 0; i < 12; i += 1) {
      await srv.store.createLead({
        name: `Imported Lead ${i + 1}`,
        phone: `+9198291000${String(i).padStart(2, '0')}`,
        classification: 'WARM',
        followUpStatus: 'pending',
        callDirection: 'manual',
        leadSource: 'csv_import'
      });
    }

    // 2. Seed 2 real contacted leads (1 HOT, 1 WARM) + 1 DNC
    const hotLead = await srv.store.createLead({
      name: 'Rohit Buyer',
      phone: '+919829200001',
      classification: 'HOT',
      followUpStatus: 'pending',
      callDirection: 'inbound',
      leadSource: 'samvaad_webhook'
    });
    const warmLead = await srv.store.createLead({
      name: 'Neha Buyer',
      phone: '+919829200002',
      classification: 'WARM',
      followUpStatus: 'pending',
      callDirection: 'outbound',
      leadSource: 'sarvam_analytics_sync'
    });
    await srv.store.createLead({
      name: 'Opted Out Caller',
      phone: '+919829200003',
      classification: 'DO_NOT_CALL',
      doNotCall: true
    });

    // 3. Seed 4 real telecom calls (2 completed, 1 busy, 1 no_answer) + 1 browser test + 1 duplicate interactionId
    await srv.store.recordOrUpdateCall({
      callId: 'c-in-1',
      interactionId: 'int-1001',
      leadId: hotLead.leadId,
      direction: 'inbound',
      channel: 'samvaad_inbound',
      status: 'completed',
      durationSeconds: 90,
      userPhoneNumber: '+919829200001',
      interestClassification: 'HOT',
      startedAt: '2026-11-20T06:00:00.000Z'
    });
    // Duplicate delivery of same interactionId should NOT inflate count
    await srv.store.recordOrUpdateCall({
      callId: 'c-in-1-dup',
      interactionId: 'int-1001',
      leadId: hotLead.leadId,
      direction: 'inbound',
      channel: 'samvaad_inbound',
      status: 'completed',
      durationSeconds: 90,
      userPhoneNumber: '+919829200001',
      startedAt: '2026-11-20T06:00:00.000Z'
    });
    await srv.store.recordOrUpdateCall({
      callId: 'c-out-2',
      interactionId: 'int-1002',
      leadId: warmLead.leadId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'completed',
      durationSeconds: 150,
      userPhoneNumber: '+919829200002',
      interestClassification: 'WARM',
      startedAt: '2026-11-20T07:00:00.000Z'
    });
    await srv.store.recordOrUpdateCall({
      callId: 'c-out-3',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'busy',
      durationSeconds: 0,
      userPhoneNumber: '+919829200004',
      startedAt: '2026-11-20T08:00:00.000Z'
    });
    await srv.store.recordOrUpdateCall({
      callId: 'c-out-4',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'no_answer',
      durationSeconds: 0,
      userPhoneNumber: '+919829200005',
      startedAt: '2026-11-20T09:00:00.000Z'
    });
    await srv.store.recordOrUpdateCall({
      callId: 'c-mic-test',
      direction: 'inbound',
      channel: 'browser_mic',
      status: 'completed',
      durationSeconds: 400,
      startedAt: '2026-11-20T10:00:00.000Z'
    });

    // Confirmed site visit for Rohit (in the called cohort)
    await srv.store.createAppointment({
      leadId: hotLead.leadId,
      leadName: hotLead.name,
      leadPhone: hotLead.phone,
      requestedTime: '2026-11-22 11:00 AM',
      confirmedDateIso: '2026-11-22',
      confirmedTimeSlot: '11:00 AM - 12:00 PM',
      status: 'confirmed',
      siteVisitConfirmed: true,
      sourceCallId: 'c-in-1'
    });

    // Technical logs that must stay hidden from businessActivities
    await srv.store.logActivity({ type: 'learning_proposal', title: 'Improvement proposal logged (out-123)', detail: 'Internal' });
    await srv.store.logActivity({ type: 'sarvam_oauth', title: 'Verified Sarvam publishing token', detail: 'OAuth' });

    const ov = await srv.store.getAnalyticsOverview();
    const m = ov.combined;

    assert.equal(m.totalCalls, 4);
    assert.equal(m.totalInboundCalls, 1);
    assert.equal(m.totalOutboundCalls, 3);
    assert.equal(m.aiConversationsCompleted, 2);
    assert.equal(m.unsuccessfulCalls, 2);
    assert.equal(m.busyCalls, 1);
    assert.equal(m.noAnswerCalls, 1);
    assert.equal(m.callSuccessRatePct, 50);
    assert.equal(m.avgCallDurationSeconds, 120); // (90 + 150) / 2
    assert.equal(Object.hasOwn(m, 'testSimulationCallsCount'), false);

    // Crucial fix: 12 imported uncontacted leads do NOT inflate Interested Customers or Pending Follow-ups!
    assert.equal(m.interestedCustomers, 2);
    assert.equal(m.hotLeads, 1);
    assert.equal(m.notYetContactedLeads, 12);
    assert.equal(m.followupsNeeded, 2);

    // Funnel uses the exact same called customer cohort (4 -> 2 -> 2 -> 1 -> 1)
    assert.deepEqual(
      m.conversionFunnel.map((s) => s.count),
      [4, 2, 2, 1, 1]
    );
    for (let i = 1; i < m.conversionFunnel.length; i += 1) {
      assert.ok(m.conversionFunnel[i].count <= m.conversionFunnel[i - 1].count);
    }

    // Technical logs excluded from businessActivities
    assert.ok(ov.businessActivities.every((a) => a.type !== 'learning_proposal' && a.type !== 'sarvam_oauth'));
  } finally {
    await srv.close();
  }
});

test('Notifications group repeated transfer callbacks per customer, separate audiences, and support bulk resolution + appointment idempotency', async () => {
  const srv = await createTestServer();
  try {
    const headers = await authHeaders(srv.baseUrl);

    // 3 repeated unresolved transfers for Sumit + 1 distinct customer Ananya
    for (let i = 1; i <= 3; i += 1) {
      await srv.store.upsertTransfer({
        callId: `call-sumit-${i}`,
        interactionId: `int-sumit-${i}`,
        customerName: 'Sumit',
        customerPhone: '+919829300011',
        transferStatus: 'no_answer',
        callbackRequired: true,
        callbackStatus: 'pending',
        transferTriggerReason: 'Customer requested senior executive'
      });
    }
    await srv.store.upsertTransfer({
      callId: 'call-ananya-1',
      interactionId: 'int-ananya-1',
      customerName: 'Ananya',
      customerPhone: '+919829300022',
      transferStatus: 'callback_required',
      callbackRequired: true,
      callbackStatus: 'pending',
      transferTriggerReason: 'Pricing discussion'
    });

    // Duplicate appointment request with same customer + same slot should be idempotent
    const appt1 = await fetch(`${srv.baseUrl}/api/appointments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ leadName: 'Kamlesh', leadPhone: '+919829300033', requestedTime: 'Sunday 11 AM' })
    }).then((r) => r.json());
    const appt2 = await fetch(`${srv.baseUrl}/api/appointments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ leadName: 'Kamlesh', leadPhone: '9829300033', requestedTime: 'Sunday 11 AM' })
    }).then((r) => r.json());
    assert.equal(appt1.appointment.appointmentId, appt2.appointment.appointmentId);

    // Distinct slot for same customer creates a separate appointment
    const appt3 = await fetch(`${srv.baseUrl}/api/appointments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ leadName: 'Kamlesh', leadPhone: '+919829300033', requestedTime: 'Next Wednesday 4 PM' })
    }).then((r) => r.json());
    assert.notEqual(appt1.appointment.appointmentId, appt3.appointment.appointmentId);

    const notifRes = await fetch(`${srv.baseUrl}/api/notifications`, { headers }).then((r) => r.json());
    const transferNotifs = notifRes.notifications.filter((n) => n.category === 'human_transfer');
    assert.equal(transferNotifs.length, 2); // Grouped Sumit + separate Ananya
    const sumitNotif = transferNotifs.find((n) => n.title.includes('Sumit'));
    assert.equal(sumitNotif.groupedCount, 3);
    assert.equal(sumitNotif.transferIds.length, 3);
    assert.equal(sumitNotif.audience, 'business');

    // Resolve Sumit's grouped transfer callbacks in one click
    const resolveRes = await fetch(`${srv.baseUrl}/api/transfers/resolve-group`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ transferIds: sumitNotif.transferIds })
    });
    assert.equal(resolveRes.status, 200);
    assert.equal((await resolveRes.json()).resolvedCount, 3);

    const afterNotif = await fetch(`${srv.baseUrl}/api/notifications`, { headers }).then((r) => r.json());
    const remainingTransfers = afterNotif.notifications.filter((n) => n.category === 'human_transfer');
    assert.equal(remainingTransfers.length, 1);
    assert.ok(remainingTransfers[0].title.includes('Ananya'));
  } finally {
    await srv.close();
  }
});

test('Call History enriches customer names and Leads prevent duplicates when preventDuplicate is enabled', async () => {
  const srv = await createTestServer();
  try {
    await srv.store.clearSampleData();
    const headers = await authHeaders(srv.baseUrl);

    const createdRes = await fetch(`${srv.baseUrl}/api/leads`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Vikram Singh',
        phone: '9829400055',
        classification: 'WARM',
        preventDuplicate: true
      })
    });
    assert.equal(createdRes.status, 201);
    const { lead } = await createdRes.json();

    // Duplicate check with formatted phone returns 409 DUPLICATE_CUSTOMER
    const dupRes = await fetch(`${srv.baseUrl}/api/leads`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Vikram Duplicate',
        phone: '+91 98294 00055',
        preventDuplicate: true
      })
    });
    assert.equal(dupRes.status, 409);
    const dupJson = await dupRes.json();
    assert.equal(dupJson.code, 'DUPLICATE_CUSTOMER');
    assert.equal(dupJson.existingLead.leadId, lead.leadId);

    // Uncontacted lead shows NOT_CONTACTED displayCategory
    const leadsBefore = await fetch(`${srv.baseUrl}/api/leads`, { headers }).then((r) => r.json());
    assert.equal(leadsBefore.leads[0].displayCategory, 'NOT_CONTACTED');
    assert.equal(leadsBefore.categoryCounts.NOT_CONTACTED, 1);

    // Record an unanswered call to Vikram and verify Call History enriches customerName
    // while Customers & Leads truthfully marks him as Contact Attempted (not falsely Interested)
    await srv.store.recordOrUpdateCall({
      callId: 'call-vikram-1',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'no_answer',
      durationSeconds: 0,
      userPhoneNumber: '+919829400055',
      startedAt: '2026-11-24T10:00:00.000Z'
    });

    const callsRes = await fetch(`${srv.baseUrl}/api/calls?status=unsuccessful&q=Vikram`, { headers }).then((r) => r.json());
    assert.equal(callsRes.total, 1);
    assert.equal(callsRes.calls[0].customerName, 'Vikram Singh');
    assert.equal(callsRes.calls[0].leadId, lead.leadId);

    const leadsAttempted = await fetch(`${srv.baseUrl}/api/leads`, { headers }).then((r) => r.json());
    assert.equal(leadsAttempted.leads[0].contactStatus, 'contact_attempted');
    assert.equal(leadsAttempted.leads[0].interestLevel, 'UNKNOWN');

    // Once a real conversation completes, Vikram becomes contacted WARM
    await srv.store.recordOrUpdateCall({
      callId: 'call-vikram-2',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'completed',
      durationSeconds: 45,
      userPhoneNumber: '+919829400055',
      startedAt: '2026-11-24T11:00:00.000Z'
    });

    const leadsAfter = await fetch(`${srv.baseUrl}/api/leads?category=warm`, { headers }).then((r) => r.json());
    assert.equal(leadsAfter.total, 1);
    assert.equal(leadsAfter.leads[0].displayCategory, 'WARM');
  } finally {
    await srv.close();
  }
});
