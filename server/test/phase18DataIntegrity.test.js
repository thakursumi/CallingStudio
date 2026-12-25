import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';
import { signAuthToken } from '../src/middleware/auth.js';
import { mapSarvamHttpError, chatCompletion } from '../src/services/sarvam.js';
import { analyzeDuplicateLeads, mergeDuplicateLeadGroup, MERGE_CONFIRMATION_TOKEN } from '../src/services/leadMerge.js';
import { pruneExpiredWorkspaceAdminSessions } from '../src/services/sessionCleanup.js';

async function createPhase18Server(extraConfig = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'p18-test-'));
  const config = {
    nodeEnv: 'test',
    isTest: true,
    isProd: false,
    host: '127.0.0.1',
    port: 0,
    dataDir: tmpDir,
    dataFile: path.join(tmpDir, 'db.json'),
    recordingsDir: path.join(tmpDir, 'recordings'),
    mongodbUri: '',
    redisUrl: '',
    jwtSecret: 'phase18-jwt-secret-value-at-least-32-chars!!',
    jwtSecretFromEnv: true,
    providerCredentialsKey: 'phase18-cred-key-value-at-least-32-chars!!',
    masterAdminJwtSecret: 'phase18-master-secret-at-least-32-chars!!',
    allowDevAuth: true,
    skipSampleSeed: true,
    samvaadExpectedAppId: 'app-p18',
    samvaadExpectedDeploymentId: 'dep-p18',
    sarvamOrgId: 'org-p18',
    sarvamWorkspaceId: 'ws-p18',
    samvaadApiKey: 'key-p18',
    sarvamAnalyticsApiKey: 'key-p18',
    sarvamAgentPhoneNumber: '+917965001122',
    telephonyCallerId: '+917965001122',
    callingHoursStart: '00:00',
    callingHoursEnd: '23:59',
    callingHoursTimezone: 'Asia/Kolkata',
    n8nEnabled: false,
    ...extraConfig
  };
  const store = await createDataStore(config, { dataFilePath: config.dataFile, forceLocalStore: true, skipSampleSeed: true });
  const queueManager = await createCampaignQueueManager(config, store);
  const { httpServer, scopedStore, companyRegistry } = createApp({
    config, store, queueManager, companyStoreOptions: { forceLocalStore: true }, companyDataDir: tmpDir
  });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  return {
    tmpDir, config, store, scopedStore, companyRegistry, baseUrl,
    close: async () => {
      await new Promise((resolve) => httpServer.close(resolve));
      await queueManager.close();
      await store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  };
}

test('ISSUE-014: campaign CSV export neutralizes formula injection and preserves Hindi UTF-8 BOM', async () => {
  const srv = await createPhase18Server({ bypassWorkspaceAdminForLegacyTests: true });
  try {
    const admin = signAuthToken({ userId: 'u-adm', role: 'admin', email: 'adm@p18.test' }, srv.config);
    const lead = await srv.store.createLead({ name: '=HYPERLINK("http://evil")', phone: '+919800000101', project: 'नमस्ते प्रोजेक्ट' });
    const agent = (await srv.store.listAgents())[0] || await srv.store.createAgent({
      agentId: 'ag-1', name: 'Agent 1', assistantName: 'Riya', business: 'Test Co', isDefault: true, active: true,
      inboundGreeting: 'Hi', outboundGreeting: 'Hi', systemPrompt: 'Prompt'
    });
    const camp = await srv.store.createCampaign({
      name: 'Formula Audit Campaign', agentId: agent.agentId, status: 'draft', leadIds: [lead.leadId]
    });
    await srv.store.replaceCampaignQueue(camp.campaignId, [{
      itemId: 'qi-csv-1',
      campaignId: camp.campaignId,
      leadId: lead.leadId,
      leadName: '=CMD|\' /C calc\'!A0',
      leadPhone: '+919800000101',
      status: 'completed',
      attempts: 1,
      callId: 'c-csv-1'
    }]);
    await srv.store.recordOrUpdateCall({
      callId: 'c-csv-1',
      leadId: lead.leadId,
      campaignId: camp.campaignId,
      direction: 'outbound',
      status: 'completed',
      aiSummary: '@SUM(1+1), "हिंदी कॉल"\nदूसरी लाइन',
      startedAt: new Date().toISOString()
    });

    const res = await fetch(`${srv.baseUrl}/api/campaigns/${camp.campaignId}/export`, {
      headers: { Authorization: `Bearer ${admin}` }
    });
    assert.equal(res.status, 200);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.ok(buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF, 'CSV should include UTF-8 BOM bytes for Hindi/Excel');
    const csv = buf.toString('utf8');
    assert.ok(csv.includes(`'=CMD|`), 'Leading = must be neutralized');
    assert.ok(csv.includes(`"'@SUM(1+1)`), 'Leading @ must be neutralized and quoted');
    assert.ok(csv.includes('हिंदी कॉल'), 'Unicode Devanagari text preserved');
  } finally {
    await srv.close();
  }
});

test('ISSUE-017 & ISSUE-018: paginated /api/customers, filtered appointments, and bounded /api/events', async () => {
  const srv = await createPhase18Server({ bypassWorkspaceAdminForLegacyTests: true });
  try {
    const admin = signAuthToken({ userId: 'u-adm', role: 'admin', email: 'adm@p18.test' }, srv.config);
    const headers = { Authorization: `Bearer ${admin}` };
    const c1 = await srv.store.upsertCustomerByPhone('+919800000201', { name: 'Alpha One', classification: 'HOT' });
    const c2 = await srv.store.upsertCustomerByPhone('+919800000202', { name: 'Beta Two', classification: 'WARM' });
    const c3 = await srv.store.upsertCustomerByPhone('+919800000203', { name: 'Gamma Three', classification: 'WARM' });
    await srv.store.createAppointment({ customerId: c1.customerId, leadName: 'Alpha One', requestedTime: 'Tomorrow 4 PM', status: 'requested' });
    await srv.store.createAppointment({ customerId: c2.customerId, leadName: 'Beta Two', requestedTime: 'Friday 11 AM', status: 'requested' });
    await srv.store.createCallEvent({ eventType: 'sync', status: 'processed' });
    await srv.store.createCallEvent({ eventType: 'sync', status: 'processed' });
    await srv.store.createCallEvent({ eventType: 'sync', status: 'processed' });

    const page1 = await (await fetch(`${srv.baseUrl}/api/customers?page=1&limit=2`, { headers })).json();
    assert.equal(page1.customers.length, 2);
    assert.equal(page1.total, 3);
    assert.equal(page1.totalPages, 2);
    assert.equal(page1.hasMore, true);

    const detail = await (await fetch(`${srv.baseUrl}/api/customers/${c1.customerId}`, { headers })).json();
    assert.equal(detail.appointments.length, 1);
    assert.equal(detail.appointments[0].customerId, c1.customerId);

    const apptsFiltered = await (await fetch(`${srv.baseUrl}/api/appointments?customerId=${c2.customerId}`, { headers })).json();
    assert.equal(apptsFiltered.appointments.length, 1);
    assert.equal(apptsFiltered.appointments[0].customerId, c2.customerId);

    const evs = await (await fetch(`${srv.baseUrl}/api/events?limit=2`, { headers })).json();
    assert.equal(evs.events.length, 2);

    assert.ok(c3.customerId);
  } finally {
    await srv.close();
  }
});

test('ISSUE-019: duplicate lead merge utility enforces DNC precedence, confirmation, 0600 backup, and idempotency', async () => {
  const srv = await createPhase18Server();
  try {
    const lDnc = await srv.store.createLead({ name: 'DNC Lead', phone: '+919800000301', classification: 'DO_NOT_CALL', doNotCall: true, consentBasis: 'opted_out' });
    const lWarm = await srv.store.createLead({ name: 'Newer Duplicate', phone: '+919800000301', classification: 'WARM', doNotCall: false, consentBasis: 'manual' });
    const call = await srv.store.recordOrUpdateCall({ callId: 'c-dup-1', leadId: lWarm.leadId, direction: 'outbound', status: 'completed', startedAt: new Date().toISOString() });
    const appt = await srv.store.createAppointment({ leadId: lWarm.leadId, leadName: 'Newer Duplicate', requestedTime: 'Next Week', status: 'requested' });
    const fu = await srv.store.createFollowUp({ leadId: lWarm.leadId, customerName: 'Newer Duplicate', phone: '+919800000301', reason: 'Callback' });

    const analysis = await analyzeDuplicateLeads(srv.store);
    assert.equal(analysis.totalGroups, 1);
    assert.equal(analysis.duplicateGroups[0].recommendedPrimaryLeadId, lDnc.leadId);
    assert.ok(analysis.duplicateGroups[0].conflicts.includes('DNC_CONFLICT_DNC_WINS'));

    // Dry run makes zero mutations
    const dry = await mergeDuplicateLeadGroup({ store: srv.store, primaryLeadId: lDnc.leadId, secondaryLeadIds: [lWarm.leadId], dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(Boolean((await srv.store.getLead(lWarm.leadId)).archived), false);

    // Execute without confirmation fails
    await assert.rejects(
      () => mergeDuplicateLeadGroup({ store: srv.store, primaryLeadId: lDnc.leadId, secondaryLeadIds: [lWarm.leadId], dryRun: false, confirmMerge: 'NOPE' }),
      (err) => err?.code === 'MERGE_CONFIRMATION_REQUIRED'
    );

    // Approved merge preserves DNC, relinks references, backs up with 0600, archives secondary (no delete), and is idempotent
    const backupDir = path.join(srv.tmpDir, 'merge-backups');
    const merged = await mergeDuplicateLeadGroup({
      store: srv.store,
      primaryLeadId: lDnc.leadId,
      secondaryLeadIds: [lWarm.leadId],
      dryRun: false,
      confirmMerge: MERGE_CONFIRMATION_TOKEN,
      backupDir,
      actor: 'qa-admin'
    });
    assert.equal(merged.dncPreserved, true);
    assert.equal(merged.relinked.calls, 1);
    assert.equal(merged.relinked.appointments, 1);
    assert.equal(merged.relinked.followUps, 1);
    const stat = await fs.stat(merged.backupFile);
    assert.equal(stat.mode & 0o777, 0o600);
    assert.equal((await srv.store.getLead(lDnc.leadId)).doNotCall, true);
    assert.equal((await srv.store.getLead(lWarm.leadId)).archived, true);
    assert.equal((await srv.store.getCall(call.call?.callId || 'c-dup-1')).leadId, lDnc.leadId);
    assert.equal((await srv.store.getAppointment(appt.appointmentId)).leadId, lDnc.leadId);
    assert.equal((await srv.store.getFollowUp(fu.followUpId)).leadId, lDnc.leadId);

    const rerun = await mergeDuplicateLeadGroup({
      store: srv.store, primaryLeadId: lDnc.leadId, secondaryLeadIds: [lWarm.leadId], dryRun: false, confirmMerge: MERGE_CONFIRMATION_TOKEN
    });
    assert.equal(rerun.idempotentNoop, true);
  } finally {
    await srv.close();
  }
});

test('ISSUE-020: workspace_admin_session cleanup leaves active sessions and non-session records untouched', async () => {
  const srv = await createPhase18Server();
  try {
    const now = Date.now();
    await srv.store.savePlatformRecord('workspace_admin_session', 'ws-expired-old', 'company-m2w', {
      status: 'expired', expiresAt: new Date(now - 72 * 3600_000).toISOString()
    }, 0);
    await srv.store.savePlatformRecord('workspace_admin_session', 'ws-active', 'company-m2w', {
      status: 'active', expiresAt: new Date(now + 3600_000).toISOString()
    }, 0);
    await srv.store.savePlatformRecord('inbound_calling_route', 'phone:+910000000000', 'company-m2w', {
      defaultCompanyId: 'company-m2w'
    }, 0);

    const dry = await pruneExpiredWorkspaceAdminSessions(srv.store, { dryRun: true, nowMs: now });
    assert.equal(dry.expiredCandidateCount, 1);
    assert.equal(dry.activeCount, 1);
    assert.equal(dry.deletedCount, 0);
    assert.equal(dry.candidates[0].recordId, 'ws-expired-old');
    assert.ok(await srv.store.getPlatformRecord('inbound_calling_route', 'phone:+910000000000'));
  } finally {
    await srv.close();
  }
});

test('ISSUE-022, ISSUE-023, ISSUE-024, ISSUE-025, ISSUE-026: RBAC, validation, 429 retry-after, and health accuracy', async () => {
  const srv = await createPhase18Server({ bypassWorkspaceAdminForLegacyTests: false });
  const originalFetch = global.fetch;
  try {
    const admin = signAuthToken({ userId: 'u-adm', role: 'admin', email: 'adm@p18.test' }, srv.config);
    const agent = signAuthToken({ userId: 'u-agt', role: 'agent', email: 'agt@p18.test' }, srv.config);
    const viewer = signAuthToken({ userId: 'u-vw', role: 'viewer', email: 'vw@p18.test' }, srv.config);

    // ISSUE-022: full /sync requires manager/admin; /sync-attempts stays available to agent
    const agentSync = await fetch(`${srv.baseUrl}/api/integrations/samvaad/sync`, {
      method: 'POST', headers: { Authorization: `Bearer ${agent}`, 'Content-Type': 'application/json' }, body: '{}'
    });
    assert.equal(agentSync.status, 403);

    // ISSUE-023: viewer role blocked from /api/recordings
    const viewerRec = await fetch(`${srv.baseUrl}/api/recordings`, { headers: { Authorization: `Bearer ${viewer}` } });
    assert.equal(viewerRec.status, 403);

    // ISSUE-024: detach-calls requires unlocked Workspace Admin session when not bypassed
    const detachRes = await fetch(`${srv.baseUrl}/api/companies/company-m2w/detach-calls`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true, callIds: ['call-1'] })
    });
    assert.equal(detachRes.status, 423);
    assert.equal((await detachRes.json()).code, 'WORKSPACE_ADMIN_LOCKED');

    // ISSUE-025: 429 preserves HTTP 429 & Retry-After backoff; 402 never retries
    const mapped429 = mapSarvamHttpError(429, 'too many requests');
    assert.equal(mapped429.status, 429);
    assert.equal(mapped429.retryable, true);

    let hits429 = 0;
    global.fetch = async (url, init) => {
      if (String(url).includes('api.sarvam.ai/v2/chat/completions')) {
        hits429 += 1;
        if (hits429 === 1) {
          return new Response(JSON.stringify({ error: { message: 'rate limit' } }), {
            status: 429,
            headers: { 'Retry-After': '0', 'Content-Type': 'application/json' }
          });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Recovered ok' } }] }), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        });
      }
      return originalFetch(url, init);
    };
    const recovered = await chatCompletion({ apiKey: 'test-key', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(recovered.reply, 'Recovered ok');
    assert.equal(hits429, 2);

    let hits402 = 0;
    global.fetch = async (url, init) => {
      if (String(url).includes('api.sarvam.ai/v2/chat/completions')) {
        hits402 += 1;
        return new Response(JSON.stringify({ error: { message: 'insufficient credits' } }), {
          status: 402, headers: { 'Content-Type': 'application/json' }
        });
      }
      return originalFetch(url, init);
    };
    await assert.rejects(
      () => chatCompletion({ apiKey: 'test-key', messages: [{ role: 'user', content: 'hi' }] }),
      (err) => err?.statusCode === 402
    );
    assert.equal(hits402, 1, 'HTTP 402 must never auto-retry');

    // ISSUE-026: historical outbound_initiate_failed does NOT hold dataSyncStatus in needs_attention
    await srv.store.updateSettings({
      sarvamVoiceStatus: { lastProviderReconciliationAt: new Date().toISOString() }
    });
    await srv.store.createCallEvent({ eventType: 'outbound_initiate_failed', status: 'failed', callId: 'c-old-fail' });
    const h1 = await (await originalFetch(`${srv.baseUrl}/api/health`)).json();
    assert.equal(h1.historicalCallFailuresCount, 1);
    assert.equal(h1.syncFailedEventsCount, 0);
    assert.equal(h1.failedEventsCount, 1);
    assert.equal(h1.dataSyncStatus, 'up_to_date');

    await srv.store.createCallEvent({ eventType: 'n8n_dispatch_failed', status: 'failed', callId: 'c-sync-fail' });
    const h2 = await (await originalFetch(`${srv.baseUrl}/api/health`)).json();
    assert.equal(h2.syncFailedEventsCount, 1);
    assert.equal(h2.dataSyncStatus, 'needs_attention');
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});
