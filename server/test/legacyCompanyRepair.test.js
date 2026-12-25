import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDataStore } from '../src/db/store.js';
import { createCompanyRegistry, createScopedStore, runInCompany, DEFAULT_COMPANY_ID } from '../src/db/companies.js';
import { callSarvamMcpTool } from '../src/services/sarvamMcp.js';
import { isCompanyScriptVerifiedInWorkspace } from '../src/services/publishedCompanyScript.js';
import { inspectCompanyAgentIdentity, detectGreetingAssistantMismatch } from '../src/services/companyAgentIdentity.js';
import { getTelephonyStatus } from '../src/services/telephony.js';
import { applyLegacyCompanyRepair } from '../src/db/migrations/007_repair_legacy_company_configurations.js';
import { resolveCompanyInboundScript } from '../src/services/inboundRouting.js';
import { formatScriptDisplayStatus, auditCompaniesAgainstSharedApp } from '../src/services/providerAppMigration.js';
import { CUSTOMER_ACCOUNT_RECORD_KIND, CUSTOMER_INTEGRATION_RECORD_KIND } from '../src/services/customerAccounts.js';

function makeTestConfig(tmpDir, extra = {}) {
  return {
    nodeEnv: 'test',
    isTest: false,
    isProd: false,
    dataDir: tmpDir,
    dataFile: path.join(tmpDir, 'db.json'),
    recordingsDir: path.join(tmpDir, 'recordings'),
    mongodbUri: '',
    jwtSecret: 'test-jwt-secret-value-for-migration-007-tests',
    providerCredentialsKey: 'test-cred-key-value-for-migration-007-tests',
    sarvamCustomerAccountId: 'acct-shared',
    sarvamOrgId: 'org-shared',
    sarvamWorkspaceId: 'ws-shared',
    samvaadExpectedAppId: 'app-shared',
    samvaadExpectedDeploymentId: 'dep-shared',
    sarvamConnectionId: 'conn-shared',
    sarvamAgentPhoneNumber: '+14155550100',
    samvaadApiKey: 'test-voice-key',
    sarvamApiKey: 'test-model-key',
    callingHoursStart: '09:30',
    callingHoursEnd: '19:00',
    callingHoursTimezone: 'Asia/Kolkata',
    ...extra
  };
}

test('callSarvamMcpTool treats inner { ok: false } payloads as failures even when isError is omitted', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: false,
              error: { code: 'not_found', detail: 'App not found in org / workspace', retryable: false }
            })
          }
        ]
      }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });

    const res = await callSarvamMcpTool({
      config: { sarvamMcpUrl: 'https://mcp.sarvam.test/mcp' },
      accessToken: 'fake-token',
      sessionId: 'sess-1',
      toolName: 'agents',
      args: { operation: 'get', id: 'M2w-real-es-1ca006c2-df81', params: { app_version: 46 } }
    });
    assert.equal(res.ok, false);
    assert.equal(res.authStatus, 'mcp_tool_error');
    assert.equal(res.errorCode, 'not_found');
    assert.match(res.error, /App not found in org \/ workspace/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('isCompanyScriptVerifiedInWorkspace rejects legacy Sarvam appId mismatch and blocks Calling Ready', () => {
  const version = {
    sarvamAppId: 'M2w-real-es-1ca006c2-df81',
    sarvamAppVersion: 46,
    sarvamWorkspaceVerification: {
      verified: true,
      appId: 'M2w-real-es-1ca006c2-df81',
      appVersion: 46,
      orgId: 'org-shared',
      workspaceId: 'ws-shared'
    }
  };
  const cfg = {
    nodeEnv: 'production',
    isTest: false,
    providerAccountMode: 'customer_account',
    sarvamOrgId: 'org-shared',
    sarvamWorkspaceId: 'ws-shared',
    samvaadExpectedAppId: 'app-shared',
    samvaadExpectedDeploymentId: 'dep-shared',
    sarvamConnectionId: 'conn-shared',
    sarvamAgentPhoneNumber: '+14155550100',
    samvaadApiKey: 'k'
  };
  assert.equal(isCompanyScriptVerifiedInWorkspace(version, cfg), false);

  const status = getTelephonyStatus(cfg, {
    sarvamVoiceStatus: {
      verified: true, outboundReady: true, deploymentStatus: 'active', isPhoneMatched: true,
      appId: 'app-shared', deploymentId: 'dep-shared', connectionId: 'conn-shared', appVersion: 3,
      agentPhoneNumber: '+14155550100'
    },
    sarvamBillingStatus: { state: 'available', httpStatus: 200 },
    publishedCompanyScriptStatus: {
      ready: false, published: true, identityVerified: true, workspaceVerified: false,
      appIdMismatch: true, appId: 'M2w-real-es-1ca006c2-df81', expectedAppId: 'app-shared', appVersion: 46
    }
  });
  assert.equal(status.outboundReady, false);
  assert.equal(status.inboundActive, false);
  assert.match(status.scriptIdentityError, /legacy Sarvam app/i);
  assert.match(status.scriptIdentityError, /M2w-real-es-1ca006c2-df81/);
});

test('inspectCompanyAgentIdentity detects spoken greeting name mismatch (Priya vs Geetakshi)', () => {
  const mismatch = detectGreetingAssistantMismatch({
    expectedAssistantName: 'Priya',
    outboundGreeting: 'Hello {{user_name}} , एम टू डब्ल्यू रियल्टी se Geetakshi baat kar rahi hoon.'
  });
  assert.deepEqual(mismatch, { expected: 'Priya', found: 'Geetakshi' });

  const check = inspectCompanyAgentIdentity({
    company: { companyId: 'company-m2w', name: 'M2W Realty', agentName: 'Priya', identityAliases: ['Bambora Farms'] },
    agent: { business: 'M2W Realty', assistantName: '', name: 'Bambora Farms Sales Agent' },
    version: {
      editedConfig: {
        business: 'M2W Realty',
        assistantName: '',
        outboundGreeting: 'Hello {{user_name}} , एम टू डब्ल्यू रियल्टी se Geetakshi baat kar rahi hoon.'
      }
    }
  });
  assert.equal(check.ok, false);
  assert.equal(check.code, 'COMPANY_IDENTITY_MISMATCH');
  assert.deepEqual(check.greetingAssistantMismatch, { expected: 'Priya', found: 'Geetakshi' });

  const matching = inspectCompanyAgentIdentity({
    company: { companyId: 'oops', name: 'Oops! We Did It', agentName: 'Priya' },
    agent: { business: 'Oops! We Did It', assistantName: 'Priya' },
    version: {
      editedConfig: {
        business: 'Oops! We Did It',
        assistantName: 'Priya',
        outboundGreeting: 'Namaste {{user_name}} ji, main Priya, Oops! We Did It se baat kar rahi hoon.'
      }
    }
  });
  assert.equal(matching.ok, true);
  assert.equal(matching.greetingAssistantMismatch, null);
});

test('migration 007 cleans legacy config across 4 companies idempotently, preserves CRM data, survives reload, and new companies inherit shared account', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mig007-'));
  const backupDir = path.join(tmpDir, 'backups');
  const config = makeTestConfig(tmpDir);

  try {
    const baseDataFile = path.join(tmpDir, 'db.json');
    const baseStore = await createDataStore(config, { dataFilePath: baseDataFile, deferInitialConnect: false });
    await baseStore.savePlatformRecord(CUSTOMER_ACCOUNT_RECORD_KIND, 'acct-shared', '', {
      customerAccountId: 'acct-shared',
      name: 'Shared Test Account',
      status: 'active',
      companyIds: ['company-m2w', 'company-pr', 'company-oops', 'company-almost']
    }, (await baseStore.getPlatformRecord(CUSTOMER_ACCOUNT_RECORD_KIND, 'acct-shared'))?.revision || 0);
    await baseStore.savePlatformRecord(CUSTOMER_INTEGRATION_RECORD_KIND, 'acct-shared', '', {
      provider: 'sarvam',
      status: 'connected',
      voiceConfiguration: {
        orgId: 'org-shared',
        workspaceId: 'ws-shared',
        appId: 'app-shared',
        deploymentId: 'dep-shared',
        connectionId: 'conn-shared',
        callingNumber: '+14155550100'
      },
      sarvamVoiceStatus: {
        verified: true, appId: 'app-shared', deploymentId: 'dep-shared',
        appVersion: 3, deploymentStatus: 'active', connectionId: 'conn-shared',
        agentPhoneNumber: '+14155550100', isPhoneMatched: true, outboundReady: true
      },
      sarvamBillingStatus: { state: 'available', httpStatus: 200 }
    }, (await baseStore.getPlatformRecord(CUSTOMER_INTEGRATION_RECORD_KIND, 'acct-shared'))?.revision || 0);

    await baseStore.updateSettings({
      sarvamVoiceStatus: { appId: 'legacy-app', deploymentId: 'legacy-dep', agentPhoneNumber: '+14155550999' },
      defaultCompany: {
        name: 'M2W Realty',
        agentName: 'Priya',
        accountId: 'acct-shared',
        identityAliases: ['Bambora Farms'],
        profile: { provider: { appId: 'legacy-app' } },
        settings: { sarvamVoiceStatus: { appId: 'legacy-app', deploymentId: 'legacy-dep', agentPhoneNumber: '+14155550999' } }
      },
      companies: [
        {
          companyId: 'company-pr', name: 'PR Sparkz', agentName: 'Vidhi', accountId: 'acct-legacy-owner',
          profile: {}, settings: { sarvamVoiceStatus: { appId: 'legacy-app', agentPhoneNumber: '+14155550999' } }
        },
        { companyId: 'company-oops', name: 'Oops! We Did It', agentName: 'Priya', accountId: 'acct-shared', profile: {}, settings: {} },
        { companyId: 'company-almost', name: 'Almost Done', agentName: 'Vidhi', accountId: 'acct-shared', profile: {}, settings: {} }
      ]
    });

    const registry = createCompanyRegistry({ config, baseStore, dataDir: path.join(tmpDir, 'companies') });
    await registry.refresh(true);
    const scopedStore = createScopedStore(baseStore, registry);

    // Seed historical calls + legacy script versions + duplicate auto-restored callScript
    await runInCompany(DEFAULT_COMPANY_ID, async () => {
      await scopedStore.recordOrUpdateCall({ callId: 'm2w-hist-1', direction: 'inbound', status: 'completed', userPhoneNumber: '+14155550111' });
      const agent = await scopedStore.getAgent();
      await scopedStore.createScriptVersion({
        versionId: 'm2w-v46',
        agentId: agent.agentId,
        versionNumber: 46,
        label: 'M2W legacy v46',
        lifecycleStatus: 'live',
        sarvamAppId: 'legacy-app',
        sarvamAppVersion: 46,
        sarvamWorkspaceVerification: { verified: true, appId: 'legacy-app', appVersion: 46, orgId: 'org-shared', workspaceId: 'ws-shared', source: 'sarvam_mcp_committed_version_readback' },
        editedConfig: { business: 'M2W Realty', assistantName: '', outboundGreeting: 'Hello {{user_name}} , एम टू डब्ल्यू रियल्टी se Geetakshi baat kar rahi hoon.' }
      });
      await scopedStore.createCallScript({ scriptId: 'scr-linked', agentId: agent.agentId, name: 'Primary', linkedVersionId: 'm2w-v46', status: 'active', isDefault: true });
      await scopedStore.createCallScript({ scriptId: 'scr-dup', agentId: agent.agentId, name: 'Primary', linkedVersionId: '', status: 'active', isDefault: false, notes: 'Restored automatically from existing active calling script.' });
    });
    // Simulate the legacy Atlas anomaly where two active callScripts both have isDefault: true,
    // then reopen a fresh store + registry against the isolated temp file.
    const rawJson = JSON.parse(await fs.readFile(baseDataFile, 'utf8'));
    const dupRec = (rawJson.callScripts || []).find((s) => s.scriptId === 'scr-dup');
    if (dupRec) dupRec.isDefault = true;
    await fs.writeFile(baseDataFile, JSON.stringify(rawJson, null, 2), 'utf8');
    const reopenedStore = await createDataStore(config, { dataFilePath: baseDataFile, deferInitialConnect: false });
    const reopenedRegistry = createCompanyRegistry({ config, baseStore: reopenedStore, dataDir: path.join(tmpDir, 'companies') });
    await reopenedRegistry.refresh(true);
    const reopenedScoped = createScopedStore(reopenedStore, reopenedRegistry);

    await runInCompany('company-oops', async () => {
      await reopenedScoped.recordOrUpdateCall({ callId: 'oops-hist-1', direction: 'outbound', status: 'completed', userPhoneNumber: '+14155550122' });
      const agent = await reopenedScoped.getAgent();
      await reopenedScoped.createScriptVersion({
        versionId: 'oops-v3',
        agentId: agent.agentId,
        versionNumber: 3,
        label: 'Oops live v3',
        lifecycleStatus: 'live',
        sarvamAppId: 'app-shared',
        sarvamAppVersion: 3,
        lastPublishResult: { status: 'live_verified', verified: true },
        sarvamWorkspaceVerification: { verified: true, appId: 'app-shared', appVersion: 3, orgId: 'org-shared', workspaceId: 'ws-shared' },
        editedConfig: { business: 'Oops! We Did It', assistantName: 'Priya', outboundGreeting: 'Namaste ji, main Priya, Oops! We Did It se baat kar rahi hoon.' }
      });
    });

    // 1. Dry-run performs zero writes
    const dry = await applyLegacyCompanyRepair({ baseStore: reopenedStore, registry: reopenedRegistry, backupDir, dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.ok(dry.totalChanges >= 5);
    assert.equal(dry.actions.scriptVerificationsToClear.length, 1);
    assert.equal(dry.actions.duplicateCallScriptsToArchive.length, 1);
    assert.equal(dry.actions.companyAccountToAlign.length, 1);
    assert.ok(dry.actions.manualReviewFindings.some((f) => f.type === 'assistant_identity_mismatch' && f.companyId === DEFAULT_COMPANY_ID));

    // 2. Apply repairs & verify historical data preserved
    const applied = await applyLegacyCompanyRepair({ baseStore: reopenedStore, registry: reopenedRegistry, backupDir, dryRun: false });
    assert.equal(applied.applied, true);
    assert.ok(applied.backupPath);

    // 3. Reload registry fresh (simulating backend restart)
    const reloadedRegistry = createCompanyRegistry({ config, baseStore: reopenedStore, dataDir: path.join(tmpDir, 'companies') });
    await reloadedRegistry.refresh(true);
    const reloadedStore = createScopedStore(reopenedStore, reloadedRegistry);

    await runInCompany(DEFAULT_COMPANY_ID, async () => {
      const m2wCalls = await reloadedStore.listCalls({ includeSample: true });
      assert.equal(m2wCalls.length, 1);
      const v46 = await reloadedStore.getScriptVersion('m2w-v46');
      assert.equal(v46.sarvamAppId, 'legacy-app'); // historical provenance preserved
      assert.equal(v46.sarvamWorkspaceVerification.verified, false);
      const scripts = await reloadedStore.listCallScripts(null, { includeArchived: true });
      assert.equal(scripts.find((s) => s.scriptId === 'scr-dup').status, 'archived');
      assert.equal(scripts.find((s) => s.scriptId === 'scr-linked').status, 'active');
    });

    assert.equal(reloadedRegistry.getRecord('company-pr').accountId, 'acct-shared');

    await runInCompany('company-oops', async () => {
      const v3 = await reloadedStore.getScriptVersion('oops-v3');
      assert.equal(v3.sarvamWorkspaceVerification.verified, true);
      assert.equal((await reloadedStore.listCalls({ includeSample: true })).length, 1);
    });

    // 4. Second run is completely idempotent
    const secondRun = await applyLegacyCompanyRepair({ baseStore: reopenedStore, registry: reloadedRegistry, backupDir, dryRun: false });
    assert.equal(secondRun.totalChanges, 0);

    // 5. Newly created company inherits shared Sarvam account automatically
    const created = await reloadedRegistry.create({ name: 'New Co Ltd', agentName: 'Asha', profile: { industry: 'Software' } });
    assert.equal(reloadedRegistry.getRecord(created.companyId).accountId, 'acct-shared');

    await registry.close();
    await reopenedRegistry.close();
    await reloadedRegistry.close();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('resolveCompanyInboundScript and formatScriptDisplayStatus report combined blockers without hiding SCRIPT_APP_MISMATCH', async () => {
  const legacyVersion = {
    versionId: 'ver-legacy',
    versionNumber: 47,
    label: 'v47-draft',
    lifecycleStatus: 'live',
    sarvamAppId: 'M2w-real-es-1ca006c2-df81',
    sarvamAppVersion: 46,
    sarvamWorkspaceVerification: { verified: false },
    editedConfig: {
      business: 'M2W Realty',
      assistantName: '',
      outboundGreeting: 'Hello {{user_name}} , एम टू डब्ल्यू रियल्टी se Geetakshi baat kar rahi hoon.'
    }
  };
  const fakeStore = {
    async listAgents() { return [{ agentId: 'ag-1', isDefault: true, active: true, assistantName: '', business: 'M2W Realty' }]; },
    async listScriptVersions() { return [legacyVersion]; }
  };
  const res = await resolveCompanyInboundScript({
    store: fakeStore,
    company: { companyId: 'c1', name: 'M2W Realty', agentName: 'Priya', identityAliases: ['Bambora Farms'] },
    sharedAppId: 'Oops-We-Did-42f53e52-3eee',
    sharedOrgId: 'org-1',
    sharedWorkspaceId: 'ws-1'
  });
  assert.equal(res.eligible, false);
  assert.equal(res.appIdMismatch, true);
  assert.ok(res.blockerCodes.includes('ASSISTANT_IDENTITY_MISMATCH'));
  assert.ok(res.blockerCodes.includes('SCRIPT_APP_MISMATCH'));
  assert.ok(res.blockerCodes.includes('PROVIDER_VERIFICATION_REQUIRED'));
  assert.ok(res.blockerCodes.includes('PUBLICATION_REQUIRED'));
  assert.match(res.scriptDisplayStatus, /Legacy Published \(app v46/i);

  assert.equal(
    formatScriptDisplayStatus({
      lifecycleStatus: 'live',
      sarvamAppId: 'Oops-We-Did-42f53e52-3eee',
      sarvamAppVersion: 3,
      sarvamWorkspaceVerification: { verified: true, appId: 'Oops-We-Did-42f53e52-3eee', appVersion: 3, orgId: 'org-1', workspaceId: 'ws-1' }
    }, { sharedAppId: 'Oops-We-Did-42f53e52-3eee', sharedOrgId: 'org-1', sharedWorkspaceId: 'ws-1' }),
    'Published Live (app v3)'
  );
  assert.equal(formatScriptDisplayStatus(null), 'Not Published');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mig-audit-'));
  try {
    const cfg = makeTestConfig(tmpDir);
    const bs = await createDataStore(cfg, { dataFilePath: path.join(tmpDir, 'db.json'), deferInitialConnect: false });
    await bs.updateSettings({
      defaultCompany: { name: 'Alpha Co', agentName: 'Riya', accountId: 'acct-shared', profile: {}, settings: {} },
      companies: []
    });
    const reg = createCompanyRegistry({ config: cfg, baseStore: bs, dataDir: path.join(tmpDir, 'companies') });
    await reg.refresh(true);
    const audit = await auditCompaniesAgainstSharedApp({ registry: reg, config: cfg });
    assert.equal(audit.ok, true);
    assert.equal(audit.requiresActionCount, 1);
    assert.equal(audit.companies[0].migrationStatus, 'publication_required');
    await reg.close();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('draft save before publish never swallows failures or hides newer drafts behind stale linkedVersionId, and publish syncs commonInstructions', async () => {
  const repoRoot = path.resolve(import.meta.dirname, '..', '..');
  const agentsPageSrc = await fs.readFile(path.join(repoRoot, 'client/src/pages/AgentsPage.jsx'), 'utf8');
  const modalSrc = await fs.readFile(path.join(repoRoot, 'client/src/components/agents/PublishChangesModal.jsx'), 'utf8');
  const lifecycleSrc = await fs.readFile(path.join(repoRoot, 'server/src/services/scriptLifecycle.js'), 'utf8');

  assert.doesNotMatch(agentsPageSrc, /if\s*\(!selectedAgent\s*\|\|\s*!canEdit\)\s*return\s+activeDraftOrLiveVersion;/);
  assert.match(agentsPageSrc, /!String\(fields\.systemPrompt \|\| ''\)\.trim\(\)/);
  assert.match(agentsPageSrc, /if \(!savedVersion\?\.versionId\)/);
  assert.match(agentsPageSrc, /hasNewerCurrentDraft/);

  assert.doesNotMatch(modalSrc, /Could not save draft before publishing\./);
  assert.match(modalSrc, /PUBLISHABLE_PREP_STATES\.has/);

  assert.match(lifecycleSrc, /commonInstructions:\s*updated\.editedConfig\?\.commonInstructions\s*\|\|\s*updated\.editedConfig\?\.systemPrompt\s*\|\|\s*matchedScript\.commonInstructions/);
});
