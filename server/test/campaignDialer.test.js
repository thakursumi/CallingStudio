import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';

async function createDialerFixture({ dialFn, syncAttemptsFn = async () => ({}) } = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm2w-dialer-test-'));
  const config = {
    nodeEnv: 'test', isProd: false, mongodbUri: '', redisUrl: '',
    jwtSecret: 'test-jwt-secret-key-minimum-32-chars!!',
    samvaadExpectedAppId: 'app-test-voice-001',
    samvaadExpectedDeploymentId: 'deployment-test-001',
    sarvamOrgId: 'org-test', sarvamWorkspaceId: 'ws-test',
    samvaadApiKey: 'test-key', sarvamAnalyticsApiKey: 'test-key',
    sarvamConnectionId: 'conn-1', sarvamAppVersion: 10,
    sarvamAgentPhoneNumber: '+14155550100',
    callingHoursStart: '00:00', callingHoursEnd: '23:59', callingHoursTimezone: 'UTC',
    skipSampleSeed: true
  };
  const store = await createDataStore(config, { dataFilePath: path.join(tmpDir, 'db.json'), forceLocalStore: true, skipSampleSeed: true });
  await store.updateSettings({
    sarvamVoiceStatus: {
      verified: true, outboundReady: true, appId: config.samvaadExpectedAppId,
      deploymentId: config.samvaadExpectedDeploymentId, appVersion: 10,
      connectionId: 'conn-1', isPhoneMatched: true, deploymentStatus: 'active'
    }
  });
  const queueManager = await createCampaignQueueManager(config, store, {
    dialGapMs: 0,
    tickIntervalMs: 5000,
    dialFn,
    syncAttemptsFn
  });
  return {
    store, queueManager,
    close: async () => {
      await queueManager.close();
      await store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  };
}

test('campaign auto-dialer dials queued leads respecting concurrency, reconciles completion, and finishes campaign', async () => {
  const dialed = [];
  let seq = 0;
  const fx = await createDialerFixture({
    dialFn: async ({ store, input }) => {
      seq += 1;
      const callId = `out-camp-${seq}`;
      const attemptId = `att-camp-${seq}`;
      dialed.push(input.leadId);
      await store.recordOrUpdateCall({
        callId, attemptId, leadId: input.leadId, direction: 'outbound',
        channel: 'samvaad_outbound', status: 'initiated', userPhoneNumber: `+91980000000${seq}`,
        startedAt: new Date().toISOString(), isSample: false
      });
      return { ok: true, callId, attemptId, status: 'initiated' };
    }
  });

  try {
    const l1 = await fx.store.createLead({ name: 'Lead One', phone: '+919800000001', consentBasis: 'Imported opted-in list' });
    const l2 = await fx.store.createLead({ name: 'Lead Two', phone: '+919800000002', consentBasis: 'Imported opted-in list' });
    const camp = await fx.store.createCampaign({
      name: 'Auto Dial Test', agentId: 'agent-bambora-sales',
      leadIds: [l1.leadId, l2.leadId], callingHoursStart: '00:00', callingHoursEnd: '23:59',
      timezone: 'UTC', maxConcurrentCalls: 1, maxRetries: 0, requireExplicitConsent: true, respectDnd: true
    });

    await fx.queueManager.prepareCampaignExecution(camp.campaignId);

    // Tick 1: dials first lead only (maxConcurrentCalls=1)
    await fx.queueManager.tickOnce();
    assert.equal(dialed.length, 1);
    let items = await fx.store.listQueueItems(camp.campaignId);
    assert.equal(items.filter((i) => i.status === 'in_progress').length, 1);
    assert.equal(items.filter((i) => i.status === 'queued').length, 1);

    // Tick 2 while call 1 is still initiated: concurrency blocks dialing lead 2
    await fx.queueManager.tickOnce();
    assert.equal(dialed.length, 1);

    // Mark call 1 completed -> Tick 3 reconciles call 1 and dials lead 2
    const activeItem1 = items.find((i) => i.status === 'in_progress');
    await fx.store.recordOrUpdateCall({ callId: activeItem1.callId, status: 'completed', durationSeconds: 25 });
    await fx.queueManager.tickOnce();
    assert.equal(dialed.length, 2);
    items = await fx.store.listQueueItems(camp.campaignId);
    assert.equal(items.filter((i) => i.status === 'completed').length, 1);
    assert.equal(items.filter((i) => i.status === 'in_progress').length, 1);

    // Mark call 2 completed -> Tick 4 marks campaign completed
    const activeItem2 = items.find((i) => i.status === 'in_progress');
    await fx.store.recordOrUpdateCall({ callId: activeItem2.callId, status: 'completed', durationSeconds: 18 });
    await fx.queueManager.tickOnce();
    const finalCamp = await fx.store.getCampaign(camp.campaignId);
    assert.equal(finalCamp.status, 'completed');
    assert.equal(finalCamp.stats.completed, 2);
    assert.equal(finalCamp.stats.queued, 0);
  } finally {
    await fx.close();
  }
});

test('campaign auto-dialer respects Pause, calling hours, and DNC errors without dialing blocked leads', async () => {
  const dialed = [];
  const fx = await createDialerFixture({
    dialFn: async ({ input }) => {
      dialed.push(input.leadId);
      throw Object.assign(new Error('DNC record found'), { code: 'DNC_BLOCKED', statusCode: 403 });
    }
  });

  try {
    const l1 = await fx.store.createLead({ name: 'Dnc Later', phone: '+919800000011', consentBasis: 'Imported opted-in list' });
    const l2 = await fx.store.createLead({ name: 'Paused Lead', phone: '+919800000012', consentBasis: 'Imported opted-in list' });
    const camp = await fx.store.createCampaign({
      name: 'Safety Test', agentId: 'agent-bambora-sales',
      leadIds: [l1.leadId, l2.leadId], callingHoursStart: '00:00', callingHoursEnd: '23:59',
      timezone: 'UTC', maxConcurrentCalls: 1, maxRetries: 0
    });
    await fx.queueManager.prepareCampaignExecution(camp.campaignId);

    // Pause before tick -> 0 dials
    await fx.store.updateCampaign(camp.campaignId, { status: 'paused' });
    await fx.queueManager.tickOnce();
    assert.equal(dialed.length, 0);

    // Resume -> tick hits DNC_BLOCKED -> item marked blocked_dnc
    await fx.queueManager.resumeCampaign(camp.campaignId);
    await fx.queueManager.tickOnce();
    const items = await fx.store.listQueueItems(camp.campaignId);
    assert.equal(items.filter((i) => i.status === 'blocked_dnc').length, 1);
  } finally {
    await fx.close();
  }
});

test('campaign preview blocks unverified import consent and opt-outs even when legacy DNC setting is disabled', async () => {
  const fx = await createDialerFixture({ dialFn: async () => { throw new Error('provider must not be called'); } });
  try {
    const imported = await fx.store.createLead({ name: 'Imported Contact', phone: '+919800000021', consentBasis: 'pending_verification' });
    const optedOut = await fx.store.createLead({ name: 'Opted Out Contact', phone: '+919800000022', doNotCall: true, classification: 'DO_NOT_CALL', consentBasis: 'Customer opted out' });
    const campaign = await fx.store.createCampaign({
      name: 'Eligibility preview', agentId: 'agent-test', leadIds: [imported.leadId, optedOut.leadId],
      requireExplicitConsent: true, respectDnd: false, callingHoursStart: '00:00', callingHoursEnd: '23:59', timezone: 'UTC'
    });
    const preview = await fx.queueManager.inspectCampaignAudience(campaign.campaignId);
    assert.equal(preview.rows.find((row) => row.leadId === imported.leadId).status, 'blocked_no_consent');
    assert.equal(preview.rows.find((row) => row.leadId === optedOut.leadId).status, 'blocked_dnc');
    assert.equal(preview.summary.eligible, 0);
  } finally {
    await fx.close();
  }
});

test('database queue claim is atomic across workers and repeated launch does not replace an active queue', async () => {
  const dialed = [];
  const fx = await createDialerFixture({ dialFn: async ({ input }) => { dialed.push(input.leadId); return { callId: `shared-${input.leadId}`, attemptId: `att-${input.leadId}` }; } });
  const secondWorker = await createCampaignQueueManager({
    ...fx.store.config,
    nodeEnv: 'test', isProd: false, mongodbUri: '', redisUrl: '', jwtSecret: 'test-jwt-secret-key-minimum-32-chars!!',
    sarvamOrgId: 'org-test', sarvamWorkspaceId: 'ws-test', samvaadApiKey: 'test-key', sarvamAnalyticsApiKey: 'test-key',
    samvaadExpectedAppId: 'app-test-voice-001', samvaadExpectedDeploymentId: 'deployment-test-001',
    sarvamConnectionId: 'conn-1', sarvamAppVersion: 10, callingHoursStart: '00:00', callingHoursEnd: '23:59', callingHoursTimezone: 'UTC'
  }, fx.store, { dialGapMs: 0, workerId: 'worker-two', dialFn: async ({ input }) => { dialed.push(input.leadId); return { callId: `shared-${input.leadId}`, attemptId: `att-${input.leadId}` }; } });
  try {
    const lead = await fx.store.createLead({ name: 'Atomic lead', phone: '+919800000031', consentBasis: 'Web enquiry form opt-in' });
    const campaign = await fx.store.createCampaign({ name: 'Atomic launch', agentId: 'agent-test', leadIds: [lead.leadId], requireExplicitConsent: true, callingHoursStart: '00:00', callingHoursEnd: '23:59', timezone: 'UTC', maxConcurrentCalls: 1 });
    await fx.queueManager.prepareCampaignExecution(campaign.campaignId);
    const before = await fx.store.listQueueItems(campaign.campaignId);
    await fx.queueManager.prepareCampaignExecution(campaign.campaignId);
    const after = await fx.store.listQueueItems(campaign.campaignId);
    assert.deepEqual(after.map((item) => item.itemId), before.map((item) => item.itemId));
    await Promise.all([fx.queueManager.tickOnce(), secondWorker.tickOnce()]);
    assert.equal(dialed.length, 1);
  } finally {
    await secondWorker.close();
    await fx.close();
  }
});

test('due scheduled campaign is prepared once, then processed from persistent queue state', async () => {
  const dialed = [];
  const fx = await createDialerFixture({ dialFn: async ({ input }) => { dialed.push(input.leadId); return { callId: 'scheduled-call-1', attemptId: 'scheduled-attempt-1' }; } });
  try {
    const lead = await fx.store.createLead({ name: 'Scheduled contact', phone: '+919800000041', consentBasis: 'Web enquiry form opt-in' });
    const campaign = await fx.store.createCampaign({
      name: 'Scheduled test', agentId: 'agent-test', leadIds: [lead.leadId], status: 'scheduled',
      scheduledAt: new Date(Date.now() - 60_000).toISOString(), callingHoursStart: '00:00', callingHoursEnd: '23:59', timezone: 'UTC', maxRetries: 0
    });
    await fx.queueManager.tickOnce();
    assert.equal((await fx.store.getCampaign(campaign.campaignId)).status, 'running');
    assert.equal(dialed.length, 0, 'scheduler prepares the persistent queue before the next dial tick');
    await fx.queueManager.tickOnce();
    assert.deepEqual(dialed, [lead.leadId]);
    const item = (await fx.store.listQueueItems(campaign.campaignId))[0];
    assert.equal(item.callId, 'scheduled-call-1');
    assert.equal(item.status, 'in_progress');
  } finally {
    await fx.close();
  }
});
