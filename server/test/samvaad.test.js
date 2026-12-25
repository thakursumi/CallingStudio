import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';
import { Models } from '../src/db/models.js';
import { migrateStateToModels } from '../src/db/migrateLocalToMongo.js';
import { normalizeOutboundPhone, normalizePhoneNumber } from '../src/utils/phone.js';
import { signAuthToken } from '../src/middleware/auth.js';
import {
  authenticateSamvaadWebhook,
  createSarvamOutboundCallRequest,
  extractSamvaadInsights,
  updateSarvamDeploymentVersion,
  verifySarvamWebhookSignature
} from '../src/services/samvaad.js';

const CALL_CONSENT_FIXTURE = {
  source: 'written_opt_in',
  reference: 'test consent record 001',
  occurredAt: '2020-01-01T10:00:00Z'
};

const EXPLICIT_CONSENT_FIXTURE = { consentConfirmed: true, consentEvidence: CALL_CONSENT_FIXTURE };

test('deployment PATCH timeout is resolved by read-back without sending a second update', async () => {
  const originalFetch = global.fetch;
  let remoteVersion = 6;
  let patchCount = 0;
  let readCount = 0;
  const before = {
    deployment_id: 'deployment-timeout-test',
    name: 'Test agent',
    app_id: 'app-timeout-test',
    app_version: 6,
    status: 'active',
    phone_numbers: ['+14155550100'],
    connection_configs: [{ connection_id: 'connection-test', phone_numbers: ['+14155550100'] }],
    inbound_config: null,
    webhook_config: null
  };
  try {
    global.fetch = async (_url, init = {}) => {
      if (init.method === 'PATCH') {
        patchCount += 1;
        remoteVersion = Number(JSON.parse(String(init.body || '{}')).app_version);
        throw new TypeError('fetch failed after provider accepted request');
      }
      if (init.method === 'GET') {
        readCount += 1;
        return new Response(JSON.stringify({ ...before, app_version: remoteVersion }), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        });
      }
      throw new Error(`Unexpected deployment request: ${init.method}`);
    };
    const result = await updateSarvamDeploymentVersion({
      apiKey: 'test-key',
      orgId: 'org-test',
      workspaceId: 'workspace-test',
      deploymentId: 'deployment-timeout-test',
      targetAppVersion: 7,
      expectedPhone: '+14155550100',
      currentDeployment: before
    });
    assert.equal(result.verifiedAppVersion, 7);
    assert.equal(result.recoveredAfterAmbiguousWrite, true);
    assert.equal(patchCount, 1, 'ambiguous PATCH outcome is never retried blindly');
    assert.equal(readCount, 1, 'the provider deployment is read back once to resolve the timeout');
  } finally {
    global.fetch = originalFetch;
  }
});

test('updateSarvamDeploymentVersion pauses, patches, resumes, and verifies when refreshActiveRouting is enabled', async () => {
  const originalFetch = global.fetch;
  const seq = [];
  let remoteVersion = 10;
  let remoteStatus = 'active';
  const before = {
    deployment_id: 'dep-refresh-test',
    name: 'Shared Inbound',
    app_id: 'app-shared',
    app_version: 10,
    status: 'active',
    connection_configs: [{ connection_id: 'conn-1', phone_numbers: ['+917965864612'] }],
    inbound_config: { start_time: '00:00:00', end_time: '23:59:00', timezone: 'Asia/Kolkata' },
    webhook_config: { url: null, webhook_id: 'wh-1' }
  };
  try {
    global.fetch = async (url, init = {}) => {
      if (init.method === 'PUT' && String(url).endsWith('/status')) {
        const { action } = JSON.parse(String(init.body || '{}'));
        seq.push(`PUT:${action}`);
        remoteStatus = action === 'pause' ? 'paused' : 'active';
        return new Response(JSON.stringify({ status: remoteStatus }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (init.method === 'PATCH') {
        const body = JSON.parse(String(init.body || '{}'));
        seq.push(`PATCH:v${body.app_version}`);
        assert.equal(body.webhook_config?.webhook_id, 'wh-1');
        assert.equal(body.connection_configs?.[0]?.phone_numbers?.[0], '+917965864612');
        remoteVersion = Number(body.app_version);
        return new Response(JSON.stringify({ ...before, app_version: remoteVersion, status: remoteStatus }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (init.method === 'GET') {
        seq.push(`GET:v${remoteVersion}:${remoteStatus}`);
        return new Response(JSON.stringify({ ...before, app_version: remoteVersion, status: remoteStatus }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`Unexpected call: ${init.method} ${url}`);
    };
    const res = await updateSarvamDeploymentVersion({
      apiKey: 'test-key',
      orgId: 'org-test',
      workspaceId: 'ws-test',
      deploymentId: 'dep-refresh-test',
      targetAppVersion: 6,
      expectedPhone: '+917965864612',
      currentDeployment: before,
      refreshActiveRouting: true
    });
    assert.deepEqual(seq, ['PUT:pause', 'PATCH:v6', 'PUT:resume', 'GET:v6:active']);
    assert.equal(res.verifiedAppVersion, 6);
    assert.equal(res.after.status, 'active');
  } finally {
    global.fetch = originalFetch;
  }
});

test('Sarvam Voice Agents webhook HMAC verifies timestamp plus exact raw body', () => {
  const rawBody = '{"interaction_id":"interaction-test-1","status":"completed"}';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const secret = 'whsec_local-test-signing-secret';
  const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const request = {
    rawBody,
    body: JSON.parse(rawBody),
    headers: { 'sarvam-signature': `sha256=${signature}`, 'sarvam-timestamp': timestamp }
  };

  assert.equal(verifySarvamWebhookSignature(rawBody, timestamp, `sha256=${signature}`, secret), true);
  assert.equal(verifySarvamWebhookSignature(`${rawBody} `, timestamp, `sha256=${signature}`, secret), false);
  assert.deepEqual(authenticateSamvaadWebhook(request, {
    samvaadWebhookSecret: secret,
    samvaadReplayWindowSeconds: 300
  }), { ok: true });

  const staleTimestamp = '1';
  const staleSignature = crypto.createHmac('sha256', secret).update(`${staleTimestamp}.${rawBody}`).digest('hex');
  const stale = authenticateSamvaadWebhook({
    ...request,
    headers: { 'sarvam-signature': `sha256=${staleSignature}`, 'sarvam-timestamp': staleTimestamp }
  }, { samvaadWebhookSecret: secret, samvaadReplayWindowSeconds: 300 });
  assert.equal(stale.statusCode, 401);
  assert.match(stale.error, /stale|expired/i);
});

test('Sarvam instant outbound uses the documented url/metadata webhook shape', async () => {
  const originalFetch = globalThis.fetch;
  let sentPayload = null;
  globalThis.fetch = async (_url, options = {}) => {
    sentPayload = JSON.parse(options.body);
    return new Response(JSON.stringify({ attempt_id: 'attempt-test-1' }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const result = await createSarvamOutboundCallRequest({
      apiKey: 'test-workspace-key',
      orgId: 'org-test',
      workspaceId: 'workspace-test',
      appId: 'agent-test',
      appVersion: 2,
      connectionId: 'connection-test',
      agentPhoneNumber: '+919999999999',
      userPhoneNumber: '+918888888888',
      webhookConfig: {
        callback_url: 'https://example.test/api/webhooks/samvaad',
        auth_token: 'must-not-be-forwarded',
        metadata: { source: 'crm' }
      }
    });

    assert.equal(result.attempt_id, 'attempt-test-1');
    assert.deepEqual(sentPayload.webhook_config, {
      url: 'https://example.test/api/webhooks/samvaad',
      metadata: { source: 'crm' }
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

async function createSamvaadTestServer(overrides = {}, { reuseTmpDir = '' } = {}) {
  const tmpDir = reuseTmpDir || await fs.mkdtemp(path.join(os.tmpdir(), 'm2w-samvaad-test-'));
  const dataFilePath = path.join(tmpDir, 'db.json');
  const recordingsDir = path.join(tmpDir, 'recordings');

  const config = {
    nodeEnv: 'test',
    bypassWorkspaceAdminForLegacyTests: true,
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
    n8nWebhookSecret: 'test-n8n-secret',
    samvaadExpectedAppId: 'app-test-voice-001',
    samvaadExpectedDeploymentId: 'deployment-test-001',
    samvaadWebhookSecret: 'test-samvaad-secret-token-32chars!!',
    crmLookupToken: 'test-crm-lookup-token-32chars!!',
    sarvamOrgId: 'org-test',
    sarvamWorkspaceId: 'ws-test',
    samvaadApiKey: 'test-analytics-key',
    sarvamAnalyticsApiKey: 'test-analytics-key',
    samvaadApiKeyVar: 'SAMVAAD_API_KEY',
    samvaadReplayWindowSeconds: 300,
    recordingsDir,
    skipSampleSeed: true,
    telephonyProvider: 'sarvam_samvaad',
    telephonyCallerId: '+14155550100',
    sarvamAgentPhoneNumber: '+14155550100',
    sarvamAppVersion: null,
    sarvamConnectionId: '',
    publicWebhookBaseUrl: '',
    callingHoursStart: '09:30',
    callingHoursEnd: '19:00',
    callingHoursTimezone: 'Asia/Kolkata',
    dataRetentionDays: 90,
    recordingConsentRequired: true,
    ...overrides
  };

  const store = await createDataStore(config, { dataFilePath, forceLocalStore: true, skipSampleSeed: true });
  const queueManager = await createCampaignQueueManager(config, store);
  const { httpServer, scopedStore } = createApp({ config, store, queueManager });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const addr = httpServer.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    config,
    store,
    scopedStore,
    tmpDir,
    dataFilePath,
    recordingsDir,
    close: async ({ cleanup = true } = {}) => {
      await new Promise((resolve) => httpServer.close(resolve));
      await queueManager.close();
      await store.close();
      if (cleanup) {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    }
  };
}

async function setupAdminJwt(baseUrl) {
  const res = await fetch(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Sumit Admin', email: 'admin@m2w.test', password: 'StrongTestPassword123!' })
  });
  const json = await res.json();
  assert.equal(res.status, 201);
  return json.token;
}

function buildRealisticSamvaadPayload(overrides = {}) {
  return {
    app_id: 'app-test-voice-001',
    app_version: 2,
    deployment_id: 'deployment-test-001',
    interaction_id: '20261113/int-8448d531-001',
    user_phone_number: '9876543210',
    agent_phone_number: '+14155550100',
    duration: 184,
    start_datetime: '2026-11-13T09:00:00Z',
    end_datetime: '2026-11-13T09:03:04Z',
    interaction_transcript: [
      {
        role: 'agent',
        en_text: 'Namaste! I am M2W Realty AI assistant speaking about Bambora Farms.',
        indic_text: 'Namaste! Main M2W Realty ki AI assistant bol rahi hoon.'
      },
      {
        role: 'user',
        en_text: 'Hi, I am Rajeev Singh from Udaipur. My budget is around 85 lakhs for a weekend farmhouse plot.',
        indic_text: 'Hi, main Rajeev Singh bol raha hoon Udaipur se. Budget 85 lakh hai weekend farmhouse plot ke liye.'
      },
      {
        role: 'user',
        en_text: 'Please arrange a site visit this Sunday morning and share RERA approval details. Yes, send on WhatsApp.',
        indic_text: 'Sunday subah site visit dekhna chahta hoon, RERA approval aur road access bhi verify karna hai. Haan WhatsApp kar dijiye.'
      }
    ],
    final_agent_variables: {
      customer_name: 'Rajeev Singh',
      preferred_location: 'Near Udaipur',
      budget: '₹85 lakh',
      preferred_property: 'Weekend Farmhouse Plot',
      interest_level: 'HOT',
      site_visit_requested: true,
      preferred_visit_time: 'Sunday 10:30 AM IST',
      callback_requested: true,
      preferred_callback_time: 'Tomorrow 5:00 PM IST',
      whatsapp_consent: true,
      objections: ['Asked about RERA approval and road access']
    },
    output_agent_variables: {
      summary: 'Rajeev Singh from Udaipur looking for a weekend farmhouse plot with ₹85L budget; requested unconfirmed Sunday site visit.'
    },
    metadata: { direction: 'inbound', provider: 'vobiz' },
    ...overrides
  };
}

test('normalizePhoneNumber normalizes Indian mobile and E.164 formats cleanly', () => {
  assert.equal(normalizePhoneNumber('+91 98765-43210'), '+919876543210');
  assert.equal(normalizePhoneNumber('09876543210'), '+919876543210');
  assert.equal(normalizePhoneNumber('9876543210'), '+919876543210');
  assert.equal(normalizePhoneNumber('919876543210'), '+919876543210');
  assert.equal(normalizePhoneNumber('+1 415 555 0100'), '+14155550100');
  assert.equal(normalizePhoneNumber(''), '');
});

test('outbound phone parsing validates a complete country code and rejects masked numbers and extensions', () => {
  for (const raw of ['9876543210', '919876543210', '+91 98765-43210', '09876543210', '00919876543210']) {
    assert.equal(normalizeOutboundPhone(raw), '+919876543210');
  }
  assert.equal(normalizeOutboundPhone('+1 202 555 0100'), '+12025550100');
  for (const raw of ['+999 9876543210', 'Customer: 9876543210', '+9198****3210', '+919876543210 ext 5']) {
    assert.equal(normalizeOutboundPhone(raw), '');
  }
});

test('an agent describing DNC does not create an opt-out, while an explicit customer request does', async () => {
  const run = (conversation) => extractSamvaadInsights({
    config: {},
    payload: { interaction_transcript: conversation },
    fullText: conversation.map((turn) => `${turn.role}: ${turn.en_text || turn.indic_text}`).join('\n'),
    callId: 'opt-out-fixture'
  });
  const agentExplanation = [
    { role: 'agent', en_text: 'If you ever want us to stop calling, please tell us.' },
    { role: 'customer', en_text: 'Thanks. Please tell me more about the property.' }
  ];
  assert.equal((await run(agentExplanation)).doNotCall, false);
  for (const customer of [
    { role: 'customer', en_text: 'Please do not call me again.' },
    { role: 'user', indic_text: 'फिर फोन मत करना।' }
  ]) {
    assert.equal((await run([...agentExplanation, customer])).doNotCall, true);
  }
});

test('Samvaad webhook enforces server secret, timestamp/nonce replay, deployment ID, and Zod schema', async () => {
  const srv = await createSamvaadTestServer();
  try {
    const payload = buildRealisticSamvaadPayload();

    // 1. Missing auth header -> 401 (body app_id/deployment_id cannot authenticate)
    const noAuth = await fetch(`${srv.baseUrl}/api/webhooks/samvaad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    assert.equal(noAuth.status, 401);

    // Public dev tunnels forward the original client IP. Only a loopback proxy
    // is trusted, so the rate limiter must reject unauthenticated requests cleanly.
    const tunneledNoAuth = await fetch(`${srv.baseUrl}/api/webhooks/samvaad`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '203.0.113.14'
      },
      body: JSON.stringify(payload)
    });
    assert.equal(tunneledNoAuth.status, 401);

    // 2. Stale replay timestamp -> 401
    const staleTs = await fetch(`${srv.baseUrl}/api/webhooks/samvaad`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Samvaad-Secret': srv.config.samvaadWebhookSecret,
        'X-Samvaad-Timestamp': String(Math.floor((Date.now() - 900_000) / 1000))
      },
      body: JSON.stringify(payload)
    });
    assert.equal(staleTs.status, 401);

    // 3. Mismatched deployment_id -> 403
    const badDep = await fetch(`${srv.baseUrl}/api/webhooks/samvaad`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${srv.config.samvaadWebhookSecret}`
      },
      body: JSON.stringify({ ...payload, deployment_id: 'wrong-deployment-id' })
    });
    assert.equal(badDep.status, 403);

    // 4. Malformed payload (missing interaction_id) -> 400
    const badBody = await fetch(`${srv.baseUrl}/api/webhooks/samvaad`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Samvaad-Secret': srv.config.samvaadWebhookSecret
      },
      body: JSON.stringify({ app_id: payload.app_id, deployment_id: payload.deployment_id })
    });
    assert.equal(badBody.status, 400);

    // 5. Valid HMAC signature + nonce succeeds, second call with same nonce rejected (409)
    const raw = JSON.stringify(payload);
    const sig = `sha256=${crypto.createHmac('sha256', srv.config.samvaadWebhookSecret).update(raw).digest('hex')}`;
    const nonceHeaders = {
      'Content-Type': 'application/json',
      'X-Samvaad-Signature': sig,
      'X-Samvaad-Timestamp': new Date().toISOString(),
      'X-Samvaad-Nonce': 'nonce-unique-1'
    };
    const first = await fetch(`${srv.baseUrl}/api/webhooks/samvaad`, { method: 'POST', headers: nonceHeaders, body: raw });
    assert.equal(first.status, 200);
    const replay = await fetch(`${srv.baseUrl}/api/webhooks/samvaad`, { method: 'POST', headers: nonceHeaders, body: raw });
    assert.equal(replay.status, 409);
  } finally {
    await srv.close();
  }
});

test('Samvaad webhook syncs Customer, Lead, Call, Transcript, Memory, unconfirmed Appointment, tolerates offline n8n, deduplicates interaction_id, persists restart, and serves on_start lookup', async () => {
  // Dead localhost port simulates offline n8n without hanging external DNS
  const deadN8nUrl = 'http://127.0.0.1:59999/webhook/offline';
  let srv = await createSamvaadTestServer({ n8nFollowupWebhookUrl: deadN8nUrl });
  const persistedDir = srv.tmpDir;
  const persistedDbFile = srv.dataFilePath;

  try {
    const token = await setupAdminJwt(srv.baseUrl);
    const agentsBefore = await srv.store.listAgents();
    const kbBefore = await srv.store.listKnowledge();

    const payload = buildRealisticSamvaadPayload();
    const ingestRes = await fetch(`${srv.baseUrl}/api/webhooks/samvaad`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Samvaad-Secret': srv.config.samvaadWebhookSecret
      },
      body: JSON.stringify(payload)
    });
    assert.equal(ingestRes.status, 200);
    const ingestJson = await ingestRes.json();
    assert.equal(ingestJson.ok, true);
    assert.equal(ingestJson.duplicate, false);
    assert.equal(ingestJson.interactionId, payload.interaction_id);
    assert.equal(ingestJson.n8nStatus, 'retry_pending');
    assert.equal(ingestJson.recordingStatus, 'blocked_no_consent');

    // Duplicate interaction_id delivery (without nonce) is ignored idempotently
    const dupRes = await fetch(`${srv.baseUrl}/api/webhooks/samvaad`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Samvaad-Secret': srv.config.samvaadWebhookSecret
      },
      body: JSON.stringify(payload)
    });
    assert.equal(dupRes.status, 200);
    const dupJson = await dupRes.json();
    assert.equal(dupJson.duplicate, true);
    assert.equal(dupJson.callId, ingestJson.callId);

    // Check CRM entities via API
    const custRes = await fetch(`${srv.baseUrl}/api/customers/${ingestJson.customerId}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const custData = await custRes.json();
    assert.equal(custRes.status, 200);
    assert.equal(custData.customer.normalizedPhone, '+919876543210');
    assert.equal(custData.customer.totalCalls, 1); // Did NOT double count duplicate!
    assert.equal(custData.memory.budget, '₹85 lakh');
    assert.equal(custData.memory.propertyPreference, 'Weekend Farmhouse Plot');
    assert.ok(custData.memory.objections.some((o) => o.includes('RERA approval')));
    assert.equal(custData.appointments.length, 1);
    assert.equal(custData.appointments[0].siteVisitConfirmed, false);
    assert.equal(custData.appointments[0].status, 'pending_verification');

    // Check Call Details endpoint returns Transcript, Recording status, Customer, and n8n retry event
    const callRes = await fetch(`${srv.baseUrl}/api/calls/${ingestJson.callId}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const callData = await callRes.json();
    assert.equal(callRes.status, 200);
    assert.equal(callData.call.channel, 'samvaad_inbound');
    assert.equal(callData.call.n8nExecutionStatus, 'retry_pending');
    assert.equal(callData.transcript.turns.length, 3);
    assert.equal(callData.recording.status, 'blocked_no_consent');
    assert.ok(callData.events.some((e) => e.eventType === 'n8n_dispatch' && e.status === 'retry_pending'));

    // Ensure agent prompt & KB facts were NOT mutated automatically
    const agentsAfter = await srv.store.listAgents();
    const kbAfter = await srv.store.listKnowledge();
    assert.equal(agentsAfter[0].systemPrompt, agentsBefore[0].systemPrompt);
    assert.deepEqual(kbAfter.map((k) => k.claim), kbBefore.map((k) => k.claim));

    // Close server WITHOUT deleting tmpDir, boot new server reading same persisted DB -> verify persistence across restart & on_start lookup
    await srv.close({ cleanup: false });
    srv = await createSamvaadTestServer({ skipSampleSeed: true });
    // Swap store via restarted instance pointing directly to persistedDbFile
    await srv.close();

    const restartedStore = await createDataStore(srv.config, { dataFilePath: persistedDbFile, forceLocalStore: true, skipSampleSeed: true });
    const restartedQueue = await createCampaignQueueManager(srv.config, restartedStore);
    const restartedApp = createApp({ config: srv.config, store: restartedStore, queueManager: restartedQueue });
    await new Promise((r) => restartedApp.httpServer.listen(0, '127.0.0.1', r));
    const restartedUrl = `http://127.0.0.1:${restartedApp.httpServer.address().port}`;

    try {
      // Unauthenticated on_start -> 401
      const noToken = await fetch(`${restartedUrl}/api/crm/on-start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caller_phone: '09876543210' })
      });
      assert.equal(noToken.status, 401);

      // Authenticated on_start lookup using 0-prefixed format matches +919876543210
      const lookupRes = await fetch(`${restartedUrl}/api/crm/on-start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': srv.config.crmLookupToken
        },
        body: JSON.stringify({ caller_phone: '09876543210' })
      });
      assert.equal(lookupRes.status, 200);
      const profile = await lookupRes.json();
      assert.equal(profile.found, true);
      assert.equal(profile.customer_name, 'Rajeev Singh');
      assert.equal(profile.budget, '₹85 lakh');
      assert.equal(profile.property_preference, 'Weekend Farmhouse Plot');
      assert.equal(profile.interaction_count, 1);
      assert.equal(profile.site_visit_confirmed, false);
      assert.ok(profile.previous_objections.length >= 1);
      assert.ok(profile.prompt_context.includes('Rajeev Singh'));

      // Unknown caller returns found=false cleanly
      const unknownRes = await fetch(`${restartedUrl}/api/crm/on-start?caller_phone=%2B919111122222`, {
        headers: { Authorization: `Bearer ${srv.config.crmLookupToken}` }
      });
      const unknownJson = await unknownRes.json();
      assert.equal(unknownRes.status, 200);
      assert.equal(unknownJson.found, false);
    } finally {
      await new Promise((r) => restartedApp.httpServer.close(r));
      await restartedQueue.close();
      await restartedStore.close();
    }
  } finally {
    await fs.rm(persistedDir, { recursive: true, force: true });
  }
});

test('Samvaad Analytics sync stores consented WAV recording safely, serves authenticated audio, and retries pending n8n events', async () => {
  // Spin up local mock n8n receiver to verify retry delivery
  const n8nReceived = [];
  const mockN8n = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      n8nReceived.push({ headers: req.headers, body: JSON.parse(body) });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((r) => mockN8n.listen(0, '127.0.0.1', r));
  const n8nUrl = `http://127.0.0.1:${mockN8n.address().port}/webhook/followup`;

  const srv = await createSamvaadTestServer({ n8nFollowupWebhookUrl: n8nUrl });
  const originalFetch = globalThis.fetch;

  try {
    const token = await setupAdminJwt(srv.baseUrl);
    const wavBytes = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'ascii');
    const seenAnalyticsRequests = [];

    globalThis.fetch = async (url, init) => {
      const target = String(url);
      if (target.startsWith('https://apps.sarvam.ai/api/analytics/v1/')) {
        seenAnalyticsRequests.push({ target, headers: init?.headers });
        if (target.includes('/interactions')) {
          return new Response(JSON.stringify({
            interactions: [
              {
                interaction_id: '20261113/hist-rec-001',
                app_id: srv.config.samvaadExpectedAppId,
                deployment_id: srv.config.samvaadExpectedDeploymentId,
                user_phone_number: '+919988776655',
                duration: 95,
                recording_consent: true,
                interaction_transcript: [
                  { role: 'agent', en_text: 'Namaste from M2W Realty.' },
                  { role: 'user', en_text: 'Yes, recording is okay. Looking for 1 Cr farmhouse near Udaipur.' }
                ]
              }
            ]
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (target.includes('/recordings/20261113%2Fhist-rec-001')) {
          return new Response(wavBytes, { status: 200, headers: { 'Content-Type': 'audio/wav' } });
        }
        return new Response('Not found', { status: 404 });
      }
      return originalFetch(url, init);
    };

    const syncRes = await originalFetch(`${srv.baseUrl}/api/integrations/samvaad/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ include_transcript: true, include_recordings: true })
    });
    assert.equal(syncRes.status, 200);
    const syncJson = await syncRes.json();
    assert.equal(syncJson.imported, 1);
    assert.equal(seenAnalyticsRequests[0].headers['X-API-Key'], srv.config.sarvamAnalyticsApiKey);

    const recsRes = await originalFetch(`${srv.baseUrl}/api/recordings`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const recsJson = await recsRes.json();
    assert.equal(recsJson.recordings.length, 1);
    assert.equal(recsJson.recordings[0].status, 'stored');
    assert.equal(recsJson.recordings[0].consentGranted, true);

    // Playback requires auth JWT -> 401 unauthenticated, 200 + bytes with JWT
    const playbackPath = recsJson.recordings[0].playbackUrl;
    const unauthAudio = await originalFetch(`${srv.baseUrl}${playbackPath}`);
    assert.equal(unauthAudio.status, 401);

    const authAudio = await originalFetch(`${srv.baseUrl}${playbackPath}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(authAudio.status, 200);
    assert.ok(authAudio.headers.get('content-type').includes('audio/wav'));
    const downloadedBuf = Buffer.from(await authAudio.arrayBuffer());
    assert.deepEqual(downloadedBuf, wavBytes);

    // Simulate a retry_pending event and retry against mock n8n
    await srv.store.createCallEvent({
      callId: recsJson.recordings[0].callId,
      interactionId: '20261113/hist-rec-001',
      customerId: recsJson.recordings[0].customerId,
      eventType: 'n8n_dispatch',
      source: 'n8n',
      status: 'retry_pending',
      metadata: { targetUrl: n8nUrl, envelope: { interaction_id: '20261113/hist-rec-001', summary: 'Retry test' } }
    });

    const retryRes = await originalFetch(`${srv.baseUrl}/api/integrations/retry-events`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    const retryJson = await retryRes.json();
    assert.equal(retryRes.status, 200);
    assert.equal(retryJson.retried, 1);
    assert.equal(n8nReceived.length, 1);
    assert.ok(n8nReceived[0].headers['x-m2w-signature'].startsWith('sha256='));
  } finally {
    globalThis.fetch = originalFetch;
    await srv.close();
    await new Promise((r) => mockN8n.close(r));
  }
});

test('Mongoose schemas validate all required collections & migrateStateToModels imports idempotently', async () => {
  // Confirm Mongoose models validate required fields properly
  assert.ok(Models.Customer && Models.Lead && Models.CallRecord && Models.Transcript && Models.Recording && Models.Appointment && Models.AgentMemory && Models.CallEvent);
  const custDoc = new Models.Customer({ customerId: 'cust-1', normalizedPhone: '+919876543210', name: 'Test Customer' });
  await custDoc.validate();
  const badCall = new Models.CallRecord({});
  await assert.rejects(() => badCall.validate()); // missing callId & startedAt fails cleanly

  // Check unique interactionId index definition on CallRecord
  const indexes = Models.CallRecord.schema.indexes();
  assert.ok(indexes.some(([fields, opts]) => fields.interactionId === 1 && opts.unique && opts.sparse));

  // In-memory mock Mongoose collections to test migrateStateToModels idempotency
  const buckets = new Map();
  const makeMockModel = (key) => {
    buckets.set(key, []);
    return {
      findOne: (q) => ({
        lean: async () => {
          const rows = buckets.get(key);
          const match = (d, cond) => {
            if (cond.$or) return cond.$or.some((sub) => match(d, sub));
            return Object.entries(cond).every(([k, v]) => v !== undefined && d[k] === v);
          };
          return rows.find((r) => match(r, q)) || null;
        }
      }),
      create: async (doc) => {
        buckets.get(key).push(doc);
        return doc;
      }
    };
  };

  const mockModels = {
    User: makeMockModel('users'),
    Agent: makeMockModel('agents'),
    KnowledgeItem: makeMockModel('knowledge'),
    Customer: makeMockModel('customers'),
    Lead: makeMockModel('leads'),
    CallRecord: makeMockModel('calls'),
    Transcript: makeMockModel('transcripts'),
    Recording: makeMockModel('recordings'),
    Appointment: makeMockModel('appointments'),
    AgentMemory: makeMockModel('agentMemories'),
    CallEvent: makeMockModel('callEvents'),
    Campaign: makeMockModel('campaigns'),
    CampaignQueueItem: makeMockModel('campaignQueue'),
    PlatformSettings: makeMockModel('settings'),
    ActivityLog: makeMockModel('activities')
  };

  const sampleLocalState = {
    users: [{ userId: 'usr-ff4cf706', email: 'thakursumit498@gmail.com', name: 'Sumit Thakur', role: 'admin', passwordHash: 'bcrypt' }],
    leads: [
      { leadId: 'lead-sample-1', name: 'Sample', phone: '+919800000001', isSample: true },
      { leadId: 'lead-live-1', name: 'Live Lead', phone: '9876543210', isSample: false }
    ],
    calls: [
      { callId: 'call-1', interactionId: '20261113/id-1', startedAt: '2026-11-13T10:00:00Z', isSample: false },
      { callId: 'practice-call-1', channel: 'browser_mic', startedAt: '2026-11-13T10:01:00Z', isSample: true }
    ],
    transcripts: [
      { transcriptId: 'transcript-live', callId: 'call-1' },
      { transcriptId: 'transcript-practice', callId: 'practice-call-1' }
    ],
    appointments: [
      { appointmentId: 'appointment-live' },
      { appointmentId: 'appointment-practice', sourceCallId: 'practice-call-1' }
    ],
    activities: [{ activityId: 'activity-practice', entityId: 'practice-call-1' }]
  };

  const pass1 = await migrateStateToModels({ state: sampleLocalState, models: mockModels, includeSample: false });
  assert.equal(pass1.users.inserted, 1);
  assert.equal(pass1.leads.totalCandidate, 1); // excluded sample!
  assert.equal(pass1.leads.inserted, 1);
  assert.equal(pass1.calls.inserted, 1);
  assert.equal(pass1.transcripts.totalCandidate, 1); // browser mic descendants never migrate
  assert.equal(pass1.transcripts.inserted, 1);
  assert.equal(pass1.appointments.totalCandidate, 1);
  assert.equal(pass1.appointments.inserted, 1);
  assert.equal(pass1.activities.totalCandidate, 0);
  assert.equal(buckets.get('leads')[0].normalizedPhone, '+919876543210');

  // Running migration a second time creates zero duplicates
  const pass2 = await migrateStateToModels({ state: sampleLocalState, models: mockModels, includeSample: false });
  assert.equal(pass2.users.inserted, 0);
  assert.equal(pass2.users.skippedExisting, 1);
  assert.equal(pass2.leads.inserted, 0);
  assert.equal(pass2.calls.inserted, 0);
  assert.equal(pass2.transcripts.inserted, 0);
  assert.equal(pass2.appointments.inserted, 0);
});

test('outbound eligibility uses the exact destination, distinguishes missing consent, and preserves duplicate opt-outs', async () => {
  const srv = await createSamvaadTestServer({
    outboundRequireDocumentedConsent: true,
    callingHoursStart: '00:00', callingHoursEnd: '23:59', callingHoursTimezone: 'UTC'
  });
  const originalFetch = global.fetch;
  try {
    const token = await setupAdminJwt(srv.baseUrl);
    const agentToken = signAuthToken({ userId: 'fixture-agent', role: 'agent' }, srv.config);
    const request = async (path, body, { method = 'POST', auth = token } = {}) => {
      const response = await originalFetch(`${srv.baseUrl}${path}`, {
        method, headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      return { status: response.status, data: await response.json() };
    };
    const basePath = '/api/telephony/outbound';
    const check = (body, options) => request(`${basePath}/eligibility`, body, options);
    global.fetch = async () => { throw new Error('Eligibility and blocked calls must not contact Sarvam'); };

    const saved = await srv.store.createLead({ name: 'Saved consent', phone: '09812340001', consentBasis: 'Web opt-in' });
    await srv.store.createLead({
      name: 'Legacy false flag', phone: '9812340003', consentBasis: 'Samvaad call interaction', doNotCall: 'false'
    });
    const archivedOptOut = await srv.store.createLead({
      name: 'Archived shared number', phone: '+91 98123 40002', normalizedPhone: '+919812340004',
      archived: true, consentBasis: 'Customer opted out', doNotCall: true,
      outboundOptOutId: 'original-opt-out', outboundOptOutAt: '2020-01-01T00:00:00Z'
    });
    const duplicate = await srv.store.createLead({
      name: 'New enquiry for shared number', phone: '919812340002', consentBasis: 'Customer submitted inquiry'
    });

    for (const phone of ['9812340001', '919812340001', '+91 98123-40001']) {
      const result = await check({ phone });
      assert.equal(result.status, 200);
      assert.equal(result.data.eligible, true);
      assert.equal(result.data.destination, '+919812340001');
      assert.equal(result.data.consentStatus, 'established');
      assert.equal(result.data.consentOnFile, true);
    }
    const agentResult = await check({ leadId: saved.leadId }, { auth: agentToken });
    assert.equal(agentResult.data.eligible, true);
    assert.ok(agentResult.data.destination.includes('*'));

    for (const phone of ['+919812340003', '+919812340004', '+919812340005']) {
      const result = await check({ phone, consentConfirmed: true });
      assert.equal(result.data.code, 'CONSENT_REQUIRED');
      assert.equal(result.data.consentStatus, 'unestablished');
      assert.equal(result.data.eligible, false);
    }
    assert.equal((await srv.store.readOutboundContactRecords()).permissions.length, 0);
    const manual = { phone: '98123-40004', ...EXPLICIT_CONSENT_FIXTURE };
    const manualCheck = await check(manual);
    assert.equal(manualCheck.data.eligible, true);
    assert.equal(manualCheck.data.consentOnFile, false);
    assert.equal((await srv.store.readOutboundContactRecords()).permissions.length, 0, 'eligibility is read only');
    assert.equal((await request(basePath, { phone: manual.phone, consentConfirmed: true })).data.code, 'CONSENT_REQUIRED');
    assert.equal((await check({ phone: '+9999812340001' })).data.code, 'INVALID_PHONE_NUMBER');

    const mixed = await request(basePath, { leadId: duplicate.leadId, phone: manual.phone, ...EXPLICIT_CONSENT_FIXTURE });
    assert.equal(mixed.status, 409);
    assert.equal(mixed.data.code, 'OUTBOUND_DESTINATION_MISMATCH');
    for (const destination of [{ leadId: duplicate.leadId }, { phone: '+919812340002' }]) {
      const blocked = await request(basePath, { ...destination, ...EXPLICIT_CONSENT_FIXTURE });
      assert.equal(blocked.status, 403);
      assert.equal(blocked.data.code, 'DNC_BLOCKED');
      const result = await check(destination);
      assert.equal(result.data.consentStatus, 'opted_out');
      assert.equal(result.data.restrictions.length, 1);
    }
    assert.equal((await request(`/api/leads/${archivedOptOut.leadId}`, { doNotCall: false }, { method: 'PATCH' })).status, 409);
    assert.equal((await request(`/api/leads/${archivedOptOut.leadId}`, null, { method: 'DELETE' })).status, 409);

    const reviewed = await check({ leadId: duplicate.leadId });
    const change = {
      leadId: duplicate.leadId, action: 'renewed', reviewKey: reviewed.data.reviewKey,
      destinationToken: reviewed.data.destinationToken, verifiedEvidence: true, evidence: CALL_CONSENT_FIXTURE
    };
    assert.equal((await request(`${basePath}/preferences`, change, { auth: agentToken })).status, 403);
    assert.equal((await request(`${basePath}/preferences`, { ...change, verifiedEvidence: false })).status, 400);
    const olderEvidence = { ...change, evidence: { ...CALL_CONSENT_FIXTURE, occurredAt: '2019-12-31T00:00:00Z' } };
    assert.equal((await request(`${basePath}/preferences`, olderEvidence)).data.code, 'CONSENT_EVIDENCE_INVALID');
    const renewed = await request(`${basePath}/preferences`, change);
    assert.equal(renewed.status, 201);
    assert.equal((await check({ phone: '9812340002' })).data.eligible, true);
    assert.equal((await srv.store.getLead(archivedOptOut.leadId)).doNotCall, true);
    const firstAudit = (await srv.store.readOutboundContactRecords({ phone: '+919812340002' })).permissions[0].history;
    assert.equal(firstAudit[0].decisionId, renewed.data.decision.decisionId);
    assert.ok(firstAudit[0].recordedBy.startsWith('usr-'));
    assert.equal(firstAudit[0].reference, CALL_CONSENT_FIXTURE.reference);
    assert.equal(firstAudit[0].reviewedRestrictions.length, 1);

    const revoke = await request(`${basePath}/preferences`, {
      phone: '9812340002', action: 'revoked', verifiedEvidence: true,
      evidence: { source: 'customer_opt_out', reference: 'fixture withdrawal record', occurredAt: '2020-01-02T10:00:00Z' }
    });
    assert.equal(revoke.status, 201);
    assert.equal((await check({ phone: '9812340002', ...EXPLICIT_CONSENT_FIXTURE })).data.code, 'CONSENT_REVOKED');
    const revoked = await check({ phone: '9812340002' });
    const again = await request(`${basePath}/preferences`, {
      phone: '9812340002', action: 'renewed', verifiedEvidence: true, reviewKey: revoked.data.reviewKey,
      evidence: { ...CALL_CONSENT_FIXTURE, occurredAt: '2020-01-03T10:00:00Z' }
    });
    assert.equal(again.status, 201);
    assert.equal((await check({ phone: '9812340002' })).data.eligible, true);
    const newerOptOut = await request(`/api/leads/${duplicate.leadId}`, { doNotCall: true }, { method: 'PATCH' });
    assert.equal(newerOptOut.status, 200);
    assert.equal((await check({ phone: '9812340002' })).data.code, 'DNC_BLOCKED');

    const beforeEdit = await check({ leadId: saved.leadId });
    await request(`/api/leads/${saved.leadId}`, { phone: '9812340006' }, { method: 'PATCH' });
    const staleCheck = await request(basePath, { leadId: saved.leadId, destinationToken: beforeEdit.data.destinationToken });
    assert.equal(staleCheck.data.code, 'OUTBOUND_DESTINATION_MISMATCH');
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('Sarvam Voice Agents verification, Instant Outbound (+14155550100), and outbound webhooks work end-to-end', async () => {
  // Compute a dynamic 1-minute calling window guaranteed NOT to include current UTC time
  const pastMinute = new Date(Date.now() - 120 * 60_000);
  const pad2 = (n) => String(n).padStart(2, '0');
  const blockedStart = `${pad2(pastMinute.getUTCHours())}:${pad2(pastMinute.getUTCMinutes())}`;
  const blockedEndMinute = new Date(pastMinute.getTime() + 60_000);
  const blockedEnd = `${pad2(blockedEndMinute.getUTCHours())}:${pad2(blockedEndMinute.getUTCMinutes())}`;

  const recordedOutboundRequests = [];
  const originalFetch = global.fetch;

  const srv = await createSamvaadTestServer({
    outboundRequireDocumentedConsent: true,
    callingHoursStart: '00:00',
    callingHoursEnd: '23:59',
    callingHoursTimezone: 'UTC',
    publicWebhookBaseUrl: 'https://example.test'
  });

  try {
    const token = await setupAdminJwt(srv.baseUrl);
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    };

    // 1. Before live verification, Integrations status MUST NOT falsely report Voice Agents/Outbound Ready
    const preStatusRes = await originalFetch(`${srv.baseUrl}/api/integrations/status`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(preStatusRes.status, 200);
    const preStatus = await preStatusRes.json();
    assert.equal(preStatus.statusSummary.sarvamVoiceAgentsApi, 'Not Connected');
    assert.equal(preStatus.statusSummary.sarvamNumber, '+14155550100');
    assert.equal(preStatus.statusSummary.inboundDeployment, 'Inactive');
    assert.equal(preStatus.statusSummary.outboundCalling, 'Not Ready');

    // Mock external apps.sarvam.ai endpoints cleanly while passing local server HTTP calls through
    global.fetch = async (url, init = {}) => {
      const target = String(url);
      if (target.startsWith('http://127.0.0.1:')) {
        return originalFetch(url, init);
      }

      assert.equal(init.headers?.['X-API-Key'], 'test-analytics-key');

      if (target === 'https://apps.sarvam.ai/api/app-authoring/v1/orgs/org-test/workspaces/ws-test/deployments') {
        return new Response(JSON.stringify({
          items: [
            {
              deployment_id: 'deployment-test-001',
              name: 'M2W Realty - Bambora Inbound AI',
              app_id: 'app-test-voice-001',
              app_name: 'Bambora Farms Sales Agent',
              status: 'active',
              phone_numbers: ['+14155550100']
            }
          ]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      if (target.includes('/api/app-authoring/v1/orgs/org-test/workspaces/ws-test/deployments/deployment-test-001')) {
        return new Response(JSON.stringify({
          deployment_id: 'deployment-test-001',
          name: 'M2W Realty - Bambora Inbound AI',
          app_id: 'app-test-voice-001',
          app_name: 'Bambora Farms Sales Agent',
          app_version: 3,
          status: 'active',
          phone_numbers: ['+14155550100'],
          connection_configs: [
            {
              connection_id: 'conn-vobiz-856',
              phone_numbers: ['+14155550100'],
              is_outbound_available: true
            }
          ]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      if (target === 'https://apps.sarvam.ai/api/outbounds/v1/orgs/org-test/workspaces/ws-test/outbounds') {
        const parsedBody = JSON.parse(String(init.body || '{}'));
        recordedOutboundRequests.push(parsedBody);
        if (parsedBody.user_config?.user_phone_number === '+919829099986') {
          return new Response(JSON.stringify({ detail: 'Destination is not enabled for this workspace.' }), {
            status: 422,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (parsedBody.user_config?.user_phone_number === '+919829099985') {
          return new Response(JSON.stringify({ status: 'accepted' }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (parsedBody.user_config?.user_phone_number === '+919829099984') {
          return new Response(JSON.stringify({ detail: 'vobiz: Phone number is registered under TRAI NDNC' }), {
            status: 403, headers: { 'Content-Type': 'application/json' }
          });
        }
        const attemptNum = recordedOutboundRequests.length;
        return new Response(JSON.stringify({
          attempt_id: attemptNum === 1 ? 'att-sarvam-777' : `att-sarvam-${attemptNum}`
        }), { status: 201, headers: { 'Content-Type': 'application/json' } });
      }

      if (target.includes('/api/analytics/v1/org-test/ws-test/app-test-voice-001/attempts')) {
        return new Response(JSON.stringify({
          items: [
            {
              attempt_id: 'att-sarvam-2',
              status: 'no_answer',
              user_phone_number: '+919829099988',
              agent_phone_number: '+14155550100',
              duration: 0,
              failure_reason: 'Customer did not answer'
            },
            ...(recordedOutboundRequests.some((request) => request.user_config?.user_phone_number === '+919829099987') ? [
            {
              attempt_id: 'att-sarvam-3',
              status: 'busy',
              user_phone_number: '+919829099987',
              agent_phone_number: '+14155550100',
              duration: 0,
              failure_reason: 'NO_FAILURE_REASON'
            }
            ] : [])
          ]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      return new Response('Not Found', { status: 404 });
    };

    // 2. Verify live deployment discovers app_version=3 and connection_id cleanly
    const verifyRes = await originalFetch(`${srv.baseUrl}/api/integrations/verify-sarvam-voice`, {
      method: 'POST',
      headers
    });
    assert.equal(verifyRes.status, 200);
    const verifyJson = await verifyRes.json();
    assert.equal(verifyJson.connected, true);
    assert.equal(verifyJson.outboundReady, true);
    assert.equal(verifyJson.appVersion, 3);
    assert.equal(verifyJson.connectionId, 'conn-vobiz-856');
    assert.equal(verifyJson.agentPhoneNumber, '+14155550100');

    const postStatusRes = await originalFetch(`${srv.baseUrl}/api/integrations/status`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const postStatus = await postStatusRes.json();
    assert.equal(postStatus.statusSummary.sarvamVoiceAgentsApi, 'Connected');
    assert.equal(postStatus.statusSummary.inboundDeployment, 'Active');
    assert.equal(postStatus.statusSummary.outboundCalling, 'Not Ready', 'provider verification does not bypass the unverified company script identity gate');
    assert.equal(postStatus.telephony.scriptIdentityVerified, false);

    // 3. Enforce auth, DNC, consent, phone validation, and calling hours before placing outbound call
    const unauthDial = await originalFetch(`${srv.baseUrl}/api/telephony/outbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+919829012345' })
    });
    assert.equal(unauthDial.status, 401);

    // Self-dial protection (+14155550100)
    const selfDial = await originalFetch(`${srv.baseUrl}/api/telephony/outbound`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ phone: '+14155550100', consentConfirmed: true })
    });
    assert.equal(selfDial.status, 400);

    // DNC lead creation & enforcement
    const dncLeadRes = await originalFetch(`${srv.baseUrl}/api/leads`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'DNC Buyer',
        phone: '+919829000011',
        classification: 'DO_NOT_CALL',
        doNotCall: true
      })
    });
    const { lead: dncLead } = await dncLeadRes.json();
    const duplicateNumberLeadRes = await originalFetch(`${srv.baseUrl}/api/leads`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Duplicate Warm Lead',
        phone: '+919829000011',
        classification: 'WARM',
        doNotCall: false
      })
    });
    const { lead: duplicateNumberLead } = await duplicateNumberLeadRes.json();
    const dncCustomer = await srv.store.upsertCustomerByPhone('+919829000022', {
      name: 'DNC Customer Record',
      doNotCall: true,
      classification: 'DO_NOT_CALL'
    });
    await srv.store.upsertMemoryByCustomerId(dncCustomer.customerId, {
      normalizedPhone: '+919829000022',
      doNotCall: true
    });
    const memoryBlockedAliasRes = await originalFetch(`${srv.baseUrl}/api/leads`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Memory Blocked Alias',
        phone: '+919829000022',
        classification: 'WARM',
        doNotCall: false
      })
    });
    const { lead: memoryBlockedAlias } = await memoryBlockedAliasRes.json();
    const leadListRes = await originalFetch(`${srv.baseUrl}/api/leads`, { headers });
    const leadList = await leadListRes.json();
    assert.equal(leadList.leads.find((lead) => lead.leadId === dncLead.leadId).effectiveDoNotCall, true);
    assert.equal(leadList.leads.find((lead) => lead.leadId === duplicateNumberLead.leadId).effectiveDoNotCall, true);
    assert.equal(leadList.leads.find((lead) => lead.leadId === memoryBlockedAlias.leadId).effectiveDoNotCall, true);

    const dncDial = await originalFetch(`${srv.baseUrl}/api/telephony/outbound`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ leadId: dncLead.leadId, ...EXPLICIT_CONSENT_FIXTURE })
    });
    assert.equal(dncDial.status, 403);
    assert.equal((await dncDial.json()).code, 'DNC_BLOCKED');

    // Lead missing consent rejected cleanly
    const noConsentRes = await originalFetch(`${srv.baseUrl}/api/leads`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Pending Consent Lead',
        phone: '+919829012345',
        consentBasis: 'pending_verification'
      })
    });
    const { lead: consentLead } = await noConsentRes.json();
    const noConsentDial = await originalFetch(`${srv.baseUrl}/api/telephony/outbound`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ leadId: consentLead.leadId })
    });
    assert.equal(noConsentDial.status, 403);
    assert.equal((await noConsentDial.json()).code, 'CONSENT_REQUIRED');

    // Calling-hours enforcement when window does not match current time
    await srv.scopedStore.updateSettings({ callingHours: { start: blockedStart, end: blockedEnd, timezone: 'UTC' } });
    const hoursBlocked = await originalFetch(`${srv.baseUrl}/api/telephony/outbound`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ leadId: consentLead.leadId, ...EXPLICIT_CONSENT_FIXTURE })
    });
    assert.equal(hoursBlocked.status, 409);
    assert.equal((await hoursBlocked.json()).code, 'OUTSIDE_CALLING_HOURS');
    assert.equal(recordedOutboundRequests.length, 0);

    // Restore permitted hours & initiate valid outbound call
    await srv.scopedStore.updateSettings({ callingHours: { start: '00:00', end: '23:59', timezone: 'UTC' } });
    const okDialRes = await originalFetch(`${srv.baseUrl}/api/telephony/outbound`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ leadId: consentLead.leadId, ...EXPLICIT_CONSENT_FIXTURE })
    });
    assert.equal(okDialRes.status, 201);
    const okDialJson = await okDialRes.json();
    assert.equal(okDialJson.attemptId, 'att-sarvam-777');
    assert.equal(okDialJson.status, 'initiated');
    assert.equal(okDialJson.answered, false);
    assert.equal(okDialJson.agentPhoneNumber, '+14155550100');

    assert.equal(recordedOutboundRequests.length, 1);
    assert.deepEqual(recordedOutboundRequests[0], {
      app_config: {
        app_id: 'app-test-voice-001',
        app_version: 3,
        connection_config: {
          connection_id: 'conn-vobiz-856',
          agent_phone_number: '+14155550100'
        },
        agent_variables: {
          user_name: '',
          initial_greeting:
            'Namaste ji, main Your Company se baat kar rahi hoon. Kya abhi do minute baat kar sakte hain?',
          customer_city: '',
          budget_interest: '',
          prior_enquiry: 'true'
        },
        app_overrides: {
          initial_bot_message:
            'Namaste ji, main Your Company se baat kar rahi hoon. Kya abhi do minute baat kar sakte hain?'
        }
      },
      user_config: {
        user_phone_number: '+919829012345'
      }
    });
    const initiatedEvent = (await srv.store.listCallEvents({ eventType: 'outbound_initiated' }))[0];
    assert.equal(initiatedEvent.metadata.userPhoneNumber, '+919****2345');
    assert.equal(initiatedEvent.metadata.responseHttpStatus, 201);

    // 4. Webhook rejects spoofed agent_phone_number other than +14155550100
    const badAgentPhoneRes = await originalFetch(`${srv.baseUrl}/api/webhooks/samvaad`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-samvaad-secret': srv.config.samvaadWebhookSecret
      },
      body: JSON.stringify({
        attempt_id: 'att-sarvam-777',
        agent_phone_number: '+919999999999',
        status: 'connected'
      })
    });
    assert.equal(badAgentPhoneRes.status, 403);

    // 5. Instant Outbound completion webhook updates existing initiated CallRecord cleanly
    const completedOutboundWebhook = await originalFetch(`${srv.baseUrl}/api/webhooks/samvaad`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-samvaad-secret': srv.config.samvaadWebhookSecret
      },
      body: JSON.stringify({
        attempt_id: 'att-sarvam-777',
        status: 'connected',
        interaction_id: '20261113/out-int-777',
        duration: 68,
        agent_phone_number: '+14155550100',
        interaction_transcript: [
          { role: 'agent', en_text: 'Namaste, this is M2W Realty calling about Bambora Farms.' },
          { role: 'user', en_text: 'Yes, please arrange a site visit this Saturday at 11 AM.' }
        ],
        final_agent_variables: {
          interest_level: 'HOT',
          site_visit_requested: true,
          preferred_visit_time: 'Saturday 11 AM'
        }
      })
    });
    assert.equal(completedOutboundWebhook.status, 200);
    const webhookJson = await completedOutboundWebhook.json();
    assert.equal(webhookJson.callId, okDialJson.callId);
    assert.equal(webhookJson.status, 'completed');
    assert.equal(webhookJson.interactionId, '20261113/out-int-777');

    // Second outbound call updated via no_answer webhook + /sync-attempts reconciliation
    const manualForm = { phone: ' +91 98290-99988 ', customerName: 'New Test Lead', ...EXPLICIT_CONSENT_FIXTURE };
    const manualPreflight = await (await originalFetch(`${srv.baseUrl}/api/telephony/outbound/eligibility`, {
      method: 'POST', headers, body: JSON.stringify(manualForm)
    })).json();
    assert.equal(manualPreflight.eligible, true);
    assert.equal(manualPreflight.destination, '+919829099988');
    const secondDialRes = await originalFetch(`${srv.baseUrl}/api/telephony/outbound`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...manualForm, destinationToken: manualPreflight.destinationToken })
    });
    assert.equal(secondDialRes.status, 201);
    const secondDialJson = await secondDialRes.json();
    assert.equal(secondDialJson.attemptId, 'att-sarvam-2');
    assert.deepEqual(recordedOutboundRequests[1].user_config, { user_phone_number: '+919829099988' });
    assert.ok(!JSON.stringify(recordedOutboundRequests[1]).includes(CALL_CONSENT_FIXTURE.reference));
    assert.equal(recordedOutboundRequests[1].app_config.connection_config.connection_id, 'conn-vobiz-856');
    assert.equal(recordedOutboundRequests[1].app_config.connection_config.agent_phone_number, '+14155550100');
    const manualInputEvent = (await srv.store.listCallEvents({ eventType: 'outbound_initiated' }))
      .find((event) => event.attemptId === 'att-sarvam-2');
    assert.equal(manualInputEvent.metadata.destinationSource, 'manual_input');
    assert.equal(manualInputEvent.metadata.userPhoneNumber, '+919****9988');
    const onboarding = (await srv.store.readOutboundContactRecords({ phone: '+919829099988' })).permissions[0].history;
    assert.equal(onboarding.length, 1);
    assert.equal(onboarding[0].action, 'confirmed');
    assert.equal(manualInputEvent.metadata.consentDecisionId, onboarding[0].decisionId);
    assert.ok(await srv.store.findCustomerByPhone('+919829099988'));
    assert.doesNotMatch(JSON.stringify(manualInputEvent), /\+919829099988/);

    const syncAttRes = await originalFetch(`${srv.baseUrl}/api/integrations/samvaad/sync-attempts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ limit: 10 })
    });
    assert.equal(syncAttRes.status, 200);
    const syncAttJson = await syncAttRes.json();
    assert.equal(syncAttJson.updated, 1);

    const updatedSecondCall = await srv.store.getCall(secondDialJson.callId);
    assert.equal(updatedSecondCall.status, 'no_answer');
    assert.equal(updatedSecondCall.failureReason, 'Customer did not answer');

    const thirdDialRes = await originalFetch(`${srv.baseUrl}/api/telephony/outbound`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ phone: '09829099987', customerName: 'Busy Test Lead', ...EXPLICIT_CONSENT_FIXTURE })
    });
    assert.equal(thirdDialRes.status, 201);
    const thirdDialJson = await thirdDialRes.json();
    assert.equal(recordedOutboundRequests[2].user_config.user_phone_number, '+919829099987');

    const busySyncRes = await originalFetch(`${srv.baseUrl}/api/integrations/samvaad/sync-attempts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ limit: 10 })
    });
    assert.equal(busySyncRes.status, 200);
    const updatedBusyCall = await srv.store.getCall(thirdDialJson.callId);
    assert.equal(updatedBusyCall.status, 'busy');
    assert.equal(updatedBusyCall.failureReason, '');
    assert.equal(updatedBusyCall.providerStatus, 'busy');
    assert.equal(updatedBusyCall.aiSummary, 'The recipient line was busy. Sarvam returned no detailed failure reason.');

    const providerRejectedRes = await originalFetch(`${srv.baseUrl}/api/telephony/outbound`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ phone: '+919829099986', customerName: 'Rejected Test Lead', ...EXPLICIT_CONSENT_FIXTURE })
    });
    assert.equal(providerRejectedRes.status, 502);
    const providerRejected = await providerRejectedRes.json();
    assert.equal(providerRejected.code, 'SARVAM_OUTBOUND_FAILED');
    assert.equal(providerRejected.httpStatus, 422);
    assert.match(providerRejected.error, /Destination is not enabled for this workspace/);
    assert.equal(recordedOutboundRequests[3].user_config.user_phone_number, '+919829099986');

    const failedCalls = await srv.store.listCalls({ direction: 'outbound' });
    const storedRejectedCall = failedCalls.find((call) => call.userPhoneNumber === '+919829099986');
    assert.ok(storedRejectedCall);
    assert.equal(storedRejectedCall.status, 'failed');
    assert.equal(storedRejectedCall.failureReason, 'Destination is not enabled for this workspace.');
    const failedEvent = (await srv.store.listCallEvents({ eventType: 'outbound_initiate_failed' }))[0];
    assert.equal(failedEvent.metadata.userPhoneNumber, '+919****9986');
    assert.equal(failedEvent.metadata.responseHttpStatus, 422);
    assert.doesNotMatch(JSON.stringify(failedEvent), /\+919829099986/);

    const acceptedWithoutAttemptRes = await originalFetch(`${srv.baseUrl}/api/telephony/outbound`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ phone: '+919829099985', customerName: 'No Attempt ID Test', ...EXPLICIT_CONSENT_FIXTURE })
    });
    assert.equal(acceptedWithoutAttemptRes.status, 502);
    const acceptedWithoutAttempt = await acceptedWithoutAttemptRes.json();
    assert.equal(acceptedWithoutAttempt.code, 'SARVAM_ACCEPTED_WITHOUT_ATTEMPT_ID');
    assert.equal(acceptedWithoutAttempt.httpStatus, 201);
    assert.equal(recordedOutboundRequests[4].user_config.user_phone_number, '+919829099985');
    const untrackedCall = (await srv.store.listCalls({ direction: 'outbound' }))
      .find((call) => call.userPhoneNumber === '+919829099985');
    assert.ok(untrackedCall);
    assert.equal(untrackedCall.status, 'initiated');
    assert.equal(untrackedCall.attemptId, undefined);
    assert.match(untrackedCall.aiSummary, /did not return an attempt_id/);
    const missingAttemptEvent = (await srv.store.listCallEvents({ eventType: 'outbound_attempt_id_missing' }))[0];
    assert.ok(missingAttemptEvent);
    assert.equal(missingAttemptEvent.status, 'processed');
    assert.equal(missingAttemptEvent.metadata.userPhoneNumber, '+919****9985');
    assert.doesNotMatch(JSON.stringify(missingAttemptEvent), /\+919829099985/);

    const carrierBlocked = await originalFetch(`${srv.baseUrl}/api/telephony/outbound`, {
      method: 'POST', headers, body: JSON.stringify({ phone: '+919829099984', ...EXPLICIT_CONSENT_FIXTURE })
    });
    assert.equal(carrierBlocked.status, 502);
    const carrierError = await carrierBlocked.json();
    assert.equal(carrierError.code, 'PROVIDER_CALL_RESTRICTED');
    assert.equal(carrierError.httpStatus, 403);
    assert.match(carrierError.error, /TRAI NDNC/);
    assert.equal((await srv.store.findCustomerByPhone('+919829099984')).doNotCall, false);
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('Sarvam Voice Agents never falls back to SARVAM_API_KEY and preserves upstream HTTP 401 diagnostics', async () => {
  const srvNoKey = await createSamvaadTestServer({
    sarvamApiKey: 'sk_model_only_key_should_not_be_used',
    samvaadApiKey: '',
    sarvamAnalyticsApiKey: '',
    samvaadApiKeyVar: 'SAMVAAD_API_KEY'
  });

  try {
    const token = await setupAdminJwt(srvNoKey.baseUrl);
    const statusRes = await fetch(`${srvNoKey.baseUrl}/api/telephony/status`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.apiKeyConfigured, false);
    assert.equal(statusJson.outboundReady, false);
    assert.equal(statusJson.sarvamVoiceAuth, 'Missing SAMVAAD_API_KEY');

    const verifyMissingRes = await fetch(`${srvNoKey.baseUrl}/api/integrations/verify-sarvam-voice`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(verifyMissingRes.status, 400);
    const verifyMissingJson = await verifyMissingRes.json();
    assert.equal(verifyMissingJson.connected, false);
    assert.ok(verifyMissingJson.missing.includes('SAMVAAD_API_KEY'));

    const blockedDialRes = await fetch(`${srvNoKey.baseUrl}/api/telephony/outbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ phone: '+919829012345', consentConfirmed: true })
    });
    assert.equal(blockedDialRes.status, 503);
  } finally {
    await srvNoKey.close();
  }

  const originalFetch = global.fetch;
  const srvBadKey = await createSamvaadTestServer({
    samvaadApiKey: 'invalid-voice-key',
    sarvamAnalyticsApiKey: 'invalid-voice-key',
    samvaadApiKeyVar: 'SAMVAAD_API_KEY'
  });

  try {
    const token = await setupAdminJwt(srvBadKey.baseUrl);
    global.fetch = async (url, init = {}) => {
      if (String(url).startsWith('http://127.0.0.1:')) return originalFetch(url, init);
      return new Response(JSON.stringify({
        error: { message: '(401) Unauthorized', type: 'unauthorized', code: 401, data: { details: 'Invalid API key format.' } }
      }), { status: 401, headers: { 'Content-Type': 'application/json' } });
    };

    const verify401Res = await originalFetch(`${srvBadKey.baseUrl}/api/integrations/verify-sarvam-voice`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(verify401Res.status, 502);
    const verify401Json = await verify401Res.json();
    assert.equal(verify401Json.httpStatus, 401);
    assert.equal(verify401Json.connected, false);
    assert.equal(verify401Json.outboundReady, false);
    assert.equal(verify401Json.telephony.sarvamVoiceAuth, 'Rejected (HTTP 401)');
  } finally {
    global.fetch = originalFetch;
    await srvBadKey.close();
  }
});

test('Analytics sync sends start_datetime/end_datetime, cleans NO_JOB_ID/none sentinels, filters debug calls, and generates human-reviewed PromptProposals without mutating KB', async () => {
  const originalFetch = global.fetch;
  const srv = await createSamvaadTestServer({
    samvaadApiKey: 'sk_samvaad_test_analytics',
    sarvamAnalyticsApiKey: 'sk_samvaad_test_analytics'
  });

  const analyticsCalls = [];
  const sampleRows = [
    {
      interaction_id: '20261113/debug-item-1',
      attempt_id: 'NO_JOB_ID',
      failure_reason: 'NO_FAILURE_REASON',
      is_debug_call: 1,
      user_contact: '+910000000000',
      bot_contact_identifier: '+14155550100',
      duration_in_seconds: 15,
      channel_direction: 'inbound',
      original_transcript: [{ role: 'assistant', text: 'Debug test greeting' }],
      agent_variables: { lead_disposition: 'cold' }
    },
    {
      interaction_id: '20261113/vobiz-live-1',
      attempt_id: 'NO_JOB_ID',
      failure_reason: 'NO_FAILURE_REASON',
      is_debug_call: 0,
      deployment_id: srv.config.samvaadExpectedDeploymentId,
      user_contact: '+919829011223',
      bot_contact_identifier: '+14155550100',
      duration_in_seconds: 90,
      channel_direction: 'inbound',
      ended_by: 'USER_ENDS',
      average_agent_response_time_in_seconds: 2.8,
      original_transcript: [
        { role: 'assistant', text: 'Namaste! Bambora Farms M2W Realty se bol rahi hoon.' },
        { role: 'user', text: 'Can I speak with your senior about plot sizes?' }
      ],
      agent_variables: {
        user_name: 'Ramesh Ji',
        customer_city: 'Udaipur',
        budget_interest: 'none',
        lead_disposition: 'needs_human',
        customer_questions: 'Can I speak with your senior about plot sizes?',
        callback_requested: false
      }
    }
  ];

  try {
    const token = await setupAdminJwt(srv.baseUrl);
    const kbBefore = await srv.store.listKnowledge('Bambora Farms');
    const defaultAgentBefore = await srv.store.getAgent();

    global.fetch = async (url, init = {}) => {
      const target = String(url);
      if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
      if (target.includes('/interactions')) {
        const parsed = new URL(target);
        analyticsCalls.push({
          hasStart: Boolean(parsed.searchParams.get('start_datetime')),
          hasEnd: Boolean(parsed.searchParams.get('end_datetime'))
        });
        return new Response(JSON.stringify({ total: 2, items: sampleRows }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (target.includes('/attempts')) {
        return new Response(JSON.stringify({
          total: 1,
          items: [{
            attempt_id: 'att-failed-no-id-1',
            interaction_id: 'NO_INTERACTION_ID',
            connectivity_status: 'failed',
            failure_reason: 'NO_FAILURE_REASON',
            duration_in_seconds: 0,
            user_contact_masked: '+91******9999',
            bot_contact_identifier: '+14155550100',
            channel_direction: 'outbound',
            is_debug_call: 0
          }]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    };

    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    // 1. Default sync excludes debug calls, validates query window, cleans NO_JOB_ID / none
    const syncRes = await originalFetch(`${srv.baseUrl}/api/integrations/samvaad/sync`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ include_transcript: true })
    });
    assert.equal(syncRes.status, 200);
    const syncJson = await syncRes.json();
    assert.equal(syncJson.scanned, 2);
    assert.equal(syncJson.imported, 1);
    assert.equal(syncJson.skippedDebug, 1);
    assert.equal(analyticsCalls[0].hasStart, true);
    assert.equal(analyticsCalls[0].hasEnd, true);

    const callsRes = await originalFetch(`${srv.baseUrl}/api/calls`, { headers });
    const callsJson = await callsRes.json();
    const realCall = callsJson.calls.find((c) => c.interactionId === '20261113/vobiz-live-1');
    assert.ok(realCall);
    assert.ok(!realCall.attemptId);
    assert.equal(realCall.avgResponseLatencyMs, 2800);
    assert.equal(realCall.interestClassification, 'NEEDS_HUMAN');
    assert.equal(realCall.channelInfo.ended_by, 'USER_ENDS');

    const lead = await srv.store.getLead(realCall.leadId);
    assert.equal(lead.name, 'Ramesh Ji');
    assert.equal(lead.city, 'Udaipur');
    assert.equal(lead.budget, '');
    assert.equal(lead.classification, 'NEEDS_HUMAN');
    assert.equal(lead.followUpStatus, 'pending');

    // 2. Learning proposal generated in pending_review, and manual refresh + human approval creates INACTIVE local draft only
    const propsRes = await originalFetch(`${srv.baseUrl}/api/learning/proposals?callId=${encodeURIComponent(realCall.callId)}`, { headers });
    assert.equal(propsRes.status, 200);
    const propsJson = await propsRes.json();
    assert.equal(propsJson.proposals.length, 1);
    const proposal = propsJson.proposals[0];
    assert.equal(proposal.status, 'pending_review');
    assert.ok(proposal.qualityIssues.length > 0);
    assert.ok(proposal.unansweredQuestions.some((q) => q.includes('senior')));

    const approveRes = await originalFetch(`${srv.baseUrl}/api/learning/proposals/${proposal.proposalId}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        status: 'approved_for_next_version',
        reviewNotes: 'Approved by QA lead for v3 local draft',
        createLocalDraftVersion: true
      })
    });
    assert.equal(approveRes.status, 200);
    const approveJson = await approveRes.json();
    assert.equal(approveJson.proposal.status, 'applied_to_local_draft');
    assert.equal(approveJson.draftAgent.active, false);
    assert.equal(approveJson.draftAgent.isDefault, false);

    // Verified KB & live default Agent prompt MUST remain completely untouched
    const kbAfter = await srv.store.listKnowledge('Bambora Farms');
    const defaultAgentAfter = await srv.store.getAgent(defaultAgentBefore.agentId);
    assert.deepEqual(kbAfter, kbBefore);
    assert.equal(defaultAgentAfter.systemPrompt, defaultAgentBefore.systemPrompt);

    // 3. Re-sync with include_debug=true imports the previously skipped debug item without duplicating realCall
    const syncDebugRes = await originalFetch(`${srv.baseUrl}/api/integrations/samvaad/sync`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ include_transcript: true, include_debug: true })
    });
    assert.equal(syncDebugRes.status, 200);
    const syncDebugJson = await syncDebugRes.json();
    assert.equal(syncDebugJson.imported, 1);
    assert.equal(syncDebugJson.duplicates, 1);
    assert.equal(syncDebugJson.skippedDebug, 0);

    // 4. Attempts sync handles NO_INTERACTION_ID + connectivity_status="failed" without calling /transcripts or falsely marking completed
    const syncAttRes = await originalFetch(`${srv.baseUrl}/api/integrations/samvaad/sync-attempts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ include_transcript: true })
    });
    assert.equal(syncAttRes.status, 200);
    const syncAttJson = await syncAttRes.json();
    assert.equal(syncAttJson.errors.length, 0);
    assert.equal(syncAttJson.updated, 1);
    const failedAtt = await srv.store.getCallByAttemptId('att-failed-no-id-1');
    assert.equal(failedAtt.status, 'failed');
    assert.ok(!failedAtt.interactionId);
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});


// ---------------------------------------------------------------------------
// Outbound calling restoration regression tests (simple phone-number-to-Sarvam flow)
// ---------------------------------------------------------------------------
function installSarvamMock(originalFetch, recorded, { rejections = {} } = {}) {
  let attempt = 0;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const deployment = {
      deployment_id: 'deployment-test-001', name: 'M2W Realty - Bambora Inbound AI',
      app_id: 'app-test-voice-001', app_name: 'Bambora Farms Sales Agent', app_version: 3,
      status: 'active', phone_numbers: ['+14155550100'],
      connection_configs: [{ connection_id: 'conn-vobiz-856', phone_numbers: ['+14155550100'], is_outbound_available: true }]
    };
    if (target.endsWith('/deployments')) return json({ items: [deployment] });
    if (target.includes('/deployments/')) return json(deployment);
    if (target.endsWith('/outbounds')) {
      recorded.push({ headers: init.headers, body: JSON.parse(String(init.body || '{}')) });
      const phone = JSON.parse(String(init.body)).user_config.user_phone_number;
      if (rejections[phone]) return json({ detail: rejections[phone].detail }, rejections[phone].status);
      attempt += 1;
      return json({ attempt_id: `att-restore-${recorded.length}-${attempt}` }, 201);
    }
    if (target.includes('/attempts')) return json({ items: [] });
    return new Response('Not Found', { status: 404 });
  };
}

const openHours = { callingHoursStart: '00:00', callingHoursEnd: '23:59', callingHoursTimezone: 'UTC' };
const post = (originalFetch, base, route, token, body) => originalFetch(`${base}${route}`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
});

test('manual dial: a brand-new number reaches Sarvam exactly as typed, with unknown consent treated as unknown (not DNC)', async () => {
  const originalFetch = global.fetch;
  const sent = [];
  const srv = await createSamvaadTestServer(openHours);
  try {
    installSarvamMock(originalFetch, sent, {
      rejections: { '+919829055504': { status: 403, detail: 'vobiz: Phone number is registered under TRAI NDNC' } }
    });
    // A sales agent: not an admin/manager, so cannot publish scripts - must still be able to call.
    const agent = signAuthToken({ userId: 'fixture-agent', role: 'agent' }, srv.config);

    // Unknown consent is reported as unknown, never as an opt-out.
    const check = await (await post(originalFetch, srv.baseUrl, '/api/telephony/outbound/eligibility', agent, { phone: '98290 55501' })).json();
    assert.equal(check.eligible, true);
    assert.equal(check.code, '');
    assert.equal(check.consentStatus, 'unestablished');
    assert.equal(check.consentBasis, 'operator_manual_dial');

    // Only the typed number is sent: no leadId, no consent form, no destination token, no script version.
    const first = await post(originalFetch, srv.baseUrl, '/api/telephony/outbound', agent, { phone: '98290 55501' });
    assert.equal(first.status, 201);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.user_config.user_phone_number, '+919829055501');
    assert.equal(sent[0].headers['X-API-Key'], 'test-analytics-key', 'server-to-server key auth, no session token');
    assert.equal(sent[0].body.app_config.connection_config.agent_phone_number, '+14155550100');

    // A different number next must never reuse the previous number.
    const second = await post(originalFetch, srv.baseUrl, '/api/telephony/outbound', agent, { phone: '+91 98290 55502' });
    assert.equal(second.status, 201);
    assert.equal(sent[1].body.user_config.user_phone_number, '+919829055502');

    // Invalid number is an input error, not DNC/consent/provider.
    const invalid = await post(originalFetch, srv.baseUrl, '/api/telephony/outbound', agent, { phone: '12345' });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, 'INVALID_PHONE_NUMBER');

    // Provider restriction is reported as such and stored as a failed attempt.
    const restricted = await post(originalFetch, srv.baseUrl, '/api/telephony/outbound', agent, { phone: '+919829055504' });
    assert.equal(restricted.status, 502);
    assert.equal((await restricted.json()).code, 'PROVIDER_CALL_RESTRICTED');
    const failed = (await srv.store.listCalls({ direction: 'outbound' })).find((c) => c.userPhoneNumber === '+919829055504');
    assert.equal(failed.status, 'failed');

    // History is saved with the Sarvam attempt id, one record per accepted call.
    const calls = await srv.store.listCalls({ direction: 'outbound' });
    assert.equal(calls.filter((c) => c.status === 'initiated').length, 2);
    assert.ok(calls.every((c) => c.attemptId || c.status === 'failed'));

    // Refreshing provider results is available to calling users (was wrongly manager-only).
    const refresh = await post(originalFetch, srv.baseUrl, '/api/integrations/samvaad/sync-attempts', agent, {});
    assert.equal(refresh.status, 200);
    // ...but script publishing stays restricted.
    const publish = await post(originalFetch, srv.baseUrl, '/api/agents/agent-bambora-sales/versions/ver-x/commit', agent, {});
    assert.equal(publish.status, 403);
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('manual dial: genuine DNC / revoked records are still blocked server-side and never reach Sarvam', async () => {
  const originalFetch = global.fetch;
  const sent = [];
  const srv = await createSamvaadTestServer(openHours);
  try {
    installSarvamMock(originalFetch, sent);
    const agent = signAuthToken({ userId: 'fixture-agent', role: 'agent' }, srv.config);
    await srv.store.createLead({ name: 'Opted out', phone: '+919829055509', doNotCall: true, consentBasis: 'Customer opted out' });
    const blocked = await post(originalFetch, srv.baseUrl, '/api/telephony/outbound', agent, { phone: '9829055509' });
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).code, 'DNC_BLOCKED');
    // Blocked attempts never turn into a different number being dialled.
    assert.equal(sent.length, 0);
    // An unrelated new number next to it is unaffected.
    assert.equal((await post(originalFetch, srv.baseUrl, '/api/telephony/outbound', agent, { phone: '9829055510' })).status, 201);
    assert.equal(sent[0].body.user_config.user_phone_number, '+919829055510');
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('manual dial: strict documented-consent mode still blocks unknown numbers when explicitly enabled', async () => {
  const originalFetch = global.fetch;
  const sent = [];
  const srv = await createSamvaadTestServer({ ...openHours, outboundRequireDocumentedConsent: true });
  try {
    installSarvamMock(originalFetch, sent);
    const agent = signAuthToken({ userId: 'fixture-agent', role: 'agent' }, srv.config);
    const res = await post(originalFetch, srv.baseUrl, '/api/telephony/outbound', agent, { phone: '9829055511' });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'CONSENT_REQUIRED');
    assert.equal(sent.length, 0);
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('manual dial: double-click sends one Sarvam request and the repeat is rejected', async () => {
  const originalFetch = global.fetch;
  const sent = [];
  const srv = await createSamvaadTestServer(openHours);
  try {
    installSarvamMock(originalFetch, sent);
    const agent = signAuthToken({ userId: 'fixture-agent', role: 'agent' }, srv.config);
    const results = await Promise.all([
      post(originalFetch, srv.baseUrl, '/api/telephony/outbound', agent, { phone: '9829055512' }),
      post(originalFetch, srv.baseUrl, '/api/telephony/outbound', agent, { phone: '+91 98290 55512' })
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    const rejected = results.find((r) => r.status === 409);
    assert.equal((await rejected.json()).code, 'CALL_ALREADY_IN_PROGRESS');
    assert.equal(sent.length, 1);
    assert.equal((await srv.store.listCalls({ direction: 'outbound' })).length, 1);
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('manual dial: calling works after a backend restart and keeps earlier history; duplicate webhooks do not duplicate records', async () => {
  const originalFetch = global.fetch;
  const sent = [];
  const first = await createSamvaadTestServer(openHours);
  let second;
  try {
    installSarvamMock(originalFetch, sent);
    const agent = signAuthToken({ userId: 'fixture-agent', role: 'agent' }, first.config);
    const dial1 = await (await post(originalFetch, first.baseUrl, '/api/telephony/outbound', agent, { phone: '9829055513' })).json();
    await first.close({ cleanup: false });

    second = await createSamvaadTestServer(openHours, { reuseTmpDir: first.tmpDir });
    const dial2 = await post(originalFetch, second.baseUrl, '/api/telephony/outbound', agent, { phone: '9829055514' });
    assert.equal(dial2.status, 201);
    assert.equal(sent[1].body.user_config.user_phone_number, '+919829055514');
    assert.equal(sent[1].headers['X-API-Key'], 'test-analytics-key');

    const webhook = () => originalFetch(`${second.baseUrl}/api/webhooks/samvaad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-samvaad-secret': second.config.samvaadWebhookSecret },
      body: JSON.stringify({
        attempt_id: dial1.attemptId, status: 'connected', interaction_id: '20261123/restore-int-1', duration: 30,
        agent_phone_number: '+14155550100',
        interaction_transcript: [{ role: 'user', en_text: 'Yes, tell me about the farm.' }]
      })
    });
    assert.equal((await webhook()).status, 200);
    assert.equal((await webhook()).status, 200);
    const calls = await second.store.listCalls({ direction: 'outbound' });
    assert.equal(calls.length, 2, 'earlier call survived restart; no duplicate from repeated webhook');
    assert.equal(calls.filter((c) => c.attemptId === dial1.attemptId).length, 1);
    assert.equal(calls.find((c) => c.attemptId === dial1.attemptId).status, 'completed');
  } finally {
    global.fetch = originalFetch;
    if (second) await second.close();
    else await first.close();
  }
});
