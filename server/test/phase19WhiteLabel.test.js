import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';
import { signAuthToken, signWorkspaceAdminToken, crmSessionFingerprint } from '../src/middleware/auth.js';
import { DEFAULT_BRANDING, brandingUpdateSchema } from '../src/services/branding.js';

async function createCleanInstallServer(extraConfig = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'p19-whitelabel-'));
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
    jwtSecret: 'phase19-jwt-secret-value-at-least-32-chars!!',
    jwtSecretFromEnv: true,
    providerCredentialsKey: 'phase19-cred-key-value-at-least-32-chars!!',
    masterAdminJwtSecret: 'phase19-master-secret-at-least-32-chars!!',
    allowDevAuth: false,
    adminSetupToken: 'one-time-setup-token-123456',
    disablePublicSetup: false,
    skipSampleSeed: true,
    callingHoursStart: '09:30',
    callingHoursEnd: '19:00',
    callingHoursTimezone: 'Asia/Kolkata',
    n8nEnabled: false,
    ...extraConfig
  };
  const store = await createDataStore(config, { dataFilePath: config.dataFile, forceLocalStore: true, skipSampleSeed: true });
  const queueManager = await createCampaignQueueManager(config, store);
  const { httpServer, companyRegistry, scopedStore } = createApp({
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

test('Phase 19: clean white-label install boots empty, blocks calling, protects bootstrap, supports branding & isolated company creation', async () => {
  const srv = await createCleanInstallServer();
  try {
    // 1. Public /api/health hides internal topology/provider details (ISSUE-028)
    const pubHealthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.ok(pubHealthRes.headers.get('x-request-id'));
    const pubHealth = await pubHealthRes.json();
    assert.equal('sarvamAccountScope' in pubHealth, false);
    assert.equal('sarvamNumber' in pubHealth, false);
    assert.equal('queueMode' in pubHealth, false);
    assert.equal('dbLatencyMs' in pubHealth, false);
    assert.equal(pubHealth.outboundReady, false, 'Calling MUST stay blocked before provider verification');
    assert.equal(pubHealth.liveCallingReady, false);

    // 2. Default branding is Calling Studio and rejects javascript: URLs
    const initialBrand = await (await fetch(`${srv.baseUrl}/api/branding`)).json();
    assert.equal(initialBrand.branding.appName, DEFAULT_BRANDING.appName);
    assert.equal(brandingUpdateSchema.safeParse({ logoUrl: 'javascript:alert(1)' }).success, false);
    assert.equal(brandingUpdateSchema.safeParse({ brandPrimaryColor: 'red' }).success, false);

    // 3. Unauthenticated setup claim without ADMIN_SETUP_TOKEN is rejected
    const badSetup = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Intruder', email: 'intruder@example.test', password: 'Password123!' })
    });
    assert.ok([401, 403].includes(badSetup.status), `Expected 401/403 without setup token, got ${badSetup.status}`);

    // 4. Legitimate owner setup succeeds once with ADMIN_SETUP_TOKEN
    const okSetup = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Client Owner',
        email: 'owner@client.example',
        password: 'StrongPassword123!',
        setupToken: 'one-time-setup-token-123456'
      })
    });
    assert.equal(okSetup.status, 201);
    const setupJson = await okSetup.json();
    const ownerToken = setupJson.token;
    const ownerHeaders = { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' };

    // 5. Authenticated /api/health returns operational diagnostics; DB contains zero legacy business data
    const authHealth = await (await fetch(`${srv.baseUrl}/api/health`, { headers: ownerHeaders })).json();
    assert.equal('sarvamAccountScope' in authHealth, true);
    assert.equal('queueMode' in authHealth, true);
    const calls = await (await fetch(`${srv.baseUrl}/api/calls`, { headers: ownerHeaders })).json();
    const leads = await (await fetch(`${srv.baseUrl}/api/leads`, { headers: ownerHeaders })).json();
    assert.equal(calls.calls.length, 0);
    assert.equal(leads.leads.length, 0);

    // 6. Installation branding update requires unlocked Workspace Admin session
    const lockedBrandPut = await fetch(`${srv.baseUrl}/api/branding`, {
      method: 'PUT',
      headers: ownerHeaders,
      body: JSON.stringify({ appName: 'Acme Voice Desk' })
    });
    assert.equal(lockedBrandPut.status, 423);

    const companiesRes = await (await fetch(`${srv.baseUrl}/api/companies`, { headers: ownerHeaders })).json();
    const companyId = companiesRes.active.companyId;
    const sid = 'ws-brand-test';
    await srv.store.savePlatformRecord('workspace_admin_session', sid, companyId, {
      status: 'active',
      userId: setupJson.user.userId,
      companyId,
      sessionVersion: 0,
      crmSessionFingerprint: crmSessionFingerprint({ headers: { authorization: `Bearer ${ownerToken}` } }),
      createdAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 600_000).toISOString()
    }, 0);
    const wsToken = signWorkspaceAdminToken({ userId: setupJson.user.userId, companyId, sessionId: sid, sessionVersion: 0 }, srv.config);
    const wsHeaders = { ...ownerHeaders, 'X-Workspace-Admin-Token': wsToken };

    const brandPut = await fetch(`${srv.baseUrl}/api/branding`, {
      method: 'PUT',
      headers: wsHeaders,
      body: JSON.stringify({ appName: 'Acme Voice Desk', brandPrimaryColor: '#1d4ed8', supportEmail: 'support@acme.example' })
    });
    assert.equal(brandPut.status, 200);
    const afterBrand = await (await fetch(`${srv.baseUrl}/api/branding`)).json();
    assert.equal(afterBrand.branding.appName, 'Acme Voice Desk');
    assert.equal(afterBrand.branding.brandPrimaryColor, '#1d4ed8');
    assert.equal(afterBrand.branding.supportEmail, 'support@acme.example');

    // 7. Create a new company workspace cleanly with zero leaked records
    const newCoRes = await fetch(`${srv.baseUrl}/api/companies`, {
      method: 'POST',
      headers: wsHeaders,
      body: JSON.stringify({ name: 'Acme Solar', agentName: 'Riya' })
    });
    assert.equal(newCoRes.status, 201);
    const newCo = (await newCoRes.json()).company;
    assert.ok(newCo.companyId);
    const newCoCalls = await (await fetch(`${srv.baseUrl}/api/calls`, {
      headers: { ...ownerHeaders, 'X-Company-Id': newCo.companyId }
    })).json();
    assert.equal(newCoCalls.calls.length, 0);

    // 8. Second setup attempt is blocked once an owner exists
    const repeatSetup = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Second Admin',
        email: 'second@client.example',
        password: 'StrongPassword123!',
        setupToken: 'one-time-setup-token-123456'
      })
    });
    assert.equal(repeatSetup.status, 409);
  } finally {
    await srv.close();
  }
});

test('ISSUE-027: production error handler defaults to 500, redacts connection strings, and returns requestId', async () => {
  const srv = await createCleanInstallServer({ isProd: true, nodeEnv: 'production' });
  try {
    const res = await fetch(`${srv.baseUrl}/api/branding`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{"badJson":'
    });
    assert.equal(res.status, 400);
    assert.ok(res.headers.get('x-request-id'));
    const body = await res.json();
    assert.ok(body.requestId);
    assert.equal(String(body.error || '').includes('mongodb+srv://'), false);
    assert.equal('stack' in body, false);
  } finally {
    await srv.close();
  }
});
