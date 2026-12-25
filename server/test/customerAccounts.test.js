import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDataStore } from '../src/db/store.js';
import { createCompanyRegistry, createScopedStore, runInCompany } from '../src/db/companies.js';
import { LEGACY_CUSTOMER_ACCOUNT_ID, publicCustomerIntegration } from '../src/services/customerAccounts.js';
import { runCustomerAccountsMigration } from '../src/db/migrations/006_customer_accounts.js';
import { verifySarvamVoiceAgentsSetup } from '../src/services/samvaad.js';

test('customer integrations are encrypted and company account credentials never fall back to the legacy owner', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'customer-account-provider-'));
  const config = {
    nodeEnv: 'test', isProd: false, mongodbUri: '', skipSampleSeed: true,
    providerCredentialsKey: 'stable-test-account-credentials-key',
    sarvamApiKey: 'legacy-owner-model-key',
    samvaadApiKey: 'legacy-owner-voice-key',
    sarvamAnalyticsApiKey: 'legacy-owner-voice-key',
    sarvamMcpAccessToken: 'legacy-owner-mcp-token',
    sarvamOrgId: 'legacy-org', sarvamWorkspaceId: 'legacy-workspace'
  };
  const baseStore = await createDataStore(config, {
    forceLocalStore: true,
    skipSampleSeed: true,
    dataFilePath: path.join(dir, 'base.json')
  });
  const registry = createCompanyRegistry({
    config,
    baseStore,
    storeOptions: { forceLocalStore: true, skipSampleSeed: true },
    dataDir: path.join(dir, 'companies')
  });
  const store = createScopedStore(baseStore, registry);
  try {
    await baseStore.updateSettings({
      defaultCompany: { name: 'Oops! We Did It', accountId: LEGACY_CUSTOMER_ACCOUNT_ID },
      companies: [{ companyId: 'company-private', name: 'Private Workspace', accountId: 'acct-private' }],
      sarvamMcpAuth: { status: 'connected', accessToken: 'legacy-owner-mcp-token', refreshToken: 'legacy-owner-refresh-token' }
    });
    await registry.refresh(true);

    const beforeConnection = await runInCompany('company-private', async () => ({
      provider: await store.resolveProviderConfig(config),
      settings: await store.getSettings()
    }));
    assert.equal(beforeConnection.provider.sarvamApiKey, '');
    assert.equal(beforeConnection.provider.samvaadApiKey, '');
    assert.equal(beforeConnection.provider.sarvamMcpAccessToken, '');
    assert.equal(beforeConnection.settings.sarvamMcpAuth.accessToken, undefined);
    assert.equal(beforeConnection.settings.sarvamMcpAuth.refreshToken, undefined);

    await runInCompany('company-private', () => store.saveCustomerIntegration({
      provider: 'sarvam', status: 'verified',
      voiceApiKey: 'private-voice-account-key',
      modelApiKey: 'private-model-account-key',
      voiceConfiguration: {
        orgId: 'private-org', workspaceId: 'private-workspace', deploymentId: 'private-deployment',
        appId: 'private-app', appVersion: 2, connectionId: 'private-connection', callingNumber: '+14155552671'
      },
      sarvamMcpAuth: { status: 'connected', accessToken: 'private-account-mcp-token' }
    }));

    const raw = await fs.readFile(path.join(dir, 'base.json'), 'utf8');
    for (const secret of [
      'private-voice-account-key', 'private-model-account-key', 'private-account-mcp-token',
      'legacy-owner-mcp-token', 'legacy-owner-refresh-token'
    ]) assert.equal(raw.includes(secret), false, `${secret} should not be stored as plaintext`);

    const tenantState = await runInCompany('company-private', async () => ({
      provider: await store.resolveProviderConfig(config),
      integration: await store.getCustomerIntegration()
    }));
    assert.equal(tenantState.provider.sarvamApiKey, 'private-model-account-key', JSON.stringify(tenantState));
    assert.equal(tenantState.provider.samvaadApiKey, 'private-voice-account-key');
    assert.equal(tenantState.provider.sarvamOrgId, 'private-org');
    assert.equal(tenantState.provider.sarvamAgentPhoneNumber, '+14155552671');
    assert.equal(tenantState.provider.sarvamConnectionId, 'private-connection');
    assert.equal(tenantState.provider.providerAccountMode, 'customer_account');
    assert.equal(tenantState.provider.sarvamMcpAccessToken, '');
    assert.equal(tenantState.integration.integration.sarvamMcpAuth.accessToken, 'private-account-mcp-token');
    assert.equal(JSON.stringify(publicCustomerIntegration(tenantState.integration.integration)).includes('private-account-mcp-token'), false);
    assert.equal(JSON.stringify(publicCustomerIntegration(tenantState.integration.integration)).includes('private-model-account-key'), false);

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url, options) => {
        assert.equal(options.method, 'GET');
        assert.equal(options.headers['X-API-Key'], 'private-voice-account-key');
        const deployment = {
          deployment_id: 'private-deployment', app_id: 'private-app', app_version: 2, status: 'active',
          connection_configs: [{ connection_id: 'private-connection', phone_numbers: ['+14155552671'], is_outbound_available: true }]
        };
        return new Response(JSON.stringify(String(url).endsWith('/deployments') ? { items: [deployment] } : deployment), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        });
      };
      const verification = await runInCompany('company-private', () => verifySarvamVoiceAgentsSetup({ config, store }));
      assert.equal(verification.ok, true, JSON.stringify(verification));
      assert.equal(verification.outboundReady, true);
      assert.equal(verification.agentPhoneNumber, '+14155552671');
    } finally {
      globalThis.fetch = originalFetch;
    }

    const legacyConfig = await runInCompany('company-m2w', () => store.resolveProviderConfig(config));
    assert.equal(legacyConfig.sarvamApiKey, 'legacy-owner-model-key');
    assert.equal(legacyConfig.samvaadApiKey, 'legacy-owner-voice-key');
  } finally {
    await registry.close();
    await baseStore.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('explicit environment credentials are scoped to one customer account and withheld from legacy workspaces', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'customer-account-env-scope-'));
  const config = {
    nodeEnv: 'test', isProd: false, mongodbUri: '', skipSampleSeed: true,
    providerCredentialsKey: 'stable-test-account-credentials-key',
    sarvamCustomerAccountId: 'acct-target-env',
    sarvamApiKey: 'target-model-key',
    samvaadApiKey: 'target-voice-key',
    sarvamAnalyticsApiKey: 'target-voice-key',
    sarvamOrgId: 'target-org', sarvamWorkspaceId: 'target-workspace',
    samvaadExpectedAppId: 'target-app', samvaadExpectedDeploymentId: 'target-deployment',
    sarvamAppVersion: 3, sarvamConnectionId: 'target-connection',
    sarvamAgentPhoneNumber: '+14155552671', telephonyCallerId: '+14155552671',
    sarvamVoiceApiKeyFromEnv: true
  };
  const baseStore = await createDataStore(config, {
    forceLocalStore: true,
    skipSampleSeed: true,
    dataFilePath: path.join(dir, 'base.json')
  });
  const registry = createCompanyRegistry({
    config,
    baseStore,
    storeOptions: { forceLocalStore: true, skipSampleSeed: true },
    dataDir: path.join(dir, 'companies')
  });
  const store = createScopedStore(baseStore, registry);
  try {
    await baseStore.updateSettings({
      defaultCompany: { name: 'Legacy Workspace', accountId: LEGACY_CUSTOMER_ACCOUNT_ID },
      companies: [{ companyId: 'company-target-env', name: 'Target Workspace', accountId: 'acct-target-env' }]
    });
    await registry.refresh(true);

    const target = await runInCompany('company-target-env', () => store.resolveProviderConfig(config));
    const legacy = await runInCompany('company-m2w', () => store.resolveProviderConfig(config));
    assert.equal(target.sarvamApiKey, 'target-model-key');
    assert.equal(target.samvaadApiKey, 'target-voice-key');
    assert.equal(target.sarvamOrgId, 'target-org');
    assert.equal(target.sarvamWorkspaceId, 'target-workspace');
    assert.equal(target.sarvamAgentPhoneNumber, '+14155552671');
    assert.equal(target.sarvamConnectionId, 'target-connection');
    assert.equal(target.providerAccountMode, 'customer_account');
    assert.equal(legacy.sarvamApiKey, '');
    assert.equal(legacy.samvaadApiKey, '');
    assert.equal(legacy.sarvamOrgId, '');
    assert.equal(legacy.sarvamWorkspaceId, '');
    assert.equal(legacy.sarvamAgentPhoneNumber, '');
    assert.equal(legacy.sarvamConnectionId, '');
    assert.equal(legacy.providerAccountMode, 'customer_account');
  } finally {
    await registry.close();
    await baseStore.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('customer-account migration dry run checks stable company mapping and refuses local-only apply', async () => {
  const settings = {
    defaultCompany: { name: 'Oops! We Did It' },
    companies: [{ companyId: 'company-pr-sparkz-4aw2', name: 'Almost Done' }]
  };
  let writes = 0;
  const baseStore = {
    getSettings: async () => settings,
    listUsers: async () => [{ userId: 'usr-existing-owner', role: 'admin', status: 'active' }],
    getPlatformRecord: async () => null,
    savePlatformRecord: async () => { writes += 1; },
    updateUser: async () => { writes += 1; },
    updateSettings: async () => { writes += 1; },
    getMode: () => ({ mode: 'local-json', verified: false }),
    verifyHealth: async () => ({ mode: 'local-json', verified: false })
  };
  const empty = async () => [];
  const registry = {
    storeFor: () => ({
      listCustomers: empty, listLeads: empty, listCalls: empty, listTranscripts: empty,
      listRecordings: empty, listCampaigns: empty, listFollowUps: empty, listAppointments: empty
    })
  };
  const plan = await runCustomerAccountsMigration({ baseStore, registry, dryRun: true });
  assert.equal(plan.safeToApply, true, JSON.stringify(plan.conflicts));
  assert.deepEqual(plan.account.companyIds, ['company-m2w', 'company-pr-sparkz-4aw2']);
  assert.deepEqual(plan.account.companyNames, {
    'company-m2w': 'Oops! We Did It',
    'company-pr-sparkz-4aw2': 'Almost Done'
  });
  assert.equal(plan.owner.userId, 'usr-existing-owner');
  assert.deepEqual(plan.dataCountsBefore['company-m2w'], {
    customers: 0, leads: 0, calls: 0, transcripts: 0, recordings: 0,
    campaigns: 0, followUps: 0, appointments: 0
  });

  await assert.rejects(
    () => runCustomerAccountsMigration({ baseStore, registry, dryRun: false }),
    (error) => error.code === 'MONGODB_UNAVAILABLE'
  );
  assert.equal(writes, 0, 'failed local-only apply must write nothing');
});
