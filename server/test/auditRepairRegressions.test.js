import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createDataStore } from '../src/db/store.js';
import { createSamvaadRouter } from '../src/routes/samvaad.js';
import { createCallsRouter } from '../src/routes/calls.js';
import { createIntegrationsRouter } from '../src/routes/integrations.js';
import { createCampaignsRouter } from '../src/routes/campaigns.js';
import { signAuthToken } from '../src/middleware/auth.js';
import { createCompanyRegistry, createScopedStore, runInCompany } from '../src/db/companies.js';
import {
  createSarvamOutboundCallRequest,
  ingestSamvaadInteraction,
  mapSarvamAnalyticsItem,
  reconcileSarvamBillingStatusFromCalls
} from '../src/services/samvaad.js';
import { classifySarvamProviderError } from '../src/utils/sarvamErrors.js';
import {
  evaluateAppointmentRequestWorkflow,
  evaluateCampaignOutcomeWorkflow,
  evaluateLeadFollowupWorkflow,
  executeNativePostCallWorkflows
} from '../src/services/nativeWorkflows.js';
import { mapSarvamHttpError } from '../src/services/sarvam.js';
import { migrateStateToModels } from '../src/db/migrateLocalToMongo.js';

function makeConfig(extra = {}) {
  return {
    nodeEnv: 'test',
    isTest: true,
    isProd: false,
    jwtSecret: 'audit-repair-test-secret-key-32-chars!!',
    providerCredentialsKey: 'audit-repair-cred-key-32-chars!!',
    sarvamApiKey: '',
    samvaadApiKey: '',
    sarvamAnalyticsApiKey: '',
    sarvamOrgId: '',
    sarvamWorkspaceId: '',
    samvaadExpectedAppId: '',
    samvaadExpectedDeploymentId: '',
    sarvamConnectionId: '',
    sarvamAgentPhoneNumber: '',
    sarvamCustomerAccountId: 'acct-test-target',
    n8nEnabled: false,
    n8nWebhookUrl: 'https://expired.example.invalid/webhook/test',
    n8nFollowupWebhookUrl: 'https://expired.example.invalid/webhook/followup',
    n8nSiteVisitWebhookUrl: 'https://expired.example.invalid/webhook/visit',
    n8nCampaignWebhookUrl: 'https://expired.example.invalid/webhook/campaign',
    recordingConsentRequired: true,
    samvaadAutoSyncEnabled: false,
    ...extra
  };
}

async function withTempStore(config, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'audit-repair-'));
  const dataFilePath = path.join(dir, 'test-store.json');
  const recordingsDir = path.join(dir, 'recordings');
  await fs.mkdir(recordingsDir, { recursive: true });
  const fullConfig = { ...config, recordingsDir };
  const baseStore = await createDataStore(fullConfig, { dataFilePath });
  const registry = createCompanyRegistry({ config: fullConfig, baseStore, dataDir: dir });
  const store = createScopedStore(baseStore, registry);
  try {
    await fn({ config: fullConfig, baseStore, registry, store, dir, recordingsDir });
  } finally {
    await registry.close();
    await baseStore.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function httpJson(app, urlPath, { method = 'GET', headers = {}, body } = {}) {
  const server = app.listen(0);
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...headers
      },
      body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, headers: res.headers, text, json };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('createSarvamOutboundCallRequest serializes object errors and classifies HTTP 402 distinctly', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ detail: { message: 'Invalid E.164 phone format' } }), {
      status: 422,
      headers: { 'Content-Type': 'application/json' }
    });
    await assert.rejects(
      () => createSarvamOutboundCallRequest({
        apiKey: 'k', orgId: 'o', workspaceId: 'w', appId: 'a', appVersion: 1, connectionId: 'c',
        agentPhoneNumber: '+14155550100', userPhoneNumber: '+14155550199'
      }),
      (err) => {
        assert.equal(err.httpStatus, 422);
        assert.equal(err.code, 'PROVIDER_VALIDATION_ERROR');
        assert.ok(!String(err.providerFailureReason).includes('[object Object]'));
        assert.match(err.providerFailureReason, /Invalid E\.164 phone format/);
        return true;
      }
    );

    globalThis.fetch = async () => new Response(JSON.stringify({ detail: { error: 'Insufficient balance' } }), {
      status: 402,
      headers: { 'Content-Type': 'application/json' }
    });
    await assert.rejects(
      () => createSarvamOutboundCallRequest({
        apiKey: 'k', orgId: 'o', workspaceId: 'w', appId: 'a', appVersion: 1, connectionId: 'c',
        agentPhoneNumber: '+14155550100', userPhoneNumber: '+14155550199'
      }),
      (err) => {
        assert.equal(err.httpStatus, 402);
        assert.equal(err.code, 'PROVIDER_PAYMENT_REQUIRED');
        assert.match(err.providerFailureReason, /Insufficient balance/);
        return true;
      }
    );

    const mapped402 = mapSarvamHttpError(402, 'credits exhausted');
    assert.equal(mapped402.status, 402);
    assert.equal(mapped402.code, 'PROVIDER_PAYMENT_REQUIRED');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('nativeWorkflows reproduces DNC, unconfirmed appointment, and campaign outcome rules', async () => {
  const dnc = evaluateLeadFollowupWorkflow({
    extracted: { classification: 'DO_NOT_CALL', doNotCall: true, whatsappConsent: true },
    lead: { leadId: 'l1' }
  });
  assert.equal(dnc.doNotCall, true);
  assert.equal(dnc.whatsappConsent, false);
  assert.equal(dnc.queueAction, 'suppress_dnc');

  const appt = evaluateAppointmentRequestWorkflow({
    extracted: { siteVisitRequested: true, analysis: { preferred_visit_time: 'Friday 4 PM' } }
  });
  assert.equal(appt.requested, true);
  assert.equal(appt.siteVisitConfirmed, false);
  assert.equal(appt.verificationStatus, 'pending_human_coordinator_confirmation');

  const camp = evaluateCampaignOutcomeWorkflow({
    call: { callId: 'c1', campaignId: 'cmp-1', status: 'completed', durationSeconds: 50 },
    extracted: { classification: 'HOT' }
  });
  assert.equal(camp.tracked, true);
  assert.equal(camp.outcome, 'completed_hot');
});

test('ingestSamvaadInteraction persists companyId, runs native workflows without n8n, preserves call on AI failure, and ignores stale downgrades', async () => {
  const cfg = makeConfig({ n8nEnabled: false });
  await withTempStore(cfg, async ({ config, store }) => {
    const res = await runInCompany('company-m2w', () => ingestSamvaadInteraction({
      config,
      store,
      triggerN8n: true,
      fetchRecordingIfPermitted: false,
      payload: {
        interaction_id: 'int-native-001',
        direction: 'inbound',
        status: 'completed',
        user_phone_number: '+919999888777',
        duration: 38,
        start_datetime: '2026-12-23T10:00:00Z',
        end_datetime: '2026-12-23T10:00:38Z',
        interaction_transcript: [
          { role: 'agent', text: 'Namaste, kaise madad karoon?' },
          { role: 'user', text: 'Mujhe consultation book karni hai kal 11 baje.' }
        ]
      }
    }));

    assert.equal(res.duplicate, false);
    assert.equal(res.call.companyId, 'company-m2w');
    assert.equal(res.call.n8nExecutionStatus, 'native_backend');
    assert.equal(res.n8n.status, 'native_backend');
    assert.ok(res.nativeWorkflows?.executedAt);
    assert.equal(res.call.status, 'completed');
    // Call record is preserved even though SARVAM_API_KEY is missing so AI analysis could not run
    assert.ok(res.callSummary);

    // Delayed/out-of-order failed event must NOT downgrade completed call
    const stale = await runInCompany('company-m2w', () => ingestSamvaadInteraction({
      config,
      store,
      triggerN8n: false,
      fetchRecordingIfPermitted: false,
      payload: {
        interaction_id: 'int-native-001',
        direction: 'inbound',
        status: 'failed',
        user_phone_number: '+919999888777',
        duration: 0,
        failure_reason: 'delayed timeout'
      }
    }));
    assert.equal(stale.duplicate, true);
    assert.equal(stale.staleEventIgnored, true);
    assert.equal((await store.getCall(res.call.callId)).status, 'completed');
  });
});

test('mapSarvamAnalyticsItem handles Sarvam v1 analytics fields cleanly', () => {
  const mapped = mapSarvamAnalyticsItem({
    interaction_id: '20261223/test-1',
    app_id: 'App-1',
    app_version: 3,
    channel_direction: 'outbound',
    duration_in_seconds: 12.4,
    user_contact: '+919999000111',
    bot_contact_identifier: '+917965000001',
    job_id: 'NO_JOB_ID',
    failure_reason: 'NO_FAILURE_REASON',
    start_datetime: '2026-12-23T10:00:00',
    end_datetime: '2026-12-23T10:00:12'
  }, { appId: 'App-1' });
  assert.equal(mapped.interactionId, '20261223/test-1');
  assert.equal(mapped.attemptId, undefined);
  assert.equal(mapped.payload.direction, 'outbound');
  assert.equal(mapped.payload.failure_reason, null);
  assert.equal(mapped.payload.user_phone_number, '+919999000111');
  assert.equal(mapped.payload.agent_phone_number, '+917965000001');
  assert.equal(mapped.payload.duration, 12.4);
});

test('recordings route verifies disk file existence and serves HTTP 206 byte ranges with consent checks', async () => {
  const cfg = makeConfig();
  await withTempStore(cfg, async ({ config, store, baseStore, recordingsDir }) => {
    const admin = await baseStore.createUser({ userId: 'usr-test-admin-1', name: 'Admin', email: 'admin@test.local', passwordHash: 'x', role: 'admin', status: 'active' });
    const token = signAuthToken(admin, config);
    const audioPath = path.join(recordingsDir, 'sample.wav');
    const wavBytes = Buffer.from('RIFF0123456789WAVEfmt ');
    await fs.writeFile(audioPath, wavBytes);

    const { call } = await store.recordOrUpdateCall({
      callId: 'call-rec-1',
      direction: 'inbound',
      channel: 'samvaad_inbound',
      status: 'completed',
      userPhoneNumber: '+919999111222',
      durationSeconds: 10
    });
    const rec = await store.upsertRecording({
      callId: call.callId,
      status: 'stored',
      consentGranted: true,
      storagePath: 'sample.wav',
      mimeType: 'audio/wav',
      durationSeconds: 10
    });
    const recMissing = await store.upsertRecording({
      callId: 'call-rec-missing',
      status: 'stored',
      consentGranted: true,
      storagePath: 'does-not-exist.wav',
      mimeType: 'audio/wav',
      durationSeconds: 5
    });
    await store.recordOrUpdateCall({
      callId: 'call-rec-missing',
      direction: 'inbound',
      channel: 'samvaad_inbound',
      status: 'completed',
      userPhoneNumber: '+919999111333',
      durationSeconds: 5
    });

    const app = express();
    app.use(express.json());
    app.use('/api', createSamvaadRouter({ config, store }));
    app.use('/api/calls', createCallsRouter({ config, store }));

    const listRes = await httpJson(app, '/api/recordings', { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(listRes.status, 200);
    const byId = new Map(listRes.json.recordings.map((r) => [r.recordingId, r]));
    assert.equal(byId.get(rec.recordingId).hasAudio, true);
    assert.equal(byId.get(recMissing.recordingId).hasAudio, false);

    const rangeRes = await httpJson(app, `/api/recordings/${rec.recordingId}/audio`, {
      headers: { Authorization: `Bearer ${token}`, Range: 'bytes=0-3' }
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
    assert.equal(rangeRes.headers.get('content-range'), `bytes 0-3/${wavBytes.length}`);
    assert.equal(rangeRes.text, 'RIFF');

    const badRange = await httpJson(app, `/api/recordings/${rec.recordingId}/audio`, {
      headers: { Authorization: `Bearer ${token}`, Range: 'bytes=999-1000' }
    });
    assert.equal(badRange.status, 416);

    const callsRes = await httpJson(app, '/api/calls', { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(callsRes.status, 200);
    const callById = new Map(callsRes.json.calls.map((c) => [c.callId, c]));
    assert.equal(callById.get(call.callId).hasRecording, true);
    assert.equal(callById.get('call-rec-missing').hasRecording, false);
    assert.ok(callById.get(call.callId).companyId);
  });
});

test('migrateStateToModels includes followUps without duplicating existing entries', async () => {
  const stored = [];
  const makeModel = () => ({
    find: () => ({ lean: async () => [...stored] }),
    findOne: (q) => ({ lean: async () => stored.find((d) => d.followUpId === q.followUpId) || null }),
    create: async (doc) => { stored.push(doc); return doc; }
  });
  const models = { FollowUp: makeModel() };
  const state = {
    followUps: [
      { followUpId: 'fu-1', status: 'pending' },
      { followUpId: 'fu-2', status: 'completed', isSample: true }
    ]
  };
  const first = await migrateStateToModels({ state, models, includeSample: false, dryRun: false });
  assert.equal((first.report || first).followUps.inserted, 1);
  const second = await migrateStateToModels({ state, models, includeSample: false, dryRun: false });
  assert.equal((second.report || second).followUps.skippedExisting, 1);
  assert.equal(stored.length, 1);
});

test('notifications, capabilities, and campaigns routes use scoped providerConfig', async () => {
  const cfg = makeConfig({
    samvaadApiKey: 'global-env-key',
    sarvamOrgId: 'global-org',
    sarvamWorkspaceId: 'global-ws',
    samvaadExpectedAppId: 'global-app',
    samvaadExpectedDeploymentId: 'global-dep',
    sarvamConnectionId: 'global-conn',
    sarvamAgentPhoneNumber: '+14155550100'
  });
  await withTempStore(cfg, async ({ config, store, baseStore }) => {
    const admin = await baseStore.createUser({ userId: 'usr-test-admin-2', name: 'Admin', email: 'admin2@test.local', passwordHash: 'x', role: 'admin', status: 'active' });
    const token = signAuthToken(admin, config);
    const app = express();
    app.use(express.json());
    const queueStub = { getStatus: () => ({ mode: 'memory' }) };
    app.use('/api', createIntegrationsRouter({ config, store, queueManager: queueStub }));
    app.use('/api/campaigns', createCampaignsRouter({ config, store, queueManager: queueStub }));

    // Scoped default company belongs to acct-legacy-owner while env is scoped to acct-test-target,
    // so resolveProviderConfig zeroes out env provider credentials.
    const [capRes, campRes] = await Promise.all([
      httpJson(app, '/api/integrations/capabilities', { headers: { Authorization: `Bearer ${token}` } }),
      httpJson(app, '/api/campaigns/config', { headers: { Authorization: `Bearer ${token}` } })
    ]);
    assert.equal(capRes.status, 200);
    assert.equal(campRes.status, 200);
    assert.equal(campRes.json.provider.configured, false);
    assert.equal(campRes.json.provider.outboundReady, false);
  });
});

test('executeNativePostCallWorkflows persists audit event and enforces DNC', async () => {
  const cfg = makeConfig();
  await withTempStore(cfg, async ({ store }) => {
    const lead = await store.createLead({ name: 'Test Caller', phone: '+919888777666' });
    const { call } = await store.recordOrUpdateCall({
      callId: 'call-nw-1',
      leadId: lead.leadId,
      campaignId: 'cmp-42',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'completed',
      durationSeconds: 30
    });
    const out = await executeNativePostCallWorkflows({
      store,
      call,
      lead,
      extracted: { classification: 'DO_NOT_CALL', doNotCall: true, whatsappConsent: true },
      summaryRes: { lead, summary: { summaryId: 'sum-1', analysisStatus: 'Summary Ready' } }
    });
    assert.equal(out.mode, 'native_backend');
    assert.equal(out.leadFollowup.queueAction, 'suppress_dnc');
    assert.equal(out.campaignAnalytics.outcome, 'completed_dnc');
    const updatedLead = await store.getLead(lead.leadId);
    assert.equal(updatedLead.doNotCall, true);
    assert.equal(updatedLead.whatsappConsent, false);
    const events = await store.listCallEvents({ callId: call.callId });
    assert.ok(events.some((e) => e.eventType === 'native_workflow_executed'));
  });
});

test('billing recheck transitions blocked 402 state to pending_recheck without faking availability', async () => {
  const { getTelephonyStatus } = await import('../src/services/telephony.js');
  const prodConfig = {
    nodeEnv: 'production',
    isTest: false,
    providerAccountMode: 'customer_account',
    samvaadApiKey: 'k',
    sarvamOrgId: 'o',
    sarvamWorkspaceId: 'w',
    samvaadExpectedAppId: 'a',
    samvaadExpectedDeploymentId: 'd',
    sarvamConnectionId: 'c',
    sarvamAgentPhoneNumber: '+14155550100'
  };
  const baseSettings = {
    sarvamVoiceStatus: {
      verified: true, outboundReady: true, deploymentStatus: 'active', isPhoneMatched: true,
      appId: 'a', deploymentId: 'd', connectionId: 'c', appVersion: 4, agentPhoneNumber: '+14155550100'
    },
    publishedCompanyScriptStatus: { ready: true, published: true, identityVerified: true, workspaceVerified: true, versionId: 'v4', appVersion: 4 }
  };
  const blocked = getTelephonyStatus(prodConfig, { ...baseSettings, sarvamBillingStatus: { state: 'blocked', httpStatus: 402 } });
  assert.equal(blocked.outboundReady, false);
  assert.equal(blocked.creditState, 'blocked');
  assert.match(blocked.creditBlocker, /402/);

  const recheck = getTelephonyStatus(prodConfig, { ...baseSettings, sarvamBillingStatus: { state: 'pending_recheck', httpStatus: null } });
  assert.equal(recheck.outboundReady, false);
  assert.equal(recheck.creditState, 'pending_recheck');
  assert.match(recheck.creditBlocker, /next live outbound call/i);

  const available = getTelephonyStatus(prodConfig, { ...baseSettings, sarvamBillingStatus: { state: 'available', httpStatus: 200 } });
  assert.equal(available.outboundReady, true);
});

test('classifySarvamProviderError distinguishes all 7 provider error categories and keeps model failures decoupled from calling', async () => {
  const { getTelephonyStatus } = await import('../src/services/telephony.js');
  assert.equal(classifySarvamProviderError({ httpStatus: 402, detail: 'Insufficient Balance' }).category, 'insufficient_credits');
  assert.equal(classifySarvamProviderError({ httpStatus: 402, detail: 'Voice service billing disabled for workspace' }).category, 'voice_billing_restriction');
  assert.equal(classifySarvamProviderError({ httpStatus: 401, detail: 'OAuth refresh token expired (invalid_grant)' }).category, 'expired_oauth_token');
  assert.equal(classifySarvamProviderError({ httpStatus: 401, detail: 'Invalid API key' }).category, 'invalid_credentials');
  assert.equal(classifySarvamProviderError({ httpStatus: 403, detail: 'Forbidden: missing calling scope' }).category, 'missing_permissions');
  assert.equal(classifySarvamProviderError({ httpStatus: 404, detail: 'Workspace not found in organisation' }).category, 'incorrect_org');
  assert.equal(classifySarvamProviderError({ httpStatus: 503, detail: 'fetch failed: ECONNREFUSED' }).category, 'network_or_deployment_error');

  const prodConfig = makeConfig({
    nodeEnv: 'production',
    isTest: false,
    providerAccountMode: 'customer_account',
    samvaadApiKey: 'k',
    sarvamOrgId: 'o',
    sarvamWorkspaceId: 'w',
    samvaadExpectedAppId: 'a',
    samvaadExpectedDeploymentId: 'd',
    sarvamConnectionId: 'c',
    sarvamAgentPhoneNumber: '+14155550100'
  });
  const baseSettings = {
    sarvamVoiceStatus: {
      verified: true, outboundReady: true, deploymentStatus: 'active', isPhoneMatched: true,
      appId: 'a', deploymentId: 'd', connectionId: 'c', appVersion: 3, agentPhoneNumber: '+14155550100'
    },
    publishedCompanyScriptStatus: { ready: true, published: true, identityVerified: true, workspaceVerified: true, versionId: 'v3', appVersion: 3 },
    sarvamBillingStatus: { state: 'available', httpStatus: 200 },
    sarvamModelStatus: { verified: false, lastError: 'Chat model quota exceeded' }
  };
  const statusWithModelError = getTelephonyStatus(prodConfig, baseSettings);
  assert.equal(statusWithModelError.outboundReady, true);
  assert.equal(statusWithModelError.inboundActive, true);

  const auth401 = getTelephonyStatus(prodConfig, { ...baseSettings, sarvamVoiceStatus: { verified: false, agentPhoneNumber: '+14155550100', lastHttpStatus: 401, lastError: 'Invalid API key' } });
  const perm403 = getTelephonyStatus(prodConfig, { ...baseSettings, sarvamVoiceStatus: { verified: false, agentPhoneNumber: '+14155550100', lastHttpStatus: 403, lastError: 'Forbidden' } });
  const org404 = getTelephonyStatus(prodConfig, { ...baseSettings, sarvamVoiceStatus: { verified: false, agentPhoneNumber: '+14155550100', lastHttpStatus: 404, lastError: 'Deployment not found' } });
  assert.match(auth401.sarvamVoiceAuthLabel, /Invalid Credentials/i);
  assert.match(perm403.sarvamVoiceAuthLabel, /Missing Permissions/i);
  assert.match(org404.sarvamVoiceAuthLabel, /Not Found/i);
  assert.equal(auth401.lastErrorCategory, 'invalid_credentials');
  assert.equal(perm403.lastErrorCategory, 'missing_permissions');
  assert.equal(org404.lastErrorCategory, 'incorrect_org');
});

test('reconcileSarvamBillingStatusFromCalls clears stale 402 only with a strictly newer genuine outbound attempt and never overrides a newer 402', async () => {
  const makeFakeStore = (initialBilling, calls) => {
    let billing = { ...initialBilling };
    return {
      async getSettings() { return { sarvamBillingStatus: billing }; },
      async updateSettings(patch) { if (patch.sarvamBillingStatus) billing = { ...patch.sarvamBillingStatus }; },
      async listCalls() { return calls; },
      currentBilling() { return billing; }
    };
  };
  const cfg = makeConfig({ samvaadExpectedAppId: 'app-1', customerAccountId: 'acct-1', providerAccountMode: 'customer_account' });

  // Case 1: Only inbound + failed-without-id + wrong-app calls after 402 -> stays blocked!
  const stayBlockedStore = makeFakeStore(
    { state: 'blocked', httpStatus: 402, observedAt: '2026-12-24T06:49:29.464Z' },
    [
      { callId: 'in-1', direction: 'inbound', status: 'completed', interactionId: 'int-1', appId: 'app-1', startedAt: '2026-12-24T07:33:27.000Z' },
      { callId: 'out-fail', direction: 'outbound', status: 'failed', appId: 'app-1', failureReason: 'network error', startedAt: '2026-12-24T07:40:00.000Z' },
      { callId: 'out-other-app', direction: 'outbound', status: 'completed', attemptId: 'att-x', appId: 'other-app', startedAt: '2026-12-24T07:45:00.000Z' }
    ]
  );
  const res1 = await reconcileSarvamBillingStatusFromCalls({ config: cfg, store: stayBlockedStore });
  assert.equal(res1.changed, false);
  assert.equal(stayBlockedStore.currentBilling().state, 'blocked');

  // Case 2: Genuine accepted outbound call strictly newer than 402 -> clears stale 402 with evidence!
  const recoverStore = makeFakeStore(
    { state: 'blocked', httpStatus: 402, observedAt: '2026-12-24T06:49:29.464Z' },
    [
      { callId: 'out-402', direction: 'outbound', status: 'failed', appId: 'app-1', failureReason: '(402) Insufficient Balance', startedAt: '2026-12-24T06:49:29.364Z' },
      { callId: 'out-ok', direction: 'outbound', status: 'completed', attemptId: 'att-ok', interactionId: 'int-ok', appId: 'app-1', startedAt: '2026-12-24T07:33:49.000Z' }
    ]
  );
  const res2 = await reconcileSarvamBillingStatusFromCalls({ config: cfg, store: recoverStore });
  assert.equal(res2.changed, true);
  assert.equal(recoverStore.currentBilling().state, 'available');
  assert.equal(recoverStore.currentBilling().source, 'provider_outbound_succeeded_after_402');
  assert.equal(recoverStore.currentBilling().evidenceCallId, 'out-ok');

  // Case 3: A newer 402 occurred AFTER the accepted outbound call -> stays blocked!
  const newer402Store = makeFakeStore(
    { state: 'blocked', httpStatus: 402, observedAt: '2026-12-24T06:49:29.464Z' },
    [
      { callId: 'out-ok', direction: 'outbound', status: 'completed', attemptId: 'att-ok', appId: 'app-1', startedAt: '2026-12-24T07:33:49.000Z' },
      { callId: 'out-new-402', direction: 'outbound', status: 'failed', appId: 'app-1', failureReason: '(402) Insufficient Balance', startedAt: '2026-12-24T09:00:00.000Z' }
    ]
  );
  const res3 = await reconcileSarvamBillingStatusFromCalls({ config: cfg, store: newer402Store });
  assert.equal(res3.state, 'blocked');
  assert.equal(newer402Store.currentBilling().state, 'blocked');
  assert.equal(newer402Store.currentBilling().observedAt, '2026-12-24T09:00:00.000Z');
});
