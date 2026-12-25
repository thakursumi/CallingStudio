import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import JSZip from 'jszip';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';
import { signAuthToken } from '../src/middleware/auth.js';
import {
  resolveCallDeliveryStatus,
  resolveCallIndividualInterest,
  resolveHumanTransferStatus
} from '../src/services/callClassification.js';
import { sanitizeSpreadsheetCell } from '../src/services/callExport.js';

async function createCallHistoryTestServer() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm2w-call-history-test-'));
  const recordingsDir = path.join(tmpDir, 'recordings');
  await fs.mkdir(recordingsDir, { recursive: true });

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
    recordingsDir,
    skipSampleSeed: true,
    telephonyProvider: 'sarvam_samvaad',
    telephonyCallerId: '+14155550100',
    sarvamAgentPhoneNumber: '+14155550100',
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
  const agentToken = signAuthToken({ userId: 'u-agent', role: 'agent', email: 'agent@m2w.test' }, config);

  async function req(method, urlPath, { token = adminToken, body = null, raw = false } = {}) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    if (raw) {
      return { status: res.status, headers: res.headers, buffer: Buffer.from(await res.arrayBuffer()) };
    }
    const text = await res.text();
    let json = {};
    try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
    return { status: res.status, headers: res.headers, json, text };
  }

  async function close() {
    await new Promise((resolve) => httpServer.close(resolve));
    await queueManager.close().catch(() => {});
    await store.close().catch(() => {});
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  return { store, req, close, recordingsDir, adminToken, agentToken };
}

test('Call Classification: separates delivery status, individual evidence-based interest, and human transfer status cleanly', () => {
  // Delivery statuses never return "Interested"
  assert.equal(resolveCallDeliveryStatus({ status: 'completed', interestClassification: 'HOT' }).label, 'Completed');
  assert.equal(resolveCallDeliveryStatus({ status: 'no_answer' }).label, 'No Answer');
  assert.equal(resolveCallDeliveryStatus({ status: 'busy' }).label, 'Line Busy');
  assert.equal(resolveCallDeliveryStatus({ status: 'missed' }).label, 'Missed');
  assert.equal(resolveCallDeliveryStatus({ status: 'failed' }).label, 'Failed');

  // Unanswered / brief / voicemail / incomplete / callback calls MUST NOT become Not Interested
  assert.equal(resolveCallIndividualInterest({ status: 'no_answer', interestClassification: 'COLD' }).code, 'NOT_YET_CONTACTED');
  assert.equal(resolveCallIndividualInterest({ status: 'busy', interestClassification: 'NOT_INTERESTED' }).code, 'NOT_YET_CONTACTED');
  assert.equal(resolveCallIndividualInterest({
    status: 'completed',
    durationSeconds: 10,
    interestClassification: 'COLD',
    aiSummary: 'The transcript is incomplete and lacks substantive conversation.'
  }).code, 'UNKNOWN');
  assert.equal(resolveCallIndividualInterest({
    status: 'completed',
    durationSeconds: 12,
    interestClassification: 'COLD',
    aiSummary: 'The customer asked to record a message after the tone.'
  }).code, 'UNKNOWN');
  assert.equal(resolveCallIndividualInterest({
    status: 'completed',
    durationSeconds: 25,
    interestClassification: 'COLD',
    aiSummary: 'Customer said busy right now, call me back tomorrow evening.'
  }).code, 'FOLLOW_UP');

  // Substantive explicit rejection IS Not Interested
  assert.equal(resolveCallIndividualInterest({
    status: 'completed',
    durationSeconds: 45,
    interestClassification: 'NOT_INTERESTED',
    aiSummary: 'Customer clearly stated they are not interested and already bought a property.'
  }).code, 'NOT_INTERESTED');

  // Transfer statuses never treat requested as connected
  assert.equal(resolveHumanTransferStatus({ transferRequested: false }).code, 'not_requested');
  assert.equal(resolveHumanTransferStatus({ transferRequested: true, transferStatus: 'requested' }).code, 'requested');
  assert.equal(resolveHumanTransferStatus({ transferRequested: true, transferStatus: 'connected_to_executive' }).code, 'connected');
  assert.equal(resolveHumanTransferStatus({ transferRequested: true, transferStatus: 'no_answer' }).code, 'unanswered');

  // Spreadsheet formula injection sanitizer
  assert.equal(sanitizeSpreadsheetCell('=CMD|"/C calc"!A0'), "'=CMD|\"/C calc\"!A0");
  assert.equal(sanitizeSpreadsheetCell('+12345'), "'+12345");
  assert.equal(sanitizeSpreadsheetCell('-500'), "'-500");
  assert.equal(sanitizeSpreadsheetCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");
  assert.equal(sanitizeSpreadsheetCell('Bambora Farms Plot'), 'Bambora Farms Plot');
});

test('Call History API: overview summary cards, telecom scope, sorting, lightweight payload, filters, recordings library, transfers summary, and CSV/Excel exports', async () => {
  const srv = await createCallHistoryTestServer();
  try {
    const now = Date.now();
    const leadHot = await srv.store.createLead({
      name: '=SUM(1,2) Rajesh Sharma',
      phone: '+919811100101',
      classification: 'HOT',
      budget: '90 Lakh',
      preferredPropertyLocation: 'Bambora Farms',
      callbackTime: '2026-11-26 11:00',
      followUpStatus: 'scheduled'
    });
    const leadCold = await srv.store.createLead({
      name: 'Anita Mehta',
      phone: '+919811100102',
      classification: 'NOT_INTERESTED'
    });

    // 1. Incoming completed HOT call with stored recording & connected transfer
    const c1 = (await srv.store.recordOrUpdateCall({
      callId: 'call-h-1',
      interactionId: 'int-h-1',
      leadId: leadHot.leadId,
      direction: 'inbound',
      channel: 'samvaad_inbound',
      status: 'completed',
      durationSeconds: 185,
      userPhoneNumber: '+919811100101',
      interestClassification: 'HOT',
      transcriptText: 'Customer: मुझे Bambora Farms में प्लॉट चाहिए।',
      transcriptTurns: [{ speaker: 'customer', text: 'मुझे Bambora Farms में प्लॉट चाहिए।' }],
      aiSummary: 'Customer wants a farmhouse plot at Bambora Farms with 90 Lakh budget.',
      transferRequested: true,
      transferStatus: 'connected_to_executive',
      startedAt: new Date(now - 60_000).toISOString()
    })).call;

    await fs.writeFile(path.join(srv.recordingsDir, 'call-h-1.wav'), Buffer.from('RIFF0000WAVEfmt '));
    const rec1 = await srv.store.upsertRecording({
      callId: c1.callId,
      interactionId: 'int-h-1',
      status: 'stored',
      storagePath: 'call-h-1.wav',
      consentGranted: true,
      durationSeconds: 185
    });
    // Orphaned recording (no matching call) MUST be excluded from /api/recordings
    await srv.store.upsertRecording({
      callId: 'call-does-not-exist',
      interactionId: 'int-orphan',
      status: 'stored',
      storagePath: 'call-h-1.wav',
      consentGranted: true
    });

    await srv.store.upsertTransfer({
      callId: c1.callId,
      interactionId: 'int-h-1',
      leadId: leadHot.leadId,
      customerName: 'Rajesh Sharma',
      customerPhone: '+919811100101',
      callDirection: 'inbound',
      transferStatus: 'connected_to_executive',
      callbackRequired: false,
      callbackStatus: 'none',
      metadata: { forwardedDuration: 42 },
      transferAttemptedAt: new Date(now - 55_000).toISOString()
    });

    // 2. Outgoing completed NOT_INTERESTED call with explicit rejection
    await srv.store.recordOrUpdateCall({
      callId: 'call-h-2',
      interactionId: 'int-h-2',
      leadId: leadCold.leadId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'completed',
      durationSeconds: 65,
      userPhoneNumber: '+919811100102',
      interestClassification: 'NOT_INTERESTED',
      aiSummary: 'Customer explicitly said not interested and already bought land.',
      startedAt: new Date(now - 120_000).toISOString()
    });

    // 3. Outgoing 10-second voicemail call mis-tagged COLD -> must resolve to UNKNOWN (not Not Interested!)
    await srv.store.recordOrUpdateCall({
      callId: 'call-h-3',
      interactionId: 'int-h-3',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'completed',
      durationSeconds: 10,
      userPhoneNumber: '+919811100103',
      interestClassification: 'COLD',
      aiSummary: 'The transcript is incomplete and lacks substantive conversation.',
      startedAt: new Date(now - 180_000).toISOString()
    });

    // 4. Outgoing no_answer call with transfer requested (pending confirmation + callback required)
    await srv.store.recordOrUpdateCall({
      callId: 'call-h-4',
      interactionId: 'int-h-4',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'no_answer',
      durationSeconds: 0,
      userPhoneNumber: '+919811100104',
      interestClassification: 'UNKNOWN',
      transferRequested: true,
      transferStatus: 'requested',
      startedAt: new Date(now - 240_000).toISOString()
    });
    await srv.store.upsertTransfer({
      callId: 'call-h-4',
      interactionId: 'int-h-4',
      customerName: 'Unanswered Caller',
      customerPhone: '+919811100104',
      callDirection: 'outbound',
      transferStatus: 'requested',
      callbackRequired: true,
      callbackStatus: 'pending',
      transferAttemptedAt: new Date(now - 235_000).toISOString()
    });

    // 5. Browser microphone test call (MUST be excluded when channel=telecom!)
    await srv.store.recordOrUpdateCall({
      callId: 'call-browser-1',
      direction: 'inbound',
      channel: 'browser_mic',
      status: 'completed',
      durationSeconds: 999,
      userPhoneNumber: '',
      startedAt: new Date(now - 10_000).toISOString()
    });

    // Verify GET /api/calls?channel=telecom summary cards, lightweight payload, and classification separation
    const listRes = await srv.req('GET', '/api/calls?channel=telecom&page=1&limit=10');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.summary.totalCalls, 4);
    assert.equal(listRes.json.summary.incomingCalls, 1);
    assert.equal(listRes.json.summary.outgoingCalls, 3);
    assert.equal(listRes.json.summary.completedCalls, 3);
    assert.equal(listRes.json.summary.recordingsCount, 1);
    assert.equal(listRes.json.summary.transfersCount, 2);

    const row1 = listRes.json.calls.find((c) => c.callId === 'call-h-1');
    assert.equal(row1.callDeliveryStatus, 'completed');
    assert.equal(row1.callDeliveryLabel, 'Completed');
    assert.equal(row1.callInterest, 'HOT');
    assert.equal(row1.callInterestLabel, 'Highly Interested');
    assert.equal(row1.humanTransferStatus, 'connected');
    assert.equal(row1.hasRecording, true);
    // Performance check: heavy transcript blobs stripped from list payload
    assert.equal(row1.transcriptTurns, undefined);
    assert.equal(row1.transcriptText, undefined);

    const row3 = listRes.json.calls.find((c) => c.callId === 'call-h-3');
    assert.equal(row3.callInterest, 'UNKNOWN', '10-second incomplete call must NOT be marked Not Interested');

    // Sort by duration ascending -> 0s call-h-4 comes first
    const durAsc = await srv.req('GET', '/api/calls?channel=telecom&sortBy=duration&sortOrder=asc&limit=10');
    assert.equal(durAsc.json.calls[0].callId, 'call-h-4');
    assert.equal(durAsc.json.calls[durAsc.json.calls.length - 1].callId, 'call-h-1');

    // Filter by callInterest=NOT_INTERESTED -> ONLY call-h-2 (NOT call-h-3!)
    const notIntRes = await srv.req('GET', '/api/calls?channel=telecom&callInterest=NOT_INTERESTED');
    assert.equal(notIntRes.json.total, 1);
    assert.equal(notIntRes.json.calls[0].callId, 'call-h-2');

    // Recordings library excludes orphan & supports audio download header
    const recList = await srv.req('GET', '/api/recordings?channel=telecom&page=1&limit=10');
    assert.equal(recList.status, 200);
    assert.equal(recList.json.total, 1);
    assert.equal(recList.json.recordings[0].callId, 'call-h-1');
    assert.equal(recList.json.recordings[0].hasAudio, true);

    const audioDl = await srv.req('GET', `/api/recordings/${rec1.recordingId}/audio?download=1`, { raw: true });
    assert.equal(audioDl.status, 200);
    assert.match(audioDl.headers.get('content-disposition') || '', /attachment; filename="call-call-h-1\.wav"/);
    assert.ok(audioDl.buffer.length > 0);

    // Human Transfers summary accurately separates connected vs pending confirmation
    const trList = await srv.req('GET', '/api/transfers?page=1&limit=10');
    assert.equal(trList.status, 200);
    assert.equal(trList.json.summary.totalRequests, 2);
    assert.equal(trList.json.summary.connected, 1);
    assert.equal(trList.json.summary.pendingConfirmation, 1);
    assert.equal(trList.json.summary.callbacksRequired, 1);
    const connTr = trList.json.transfers.find((t) => t.callId === 'call-h-1');
    assert.equal(connTr.transferDurationSeconds, 42);

    // CSV export: formula-injection safe + RBAC phone masking for sales agent
    const csvAgent = await srv.req('GET', '/api/calls/export?format=csv&channel=telecom&scope=filtered', { token: srv.agentToken });
    assert.equal(csvAgent.status, 200);
    assert.match(csvAgent.headers.get('content-type') || '', /text\/csv/);
    assert.match(csvAgent.text, /'=SUM\(1,2\) Rajesh Sharma/);
    assert.ok(!csvAgent.text.includes('+919811100101'), 'Sales executive export must mask full mobile numbers');
    assert.ok(!csvAgent.text.includes('test-samvaad-key'), 'Export must never contain API keys');

    // Excel .xlsx export (selected scope): genuine parseable OOXML workbook
    const xlsxAdmin = await srv.req('GET', '/api/calls/export?format=xlsx&scope=selected&callIds=call-h-1', { raw: true });
    assert.equal(xlsxAdmin.status, 200);
    assert.match(xlsxAdmin.headers.get('content-type') || '', /spreadsheetml\.sheet/);
    const zip = await JSZip.loadAsync(xlsxAdmin.buffer);
    const sheetXml = await zip.file('xl/worksheets/sheet1.xml').async('string');
    assert.match(sheetXml, /Customer Name/);
    assert.match(sheetXml, /&apos;=SUM\(1,2\) Rajesh Sharma/);
    assert.match(sheetXml, /Highly Interested/);
    assert.ok(!sheetXml.includes('Anita Mehta'), 'Selected export must include only selected call IDs');
  } finally {
    await srv.close();
  }
});
