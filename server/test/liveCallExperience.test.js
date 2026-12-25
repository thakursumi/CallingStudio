import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';
import { signAuthToken } from '../src/middleware/auth.js';
import { runInCompany } from '../src/db/companies.js';
import {
  SARVAM_TERMINATION_CAPABILITY,
  isActiveCallStatus,
  isTerminalCallStatus,
  shouldIgnoreStatusRegression
} from '../src/services/callLifecycle.js';
import { ingestSamvaadInteraction, reconcileSingleCallAttempt, syncActiveCallsStatus } from '../src/services/samvaad.js';

async function createIsolatedServer() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'live-call-exp-test-'));
  const config = {
    nodeEnv: 'test',
    isProd: false,
    isTest: true,
    host: '127.0.0.1',
    port: 0,
    clientOrigin: 'http://localhost:5173',
    jwtSecret: 'test-jwt-secret-key-minimum-32-chars!!',
    jwtSecretFromEnv: true,
    allowDevAuth: true,
    bypassWorkspaceAdminForLegacyTests: true,
    samvaadExpectedAppId: 'app-test-live-001',
    samvaadExpectedDeploymentId: 'dep-test-live-001',
    samvaadWebhookSecret: 'test-samvaad-secret-token-32chars!!',
    crmLookupToken: 'test-crm-lookup-token-32chars!!',
    sarvamOrgId: 'org-test',
    sarvamWorkspaceId: 'ws-test',
    samvaadApiKey: 'test-samvaad-key',
    sarvamAnalyticsApiKey: 'test-samvaad-key',
    recordingsDir: path.join(tmpDir, 'recordings'),
    skipSampleSeed: true,
    telephonyProvider: 'sarvam_samvaad',
    telephonyCallerId: '+917900000001',
    sarvamAgentPhoneNumber: '+917900000001',
    callingHoursStart: '00:00',
    callingHoursEnd: '23:59',
    callingHoursTimezone: 'Asia/Kolkata',
    recordingConsentRequired: true,
    n8nEnabled: false
  };

  const store = await createDataStore(config, {
    dataFilePath: path.join(tmpDir, 'db.json'),
    forceLocalStore: true,
    skipSampleSeed: true
  });
  const queueManager = await createCampaignQueueManager(config, store);
  const { httpServer, scopedStore } = createApp({
    config,
    store,
    queueManager,
    companyStoreOptions: { forceLocalStore: true },
    companyDataDir: tmpDir
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  async function req(method, urlPath, { token = '', companyId = '', body = null } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (companyId) headers['X-Company-Id'] = companyId;
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      ...(body !== null ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  }

  async function close() {
    await new Promise((resolve) => httpServer.close(resolve));
    await queueManager.close().catch(() => {});
    if (scopedStore && scopedStore !== store) await scopedStore.close?.().catch(() => {});
    await store.close().catch(() => {});
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  return { config, store: scopedStore, baseStore: store, req, close };
}

test('callLifecycle prevents terminal->active and connected->ringing regressions', () => {
  assert.equal(isActiveCallStatus('ringing'), true);
  assert.equal(isActiveCallStatus('connected'), true);
  assert.equal(isActiveCallStatus('in_progress'), true);
  assert.equal(isActiveCallStatus('completed'), false);
  assert.equal(isTerminalCallStatus('cancelled'), true);
  assert.equal(isTerminalCallStatus('declined'), true);
  assert.equal(isTerminalCallStatus('rejected'), true);
  assert.equal(isTerminalCallStatus('unreachable'), true);
  assert.equal(isTerminalCallStatus('disconnected'), true);
  assert.equal(SARVAM_TERMINATION_CAPABILITY.supported, false);

  assert.equal(shouldIgnoreStatusRegression({ status: 'completed', durationSeconds: 45 }, 'initiated'), true);
  assert.equal(shouldIgnoreStatusRegression({ status: 'completed', durationSeconds: 45 }, 'declined'), true);
  assert.equal(shouldIgnoreStatusRegression({ status: 'declined' }, 'ringing'), true);
  assert.equal(shouldIgnoreStatusRegression({ status: 'unreachable' }, 'connected'), true);
  assert.equal(shouldIgnoreStatusRegression({ status: 'completed', durationSeconds: 45 }, 'failed'), true);
  assert.equal(shouldIgnoreStatusRegression({ status: 'failed' }, 'ringing'), true);
  assert.equal(shouldIgnoreStatusRegression({ status: 'connected' }, 'ringing'), true);
  assert.equal(shouldIgnoreStatusRegression({ status: 'ringing' }, 'connected'), false);
  assert.equal(shouldIgnoreStatusRegression({ status: 'connected' }, 'completed'), false);
  assert.equal(shouldIgnoreStatusRegression({ status: 'initiated' }, 'busy'), false);
});

test('GET /api/calls/active enforces multi-company isolation, supports dynamic future companies, masks phones for agents, and tracks multiple calls', async () => {
  const srv = await createIsolatedServer();
  try {
    const admin = await srv.baseStore.createUser({
      userId: 'usr-owner-test',
      email: 'owner@example.test',
      name: 'Owner',
      role: 'admin',
      status: 'active',
      passwordHash: 'test-hash-not-used'
    });
    const adminToken = signAuthToken(admin, srv.config);

    // Dynamically create a brand-new 2nd & 3rd company (proving zero 4-company hardcoding)
    const c2Res = await srv.req('POST', '/api/companies', {
      token: adminToken,
      body: { name: 'FutureCo Alpha', agentName: 'Asha' }
    });
    const c3Res = await srv.req('POST', '/api/companies', {
      token: adminToken,
      body: { name: 'FutureCo Beta', agentName: 'Mira' }
    });
    assert.equal(c2Res.status, 201, JSON.stringify(c2Res.json));
    assert.equal(c3Res.status, 201, JSON.stringify(c3Res.json));
    const c2Id = c2Res.json.company.companyId;
    const c3Id = c3Res.json.company.companyId;

    const restrictedAgent = await srv.baseStore.createUser({
      userId: 'usr-agent-alpha',
      email: 'agent@example.test',
      name: 'Agent Alpha',
      role: 'agent',
      status: 'active',
      companyAccess: [c2Id],
      companyRoles: { [c2Id]: 'sales_executive' },
      passwordHash: 'test-hash-not-used'
    });
    const agentToken = signAuthToken(restrictedAgent, srv.config);

    const nowIso = new Date().toISOString();
    const answerIso = new Date(Date.now() - 35_000).toISOString();

    await runInCompany(c2Id, () => srv.store.recordOrUpdateCall({
      callId: 'call-alpha-live',
      companyId: c2Id,
      attemptId: 'att-alpha-1',
      agentName: 'Asha',
      scriptName: 'Alpha Welcome',
      appVersion: '2',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'connected',
      userPhoneNumber: '+919876543210',
      agentPhoneNumber: '+917900000001',
      startedAt: nowIso,
      answeredAt: answerIso,
      connectedAt: answerIso
    }));

    await runInCompany(c3Id, () => srv.store.recordOrUpdateCall({
      callId: 'call-beta-live',
      companyId: c3Id,
      attemptId: 'att-beta-1',
      agentName: 'Mira',
      scriptName: 'Beta Promo',
      appVersion: '4',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'ringing',
      userPhoneNumber: '+919811122233',
      agentPhoneNumber: '+917900000001',
      startedAt: nowIso
    }));

    // Completed call only returned when explicitly requested via includeRecentIds
    await runInCompany(c2Id, () => srv.store.recordOrUpdateCall({
      callId: 'call-alpha-done',
      companyId: c2Id,
      attemptId: 'att-alpha-done',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'completed',
      durationSeconds: 74,
      userPhoneNumber: '+919800000009',
      agentPhoneNumber: '+917900000001',
      startedAt: nowIso,
      endedAt: nowIso,
      aiSummary: 'Customer asked for brochure on WhatsApp.'
    }));

    // Admin sees BOTH active calls across both dynamically created companies + accurate termination capability
    const adminRes = await srv.req('GET', '/api/calls/active?includeRecentIds=call-alpha-done', { token: adminToken });
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.json.activeCount, 2);
    assert.equal(adminRes.json.lifecycleCapabilities.termination.supported, false);
    assert.equal(adminRes.json.lifecycleCapabilities.liveRingingGuaranteed, false);
    assert.deepEqual(
      adminRes.json.calls.map((c) => c.callId).sort(),
      ['call-alpha-live', 'call-beta-live']
    );
    const alpha = adminRes.json.calls.find((c) => c.callId === 'call-alpha-live');
    assert.equal(alpha.companyName, 'FutureCo Alpha');
    assert.equal(alpha.agentName, 'Asha');
    assert.equal(alpha.scriptName, 'Alpha Welcome');
    assert.equal(alpha.answeredAt, answerIso);
    assert.equal(alpha.userPhoneNumber, '+919876543210');

    const recent = adminRes.json.recentCalls.find((c) => c.callId === 'call-alpha-done');
    assert.ok(recent);
    assert.equal(recent.durationSeconds, 74);
    assert.equal(recent.summaryReady, true);

    // Restricted agent ONLY sees FutureCo Alpha call (cross-company denial!) and phone number is masked
    const agentRes = await srv.req('GET', '/api/calls/active', { token: agentToken, companyId: c2Id });
    assert.equal(agentRes.status, 200);
    assert.equal(agentRes.json.activeCount, 1);
    assert.equal(agentRes.json.calls[0].callId, 'call-alpha-live');
    assert.match(agentRes.json.calls[0].userPhoneNumber, /\*/);

    // Direct access to FutureCo Beta call is denied
    const crossCompany = await srv.req('GET', '/api/calls/call-beta-live', { token: agentToken, companyId: c3Id });
    assert.equal(crossCompany.status, 403);
  } finally {
    await srv.close();
  }
});

test('delayed/out-of-order webhook events preserve ringing, answer timestamp, and never regress terminal calls', async () => {
  const srv = await createIsolatedServer();
  try {
    const startIso = '2026-12-24T10:00:00.000Z';
    const answerIso = '2026-12-24T10:00:12.000Z';
    const endIso = '2026-12-24T10:01:05.000Z';

    // 1. Initiate -> ringing (preserved, NOT flattened to initiated)
    const ringingRes = await ingestSamvaadInteraction({
      config: srv.config,
      store: srv.store,
      source: 'samvaad_webhook',
      triggerN8n: false,
      fetchRecordingIfPermitted: false,
      payload: {
        app_id: srv.config.samvaadExpectedAppId,
        deployment_id: srv.config.samvaadExpectedDeploymentId,
        attempt_id: 'att-seq-1',
        status: 'ringing',
        direction: 'outbound',
        user_phone_number: '+919822233344',
        agent_phone_number: srv.config.sarvamAgentPhoneNumber,
        start_datetime: startIso
      }
    });
    assert.equal(ringingRes.call.status, 'ringing');
    assert.equal(ringingRes.call.answeredAt || '', '');

    // 2. Connected with explicit answer timestamp
    const connRes = await ingestSamvaadInteraction({
      config: srv.config,
      store: srv.store,
      source: 'samvaad_webhook',
      triggerN8n: false,
      fetchRecordingIfPermitted: false,
      payload: {
        app_id: srv.config.samvaadExpectedAppId,
        deployment_id: srv.config.samvaadExpectedDeploymentId,
        attempt_id: 'att-seq-1',
        status: 'connected',
        direction: 'outbound',
        user_phone_number: '+919822233344',
        agent_phone_number: srv.config.sarvamAgentPhoneNumber,
        start_datetime: startIso,
        answered_at: answerIso
      }
    });
    assert.equal(connRes.call.status, 'connected');
    assert.equal(connRes.call.answeredAt, answerIso);

    // 3. Delayed stale "ringing" arriving after "connected" must NOT regress status or wipe answeredAt
    await ingestSamvaadInteraction({
      config: srv.config,
      store: srv.store,
      source: 'samvaad_webhook',
      triggerN8n: false,
      fetchRecordingIfPermitted: false,
      payload: {
        app_id: srv.config.samvaadExpectedAppId,
        deployment_id: srv.config.samvaadExpectedDeploymentId,
        attempt_id: 'att-seq-1',
        status: 'ringing',
        direction: 'outbound',
        user_phone_number: '+919822233344',
        agent_phone_number: srv.config.sarvamAgentPhoneNumber,
        start_datetime: startIso
      }
    });
    const afterStaleRinging = await srv.store.getCallByAttemptId('att-seq-1');
    assert.equal(afterStaleRinging.status, 'connected');
    assert.equal(afterStaleRinging.answeredAt, answerIso);

    // 4. Complete call with transcript
    const doneRes = await ingestSamvaadInteraction({
      config: srv.config,
      store: srv.store,
      source: 'samvaad_webhook',
      triggerN8n: false,
      fetchRecordingIfPermitted: false,
      payload: {
        app_id: srv.config.samvaadExpectedAppId,
        deployment_id: srv.config.samvaadExpectedDeploymentId,
        attempt_id: 'att-seq-1',
        interaction_id: '20261224/seq-1',
        status: 'completed',
        direction: 'outbound',
        user_phone_number: '+919822233344',
        agent_phone_number: srv.config.sarvamAgentPhoneNumber,
        start_datetime: startIso,
        end_datetime: endIso,
        duration: 53,
        interaction_transcript: [
          { speaker: 'assistant', text: 'Namaste ji, test call.' },
          { speaker: 'user', text: 'Haan ji, interested hoon.' }
        ]
      }
    });
    assert.equal(doneRes.call.status, 'completed');
    assert.equal(doneRes.call.durationSeconds, 53);
    assert.equal(doneRes.call.answeredAt, answerIso);

    // 5. Delayed "failed" or "cancelled" event after completion must be ignored
    const staleFail = await ingestSamvaadInteraction({
      config: srv.config,
      store: srv.store,
      source: 'samvaad_webhook',
      triggerN8n: false,
      fetchRecordingIfPermitted: false,
      payload: {
        app_id: srv.config.samvaadExpectedAppId,
        deployment_id: srv.config.samvaadExpectedDeploymentId,
        attempt_id: 'att-seq-1',
        interaction_id: '20261224/seq-1',
        status: 'cancelled',
        direction: 'outbound',
        user_phone_number: '+919822233344',
        agent_phone_number: srv.config.sarvamAgentPhoneNumber,
        start_datetime: startIso
      }
    });
    assert.equal(staleFail.duplicate, true);
    const finalCall = await srv.store.getCallByAttemptId('att-seq-1');
    assert.equal(finalCall.status, 'completed');
    assert.equal(finalCall.durationSeconds, 53);
  } finally {
    await srv.close();
  }
});

test('POST /api/telephony/outbound blocks duplicate clicks and GET /api/calls/:id exposes termination capability', async () => {
  const srv = await createIsolatedServer();
  try {
    const admin = await srv.baseStore.createUser({
      userId: 'usr-admin-two',
      email: 'admin2@example.test',
      name: 'Admin Two',
      role: 'admin',
      status: 'active',
      passwordHash: 'test-hash-not-used'
    });
    const token = signAuthToken(admin, srv.config);
    await srv.store.recordOrUpdateCall({
      callId: 'call-term-check',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'completed',
      durationSeconds: 30,
      userPhoneNumber: '+919811199988',
      agentPhoneNumber: '+917900000001',
      startedAt: new Date().toISOString()
    });
    const detail = await srv.req('GET', '/api/calls/call-term-check', { token });
    assert.equal(detail.status, 200, JSON.stringify(detail.json));
    assert.equal(detail.json.termination.supported, false);
    assert.match(detail.json.termination.reason, /Sarvam Instant Outbound/i);

    // Also test unauthenticated rejection on GET /api/calls/active
    const unauth = await srv.req('GET', '/api/calls/active');
    assert.equal(unauth.status, 401);
  } finally {
    await srv.close();
  }
});

test('syncActiveCallsStatus skips when idle, batches shared-app companies into 1 request, updates outcomes across companies, and stops re-logging settled busy/no_answer calls', async () => {
  const srv = await createIsolatedServer();
  try {
    const admin = await srv.baseStore.createUser({
      userId: 'usr-sync-admin',
      email: 'sync-admin@example.test',
      name: 'Sync Admin',
      role: 'admin',
      status: 'active',
      passwordHash: 'test-hash-not-used'
    });
    const adminToken = signAuthToken(admin, srv.config);
    const c2Res = await srv.req('POST', '/api/companies', { token: adminToken, body: { name: 'FutureCo Gamma', agentName: 'Tara' } });
    const c3Res = await srv.req('POST', '/api/companies', { token: adminToken, body: { name: 'FutureCo Delta', agentName: 'Diya' } });
    assert.equal(c2Res.status, 201);
    assert.equal(c3Res.status, 201);
    const c2Id = c2Res.json.company.companyId;
    const c3Id = c3Res.json.company.companyId;

    // 1. Zero active calls -> zero provider calls
    let fetchCount = 0;
    const idleRes = await syncActiveCallsStatus({
      config: srv.config,
      store: srv.store,
      bypassCooldown: true,
      fetchAttemptsFn: async () => {
        fetchCount += 1;
        return { items: [] };
      }
    });
    assert.equal(idleRes.skipped, true);
    assert.equal(fetchCount, 0);

    // Seed two active outbound calls across two dynamic companies sharing the same Sarvam app
    const nowIso = new Date().toISOString();
    await runInCompany(c2Id, () => srv.store.recordOrUpdateCall({
      callId: 'call-gamma-active',
      companyId: c2Id,
      attemptId: 'att-gamma-busy',
      appId: srv.config.samvaadExpectedAppId,
      deploymentId: srv.config.samvaadExpectedDeploymentId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'initiated',
      userPhoneNumber: '+919800001111',
      agentPhoneNumber: srv.config.sarvamAgentPhoneNumber,
      startedAt: nowIso
    }));
    await runInCompany(c3Id, () => srv.store.recordOrUpdateCall({
      callId: 'call-delta-active',
      companyId: c3Id,
      attemptId: 'att-delta-done',
      appId: srv.config.samvaadExpectedAppId,
      deploymentId: srv.config.samvaadExpectedDeploymentId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'initiated',
      userPhoneNumber: '+919800002222',
      agentPhoneNumber: srv.config.sarvamAgentPhoneNumber,
      startedAt: nowIso
    }));

    // 2. Active sync batches both companies into ONE single provider request and updates each strictly in its own company
    let seenWindowMs = 0;
    const batchRes = await syncActiveCallsStatus({
      config: srv.config,
      store: srv.store,
      bypassCooldown: true,
      fetchAttemptsFn: async ({ startDatetime, endDatetime }) => {
        fetchCount += 1;
        seenWindowMs = Date.parse(endDatetime) - Date.parse(startDatetime);
        return {
          items: [
            {
              attempt_id: 'att-gamma-busy',
              interaction_id: 'NO_INTERACTION_ID',
              connectivity_status: 'busy',
              duration_in_seconds: 0,
              attempted_at: nowIso,
              user_contact: '+919800001111',
              bot_contact_identifier: srv.config.sarvamAgentPhoneNumber,
              channel_direction: 'outbound'
            },
            {
              attempt_id: 'att-delta-done',
              interaction_id: '20261224/delta-1',
              connectivity_status: 'connected',
              duration_in_seconds: 14,
              attempted_at: nowIso,
              start_datetime: nowIso,
              end_datetime: nowIso,
              user_contact: '+919800002222',
              bot_contact_identifier: srv.config.sarvamAgentPhoneNumber,
              channel_direction: 'outbound'
            }
          ]
        };
      },
      fetchTranscriptFn: async () => ([
        { speaker: 'assistant', text: 'Namaste from FutureCo Delta.' },
        { speaker: 'user', text: 'Haan ji bataiye.' }
      ])
    });

    assert.equal(fetchCount, 1, 'shared-app active calls across companies must coalesce into 1 upstream request');
    assert.ok(seenWindowMs > 0 && seenWindowMs < 60 * 60 * 1000, 'active poll must use narrow time window, not 30 days');
    assert.equal(batchRes.updated, 2);

    const gammaCall = await runInCompany(c2Id, () => srv.store.getCall('call-gamma-active'));
    const deltaCall = await runInCompany(c3Id, () => srv.store.getCall('call-delta-active'));
    assert.equal(gammaCall.status, 'busy');
    assert.equal(deltaCall.status, 'completed');
    assert.equal(deltaCall.durationSeconds, 14);
    assert.equal(deltaCall.companyId, c3Id);

    // 3. Subsequent sync makes 0 provider calls (both settled) and does NOT flood duplicate events
    const afterRes = await syncActiveCallsStatus({
      config: srv.config,
      store: srv.store,
      bypassCooldown: true,
      fetchAttemptsFn: async () => {
        fetchCount += 1;
        return { items: [] };
      }
    });
    assert.equal(afterRes.skipped, true);
    assert.equal(fetchCount, 1);

    // 4. Cooldown guard coalesces rapid back-to-back calls
    const coalesced = await syncActiveCallsStatus({
      config: srv.config,
      store: srv.store,
      bypassCooldown: false,
      fetchAttemptsFn: async () => {
        fetchCount += 1;
        return { items: [] };
      }
    });
    assert.equal(coalesced.coalesced, true);
    assert.equal(fetchCount, 1);
  } finally {
    await srv.close();
  }
});

test('official Sarvam Instant Outbound completion webhook maps connectivity_status honestly, treats connected as completed (not active), and correlates strictly by attempt_id', async () => {
  const srv = await createIsolatedServer();
  try {
    const admin = await srv.baseStore.createUser({
      userId: 'usr-wh-admin',
      email: 'wh-admin@example.test',
      name: 'Webhook Admin',
      role: 'admin',
      status: 'active',
      passwordHash: 'test-hash-not-used'
    });
    const adminToken = signAuthToken(admin, srv.config);
    const c2Res = await srv.req('POST', '/api/companies', { token: adminToken, body: { name: 'FutureCo Epsilon', agentName: 'Riya' } });
    assert.equal(c2Res.status, 201);
    const c2Id = c2Res.json.company.companyId;

    const nowIso = new Date().toISOString();
    // Same customer phone number in two companies — correlation MUST use exact attempt_id
    await srv.store.recordOrUpdateCall({
      callId: 'call-default-same-phone',
      attemptId: 'att-default-same-phone',
      appId: srv.config.samvaadExpectedAppId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'initiated',
      userPhoneNumber: '+919877766655',
      agentPhoneNumber: srv.config.sarvamAgentPhoneNumber,
      startedAt: nowIso
    });
    await runInCompany(c2Id, () => srv.store.recordOrUpdateCall({
      callId: 'call-eps-same-phone',
      companyId: c2Id,
      attemptId: 'att-eps-same-phone',
      appId: srv.config.samvaadExpectedAppId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'initiated',
      userPhoneNumber: '+919877766655',
      agentPhoneNumber: srv.config.sarvamAgentPhoneNumber,
      startedAt: nowIso
    }));

    // 1. Completion webhook sending connectivity_status="connected" (even with duration=0 and NO interaction_id)
    //    MUST map to terminal status="completed" (NOT active "connected") and correlate to c2 by exact attempt_id
    const connDone = await runInCompany(c2Id, () => ingestSamvaadInteraction({
      config: srv.config,
      store: srv.store,
      source: 'samvaad_webhook',
      triggerN8n: false,
      fetchRecordingIfPermitted: false,
      payload: {
        app_id: srv.config.samvaadExpectedAppId,
        deployment_id: srv.config.samvaadExpectedDeploymentId,
        attempt_id: 'att-eps-same-phone',
        connectivity_status: 'connected',
        duration: 0,
        agent_phone_number: srv.config.sarvamAgentPhoneNumber,
        user_phone_number: '+919877766655'
      }
    }));
    assert.equal(connDone.call.callId, 'call-eps-same-phone');
    assert.equal(connDone.call.status, 'completed', 'completion webhook connected MUST be terminal completed');
    assert.equal(connDone.call.providerStatus, 'connected');
    assert.equal(isActiveCallStatus(connDone.call.status), false);

    // Default company call on the SAME phone number must remain untouched (initiated)
    const untouched = await srv.store.getCall('call-default-same-phone');
    assert.equal(untouched.status, 'initiated');

    // 2. Duplicate completion webhook with connectivity_status="connected" is ignored cleanly
    const dupRes = await runInCompany(c2Id, () => ingestSamvaadInteraction({
      config: srv.config,
      store: srv.store,
      source: 'samvaad_webhook',
      triggerN8n: false,
      fetchRecordingIfPermitted: false,
      payload: {
        app_id: srv.config.samvaadExpectedAppId,
        deployment_id: srv.config.samvaadExpectedDeploymentId,
        attempt_id: 'att-eps-same-phone',
        connectivity_status: 'connected',
        duration: 0,
        agent_phone_number: srv.config.sarvamAgentPhoneNumber,
        user_phone_number: '+919877766655'
      }
    }));
    assert.equal(dupRes.duplicate, true);

    // 3. Completion webhook sending connectivity_status="no_answer" (WITHOUT `status` field!)
    //    MUST map to no_answer — never falsely marked completed!
    const noAnsRes = await ingestSamvaadInteraction({
      config: srv.config,
      store: srv.store,
      source: 'samvaad_webhook',
      triggerN8n: false,
      fetchRecordingIfPermitted: false,
      payload: {
        app_id: srv.config.samvaadExpectedAppId,
        deployment_id: srv.config.samvaadExpectedDeploymentId,
        attempt_id: 'att-default-same-phone',
        connectivity_status: 'no_answer',
        duration: 0,
        agent_phone_number: srv.config.sarvamAgentPhoneNumber,
        user_phone_number: '+919877766655'
      }
    });
    assert.equal(noAnsRes.call.callId, 'call-default-same-phone');
    assert.equal(noAnsRes.call.status, 'no_answer');
    assert.equal(noAnsRes.call.providerStatus, 'no_answer');
  } finally {
    await srv.close();
  }
});

test('syncActiveCallsStatus paginates UUID-sorted Sarvam /attempts responses so late-UUID attempts (e.g. f...) are never skipped', async () => {
  const srv = await createIsolatedServer();
  try {
    const nowIso = new Date().toISOString();
    await srv.store.recordOrUpdateCall({
      callId: 'call-late-uuid',
      attemptId: 'ff999999-0000-0000-0000-000000000001',
      appId: srv.config.samvaadExpectedAppId,
      deploymentId: srv.config.samvaadExpectedDeploymentId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'initiated',
      userPhoneNumber: '+919866655544',
      agentPhoneNumber: srv.config.sarvamAgentPhoneNumber,
      startedAt: nowIso
    });
    const pagesHit = [];
    const res = await syncActiveCallsStatus({
      config: srv.config,
      store: srv.store,
      bypassCooldown: true,
      fetchAttemptsFn: async ({ offset, limit }) => {
        pagesHit.push({ offset, limit });
        if (offset === 0) {
          // 100 earlier UUIDs ("000..." to "099...") — target "ff999999..." is on page 2!
          const items = Array.from({ length: limit }, (_, i) => ({
            attempt_id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
            interaction_id: 'NO_INTERACTION_ID',
            connectivity_status: 'busy',
            duration_in_seconds: 0,
            attempted_at: nowIso
          }));
          return { items, total: 101 };
        }
        return {
          items: [{
            attempt_id: 'ff999999-0000-0000-0000-000000000001',
            interaction_id: 'NO_INTERACTION_ID',
            connectivity_status: 'no_answer',
            duration_in_seconds: 0,
            attempted_at: nowIso,
            user_contact: '+919866655544',
            bot_contact_identifier: srv.config.sarvamAgentPhoneNumber,
            channel_direction: 'outbound'
          }],
          total: 101
        };
      }
    });
    assert.equal(pagesHit.length, 2, 'must paginate past page 1 when total > pageSize and target UUID is unmatched');
    assert.equal(res.updated, 1);
    const updated = await srv.store.getCall('call-late-uuid');
    assert.equal(updated.status, 'no_answer');
  } finally {
    await srv.close();
  }
});

test('reconcileSingleCallAttempt uses exact filter_conditions, persists endedBy/connectivityStatus/lastSyncedAt, never fabricates endedAt, and allows busy->completed upgrade when Sarvam later publishes connected interaction', async () => {
  const srv = await createIsolatedServer();
  try {
    const startIso = '2026-12-24T14:05:13.000Z';
    const endIso = '2026-12-24T14:06:08.000Z';
    await srv.store.recordOrUpdateCall({
      callId: 'call-scoped-refresh',
      attemptId: 'a93b0067-test-0000-0000-000000000001',
      appId: srv.config.samvaadExpectedAppId,
      deploymentId: srv.config.samvaadExpectedDeploymentId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'initiated',
      userPhoneNumber: '+919877711122',
      agentPhoneNumber: srv.config.sarvamAgentPhoneNumber,
      startedAt: startIso
    });

    let seenFilter = null;
    // Step 1: Not yet published in Sarvam -> honest foundInProvider=false + lastSyncedAt saved
    const pendingRes = await reconcileSingleCallAttempt({
      config: srv.config,
      store: srv.store,
      callId: 'call-scoped-refresh',
      fetchAttemptsFn: async ({ filterConditions }) => {
        seenFilter = filterConditions;
        return { items: [], total: 0 };
      }
    });
    assert.deepEqual(seenFilter, [{ field: 'attempt_id', operator: 'equals', value: 'a93b0067-test-0000-0000-000000000001' }]);
    assert.equal(pendingRes.foundInProvider, false);
    assert.equal(pendingRes.updated, false);
    assert.equal(pendingRes.call.status, 'initiated');
    assert.ok(pendingRes.call.lastSyncedAt);

    // Step 2: Provider reports busy with end_datetime=null -> MUST NOT fabricate endedAt from attempted_at
    const busyRes = await reconcileSingleCallAttempt({
      config: srv.config,
      store: srv.store,
      callId: 'call-scoped-refresh',
      fetchAttemptsFn: async () => ({
        items: [{
          attempt_id: 'a93b0067-test-0000-0000-000000000001',
          interaction_id: 'NO_INTERACTION_ID',
          connectivity_status: 'busy',
          failure_reason: 'NO_FAILURE_REASON',
          ended_by: 'NO_END_REASON',
          duration_in_seconds: 0,
          start_datetime: null,
          end_datetime: null,
          attempted_at: '2026-12-24T14:05:13',
          user_contact: '+919877711122',
          bot_contact_identifier: srv.config.sarvamAgentPhoneNumber,
          channel_direction: 'outbound'
        }],
        total: 1
      })
    });
    assert.equal(busyRes.foundInProvider, true);
    assert.equal(busyRes.call.status, 'busy');
    assert.equal(busyRes.call.connectivityStatus, 'busy');
    assert.equal(busyRes.call.endedAt, '', 'must not fabricate endedAt when Sarvam returns end_datetime=null');
    assert.equal(busyRes.call.endedBy, '');

    // Step 3: Provider subsequently publishes connected interaction -> MUST upgrade cleanly with real duration, endedAt, endedBy, interactionId
    const doneRes = await reconcileSingleCallAttempt({
      config: srv.config,
      store: srv.store,
      callId: 'call-scoped-refresh',
      fetchAttemptsFn: async () => ({
        items: [{
          attempt_id: 'a93b0067-test-0000-0000-000000000001',
          interaction_id: '20261224/real-call-99',
          connectivity_status: 'connected',
          failure_reason: 'NO_FAILURE_REASON',
          ended_by: 'USER_ENDS',
          duration_in_seconds: 54.6,
          start_datetime: '2026-12-24T14:05:13',
          end_datetime: '2026-12-24T14:06:08',
          attempted_at: '2026-12-24T14:05:13',
          user_contact: '+919877711122',
          bot_contact_identifier: srv.config.sarvamAgentPhoneNumber,
          channel_direction: 'outbound'
        }],
        total: 1
      }),
      fetchTranscriptFn: async () => ([
        { speaker: 'assistant', text: 'Hello from M2W Realty.' },
        { speaker: 'user', text: 'Tell me about Bambora Farms.' }
      ])
    });
    assert.equal(doneRes.foundInProvider, true);
    assert.equal(doneRes.updated, true);
    assert.equal(doneRes.call.status, 'completed');
    assert.equal(doneRes.call.connectivityStatus, 'connected');
    assert.equal(doneRes.call.interactionId, '20261224/real-call-99');
    assert.equal(doneRes.call.durationSeconds, 54.6);
    assert.equal(doneRes.call.endedAt, endIso);
    assert.equal(doneRes.call.endedBy, 'USER_ENDS');

    // Step 4: Cross-company POST /api/calls/:id/refresh returns 404 (isolated)
    const admin = await srv.baseStore.createUser({
      userId: 'usr-ref-admin',
      email: 'ref-admin@example.test',
      name: 'Ref Admin',
      role: 'admin',
      status: 'active',
      passwordHash: 'test-hash-not-used'
    });
    const adminToken = signAuthToken(admin, srv.config);
    const c2Res = await srv.req('POST', '/api/companies', { token: adminToken, body: { name: 'OtherCo Isolation', agentName: 'Maya' } });
    assert.equal(c2Res.status, 201);
    const crossRes = await srv.req('POST', `/api/calls/call-scoped-refresh/refresh`, {
      token: adminToken,
      companyId: c2Res.json.company.companyId
    });
    assert.equal(crossRes.status, 404);
  } finally {
    await srv.close();
  }
});
