import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createDataStore } from '../src/db/store.js';
import { createCompanyRegistry, createScopedStore, DEFAULT_COMPANY_ID, runInCompany } from '../src/db/companies.js';
import {
  activateDefaultIncomingCompany,
  getInboundRoutingStatus,
  INBOUND_ROUTE_KIND,
  setCompanyInboundAuthorization
} from '../src/services/inboundRouting.js';
import { ingestSamvaadInteraction } from '../src/services/samvaad.js';
import { createInboundRoutingRouter } from '../src/routes/inboundRouting.js';
import { signAuthToken } from '../src/middleware/auth.js';

const SHARED_APP_ID = 'Shared-App-001';
const SHARED_DEPLOYMENT_ID = 'Shared-Dep-001';
const SHARED_PHONE = '+917965001234';
const SHARED_ORG_ID = 'org-shared-001';
const SHARED_WORKSPACE_ID = 'ws-shared-001';

function makeConfig(extra = {}) {
  return {
    nodeEnv: 'test',
    isTest: true,
    isProd: false,
    jwtSecret: 'inbound-routing-test-secret-32-chars!!',
    providerCredentialsKey: 'inbound-routing-cred-key-32-chars!!',
    sarvamCustomerAccountId: 'acct-shared',
    samvaadApiKey: 'test-workspace-key',
    sarvamAnalyticsApiKey: 'test-workspace-key',
    sarvamOrgId: SHARED_ORG_ID,
    sarvamWorkspaceId: SHARED_WORKSPACE_ID,
    samvaadExpectedAppId: SHARED_APP_ID,
    samvaadExpectedDeploymentId: SHARED_DEPLOYMENT_ID,
    sarvamConnectionId: 'conn-shared-001',
    sarvamAgentPhoneNumber: SHARED_PHONE,
    sarvamAppVersion: 1,
    n8nEnabled: false,
    recordingConsentRequired: true,
    samvaadAutoSyncEnabled: false,
    ...extra
  };
}

function makeFakeProvider(initialVersion = 1) {
  let currentVersion = initialVersion;
  const calls = [];
  const buildDeployment = (version) => ({
    id: SHARED_DEPLOYMENT_ID,
    name: 'Shared Inbound Deployment',
    status: 'active',
    app_id: SHARED_APP_ID,
    app_version: version,
    connection_configs: [{ connection_id: 'conn-shared-001', phone_numbers: [SHARED_PHONE] }],
    webhook_config: { url: 'https://crm.example.test/api/webhooks/samvaad' }
  });
  return {
    getCurrentVersion: () => currentVersion,
    setCurrentVersion: (v) => { currentVersion = v; },
    calls,
    fetchDeploymentFn: async () => buildDeployment(currentVersion),
    updateDeploymentFn: async ({ targetAppVersion }) => {
      calls.push(Number(targetAppVersion));
      currentVersion = Number(targetAppVersion);
      return {
        before: buildDeployment(currentVersion),
        after: buildDeployment(currentVersion),
        verifiedAppVersion: currentVersion
      };
    }
  };
}

async function seedCompanyAgentAndScript({ registry, companyId, companyName, assistantName, appVersion, versionId, appId = SHARED_APP_ID, lifecycleStatus = 'live' }) {
  const tenantStore = registry.storeFor(companyId);
  const agents = await tenantStore.listAgents();
  let agent = agents.find((a) => a.isDefault) || agents[0];
  if (!agent) {
    agent = await tenantStore.createAgent({
      agentId: `agent-${companyId}`,
      name: `${companyName} Agent`,
      assistantName,
      business: companyName,
      isDefault: true,
      active: true
    });
  } else {
    agent = await tenantStore.updateAgent(agent.agentId, {
      name: `${companyName} Agent`,
      assistantName,
      business: companyName,
      isDefault: true,
      active: true
    });
  }
  await tenantStore.createScriptVersion({
    versionId,
    agentId: agent.agentId,
    versionNumber: appVersion,
    label: `${companyName} Published v${appVersion}`,
    lifecycleStatus,
    sarvamAppId: appId,
    sarvamAppVersion: appVersion,
    lastPublishResult: { verified: true, status: 'live_verified', timestamp: new Date().toISOString() },
    editedConfig: {
      business: companyName,
      assistantName,
      name: `${companyName} Agent`,
      systemPrompt: `You are ${assistantName} representing ${companyName}.`
    }
  });
  return { agent, versionId };
}

async function setupWorkspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inbound-routing-'));
  const dataFilePath = path.join(dir, 'base.json');
  const config = makeConfig();
  const baseStore = await createDataStore(config, { dataFilePath });
  const registry = createCompanyRegistry({ config, baseStore, dataDir: dir });

  // Configure the 4 existing companies with distinct immutable IDs
  await baseStore.updateSettings({
    defaultCompany: { name: 'M2W Realty', agentName: 'Priya' },
    companies: [
      { companyId: 'company-pr-sparkz-oqdf', name: 'PR Sparkz', agentName: 'Vidhi', accountId: 'acct-shared', platformStatus: 'active' },
      { companyId: 'company-oops-we-did-it-2f99dd6d', name: 'Oops! We Did It', agentName: 'Priya', accountId: 'acct-shared', platformStatus: 'active' },
      { companyId: 'company-almost-done-e8e2cb98', name: 'Almost Done', agentName: 'Vidhi', accountId: 'acct-shared', platformStatus: 'active' }
    ]
  });
  await registry.refresh(true);

  await seedCompanyAgentAndScript({ registry, companyId: DEFAULT_COMPANY_ID, companyName: 'M2W Realty', assistantName: 'Priya', appVersion: 46, versionId: 'ver-m2w-46' });
  await seedCompanyAgentAndScript({ registry, companyId: 'company-pr-sparkz-oqdf', companyName: 'PR Sparkz', assistantName: 'Vidhi', appVersion: 59, versionId: 'ver-pr-59' });
  await seedCompanyAgentAndScript({ registry, companyId: 'company-oops-we-did-it-2f99dd6d', companyName: 'Oops! We Did It', assistantName: 'Priya', appVersion: 3, versionId: 'ver-oops-3' });
  await seedCompanyAgentAndScript({ registry, companyId: 'company-almost-done-e8e2cb98', companyName: 'Almost Done', agentName: 'Vidhi', assistantName: 'Vidhi', appVersion: 4, versionId: 'ver-almost-4' });

  const admin = { userId: 'usr-super', email: 'admin@example.test', role: 'admin', status: 'active' };
  const cleanup = async () => {
    await registry.close();
    await baseStore.close();
    await fs.rm(dir, { recursive: true, force: true });
  };
  return { dir, dataFilePath, config, baseStore, registry, admin, cleanup };
}

test('full rotation M2W -> PR Sparkz -> Oops! We Did It -> Almost Done -> M2W with restart persistence', async () => {
  const ctx = await setupWorkspace();
  const provider = makeFakeProvider(46);
  try {
    const sequence = [
      ['company-m2w', 46, 'M2W Realty'],
      ['company-pr-sparkz-oqdf', 59, 'PR Sparkz'],
      ['company-oops-we-did-it-2f99dd6d', 3, 'Oops! We Did It'],
      ['company-almost-done-e8e2cb98', 4, 'Almost Done'],
      ['company-m2w', 46, 'M2W Realty']
    ];

    for (const [cid, expectedVer, label] of sequence) {
      const res = await activateDefaultIncomingCompany({
        config: ctx.config,
        baseStore: ctx.baseStore,
        registry: ctx.registry,
        companyId: cid,
        actor: ctx.admin,
        confirm: true,
        fetchDeploymentFn: provider.fetchDeploymentFn,
        updateDeploymentFn: provider.updateDeploymentFn
      });
      assert.equal(res.ok, true, `${label} activation must succeed`);
      assert.equal(res.route.defaultCompanyId, cid);
      assert.equal(res.route.verifiedAppVersion, expectedVer);
      assert.equal(provider.getCurrentVersion(), expectedVer);

      const activeList = res.status.companies.filter((c) => c.routingStatus === 'active_default');
      assert.equal(activeList.length, 1, 'Exactly one company may be Active for Incoming Calls');
      assert.equal(activeList[0].companyId, cid);

      const resolved = await ctx.registry.resolveOwner({ callingNumber: SHARED_PHONE, deploymentId: SHARED_DEPLOYMENT_ID, appId: SHARED_APP_ID });
      assert.equal(resolved, cid, `New incoming calls must route to ${label}`);
    }

    // Switch to Almost Done, then simulate full backend restart from persisted files
    await activateDefaultIncomingCompany({
      config: ctx.config,
      baseStore: ctx.baseStore,
      registry: ctx.registry,
      companyId: 'company-almost-done-e8e2cb98',
      actor: ctx.admin,
      confirm: true,
      fetchDeploymentFn: provider.fetchDeploymentFn,
      updateDeploymentFn: provider.updateDeploymentFn
    });

    await ctx.registry.close();
    await ctx.baseStore.close();

    const restartedStore = await createDataStore(ctx.config, { dataFilePath: ctx.dataFilePath });
    const restartedRegistry = createCompanyRegistry({ config: ctx.config, baseStore: restartedStore, dataDir: ctx.dir });
    await restartedRegistry.refresh(true);
    try {
      const statusAfterRestart = await getInboundRoutingStatus({
        config: ctx.config,
        baseStore: restartedStore,
        registry: restartedRegistry,
        verifyWithProvider: true,
        fetchDeploymentFn: provider.fetchDeploymentFn
      });
      assert.equal(statusAfterRestart.route.defaultCompanyId, 'company-almost-done-e8e2cb98');
      assert.equal(statusAfterRestart.activeCompany.routingStatus, 'active_default');
      assert.equal(statusAfterRestart.route.verifiedAppVersion, 4);
    } finally {
      await restartedRegistry.close();
      await restartedStore.close();
    }
  } finally {
    await fs.rm(ctx.dir, { recursive: true, force: true });
  }
});

test('mid-call company attribution stays immutable and outbound calls remain independent of default incoming company', async () => {
  const ctx = await setupWorkspace();
  const provider = makeFakeProvider(46);
  const scopedStore = createScopedStore(ctx.baseStore, ctx.registry);
  try {
    // 1. Set Almost Done as Default Incoming Company
    await activateDefaultIncomingCompany({
      config: ctx.config,
      baseStore: ctx.baseStore,
      registry: ctx.registry,
      companyId: 'company-almost-done-e8e2cb98',
      actor: ctx.admin,
      confirm: true,
      fetchDeploymentFn: provider.fetchDeploymentFn,
      updateDeploymentFn: provider.updateDeploymentFn
    });

    // 2. Incoming call arrives -> attributed to Almost Done
    const owner1 = await ctx.registry.resolveOwner({ callingNumber: SHARED_PHONE, deploymentId: SHARED_DEPLOYMENT_ID, appId: SHARED_APP_ID, interactionId: 'int-almost-live-1' });
    assert.equal(owner1, 'company-almost-done-e8e2cb98');
    const inCall = await runInCompany(owner1, () => ingestSamvaadInteraction({
      config: { ...ctx.config, sarvamApiKey: '', samvaadApiKey: '' },
      store: scopedStore,
      triggerN8n: false,
      fetchRecordingIfPermitted: false,
      payload: {
        interaction_id: 'int-almost-live-1',
        direction: 'inbound',
        status: 'completed',
        user_phone_number: '+919876543210',
        agent_phone_number: SHARED_PHONE,
        app_id: SHARED_APP_ID,
        app_version: 4,
        duration: 20,
        interaction_transcript: [{ role: 'agent', text: 'Namaste, Almost Done se Vidhi.' }]
      }
    }));
    assert.equal(inCall.call.companyId, 'company-almost-done-e8e2cb98');
    assert.equal(inCall.call.routingSource, 'inbound_default_route');

    // 3. M2W Realty initiates an outbound call WHILE Almost Done stays default incoming
    const m2wStore = ctx.registry.storeFor('company-m2w');
    await m2wStore.recordOrUpdateCall({
      callId: 'out-m2w-indep-1',
      companyId: 'company-m2w',
      routingSource: 'outbound_company_script',
      attemptId: 'att-m2w-indep-1',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'initiated',
      userPhoneNumber: '+919811122233',
      appVersion: '46',
      scriptVersionId: 'ver-m2w-46'
    });

    // Outbound webhook resolves to M2W Realty; new inbound call STILL resolves to Almost Done!
    assert.equal(await ctx.registry.resolveOwner({ attemptId: 'att-m2w-indep-1', callingNumber: SHARED_PHONE }), 'company-m2w');
    assert.equal(await ctx.registry.resolveOwner({ callingNumber: SHARED_PHONE, deploymentId: SHARED_DEPLOYMENT_ID, appId: SHARED_APP_ID }), 'company-almost-done-e8e2cb98');

    // 4. Switch Default Incoming Company to M2W Realty; existing Almost Done call MUST stay in Almost Done!
    await activateDefaultIncomingCompany({
      config: ctx.config,
      baseStore: ctx.baseStore,
      registry: ctx.registry,
      companyId: 'company-m2w',
      actor: ctx.admin,
      confirm: true,
      fetchDeploymentFn: provider.fetchDeploymentFn,
      updateDeploymentFn: provider.updateDeploymentFn
    });

    assert.equal(await ctx.registry.resolveOwner({ interactionId: 'int-almost-live-1', callingNumber: SHARED_PHONE }), 'company-almost-done-e8e2cb98');
    assert.equal(await ctx.registry.resolveOwner({ interactionId: 'brand-new-inbound-2', callingNumber: SHARED_PHONE }), 'company-m2w');
    assert.equal((await ctx.registry.storeFor('company-almost-done-e8e2cb98').getCallByInteractionId('int-almost-live-1')).companyId, 'company-almost-done-e8e2cb98');
    assert.equal(await m2wStore.getCallByInteractionId('int-almost-live-1'), null);
  } finally {
    await ctx.cleanup();
  }
});

test('concurrent activation is blocked by shared line lease and failed activation preserves previous company', async () => {
  const ctx = await setupWorkspace();
  const provider = makeFakeProvider(46);
  try {
    // Establish initial verified route: M2W Realty (v46)
    await activateDefaultIncomingCompany({
      config: ctx.config,
      baseStore: ctx.baseStore,
      registry: ctx.registry,
      companyId: 'company-m2w',
      actor: ctx.admin,
      confirm: true,
      fetchDeploymentFn: provider.fetchDeploymentFn,
      updateDeploymentFn: provider.updateDeploymentFn
    });

    // Concurrent activation test
    let releaseFirst;
    const gate = new Promise((resolve) => { releaseFirst = resolve; });
    const slowUpdate = async ({ targetAppVersion }) => {
      await gate;
      return provider.updateDeploymentFn({ targetAppVersion });
    };
    const firstPromise = activateDefaultIncomingCompany({
      config: ctx.config,
      baseStore: ctx.baseStore,
      registry: ctx.registry,
      companyId: 'company-pr-sparkz-oqdf',
      actor: ctx.admin,
      confirm: true,
      fetchDeploymentFn: provider.fetchDeploymentFn,
      updateDeploymentFn: slowUpdate
    });
    // Yield so first request acquires lease
    await new Promise((r) => setTimeout(r, 40));
    await assert.rejects(
      () => activateDefaultIncomingCompany({
        config: ctx.config,
        baseStore: ctx.baseStore,
        registry: ctx.registry,
        companyId: 'company-almost-done-e8e2cb98',
        actor: ctx.admin,
        confirm: true,
        fetchDeploymentFn: provider.fetchDeploymentFn,
        updateDeploymentFn: provider.updateDeploymentFn
      }),
      (err) => err.statusCode === 409 && err.code === 'SHARED_LINE_BUSY'
    );
    releaseFirst();
    await firstPromise;
    assert.equal(provider.getCurrentVersion(), 59);

    // Failed activation test (HTTP 402): must keep PR Sparkz active and not claim Oops is active
    await assert.rejects(
      () => activateDefaultIncomingCompany({
        config: ctx.config,
        baseStore: ctx.baseStore,
        registry: ctx.registry,
        companyId: 'company-oops-we-did-it-2f99dd6d',
        actor: ctx.admin,
        confirm: true,
        fetchDeploymentFn: provider.fetchDeploymentFn,
        updateDeploymentFn: async () => {
          const err = new Error('Insufficient credits');
          err.httpStatus = 402;
          throw err;
        }
      }),
      (err) => err.code === 'PROVIDER_PAYMENT_REQUIRED' && err.previousPreserved === true
    );
    const saved = await ctx.baseStore.getPlatformRecord(INBOUND_ROUTE_KIND, `phone:${SHARED_PHONE}`);
    assert.equal(saved.value.defaultCompanyId, 'company-pr-sparkz-oqdf');
    assert.equal(provider.getCurrentVersion(), 59);

    // Ambiguous partial write rollback test: provider mutated to v3 before throwing
    let rollbackObserved = null;
    await assert.rejects(
      () => activateDefaultIncomingCompany({
        config: ctx.config,
        baseStore: ctx.baseStore,
        registry: ctx.registry,
        companyId: 'company-oops-we-did-it-2f99dd6d',
        actor: ctx.admin,
        confirm: true,
        fetchDeploymentFn: provider.fetchDeploymentFn,
        updateDeploymentFn: async ({ targetAppVersion }) => {
          if (Number(targetAppVersion) === 3) {
            provider.setCurrentVersion(3);
            throw new Error('Network reset after write');
          }
          rollbackObserved = Number(targetAppVersion);
          return provider.updateDeploymentFn({ targetAppVersion });
        }
      }),
      (err) => err.previousPreserved === true && err.observedAppVersion === 59
    );
    assert.equal(rollbackObserved, 59, 'Must roll back provider to previous working version');
    assert.equal(provider.getCurrentVersion(), 59);
  } finally {
    await ctx.cleanup();
  }
});

test('new company is automatically eligible (Publication Required) without replacing existing default, and route enforces admin auth', async () => {
  const ctx = await setupWorkspace();
  const provider = makeFakeProvider(46);
  try {
    await activateDefaultIncomingCompany({
      config: ctx.config,
      baseStore: ctx.baseStore,
      registry: ctx.registry,
      companyId: 'company-oops-we-did-it-2f99dd6d',
      actor: ctx.admin,
      confirm: true,
      fetchDeploymentFn: provider.fetchDeploymentFn,
      updateDeploymentFn: provider.updateDeploymentFn
    });

    const newCo = await ctx.registry.create({ name: 'Northstar Studio', agentName: 'Ananya', actor: 'admin' });
    const status = await getInboundRoutingStatus({ config: ctx.config, baseStore: ctx.baseStore, registry: ctx.registry });
    assert.equal(status.route.defaultCompanyId, 'company-oops-we-did-it-2f99dd6d', 'New company must NOT replace default');
    const added = status.companies.find((c) => c.companyId === newCo.companyId);
    assert.ok(added, 'New company must appear in Inbound Call Routing automatically');
    assert.equal(added.routingStatus, 'publication_required');
    assert.equal(added.eligibleToActivate, false);

    // Check auth enforcement on /api/inbound-routing
    const app = express();
    app.use(express.json());
    const agentUser = await ctx.baseStore.createUser({ userId: 'usr-agent-1', email: 'agent@example.test', role: 'agent', status: 'active' });
    const agentToken = signAuthToken(agentUser, ctx.config);
    app.use('/api/inbound-routing', createInboundRoutingRouter({ config: ctx.config, baseStore: ctx.baseStore, store: createScopedStore(ctx.baseStore, ctx.registry), registry: ctx.registry }));
    const srv = app.listen(0);
    const { port } = srv.address();
    try {
      const unauth = await fetch(`http://127.0.0.1:${port}/api/inbound-routing/status`);
      assert.equal(unauth.status, 401);
      const locked = await fetch(`http://127.0.0.1:${port}/api/inbound-routing/status`, {
        headers: { Authorization: `Bearer ${agentToken}` }
      });
      assert.equal(locked.status, 403);
      const summaryUnauth = await fetch(`http://127.0.0.1:${port}/api/inbound-routing/summary`);
      assert.equal(summaryUnauth.status, 401);
      const summaryAgent = await fetch(`http://127.0.0.1:${port}/api/inbound-routing/summary`, {
        headers: { Authorization: `Bearer ${agentToken}` }
      });
      assert.equal(summaryAgent.status, 403);
      const adminUser = await ctx.baseStore.createUser({ userId: 'usr-admin-summary', email: 'super@example.test', role: 'admin', status: 'active' });
      const adminToken = signAuthToken(adminUser, ctx.config);
      const summaryAdmin = await fetch(`http://127.0.0.1:${port}/api/inbound-routing/summary`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      });
      assert.equal(summaryAdmin.status, 200);
      const summaryJson = await summaryAdmin.json();
      assert.equal(summaryJson.callingNumber, SHARED_PHONE);
      assert.equal(summaryJson.defaultCompanyId, 'company-oops-we-did-it-2f99dd6d');
      assert.equal(summaryJson.apiKey, undefined);
      assert.ok(summaryJson.companies.some((c) => c.companyId === newCo.companyId));
    } finally {
      await new Promise((r) => srv.close(r));
    }

    // Revoking authorization on the active default company must fail (409)
    await assert.rejects(
      () => setCompanyInboundAuthorization({
        config: ctx.config,
        baseStore: ctx.baseStore,
        registry: ctx.registry,
        companyId: 'company-oops-we-did-it-2f99dd6d',
        authorized: false,
        actor: ctx.admin
      }),
      (err) => err.statusCode === 409 && err.code === 'CANNOT_REVOKE_DEFAULT_INBOUND'
    );

    // Revoking and re-authorizing a non-default company works cleanly
    const revokedStatus = await setCompanyInboundAuthorization({
      config: ctx.config,
      baseStore: ctx.baseStore,
      registry: ctx.registry,
      companyId: newCo.companyId,
      authorized: false,
      actor: ctx.admin
    });
    assert.equal(revokedStatus.companies.find((c) => c.companyId === newCo.companyId).authorized, false);
    const restoredStatus = await setCompanyInboundAuthorization({
      config: ctx.config,
      baseStore: ctx.baseStore,
      registry: ctx.registry,
      companyId: newCo.companyId,
      authorized: true,
      actor: ctx.admin
    });
    assert.equal(restoredStatus.companies.find((c) => c.companyId === newCo.companyId).authorized, true);
  } finally {
    await ctx.cleanup();
  }
});

test('on_start call context locks companyId and scriptVersionId before completion webhook even after default switches mid-call', async () => {
  const ctx = await setupWorkspace();
  const provider = makeFakeProvider(46);
  const scopedStore = createScopedStore(ctx.baseStore, ctx.registry);
  try {
    // 1. Set Almost Done as Default Incoming Company
    await activateDefaultIncomingCompany({
      config: ctx.config,
      baseStore: ctx.baseStore,
      registry: ctx.registry,
      companyId: 'company-almost-done-e8e2cb98',
      actor: ctx.admin,
      confirm: true,
      fetchDeploymentFn: provider.fetchDeploymentFn,
      updateDeploymentFn: provider.updateDeploymentFn
    });

    // 2. Call starts: on_start saves inbound_call_context before CallRecord exists
    const interactionId = 'int-onstart-midcall-001';
    await ctx.baseStore.savePlatformRecord('inbound_call_context', interactionId, 'company-almost-done-e8e2cb98', {
      interactionId,
      companyId: 'company-almost-done-e8e2cb98',
      scriptVersionId: 'ver-almost-4',
      appVersion: 4,
      callingNumber: SHARED_PHONE,
      deploymentId: SHARED_DEPLOYMENT_ID,
      appId: SHARED_APP_ID,
      capturedAt: new Date().toISOString(),
      source: 'on_start'
    }, 0);

    // 3. Admin switches default incoming company to Oops! We Did It BEFORE the call ends
    await activateDefaultIncomingCompany({
      config: ctx.config,
      baseStore: ctx.baseStore,
      registry: ctx.registry,
      companyId: 'company-oops-we-did-it-2f99dd6d',
      actor: ctx.admin,
      confirm: true,
      fetchDeploymentFn: provider.fetchDeploymentFn,
      updateDeploymentFn: provider.updateDeploymentFn
    });

    // 4. Completion webhook resolves to Almost Done (from on_start binding) and preserves scriptVersionId/appVersion
    const owner = await ctx.registry.resolveOwner({ interactionId, callingNumber: SHARED_PHONE, deploymentId: SHARED_DEPLOYMENT_ID, appId: SHARED_APP_ID });
    assert.equal(owner, 'company-almost-done-e8e2cb98');
    const saved = await runInCompany(owner, () => ingestSamvaadInteraction({
      config: { ...ctx.config, sarvamApiKey: '', samvaadApiKey: '' },
      store: scopedStore,
      triggerN8n: false,
      fetchRecordingIfPermitted: false,
      payload: {
        interaction_id: interactionId,
        direction: 'inbound',
        status: 'completed',
        user_phone_number: '+919800011122',
        agent_phone_number: SHARED_PHONE,
        app_id: SHARED_APP_ID,
        duration: 24,
        interaction_transcript: [{ role: 'agent', text: 'Namaste, Almost Done se Vidhi.' }]
      }
    }));
    assert.equal(saved.call.companyId, 'company-almost-done-e8e2cb98');
    assert.equal(saved.call.scriptVersionId, 'ver-almost-4');
    assert.equal(saved.call.appVersion, '4');
    assert.equal(await ctx.registry.storeFor('company-oops-we-did-it-2f99dd6d').getCallByInteractionId(interactionId), null);
  } finally {
    await ctx.cleanup();
  }
});
