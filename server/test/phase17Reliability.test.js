import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDataStore } from '../src/db/store.js';
import { createCompanyRegistry, runInCompany } from '../src/db/companies.js';
import { validateEnvironment } from '../src/config/env.js';
import { requireWorkspaceAdminSession, signWorkspaceAdminToken, crmSessionFingerprint } from '../src/middleware/auth.js';
import { withSharedLineLease, buildSharedLineLeaseId, leaseOptionsForProviderConfig } from '../src/services/sharedLineLease.js';
import { syncInboundRouteAfterDeploymentUpdate, reconcileInboundRouting, INBOUND_ROUTE_KIND, routeIdForPhone } from '../src/services/inboundRouting.js';
import { startSarvamOAuthFlow, completeSarvamOAuthCallback, refreshSarvamMcpAccessToken, isDefinitiveOAuthRefreshFailure } from '../src/services/sarvamMcpOAuth.js';
import { createApp } from '../src/app.js';

function makeTestConfig(tmpDir, extra = {}) {
  return {
    nodeEnv: 'test',
    isTest: true,
    isProd: false,
    host: '127.0.0.1',
    port: 0,
    dataDir: tmpDir,
    dataFile: path.join(tmpDir, 'db.json'),
    recordingsDir: path.join(tmpDir, 'recordings'),
    mongodbUri: '',
    jwtSecret: 'phase17-jwt-secret-value-at-least-32-chars',
    providerCredentialsKey: 'phase17-cred-key-value-at-least-32-chars',
    masterAdminJwtSecret: 'phase17-master-secret-at-least-32-chars',
    clientOrigin: 'https://app.example.test',
    clientOrigins: ['https://app.example.test'],
    publicAppUrl: 'https://app.example.test',
    publicWebhookBaseUrl: 'https://api.example.test',
    sarvamCustomerAccountId: 'acct-shared',
    sarvamOrgId: 'org-shared',
    sarvamWorkspaceId: 'ws-shared',
    samvaadExpectedAppId: 'app-shared',
    samvaadExpectedDeploymentId: 'dep-shared',
    sarvamConnectionId: 'conn-shared',
    sarvamAgentPhoneNumber: '+917965001122',
    samvaadApiKey: 'test-voice-key',
    sarvamApiKey: 'test-model-key',
    sarvamMcpUrl: 'https://mcp.sarvam.test/voice-agents',
    callingHoursStart: '09:30',
    callingHoursEnd: '19:00',
    callingHoursTimezone: 'Asia/Kolkata',
    n8nEnabled: false,
    ...extra
  };
}

test('ISSUE-007: sharedLineLease scopes per account/line, blocks concurrency, recovers stale lock, and checks holder on release', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lease-p17-'));
  try {
    const cfg = makeTestConfig(tmpDir);
    const store = await createDataStore(cfg, { dataFilePath: cfg.dataFile, deferInitialConnect: false });

    const optsA = leaseOptionsForProviderConfig({ customerAccountId: 'acct-a', sarvamAgentPhoneNumber: '+917965001111' });
    const optsB = leaseOptionsForProviderConfig({ customerAccountId: 'acct-b', sarvamAgentPhoneNumber: '+917965002222' });
    assert.notEqual(buildSharedLineLeaseId(optsA), buildSharedLineLeaseId(optsB));

    // Concurrent acquire on same scope fails with 409 SHARED_LINE_BUSY
    await withSharedLineLease(store, async (ctx) => {
      assert.equal(ctx.isLeaseLost(), false);
      await assert.rejects(
        () => withSharedLineLease(store, async () => 'should-not-run', optsA),
        (err) => err?.statusCode === 409 && err?.code === 'SHARED_LINE_BUSY'
      );
      // Different account/line runs concurrently without blocking
      const resB = await withSharedLineLease(store, async () => 'ok-b', optsB);
      assert.equal(resB, 'ok-b');
    }, optsA);

    // Expired stale lock is recovered automatically
    const staleId = buildSharedLineLeaseId(optsA);
    const rec = await store.getPlatformRecord('operation_lease', staleId);
    await store.savePlatformRecord('operation_lease', staleId, '', {
      holder: 'crashed-worker',
      scopeKey: staleId,
      expiresAt: new Date(Date.now() - 60_000).toISOString()
    }, rec.revision);
    const recovered = await withSharedLineLease(store, async () => 'recovered', optsA);
    assert.equal(recovered, 'recovered');

    // Holder-checked release does not wipe another holder's lock
    await withSharedLineLease(store, async () => {
      const cur = await store.getPlatformRecord('operation_lease', staleId);
      await store.savePlatformRecord('operation_lease', staleId, '', {
        ...cur.value,
        holder: 'newer-holder',
        expiresAt: new Date(Date.now() + 120_000).toISOString()
      }, cur.revision);
    }, optsA);
    const after = await store.getPlatformRecord('operation_lease', staleId);
    assert.equal(after.value.holder, 'newer-holder');
    await store.close();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ISSUE-003: syncInboundRouteAfterDeploymentUpdate & reconcileInboundRouting heal drift safely and refuse cross-company steal', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'route-p17-'));
  try {
    const cfg = makeTestConfig(tmpDir);
    const baseStore = await createDataStore(cfg, { dataFilePath: cfg.dataFile, deferInitialConnect: false });
    await baseStore.updateSettings({
      defaultCompany: { name: 'Alpha Realty', agentName: 'Priya', accountId: 'acct-shared', profile: {}, settings: {} },
      companies: [{ companyId: 'company-beta', name: 'Beta Media', agentName: 'Vidhi', accountId: 'acct-shared', profile: {}, settings: {} }]
    });
    const registry = createCompanyRegistry({ config: cfg, baseStore, dataDir: path.join(tmpDir, 'companies') });
    await registry.refresh(true);
    const alphaId = registry.list()[0].companyId;
    const alphaStore = registry.storeFor(alphaId);
    const agent = (await alphaStore.listAgents())[0] || await alphaStore.createAgent({
      agentId: 'ag-alpha', name: 'Alpha Agent', assistantName: 'Priya', business: 'Alpha Realty', isDefault: true, active: true
    });
    await alphaStore.updateAgent(agent.agentId, { assistantName: 'Priya', business: 'Alpha Realty', isDefault: true, active: true });
    await alphaStore.createScriptVersion({
      versionId: 'ver-alpha-10',
      agentId: agent.agentId,
      versionNumber: 10,
      label: 'Alpha v10',
      lifecycleStatus: 'live',
      sarvamAppId: 'app-shared',
      sarvamAppVersion: 10,
      editedConfig: { business: 'Alpha Realty', assistantName: 'Priya', outboundGreeting: 'Namaste, main Priya, Alpha Realty se baat kar rahi hoon.' }
    });

    // Seed stale inbound route pinned to v7
    const routeId = routeIdForPhone(cfg.sarvamAgentPhoneNumber);
    await baseStore.savePlatformRecord(INBOUND_ROUTE_KIND, routeId, alphaId, {
      routeId, defaultCompanyId: alphaId, defaultCompanyName: 'Alpha Realty',
      callingNumber: cfg.sarvamAgentPhoneNumber, appId: 'app-shared', deploymentId: 'dep-shared',
      scriptVersionId: 'ver-alpha-7', verifiedAppVersion: 7, authorizedCompanyIds: [alphaId],
      previousDefaultCompanyId: 'company-beta', status: 'verified'
    }, 0);

    // Refuse implicit steal by another company
    const stolen = await syncInboundRouteAfterDeploymentUpdate({
      store: baseStore, config: cfg,
      company: { companyId: 'company-beta', name: 'Beta Media' },
      agent: { agentId: 'ag-beta', assistantName: 'Vidhi' },
      versionDoc: { versionId: 'ver-beta-10', versionNumber: 10, label: 'Beta v10' },
      afterSummary: { appId: 'app-shared', deploymentId: 'dep-shared', appVersion: 10, phoneNumbers: [cfg.sarvamAgentPhoneNumber], status: 'active' }
    });
    assert.equal(stolen.updated, false);
    assert.match(stolen.warning, /refusing implicit reassignment/i);

    // Reconcile heals stale v7 -> verified v10 using read-only provider snapshot
    const healed = await reconcileInboundRouting({
      config: cfg, baseStore, registry,
      fetchDeploymentFn: async () => ({
        id: 'dep-shared', status: 'active', app_id: 'app-shared', app_version: 10,
        connection_configs: [{ phone_numbers: [cfg.sarvamAgentPhoneNumber] }]
      })
    });
    assert.equal(healed.route.verifiedAppVersion, 10);
    assert.equal(healed.route.scriptVersionId, 'ver-alpha-10');
    assert.equal(healed.route.status, 'verified');
    assert.deepEqual(healed.route.authorizedCompanyIds, [alphaId]);

    // Unknown live version (no matching committed script) stays verification_required
    const unknown = await reconcileInboundRouting({
      config: cfg, baseStore, registry,
      fetchDeploymentFn: async () => ({
        id: 'dep-shared', status: 'active', app_id: 'app-shared', app_version: 99,
        connection_configs: [{ phone_numbers: [cfg.sarvamAgentPhoneNumber] }]
      })
    });
    assert.equal(unknown.route.status, 'verification_required');

    // Authorized same-company deployment update syncs route cleanly
    const synced = await syncInboundRouteAfterDeploymentUpdate({
      store: baseStore, config: cfg,
      company: { companyId: alphaId, name: 'Alpha Realty' },
      agent,
      versionDoc: { versionId: 'ver-alpha-10', versionNumber: 10, label: 'Alpha v10', editedConfig: { assistantName: 'Priya' } },
      afterSummary: { appId: 'app-shared', deploymentId: 'dep-shared', appVersion: 10, phoneNumbers: [cfg.sarvamAgentPhoneNumber], status: 'active' }
    });
    assert.equal(synced.updated, true);
    assert.equal(synced.route.verifiedAppVersion, 10);
    await registry.close();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ISSUE-005 & ISSUE-004: OAuth PKCE persists encrypted one-time transactions, preserves tokens on transient errors, and serializes concurrent rotating refreshes', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'oauth-p17-'));
  const origFetch = globalThis.fetch;
  try {
    const cfg = makeTestConfig(tmpDir);
    const store = await createDataStore(cfg, { dataFilePath: cfg.dataFile, deferInitialConnect: false });
    let tokenCalls = 0;
    let mode = 'auth_code';

    globalThis.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes('.well-known/oauth-authorization-server')) {
        return new Response(JSON.stringify({
          issuer: 'https://mcp.sarvam.test',
          authorization_endpoint: 'https://mcp.sarvam.test/authorize',
          token_endpoint: 'https://mcp.sarvam.test/token',
          registration_endpoint: 'https://mcp.sarvam.test/register'
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.endsWith('/register')) {
        return new Response(JSON.stringify({ client_id: 'dyn-client-1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.endsWith('/token')) {
        tokenCalls += 1;
        if (mode === 'auth_code') {
          return new Response(JSON.stringify({
            access_token: 'tok-initial',
            refresh_token: 'rt-initial',
            expires_in: 3600
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (mode === 'transient_503') {
          return new Response(JSON.stringify({ error: 'temporarily_unavailable' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
        }
        if (mode === 'rotate_ok') {
          await new Promise((r) => setTimeout(r, 40));
          return new Response(JSON.stringify({
            access_token: `tok-rotated-${tokenCalls}`,
            refresh_token: `rt-rotated-${tokenCalls}`,
            expires_in: 86400
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (mode === 'invalid_grant') {
          return new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token revoked' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
        }
      }
      return new Response('{}', { status: 404 });
    };

    const started = await startSarvamOAuthFlow({
      config: cfg, store, redirectOrigin: 'https://app.example.test', callbackOrigin: 'https://api.example.test', initiatedBy: 'admin@test'
    });
    const txRows = await store.listPlatformRecords('sarvam_oauth_tx');
    assert.equal(txRows.length, 1);
    assert.ok(String(txRows[0].value.codeVerifierSealed || '').startsWith('sealed:v1:'));

    // One-time callback completes
    const cb1 = await completeSarvamOAuthCallback({ config: cfg, store, code: 'abc', state: started.state });
    assert.equal(cb1.ok, true);

    // Replay of same state fails cleanly
    const cbReplay = await completeSarvamOAuthCallback({ config: cfg, store, code: 'abc', state: started.state });
    assert.equal(cbReplay.ok, false);
    assert.equal(cbReplay.statusCode, 400);

    // Transient 503 refresh MUST preserve refreshToken
    assert.equal(isDefinitiveOAuthRefreshFailure({ httpStatus: 503, oauthError: 'temporarily_unavailable' }), false);
    assert.equal(isDefinitiveOAuthRefreshFailure({ httpStatus: 429, oauthError: '' }), false);
    assert.equal(isDefinitiveOAuthRefreshFailure({ httpStatus: 402, oauthError: '' }), false);
    assert.equal(isDefinitiveOAuthRefreshFailure({ httpStatus: 400, oauthError: 'invalid_grant' }), true);
    mode = 'transient_503';
    const failTransient = await refreshSarvamMcpAccessToken({ config: cfg, store, force: true });
    assert.equal(failTransient.ok, false);
    assert.equal(failTransient.transient, true);
    assert.equal(failTransient.expired, false);
    assert.equal((await store.getSettings()).sarvamMcpAuth.refreshToken, 'rt-initial');

    // Concurrent refresh executes token endpoint ONCE (mutex + rotation)
    mode = 'rotate_ok';
    const beforeCalls = tokenCalls;
    const [r1, r2, r3] = await Promise.all([
      refreshSarvamMcpAccessToken({ config: cfg, store, force: true }),
      refreshSarvamMcpAccessToken({ config: cfg, store, force: true }),
      refreshSarvamMcpAccessToken({ config: cfg, store, force: true })
    ]);
    assert.equal(tokenCalls - beforeCalls, 1);
    assert.equal(r1.accessToken, r2.accessToken);
    assert.equal(r2.accessToken, r3.accessToken);
    assert.ok((await store.getSettings()).sarvamMcpAuth.refreshToken.startsWith('rt-rotated-'));

    // Definitive invalid_grant marks expired and clears tokens
    mode = 'invalid_grant';
    const revoked = await refreshSarvamMcpAccessToken({ config: cfg, store, force: true });
    assert.equal(revoked.ok, false);
    assert.equal(revoked.expired, true);
    assert.equal((await store.getSettings()).sarvamMcpAuth.status, 'expired');
    assert.equal((await store.getSettings()).sarvamMcpAuth.refreshToken, '');
    await store.close();
  } finally {
    globalThis.fetch = origFetch;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ISSUE-006: requireWorkspaceAdminSession honors customer account owner role and blocks non-owner / cross-account', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'auth-p17-'));
  try {
    const cfg = makeTestConfig(tmpDir);
    const store = await createDataStore(cfg, { dataFilePath: cfg.dataFile, deferInitialConnect: false });
    const sessionId = 'ws-sess-owner-1';
    const crmToken = 'crm-bearer-owner-1';
    const reqBase = {
      companyId: 'company-a',
      customerAccountId: 'acct-a',
      headers: { authorization: `Bearer ${crmToken}`, 'x-company-id': 'company-a' }
    };
    const now = new Date().toISOString();
    await store.savePlatformRecord('workspace_admin_session', sessionId, 'company-a', {
      userId: 'usr-owner-a', companyId: 'company-a', sessionVersion: 0,
      crmSessionFingerprint: crmSessionFingerprint(reqBase),
      status: 'active', createdAt: now, lastActivityAt: now,
      expiresAt: new Date(Date.now() + 3600_000).toISOString()
    }, 0);
    const wsToken = signWorkspaceAdminToken({ userId: 'usr-owner-a', sessionVersion: 0, companyId: 'company-a', sessionId }, cfg);
    const middleware = requireWorkspaceAdminSession(cfg, store);

    const runMw = (req) => new Promise((resolve) => {
      const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; resolve(this); } };
      middleware(req, res, () => resolve({ code: 200, ok: true }));
    });

    // Account owner (global role = manager) SUCCEEDS on own account
    const okRes = await runMw({
      ...reqBase,
      headers: { ...reqBase.headers, 'x-workspace-admin-token': wsToken },
      user: { userId: 'usr-owner-a', role: 'manager', globalRole: 'manager' },
      userRecord: { userId: 'usr-owner-a', role: 'manager', sessionVersion: 0, accountIds: ['acct-a'], accountRoles: { 'acct-a': 'owner' } }
    });
    assert.equal(okRes.code, 200);

    // Non-owner member (manager) is DENIED
    const memberRes = await runMw({
      ...reqBase,
      headers: { ...reqBase.headers, 'x-workspace-admin-token': wsToken },
      user: { userId: 'usr-member', role: 'manager', globalRole: 'manager' },
      userRecord: { userId: 'usr-member', role: 'manager', sessionVersion: 0, accountIds: ['acct-a'], accountRoles: { 'acct-a': 'member' } }
    });
    assert.equal(memberRes.code, 403);

    // Owner of different account acct-b is DENIED on acct-a
    const crossAcctRes = await runMw({
      ...reqBase,
      headers: { ...reqBase.headers, 'x-workspace-admin-token': wsToken },
      user: { userId: 'usr-owner-b', role: 'manager', globalRole: 'manager' },
      userRecord: { userId: 'usr-owner-b', role: 'manager', sessionVersion: 0, accountIds: ['acct-b'], accountRoles: { 'acct-b': 'owner' } }
    });
    assert.equal(crossAcctRes.code, 403);
    await store.close();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ISSUE-008, ISSUE-010, ISSUE-029: prod env validation fails closed, local JSON uses 0600 mode, and GET / omits localhost in prod', async () => {
  const missingProd = validateEnvironment({
    port: 4000, isProd: true, jwtSecret: 'only-jwt-secret-12345678901234567890', jwtSecretFromEnv: true,
    providerCredentialsKey: 'only-jwt-secret-12345678901234567890', providerCredentialsKeyFromEnv: false,
    masterAdminJwtSecret: '', masterAdminJwtSecretFromEnv: false,
    mongodbUri: '', clientOrigins: [], publicWebhookBaseUrl: 'http://localhost:4000',
    allowLegacyJwtCredentialKey: false, allowSharedAdminJwtSecret: false
  });
  assert.equal(missingProd.valid, false);
  assert.ok(missingProd.errors.some((e) => /MONGODB_URI/.test(e)));
  assert.ok(missingProd.errors.some((e) => /CLIENT_ORIGIN/.test(e)));
  assert.ok(missingProd.errors.some((e) => /PROVIDER_CREDENTIALS_KEY/.test(e)));
  assert.ok(missingProd.errors.some((e) => /MASTER_ADMIN_JWT_SECRET/.test(e)));
  assert.ok(missingProd.errors.some((e) => /PUBLIC_WEBHOOK_BASE_URL/.test(e)));

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sec-p17-'));
  try {
    const cfg = makeTestConfig(tmpDir);
    const store = await createDataStore(cfg, { dataFilePath: cfg.dataFile, deferInitialConnect: false });
    await store.updateSettings({ retentionDays: 90 });
    const stat = await fs.stat(cfg.dataFile);
    assert.equal(stat.mode & 0o777, 0o600);

    const { app, httpServer } = createApp({
      config: { ...cfg, isProd: true, isTest: true, publicAppUrl: 'https://prod.example.test' },
      store,
      queueManager: { getStatus: () => ({ mode: 'test' }), close: async () => {} }
    });
    await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
    const addr = httpServer.address();
    const rootJson = await (await fetch(`http://127.0.0.1:${addr.port}/`)).json();
    assert.equal(rootJson.frontendUrl, 'https://prod.example.test');
    assert.equal(rootJson.frontendUrl.includes('localhost'), false);
    await new Promise((r) => httpServer.close(r));
    await store.close();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
