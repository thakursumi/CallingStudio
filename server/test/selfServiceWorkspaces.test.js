import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';
import { signAuthToken, signMasterAdminToken } from '../src/middleware/auth.js';

async function createServer(overrides = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'self-service-workspace-test-'));
  const config = {
    nodeEnv: 'test', isProd: false, host: '127.0.0.1', port: 0,
    clientOrigin: 'http://localhost:5173', publicAppUrl: 'http://localhost:5173',
    sarvamApiKey: '', mongodbUri: '', redisUrl: '', jwtSecret: 'test-jwt-secret-key-minimum-32-chars!!',
    jwtSecretFromEnv: true, allowDevAuth: false, skipSampleSeed: true,
    telephonyProvider: 'none', callingHoursStart: '00:00', callingHoursEnd: '23:59',
    callingHoursTimezone: 'UTC', recordingsDir: path.join(tmpDir, 'recordings'),
    bypassWorkspaceAdminForLegacyTests: true,
    ...overrides
  };
  const store = await createDataStore(config, { dataFilePath: path.join(tmpDir, 'db.json'), forceLocalStore: true, skipSampleSeed: true });
  const queueManager = await createCampaignQueueManager(config, store);
  const { httpServer, companyRegistry } = createApp({ config, store, queueManager, companyStoreOptions: { forceLocalStore: true }, companyDataDir: tmpDir });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  const call = async (route, { method = 'GET', body, token = '', company = '', headers: extraHeaders = {} } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (company) headers['X-Company-Id'] = company;
    Object.assign(headers, extraHeaders);
    const response = await fetch(`${baseUrl}${route}`, {
      method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return { status: response.status, data: await response.json().catch(() => ({})) };
  };
  return {
    config, store, registry: companyRegistry, call, baseUrl,
    close: async () => {
      await new Promise((resolve) => httpServer.close(resolve));
      await queueManager.close();
      await store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  };
}

const readHashToken = (url = '') => decodeURIComponent(new URL(url).hash.slice(1));

async function registerAndVerify(srv, { name, email, password = 'VeryStrongPassword!456' }) {
  const registration = await srv.call('/api/auth/register', { method: 'POST', body: { name, email, password } });
  assert.equal(registration.status, 202, JSON.stringify(registration.data));
  assert.ok(registration.data.verificationUrl, 'local test store returns a verification link');
  const verified = await srv.call('/api/auth/verify-email', { method: 'POST', body: { token: readHashToken(registration.data.verificationUrl) } });
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  return { token: verified.data.token, user: verified.data.user };
}

test('registration, email verification, password reset and session revocation use one-time tokens', async () => {
  const srv = await createServer();
  try {
    const registration = await srv.call('/api/auth/register', { method: 'POST', body: {
      name: 'Asha Verma', email: 'asha@example.test', password: 'VeryStrongPassword!456'
    } });
    assert.equal(registration.status, 202);
    const pending = await srv.store.findUserByEmail('asha@example.test');
    assert.equal(pending.status, 'pending_verification');
    assert.deepEqual(pending.companyAccess, []);
    assert.equal((await srv.call('/api/auth/login', { method: 'POST', body: { email: pending.email, password: 'VeryStrongPassword!456' } })).data.code, 'EMAIL_UNVERIFIED');

    const verificationToken = readHashToken(registration.data.verificationUrl);
    const verified = await srv.call('/api/auth/verify-email', { method: 'POST', body: { token: verificationToken } });
    assert.equal(verified.status, 200);
    assert.ok(verified.data.user.userId);
    assert.equal((await srv.call('/api/auth/verify-email', { method: 'POST', body: { token: verificationToken } })).status, 410);

    const login = await srv.call('/api/auth/login', { method: 'POST', body: { email: pending.email, password: 'VeryStrongPassword!456' } });
    assert.equal(login.status, 200);
    const oldSession = login.data.token;
    const forgot = await srv.call('/api/auth/forgot-password', { method: 'POST', body: { email: pending.email } });
    assert.equal(forgot.status, 202);
    assert.ok(forgot.data.resetUrl, JSON.stringify({ response: forgot.data, user: await srv.store.findUserByEmail(pending.email) }));
    const resetToken = readHashToken(forgot.data.resetUrl);
    assert.equal((await srv.call('/api/auth/reset-password', { method: 'POST', body: { token: resetToken, password: 'NewVeryStrongPassword!789' } })).status, 200);
    assert.equal((await srv.call('/api/auth/reset-password', { method: 'POST', body: { token: resetToken, password: 'ThirdPassword!789012' } })).status, 410);
    assert.equal((await srv.call('/api/auth/me', { token: oldSession })).status, 401, 'password reset revokes prior CRM sessions');
    assert.equal((await srv.call('/api/auth/login', { method: 'POST', body: { email: pending.email, password: 'NewVeryStrongPassword!789' } })).status, 200);
    const unknown = await srv.call('/api/auth/forgot-password', { method: 'POST', body: { email: 'unknown@example.test' } });
    assert.equal(unknown.status, forgot.status);
    assert.equal(unknown.data.message, forgot.data.message);
    assert.equal(Object.hasOwn(unknown.data, 'resetUrl'), false, 'unknown account responses do not include a usable local link');
  } finally { await srv.close(); }
});

test('free self-service creation initializes an isolated empty workspace and synchronizes to Master Admin', async () => {
  const srv = await createServer();
  try {
    const owner = await registerAndVerify(srv, { name: 'Owner One', email: 'owner-one@example.test' });
    const requestId = randomUUID();
    const draftSaved = await srv.call('/api/companies/onboarding-draft', { method: 'PUT', token: owner.token, body: {
      step: 4, requestId, name: 'Northstar Analytics', agentName: 'Tara',
      profile: {
        industryKey: 'software', industry: 'Software', services: [{ name: 'Data review', status: 'confirmed', providerToken: 'do-not-store' }],
        voice: { language: 'en', speaker: 'tara', apiKey: 'do-not-store' },
        contact: { phone: '+911234567890', verificationStatus: 'owner_confirmed', secret: 'do-not-store' },
        providerCredentials: { apiKey: 'do-not-store' }
      }
    } });
    assert.equal(draftSaved.status, 200, JSON.stringify(draftSaved.data));
    const resumedDraft = await srv.call('/api/companies/onboarding-draft', { token: owner.token });
    assert.equal(resumedDraft.data.status, 'in_progress');
    assert.equal(resumedDraft.data.step, 4);
    assert.equal(resumedDraft.data.draft.requestId, requestId);
    assert.equal(resumedDraft.data.draft.profile.voice.apiKey, undefined);
    assert.equal(resumedDraft.data.draft.profile.services[0].providerToken, undefined);
    assert.equal(resumedDraft.data.draft.profile.contact.secret, undefined);
    assert.equal(resumedDraft.data.draft.profile.providerCredentials, undefined);
    const created = await srv.call('/api/companies', { method: 'POST', token: owner.token, body: {
      name: 'Northstar Analytics', agentName: 'Tara', requestId,
      profile: { industryKey: 'software', industry: 'Software', description: 'Analytics software', services: [{ name: 'Data review', status: 'confirmed' }] }
    } });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const company = created.data.company;
    assert.match(company.companyId, /^company-northstar-analytics-/);
    assert.equal(company.platformStatus, 'active');
    assert.equal(company.customerAccountId, owner.user.defaultAccountId);
    assert.equal(srv.registry.getRecord(company.companyId).ownerEmail, 'owner-one@example.test');
    assert.equal(company.agentName, 'Tara');

    const account = await srv.store.findUserById(owner.user.userId);
    assert.equal(account.role, 'agent', 'self-service owners do not receive platform privileges');
    assert.equal(account.companyRoles[company.companyId], 'owner');
    assert.ok(account.companyAccess.includes(company.companyId));
    assert.equal(account.defaultCompanyId, company.companyId, 'the new customer starts in its own workspace');
    const customerAccount = await srv.store.getPlatformRecord('customer_account', account.defaultAccountId);
    assert.equal(customerAccount.value.ownerUserId, account.userId);
    assert.deepEqual(customerAccount.value.companyIds, [company.companyId]);

    const tenantStore = srv.registry.storeFor(company.companyId);
    assert.equal((await tenantStore.listLeads()).length, 0);
    assert.equal((await tenantStore.listCalls()).length, 0);
    assert.ok((await tenantStore.listAgents()).some((agent) => agent.business === 'Northstar Analytics'));
    assert.equal((await tenantStore.listScriptVersions()).length, 1, 'creation produces a private draft and never starts a call');
    assert.ok(company.profile.initialized?.campaignTemplates);
    assert.ok(company.profile.initialized?.pipelineStages);
    const completedDraft = await srv.store.getPlatformRecord('workspace_onboarding', owner.user.userId);
    assert.equal(completedDraft.value.status, 'completed');
    assert.equal(completedDraft.value.completedCompanyId, company.companyId);
    assert.equal((await srv.call('/api/companies/onboarding-draft', { token: owner.token })).data.status, 'empty');
    const staleDraftWrite = await srv.call('/api/companies/onboarding-draft', { method: 'PUT', token: owner.token, body: {
      step: 7, requestId, name: 'Northstar Analytics'
    } });
    assert.equal(staleDraftWrite.status, 409);
    assert.equal(staleDraftWrite.data.code, 'ONBOARDING_ALREADY_COMPLETED');

    const retry = await srv.call('/api/companies', { method: 'POST', token: owner.token, body: {
      name: 'Northstar Analytics', requestId, profile: { industry: 'Changed on retry' }
    } });
    assert.equal(retry.status, 200);
    assert.equal(retry.data.reused, true);
    assert.equal(retry.data.company.companyId, company.companyId);
    assert.equal(srv.registry.companyIds().map((id) => srv.registry.getRecord(id))
      .filter((row) => row?.ownerUserId === owner.user.userId).length, 1);

    const master = await srv.store.createUser({
      userId: 'u-master-self-service-test', email: 'master@example.test', name: 'Master', role: 'admin',
      platformRole: 'master_admin', status: 'active', passwordHash: 'not-used', companyAccess: []
    });
    const masterToken = signMasterAdminToken(master, srv.config);
    const directory = await srv.call('/api/master-admin/companies', { token: masterToken });
    assert.equal(directory.status, 200);
    assert.ok(JSON.stringify(directory.data).includes(company.companyId), 'Master Admin reads the same centralized company registry');

    const adminUnlock = await srv.call('/api/auth/workspace-admin/unlock', {
      method: 'POST', token: owner.token, company: company.companyId,
      body: { companyId: company.companyId, password: 'VeryStrongPassword!456' }
    });
    assert.equal(adminUnlock.status, 200, JSON.stringify(adminUnlock.data));
    const originalFetch = globalThis.fetch;
    const voiceCredential = 'private-workspace-voice-key';
    const modelCredential = 'private-workspace-model-key';
    try {
      globalThis.fetch = async (url, options) => {
        if (String(url).startsWith('https://apps.sarvam.ai/api/app-authoring/v1/orgs/')) {
          assert.equal(options.method, 'GET');
          assert.equal(options.headers['X-API-Key'], voiceCredential);
          return new Response(JSON.stringify({
            deployment_id: 'private-deployment', app_id: 'private-app', app_version: 2, status: 'active',
            connection_configs: [{ connection_id: 'private-connection', phone_numbers: ['+919999999999'] }]
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return originalFetch(url, options);
      };
      const connected = await srv.call('/api/account/integrations/sarvam', {
        method: 'PUT', token: owner.token, company: company.companyId,
        headers: { 'X-Workspace-Admin-Token': adminUnlock.data.workspaceAdminToken },
        body: {
          apiKey: voiceCredential, modelApiKey: modelCredential,
          orgId: 'private-org', workspaceId: 'private-workspace', deploymentId: 'private-deployment',
          callingNumber: '+919999999999',
          confirmSharedImpact: true
        }
      });
      assert.equal(connected.status, 200, JSON.stringify(connected.data));
      assert.equal(connected.data.integration.voiceApiConfigured, true);
      assert.equal(connected.data.integration.hasVoiceApiKey, true);
      assert.equal(connected.data.integration.hasModelApiKey, true, JSON.stringify(connected.data));
      assert.equal(JSON.stringify(connected.data).includes(voiceCredential), false);
      assert.equal(JSON.stringify(connected.data).includes(modelCredential), false);
      const storedIntegration = await srv.store.getPlatformRecord('customer_account_integration', owner.user.defaultAccountId);
      assert.ok(storedIntegration.value.voiceApiKey.startsWith('sealed:v1:'));
      assert.ok(storedIntegration.value.modelApiKey.startsWith('sealed:v1:'));
      assert.equal(storedIntegration.value.voiceConfiguration.callingNumber, '+919999999999');
      assert.equal(storedIntegration.value.voiceConfiguration.connectionId, 'private-connection');
      const rejectedNumber = await srv.call('/api/account/integrations/sarvam', {
        method: 'PUT', token: owner.token, company: company.companyId,
        headers: { 'X-Workspace-Admin-Token': adminUnlock.data.workspaceAdminToken },
        body: {
          apiKey: voiceCredential, modelApiKey: modelCredential,
          orgId: 'private-org', workspaceId: 'private-workspace', deploymentId: 'private-deployment',
          callingNumber: '+14155552671', confirmSharedImpact: true
        }
      });
      assert.equal(rejectedNumber.status, 422);
      assert.equal(rejectedNumber.data.code, 'SARVAM_CALLING_NUMBER_NOT_AUTHORIZED');
    } finally {
      globalThis.fetch = originalFetch;
    }
    const defaultSet = await srv.call('/api/auth/me/default-workspace', { method: 'PATCH', token: owner.token, body: { companyId: company.companyId } });
    assert.equal(defaultSet.status, 200);
    assert.equal((await srv.store.findUserById(owner.user.userId)).defaultCompanyId, company.companyId);

    const otherOwner = await registerAndVerify(srv, { name: 'Owner Two', email: 'owner-two@example.test' });
    const otherCreated = await srv.call('/api/companies', { method: 'POST', token: otherOwner.token, body: {
      name: 'Maple Learning', requestId: randomUUID(), profile: { industry: 'Education', description: 'Learning support' }
    } });
    assert.equal(otherCreated.status, 201);
    await srv.registry.patchRecord(otherCreated.data.company.companyId, () => ({ platformStatus: 'active' }));
    const leaked = await srv.call('/api/leads', { token: owner.token, company: otherCreated.data.company.companyId });
    assert.equal(leaked.status, 403);
    assert.equal(leaked.data.code, 'COMPANY_FORBIDDEN');
    assert.equal((await srv.call('/api/companies', { token: owner.token })).data.companies.some((row) => row.companyId === otherCreated.data.company.companyId), false);
  } finally { await srv.close(); }
});

test('account owner can initialize explicitly scoped server credentials through admin reauth and encrypted account storage', async () => {
  const srv = await createServer();
  try {
    const owner = await registerAndVerify(srv, { name: 'Sarvam Owner', email: 'sarvam-owner@example.test' });
    const created = await srv.call('/api/companies', { method: 'POST', token: owner.token, body: {
      name: 'Target Workspace', requestId: randomUUID(), profile: { industry: 'Software', description: 'Software services' }
    } });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const company = created.data.company;
    srv.config.sarvamCustomerAccountId = owner.user.defaultAccountId;
    srv.config.samvaadApiKey = 'server-voice-workspace-key';
    srv.config.sarvamApiKey = 'server-model-subscription-key';
    srv.config.sarvamOrgId = 'target-org';
    srv.config.sarvamWorkspaceId = 'target-workspace';
    srv.config.samvaadExpectedAppId = 'target-app';
    srv.config.samvaadExpectedDeploymentId = 'target-deployment';
    srv.config.sarvamAppVersion = 2;
    srv.config.sarvamConnectionId = 'target-connection';
    srv.config.sarvamAgentPhoneNumber = '+919999999999';
    srv.config.telephonyCallerId = '+919999999999';

    const adminUnlock = await srv.call('/api/auth/workspace-admin/unlock', {
      method: 'POST', token: owner.token, company: company.companyId,
      body: { companyId: company.companyId, password: 'VeryStrongPassword!456' }
    });
    assert.equal(adminUnlock.status, 200, JSON.stringify(adminUnlock.data));
    const adminHeaders = { 'X-Workspace-Admin-Token': adminUnlock.data.workspaceAdminToken };

    const status = await srv.call('/api/account/integrations/sarvam', { token: owner.token, company: company.companyId });
    assert.equal(status.status, 200);
    assert.equal(status.data.serverConfiguration.available, true);
    assert.equal(status.data.serverConfiguration.orgId, 'target-org');
    assert.equal(status.data.integration.hasVoiceApiKey, false);
    assert.equal(JSON.stringify(status.data).includes('server-voice-workspace-key'), false);

    const unconfirmed = await srv.call('/api/account/integrations/sarvam/initialize-from-server', {
      method: 'POST', token: owner.token, company: company.companyId, headers: adminHeaders, body: {}
    });
    assert.equal(unconfirmed.status, 400);
    assert.equal(unconfirmed.data.code, 'SHARED_IMPACT_CONFIRMATION_REQUIRED');

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url, options = {}) => {
        const target = String(url);
        if (target.startsWith('https://apps.sarvam.ai/api/app-authoring/v1/orgs/')) {
          assert.equal(options.method, 'GET');
          assert.equal(options.headers['X-API-Key'], 'server-voice-workspace-key');
          const deployment = {
            deployment_id: 'target-deployment', app_id: 'target-app', app_version: 2, status: 'active',
            connection_configs: [{ connection_id: 'target-connection', phone_numbers: ['+919999999999'], is_outbound_available: true }]
          };
          return new Response(JSON.stringify(target.split('?')[0].endsWith('/deployments') ? { items: [deployment] } : deployment), {
            status: 200, headers: { 'Content-Type': 'application/json' }
          });
        }
        if (target === 'https://api.sarvam.ai/v2/chat/completions') {
          assert.equal(options.headers['api-subscription-key'], 'server-model-subscription-key');
          return new Response(JSON.stringify({ model: 'sarvam-105b-conversations', choices: [{ message: { content: 'OK' } }] }), {
            status: 200, headers: { 'Content-Type': 'application/json' }
          });
        }
        return originalFetch(url, options);
      };
      const initialized = await srv.call('/api/account/integrations/sarvam/initialize-from-server', {
        method: 'POST', token: owner.token, company: company.companyId, headers: adminHeaders,
        body: { confirmSharedImpact: true }
      });
      assert.equal(initialized.status, 200, JSON.stringify(initialized.data));
      assert.equal(initialized.data.voiceVerification.outboundReady, true);
      assert.equal(initialized.data.modelVerification.ok, true);
      assert.equal(initialized.data.integration.voiceApiConfigured, true);
      assert.equal(initialized.data.integration.hasVoiceApiKey, true);
      assert.equal(initialized.data.integration.hasModelApiKey, true);
      assert.equal(initialized.data.integration.modelApiVerified, true);
      assert.equal(JSON.stringify(initialized.data).includes('server-voice-workspace-key'), false);
      assert.equal(JSON.stringify(initialized.data).includes('server-model-subscription-key'), false);

      const stored = await srv.store.getPlatformRecord('customer_account_integration', owner.user.defaultAccountId);
      assert.ok(stored.value.voiceApiKey.startsWith('sealed:v1:'));
      assert.ok(stored.value.modelApiKey.startsWith('sealed:v1:'));
      assert.equal(stored.value.voiceConfiguration.appId, 'target-app');
      assert.equal(stored.value.voiceConfiguration.connectionId, 'target-connection');
      assert.equal(stored.value.voiceConfiguration.callingNumber, '+919999999999');
      assert.equal(stored.value.voiceConfiguration.deploymentOwnerCompanyId, company.companyId);
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally { await srv.close(); }
});

test('self-service creation retry repairs owner access after a partial provisioning failure', async () => {
  const srv = await createServer();
  try {
    const owner = await registerAndVerify(srv, { name: 'Retry Owner', email: 'retry-owner@example.test' });
    const requestId = randomUUID();
    const originalUpdateUser = srv.store.updateUser.bind(srv.store);
    let failOnce = true;
    srv.store.updateUser = async (userId, patch) => {
      if (failOnce && userId === owner.user.userId && Object.values(patch.companyRoles || {}).includes('owner')) {
        failOnce = false;
        throw new Error('temporary identity-store write failure');
      }
      return originalUpdateUser(userId, patch);
    };

    const firstAttempt = await srv.call('/api/companies', { method: 'POST', token: owner.token, body: {
      name: 'Retry Workspace', requestId, profile: { industry: 'Software' }
    } });
    assert.ok(firstAttempt.status >= 400, JSON.stringify(firstAttempt.data));
    const partial = srv.registry.companyIds().map((id) => srv.registry.getRecord(id))
      .find((record) => record?.creationRequestId === requestId);
    assert.ok(partial, 'the saved organization is available for idempotent recovery');
    assert.equal((await srv.store.findUserById(owner.user.userId)).companyAccess.includes(partial.companyId), false);

    const retry = await srv.call('/api/companies', { method: 'POST', token: owner.token, body: {
      name: 'Retry Workspace', requestId, profile: { industry: 'Software' }
    } });
    assert.equal(retry.status, 200, JSON.stringify(retry.data));
    assert.equal(retry.data.reused, true);
    const repaired = await srv.store.findUserById(owner.user.userId);
    assert.equal(repaired.companyRoles[partial.companyId], 'owner');
    assert.ok(repaired.companyAccess.includes(partial.companyId));
    assert.equal(srv.registry.companyIds().filter((id) => srv.registry.getRecord(id)?.creationRequestId === requestId).length, 1);
  } finally { await srv.close(); }
});

test('Workspace Admin requires a user-and-company-bound password grant and locks direct APIs', async () => {
  const srv = await createServer({ bypassWorkspaceAdminForLegacyTests: false });
  try {
    await srv.store.savePlatformRecord('settings', 'platform', '', { approvalRequired: false, selfServiceEnabled: true, maxCompaniesPerAccount: 5 });
    const owner = await registerAndVerify(srv, { name: 'Admin Owner', email: 'admin-owner@example.test' });
    const created = await srv.call('/api/companies', { method: 'POST', token: owner.token, body: {
      name: 'Admin Lock Workspace', requestId: randomUUID(), profile: { industry: 'Technology' }
    } });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const companyId = created.data.company.companyId;

    const locked = await srv.call(`/api/companies/${companyId}/access`, { token: owner.token });
    assert.equal(locked.status, 423);
    assert.equal(locked.data.code, 'WORKSPACE_ADMIN_LOCKED');

    const badPassword = await srv.call('/api/auth/workspace-admin/unlock', { method: 'POST', token: owner.token, body: {
      companyId, password: 'NotTheAccountPassword!123'
    } });
    assert.equal(badPassword.status, 401);
    assert.equal(badPassword.data.code, 'WORKSPACE_ADMIN_PASSWORD_INVALID');

    const grant = await srv.call('/api/auth/workspace-admin/unlock', { method: 'POST', token: owner.token, body: {
      companyId, password: 'VeryStrongPassword!456'
    } });
    assert.equal(grant.status, 200, JSON.stringify(grant.data));
    assert.equal(grant.data.companyId, companyId);
    assert.equal(grant.data.idleTimeoutMinutes, 15);
    assert.ok(grant.data.workspaceAdminToken);
    assert.equal(JSON.stringify(grant.data).includes(owner.user.passwordHash || 'DO_NOT_MATCH'), false);
    const account = await srv.store.findUserById(owner.user.userId);
    assert.equal(account.role, 'agent', 'workspace access never changes global/platform role');
    assert.equal(Object.hasOwn(account, 'workspaceAdminToken'), false, 'the grant is not persisted on the user');

    const access = await srv.call(`/api/companies/${companyId}/access`, {
      token: owner.token, headers: { 'X-Workspace-Admin-Token': grant.data.workspaceAdminToken }
    });
    assert.equal(access.status, 200, JSON.stringify(access.data));

    const authorized = await fetch(`${srv.baseUrl}/api/companies/${companyId}/access`, {
      headers: { Authorization: `Bearer ${owner.token}`, 'X-Workspace-Admin-Token': grant.data.workspaceAdminToken }
    });
    assert.equal(authorized.status, 200, await authorized.text());

    const other = await srv.call('/api/companies', { method: 'POST', token: owner.token, body: {
      name: 'Other Admin Workspace', requestId: randomUUID(), profile: { industry: 'Services' }
    } });
    assert.equal(other.status, 201);
    const crossCompany = await fetch(`${srv.baseUrl}/api/companies/${other.data.company.companyId}/access`, {
      headers: { Authorization: `Bearer ${owner.token}`, 'X-Workspace-Admin-Token': grant.data.workspaceAdminToken }
    });
    assert.equal(crossCompany.status, 403);
    assert.equal((await crossCompany.json()).code, 'WORKSPACE_ADMIN_SCOPE_MISMATCH');

    const lockedAgain = await srv.call('/api/auth/workspace-admin/lock', { method: 'POST', token: owner.token });
    assert.equal(lockedAgain.status, 200);
    const revoked = await fetch(`${srv.baseUrl}/api/companies/${companyId}/access`, {
      headers: { Authorization: `Bearer ${owner.token}`, 'X-Workspace-Admin-Token': grant.data.workspaceAdminToken }
    });
    assert.equal(revoked.status, 401);
  } finally { await srv.close(); }
});

test('Workspace Admin denies ordinary members and expires idle grants on the server', async () => {
  const srv = await createServer({ bypassWorkspaceAdminForLegacyTests: false });
  try {
    await srv.store.savePlatformRecord('settings', 'platform', '', { approvalRequired: false, selfServiceEnabled: true, maxCompaniesPerAccount: 5 });
    const owner = await registerAndVerify(srv, { name: 'Security Owner', email: 'security-owner@example.test' });
    const created = await srv.call('/api/companies', { method: 'POST', token: owner.token, body: {
      name: 'Idle Lock Workspace', requestId: randomUUID(), profile: { industry: 'Technology' }
    } });
    const companyId = created.data.company.companyId;
    const member = await srv.store.createUser({
      userId: 'usr-ordinary-workspace-member', name: 'Sales User', email: 'sales-user@example.test', role: 'agent', status: 'active',
      passwordHash: 'not-used', companyAccess: [companyId], companyRoles: { [companyId]: 'sales_executive' }
    });
    const memberToken = signAuthToken(member, srv.config);
    const denied = await srv.call('/api/auth/workspace-admin/unlock', { method: 'POST', token: memberToken, body: {
      companyId, password: 'anything'
    } });
    assert.equal(denied.status, 403);
    assert.equal(denied.data.code, 'WORKSPACE_ADMIN_REQUIRED');

    const grant = await srv.call('/api/auth/workspace-admin/unlock', { method: 'POST', token: owner.token, body: {
      companyId, password: 'VeryStrongPassword!456'
    } });
    assert.equal(grant.status, 200);
    const payload = JSON.parse(Buffer.from(grant.data.workspaceAdminToken.split('.')[1], 'base64url').toString('utf8'));
    const session = await srv.store.getPlatformRecord('workspace_admin_session', payload.sid);
    await srv.store.savePlatformRecord('workspace_admin_session', payload.sid, companyId, {
      ...session.value, lastActivityAt: new Date(Date.now() - 16 * 60_000).toISOString()
    }, session.revision);
    const expired = await fetch(`${srv.baseUrl}/api/companies/${companyId}/access`, {
      headers: { Authorization: `Bearer ${owner.token}`, 'X-Workspace-Admin-Token': grant.data.workspaceAdminToken }
    });
    assert.equal(expired.status, 401);
    assert.equal((await expired.json()).code, 'WORKSPACE_ADMIN_IDLE_TIMEOUT');
  } finally { await srv.close(); }
});

test('workspace invitations can be accepted or revoked without crossing tenant roles', async () => {
  const srv = await createServer();
  try {
    await srv.store.savePlatformRecord('settings', 'platform', '', { approvalRequired: false, selfServiceEnabled: true, maxCompaniesPerAccount: 5 });
    const owner = await registerAndVerify(srv, { name: 'Workspace Owner', email: 'workspace-owner@example.test' });
    const created = await srv.call('/api/companies', { method: 'POST', token: owner.token, body: {
      name: 'Invitation Workspace', requestId: randomUUID(), profile: { industry: 'Services', description: 'Team workspace' }
    } });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const companyId = created.data.company.companyId;
    assert.equal(created.data.company.platformStatus, 'active');

    const revoked = await srv.call(`/api/companies/${companyId}/invitations`, { method: 'POST', token: owner.token, body: {
      name: 'Revoked User', email: 'revoked@example.test', role: 'viewer'
    } });
    assert.equal(revoked.status, 201, JSON.stringify(revoked.data));
    assert.ok(revoked.data.invitation.invitationUrl);
    const revokedId = revoked.data.invitation.invitationId;
    assert.equal((await srv.call(`/api/companies/${companyId}/invitations/${revokedId}`, { method: 'DELETE', token: owner.token })).status, 200);
    assert.equal(await srv.store.findUserByEmail('revoked@example.test'), null, 'a revoked, unaccepted invite account is removed');
    const revokedToken = readHashToken(revoked.data.invitation.invitationUrl);
    assert.equal((await srv.call('/api/master-admin/auth/accept-invite', { method: 'POST', body: { token: revokedToken, password: 'InvitePassword!1234' } })).status, 410);

    const invited = await srv.call(`/api/companies/${companyId}/invitations`, { method: 'POST', token: owner.token, body: {
      name: 'New Teammate', email: 'new-teammate@example.test', role: 'sales_executive'
    } });
    assert.equal(invited.status, 201, JSON.stringify(invited.data));
    const accept = await srv.call('/api/master-admin/auth/accept-invite', { method: 'POST', body: {
      token: readHashToken(invited.data.invitation.invitationUrl), password: 'InvitePassword!1234'
    } });
    assert.equal(accept.status, 200, JSON.stringify(accept.data));
    const teammate = await srv.store.findUserByEmail('new-teammate@example.test');
    assert.equal(teammate.status, 'active');
    assert.equal(teammate.companyRoles[companyId], 'sales_executive');
    assert.deepEqual(teammate.companyAccess, [companyId]);
    assert.equal(teammate.defaultCompanyId, companyId, 'the first accepted workspace becomes the new account default');

    const duplicateInvite = await srv.call(`/api/companies/${companyId}/invitations`, { method: 'POST', token: owner.token, body: {
      name: 'New Teammate', email: 'new-teammate@example.test', role: 'viewer'
    } });
    assert.equal(duplicateInvite.status, 409);
    assert.equal(duplicateInvite.data.code, 'MEMBER_ALREADY_EXISTS');

    const outsider = await registerAndVerify(srv, { name: 'Outsider', email: 'outsider@example.test' });
    assert.equal((await srv.call(`/api/companies/${companyId}/invitations`, { method: 'GET', token: outsider.token })).status, 403);
    const existingAccountInvite = await srv.call(`/api/companies/${companyId}/invitations`, { method: 'POST', token: owner.token, body: {
      name: 'Outsider', email: 'outsider@example.test', role: 'manager'
    } });
    assert.equal(existingAccountInvite.status, 201, JSON.stringify(existingAccountInvite.data));
    const existingInviteToken = readHashToken(existingAccountInvite.data.invitation.invitationUrl);
    assert.equal((await srv.call('/api/auth/accept-workspace-invite', { method: 'POST', token: owner.token, body: { token: existingInviteToken } })).status, 403);
    const existingAcceptance = await srv.call('/api/auth/accept-workspace-invite', { method: 'POST', token: outsider.token, body: { token: existingInviteToken } });
    assert.equal(existingAcceptance.status, 200, JSON.stringify(existingAcceptance.data));
    const outsiderAccount = await srv.store.findUserByEmail('outsider@example.test');
    assert.equal(outsiderAccount.companyRoles[companyId], 'manager');
    assert.equal((await srv.call('/api/leads', { token: outsider.token, company: companyId })).status, 200);
  } finally { await srv.close(); }
});

test('free workspaces are available immediately without billing and invite-only registration remains enforced', async () => {
  const srv = await createServer();
  try {
    const owner = await registerAndVerify(srv, { name: 'Free Workspace Owner', email: 'free-owner@example.test' });
    await srv.store.savePlatformRecord('settings', 'platform', '', { selfServiceEnabled: true, maxCompaniesPerAccount: 2 });
    const first = await srv.call('/api/companies', { method: 'POST', token: owner.token, body: {
      name: 'One Workspace', requestId: randomUUID(), profile: {}
    } });
    assert.equal(first.status, 201, JSON.stringify(first.data));
    assert.equal(first.data.company.platformStatus, 'active');
    assert.equal(Object.hasOwn(first.data.company, 'subscription'), false);
    const second = await srv.call('/api/companies', { method: 'POST', token: owner.token, body: {
      name: 'Second Workspace', requestId: randomUUID(), profile: {}
    } });
    assert.equal(second.status, 201, JSON.stringify(second.data));
    const capped = await srv.call('/api/companies', { method: 'POST', token: owner.token, body: {
      name: 'Third Workspace', requestId: randomUUID(), profile: {}
    } });
    assert.equal(capped.status, 409);
    assert.equal(capped.data.code, 'COMPANY_LIMIT_REACHED');
    const billing = await srv.call(`/api/companies/${first.data.company.companyId}/billing`, {
      token: owner.token, company: first.data.company.companyId
    });
    assert.equal(billing.status, 404);

    const policy = await srv.store.getPlatformRecord('settings', 'platform');
    await srv.store.savePlatformRecord('settings', 'platform', '', { ...policy.value, inviteOnly: true }, policy.revision);
    const blocked = await srv.call('/api/auth/register', { method: 'POST', body: {
      name: 'No Signup', email: 'blocked@example.test', password: 'VeryStrongPassword!456'
    } });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.code, 'INVITE_ONLY');
  } finally { await srv.close(); }
});

test('production account creation fails closed when primary MongoDB identity storage is unavailable', async () => {
  const srv = await createServer({ isProd: true, nodeEnv: 'production', publicAppUrl: 'https://app.example.test',
    authEmailWebhookUrl: 'https://mail.example.test/send', authEmailWebhookToken: 'test-only-secret' });
  try {
    const status = await srv.call('/api/auth/status');
    assert.equal(status.status, 200);
    assert.equal(status.data.identityStoreAvailable, false, JSON.stringify(status));
    assert.equal(status.data.registrationAvailable, false);
    const registration = await srv.call('/api/auth/register', { method: 'POST', body: {
      name: 'Production User', email: 'production@example.test', password: 'VeryStrongPassword!456'
    } });
    assert.equal(registration.status, 503);
    assert.equal(registration.data.code, 'IDENTITY_STORAGE_UNAVAILABLE');
  } finally { await srv.close(); }
});
