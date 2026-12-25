import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';
import { signAuthToken } from '../src/middleware/auth.js';
import { callStatusStep, normalizeOutboundInputPhone } from '../../client/src/lib/outboundForm.js';

async function createOutboundTestServer() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm2w-outbound-page-test-'));
  const config = {
    nodeEnv: 'test',
    isProd: false,
    host: '127.0.0.1',
    port: 0,
    clientOrigin: 'http://localhost:5173',
    sarvamApiKey: '',
    mongodbUri: '',
    redisUrl: '',
    jwtSecret: 'test-jwt-secret-key-minimum-32-chars!!',
    jwtSecretFromEnv: true,
    allowDevAuth: true,
    n8nWebhookSecret: 'test-n8n-secret',
    samvaadExpectedAppId: 'app-test-voice-001',
    samvaadExpectedDeploymentId: 'deployment-test-001',
    samvaadWebhookSecret: 'test-samvaad-secret-token-32chars!!',
    crmLookupToken: 'test-crm-lookup-token-32chars!!',
    sarvamOrgId: 'org-test',
    sarvamWorkspaceId: 'ws-test',
    samvaadApiKey: 'test-samvaad-key',
    sarvamAnalyticsApiKey: 'test-samvaad-key',
    samvaadApiKeyVar: 'SAMVAAD_API_KEY',
    samvaadReplayWindowSeconds: 300,
    recordingsDir: path.join(tmpDir, 'recordings'),
    skipSampleSeed: true,
    telephonyProvider: 'sarvam_samvaad',
    telephonyCallerId: '+14155550100',
    sarvamAgentPhoneNumber: '+14155550100',
    callingHoursStart: '00:00',
    callingHoursEnd: '23:59',
    callingHoursTimezone: 'Asia/Kolkata',
    dataRetentionDays: 90,
    recordingConsentRequired: true
  };

  const store = await createDataStore(config, {
    dataFilePath: path.join(tmpDir, 'db.json'),
    forceLocalStore: true,
    skipSampleSeed: true
  });
  const queueManager = await createCampaignQueueManager(config, store);
  const { httpServer } = createApp({
    config,
    store,
    queueManager,
    companyStoreOptions: { forceLocalStore: true },
    companyDataDir: tmpDir
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  const adminToken = signAuthToken({ userId: 'u-admin', role: 'admin', email: 'admin@m2w.test' }, config);

  async function req(method, urlPath, body = null) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json'
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {})
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  async function close() {
    await new Promise((resolve) => httpServer.close(resolve));
    await queueManager.close().catch(() => {});
    await store.close().catch(() => {});
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  return { store, req, recordingsDir: config.recordingsDir, close };
}

test('normalizeOutboundInputPhone normalizes Indian & international numbers cleanly and rejects invalid inputs', () => {
  assert.deepEqual(normalizeOutboundInputPhone('98184 82556', '+91'), { e164: '+919818482556', valid: true, error: '' });
  assert.deepEqual(normalizeOutboundInputPhone('09818482556', '+91'), { e164: '+919818482556', valid: true, error: '' });
  assert.deepEqual(normalizeOutboundInputPhone('919818482556', '+91'), { e164: '+919818482556', valid: true, error: '' });
  assert.deepEqual(normalizeOutboundInputPhone('+91 98184-82556', '+91'), { e164: '+919818482556', valid: true, error: '' });
  assert.deepEqual(normalizeOutboundInputPhone('501234567', '+971'), { e164: '+971501234567', valid: true, error: '' });

  assert.equal(normalizeOutboundInputPhone('', '+91').valid, false);
  assert.equal(normalizeOutboundInputPhone('12345', '+91').valid, false);
  assert.equal(normalizeOutboundInputPhone('4818482556', '+91').valid, false);
});

test('callStatusStep maps all real provider statuses honestly without fabricating intermediate states', () => {
  assert.equal(callStatusStep('starting'), 'starting');
  assert.equal(callStatusStep('initiated'), 'connecting');
  assert.equal(callStatusStep('ringing'), 'ringing');
  assert.equal(callStatusStep('connected'), 'connected');
  assert.equal(callStatusStep('in_progress'), 'in_progress');
  assert.equal(callStatusStep('connected', 'initiated'), 'transferring');
  assert.equal(callStatusStep('transferring'), 'transferring');
  assert.equal(callStatusStep('completed'), 'completed');
  assert.equal(callStatusStep('no_answer'), 'no_answer');
  assert.equal(callStatusStep('busy'), 'busy');
  assert.equal(callStatusStep('failed'), 'failed');
});

test('Outbound calls API: pagination, search, status/interest/transfer filters, recording storagePath detection, separate call records, and historical script preservation', async () => {
  const srv = await createOutboundTestServer();
  try {
    const now = Date.now();
    const leadA = await srv.store.createLead({ name: 'Rajesh Verma', phone: '+919811100001', classification: 'HOT' });
    const leadB = await srv.store.createLead({ name: 'Meera Nair', phone: '+919811100002', classification: 'NOT_INTERESTED' });
    const leadC = await srv.store.createLead({ name: 'Vikram Singh', phone: '+919811100003', classification: 'WARM' });

    // Seed 12 outbound calls across statuses, interests, transfers, and historical script versions
    // Including 2 separate genuine calls to the same customer (Rajesh Verma)
    const call1 = (await srv.store.recordOrUpdateCall({
      callId: 'out-rec-1',
      interactionId: 'int-rec-1',
      leadId: leadA.leadId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'completed',
      durationSeconds: 145,
      userPhoneNumber: '+919811100001',
      interestClassification: 'HOT',
      scriptId: 'scr-v40',
      scriptName: 'Bambora Farms — Historical v40',
      appVersion: '40',
      transferRequested: true,
      transferStatus: 'connected_to_executive',
      startedAt: new Date(now - 60_000).toISOString()
    })).call;

    // Recording stored via storagePath with real file on disk (verifying disk existence check!)
    await fs.mkdir(srv.recordingsDir, { recursive: true });
    await fs.writeFile(path.join(srv.recordingsDir, 'out-rec-1.wav'), Buffer.from('RIFFtestWAVE'));
    await srv.store.upsertRecording({
      callId: call1.callId,
      interactionId: 'int-rec-1',
      status: 'stored',
      storagePath: 'out-rec-1.wav',
      consentGranted: true,
      durationSeconds: 145
    });

    // Second separate genuine call to the SAME customer (different interactionId/callId) with newer script v48
    await srv.store.recordOrUpdateCall({
      callId: 'out-rec-2',
      interactionId: 'int-rec-2',
      leadId: leadA.leadId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'no_answer',
      durationSeconds: 0,
      userPhoneNumber: '+919811100001',
      interestClassification: 'UNKNOWN',
      scriptId: 'scr-v48',
      scriptName: 'Bambora Farms — Primary Script',
      appVersion: '48',
      startedAt: new Date(now - 30_000).toISOString()
    });

    // Duplicate delivery of int-rec-1 MUST NOT create a duplicate call record or overwrite historical script v40
    await srv.store.recordOrUpdateCall({
      callId: 'out-rec-1-dup',
      interactionId: 'int-rec-1',
      leadId: leadA.leadId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'completed',
      durationSeconds: 145,
      userPhoneNumber: '+919811100001',
      startedAt: new Date(now - 60_000).toISOString()
    });

    await srv.store.recordOrUpdateCall({
      callId: 'out-rec-3',
      interactionId: 'int-rec-3',
      leadId: leadB.leadId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'completed',
      durationSeconds: 50,
      userPhoneNumber: '+919811100002',
      interestClassification: 'NOT_INTERESTED',
      startedAt: new Date(now - 120_000).toISOString()
    });

    await srv.store.recordOrUpdateCall({
      callId: 'out-rec-4',
      interactionId: 'int-rec-4',
      leadId: leadC.leadId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'busy',
      durationSeconds: 0,
      userPhoneNumber: '+919811100003',
      startedAt: new Date(now - 180_000).toISOString()
    });

    // 8 more completed/failed calls to verify pagination (total 12 outbound calls)
    for (let i = 5; i <= 12; i += 1) {
      await srv.store.recordOrUpdateCall({
        callId: `out-rec-${i}`,
        interactionId: `int-rec-${i}`,
        direction: 'outbound',
        channel: 'samvaad_outbound',
        status: i === 12 ? 'failed' : 'completed',
        durationSeconds: i === 12 ? 0 : 60,
        userPhoneNumber: `+9198111000${String(i).padStart(2, '0')}`,
        interestClassification: i % 2 === 0 ? 'WARM' : 'COLD',
        startedAt: new Date(now - i * 60_000).toISOString()
      });
    }

    // 1. Pagination default page size 10 -> 10 on page 1, 2 on page 2
    const page1 = await srv.req('GET', '/api/calls?direction=outbound&channel=samvaad_outbound&page=1&limit=10');
    assert.equal(page1.status, 200);
    assert.equal(page1.json.total, 12);
    assert.equal(page1.json.totalPages, 2);
    assert.equal(page1.json.calls.length, 10);

    const page2 = await srv.req('GET', '/api/calls?direction=outbound&channel=samvaad_outbound&page=2&limit=10');
    assert.equal(page2.json.calls.length, 2);

    // 2. Verify recording storagePath detection, separate genuine calls for same customer, and preserved historical script v40
    const rajeshCalls = page1.json.calls.filter((c) => c.userPhoneNumber === '+919811100001');
    assert.equal(rajeshCalls.length, 2, 'Two genuine calls to Rajesh must stay separate; duplicate webhook must not create a 3rd');
    const recCall = rajeshCalls.find((c) => c.callId === 'out-rec-1');
    assert.equal(recCall.hasRecording, true);
    assert.equal(recCall.appVersion, '40');
    assert.equal(recCall.scriptName, 'Bambora Farms — Historical v40');
    // Delivery status (completed) and interest (HOT) stay separate
    assert.equal(recCall.status, 'completed');
    assert.equal(recCall.interestClassification, 'HOT');

    // 3. Status filters
    const busyRes = await srv.req('GET', '/api/calls?direction=outbound&channel=samvaad_outbound&status=busy');
    assert.equal(busyRes.json.total, 1);
    const noAnsRes = await srv.req('GET', '/api/calls?direction=outbound&channel=samvaad_outbound&status=no_answer');
    assert.equal(noAnsRes.json.total, 1);
    const failedRes = await srv.req('GET', '/api/calls?direction=outbound&channel=samvaad_outbound&status=failed');
    assert.equal(failedRes.json.total, 1);

    // 4. Interest & Human Transfer filters
    const interestedRes = await srv.req('GET', '/api/calls?direction=outbound&channel=samvaad_outbound&interest=interested');
    assert.ok(interestedRes.json.calls.every((c) => ['HOT', 'WARM'].includes(c.interestClassification)));
    assert.ok(interestedRes.json.total >= 4);

    const notIntRes = await srv.req('GET', '/api/calls?direction=outbound&channel=samvaad_outbound&interest=not_interested');
    assert.ok(notIntRes.json.calls.every((c) => ['NOT_INTERESTED', 'COLD', 'DO_NOT_CALL'].includes(c.interestClassification)));
    assert.ok(notIntRes.json.total >= 4);

    const trRes = await srv.req('GET', '/api/calls?direction=outbound&channel=samvaad_outbound&transferredOnly=true');
    assert.equal(trRes.json.total, 1);
    assert.equal(trRes.json.calls[0].callId, 'out-rec-1');

    // 5. Search by customer name & mobile digits
    const byName = await srv.req('GET', '/api/calls?direction=outbound&channel=samvaad_outbound&q=Meera');
    assert.equal(byName.json.total, 1);
    assert.equal(byName.json.calls[0].customerName, 'Meera Nair');

    const byDigits = await srv.req('GET', '/api/calls?direction=outbound&channel=samvaad_outbound&q=9811100003');
    assert.equal(byDigits.json.total, 1);
    assert.equal(byDigits.json.calls[0].callId, 'out-rec-4');
  } finally {
    await srv.close();
  }
});
