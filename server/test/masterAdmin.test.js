import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { createDataStore } from '../src/db/store.js';
import { signAuthToken } from '../src/middleware/auth.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { withSharedLineLease } from '../src/services/sharedLineLease.js';

const password = 'Master Admin integration fixture';
const confirmation = { confirm: true, reason: 'Isolated integration verification' };
const base = '/api/master-admin';

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'calling-studio-master-'));
  const config = {
    nodeEnv: 'test', bypassWorkspaceAdminForLegacyTests: true, isTest: true, isProd: false, skipSampleSeed: true, allowDevAuth: true,
    jwtSecret: 'integration-tenant-secret-39-character-key', masterAdminJwtSecret: 'integration-master-secret-39-character-key',
    platformAuditKey: 'integration-audit-secret-39-character-key', masterAdminUserIds: ['fixture-master'],
    clientOrigin: 'http://localhost:5173', recordingsDir: path.join(dir, 'recordings')
  };
  const store = await createDataStore(config, { dataFilePath: path.join(dir, 'db.json'), forceLocalStore: true });
  const hash = await bcrypt.hash(password, 4);
  const makeUser = (userId, role, platformRole = '') => store.createUser({
    userId, role, platformRole, passwordHash: hash, name: userId, email: `${userId}@fixture.invalid`, status: 'active'
  });
  const [master, crmAdmin, support, ordinary] = await Promise.all([
    makeUser('fixture-master', 'admin'), makeUser('fixture-crm-admin', 'admin'),
    makeUser('fixture-support', 'agent', 'platform_support'), makeUser('fixture-company-user', 'agent')
  ]);
  let dials = 0;
  const queue = await createCampaignQueueManager(config, store, { dialFn: async () => { dials += 1; throw new Error('No provider calls in integration tests'); } });
  const { httpServer, companyRegistry, scopedStore } = createApp({
    config, store, queueManager: queue, companyDataDir: dir, companyStoreOptions: { forceLocalStore: true }
  });
  queue.setStore(scopedStore);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => httpServer.close(resolve));
    await queue.close();
    await companyRegistry.close();
    await store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${httpServer.address().port}`;
  const api = async (endpoint, { token, method = 'GET', body, company } = {}) => {
    const response = await fetch(`${url}${endpoint}`, {
      method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(company ? { 'X-Company-Id': company } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: response.status, data: await response.json() };
  };
  const login = (user) => api(`${base}/auth/login`, { method: 'POST', body: { email: user.email, password } });
  const signed = await login(master);
  assert.equal(signed.status, 200);
  const token = signed.data.token;
  const masterApi = (endpoint, options = {}) => api(`${base}${endpoint}`, { token, ...options });
  return { store, config, companyRegistry, queue, api, login, masterApi, token, master, crmAdmin, support,
    ordinary, dials: () => dials, crm: (user) => signAuthToken(user, config) };
}

const onboarding = (overrides = {}) => ({
  requestId: randomUUID(), name: 'Fixture Marketing', agentName: 'Vidhi',
  owner: { name: 'Fixture Company Owner', email: 'owner@fixture.invalid' },
  profile: {
    industry: 'Marketing', description: 'Runs marketing consultations for authorized customers.',
    timezone: 'Asia/Kolkata', services: [{ name: 'Strategy', status: 'confirmed' }],
    objectives: ['Schedule an introductory meeting'], preferredLanguage: 'hinglish'
  },
  confirm: true, ...overrides
});

test('Master Admin only accepts explicit platform accounts and revokes active sessions server-side', async (t) => {
  const srv = await fixture(t);
  assert.equal((await srv.api(`${base}/overview`)).status, 401);
  assert.equal((await srv.api(`${base}/overview`, { token: srv.crm(srv.master) })).status, 401);
  assert.equal((await srv.login(srv.crmAdmin)).status, 401);
  assert.equal((await srv.login(srv.ordinary)).status, 401);
  const dev = await srv.api('/api/auth/dev-session', { method: 'POST' });
  assert.equal((await srv.api(`${base}/overview`, { token: dev.data.token })).status, 401);
  assert.equal((await srv.api('/api/leads', { token: srv.token })).status, 401);

  const support = await srv.login(srv.support);
  assert.equal(support.status, 200);
  assert.equal((await srv.masterApi('/overview', { token: support.data.token })).status, 200);
  assert.equal((await srv.masterApi('/users', { token: support.data.token })).status, 403);
  assert.equal((await srv.masterApi('/plans', { method: 'POST', token: support.data.token, body: {} })).status, 404);
  assert.equal((await srv.api('/api/auth/users/fixture-master', { token: srv.crm(srv.crmAdmin), method: 'PATCH',
    body: { password: 'Reset blocked for platform master' } })).status, 403);
  const updated = await srv.masterApi('/users/fixture-support/status', { method: 'POST',
    body: { ...confirmation, action: 'revoke_sessions' } });
  assert.equal(updated.status, 200);
  assert.equal((await srv.masterApi('/overview', { token: support.data.token })).status, 401);
  assert.equal((await srv.api('/api/auth/me', { token: srv.crm(srv.support) })).status, 401);
  const users = await srv.masterApi('/users');
  assert.equal(users.status, 200);
  assert.doesNotMatch(JSON.stringify(users.data), /passwordHash|invitationHash|fixture-audit-secret/);
});

test('onboarding is retry-safe, initializes isolated drafts and accepts a one-time owner invitation', async (t) => {
  const srv = await fixture(t);
  const number = '+12025550121';
  const savedNumber = await srv.masterApi('/numbers', { method: 'PUT', body: {
    number, label: 'Test inventory', provider: 'Sarvam', companyId: '', direction: 'both', status: 'registered',
    expectedRevision: 0, ...confirmation
  } });
  assert.equal(savedNumber.status, 200, JSON.stringify(savedNumber.data));
  assert.equal(savedNumber.data.number.value.providerVerified, false);
  const input = onboarding({ numberId: number });
  const initial = await srv.masterApi('/companies', { method: 'POST', body: input });
  assert.equal(initial.status, 201, JSON.stringify(initial.data));
  const { company, invitation } = initial.data;
  assert.equal(company.platformStatus, 'awaiting_owner');
  assert.equal(company.isLive, false);
  assert.equal(Object.hasOwn(company, 'subscription'), false);
  const restart = await srv.masterApi('/companies', { method: 'POST', body: input });
  assert.equal(restart.status, 200);
  assert.equal(restart.data.company.companyId, company.companyId);
  assert.equal(restart.data.invitation, undefined);
  const colliding = await srv.masterApi('/companies', { method: 'POST', body: { ...input, name: 'Different payload' } });
  assert.equal(colliding.status, 409);

  const tenant = srv.companyRegistry.storeFor(company.companyId);
  const [agent] = await tenant.listAgents();
  const drafts = await tenant.listScriptVersions(agent.agentId);
  assert.ok(drafts.some((version) => version.lifecycleStatus === 'local_draft' && version.editedConfig.assistantName === 'Vidhi'));
  const versionPath = `/companies/${company.companyId}/agents/${agent.agentId}/versions/${drafts[0].versionId}`;
  const reviewed = await srv.masterApi(`${versionPath}/approve`, {
    method: 'POST', body: { ...confirmation, expectedRevision: Number(drafts[0].revision || 1) }
  });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));
  assert.equal((await tenant.getScriptVersion(drafts[0].versionId)).lifecycleStatus, 'local_draft');
  assert.ok(srv.companyRegistry.getRecord(company.companyId).profile.qualification.fields.length > 0);
  assert.equal((await tenant.listLeads()).length, 0);
  assert.equal((await tenant.listCalls()).length, 0);
  const accept = () => srv.api(`${base}/auth/accept-invite`, { method: 'POST', body: { token: invitation.token, password } });
  const accepted = await accept();
  assert.equal(accepted.status, 200);
  assert.equal(srv.companyRegistry.get(company.companyId).platformStatus, 'active');
  assert.equal((await accept()).status, 410);
  assert.equal((await srv.api('/api/leads', { token: accepted.data.token, company: company.companyId })).status, 200);
  assert.equal((await srv.api('/api/leads', { token: accepted.data.token, company: 'company-m2w' })).status, 403);
  const team = await srv.api(`/api/companies/${company.companyId}/access`, { token: accepted.data.token, company: company.companyId });
  assert.deepEqual(team.data.members.map((user) => user.email), ['owner@fixture.invalid']);
  const otherRole = await srv.api(`/api/companies/${company.companyId}/access`, {
    token: accepted.data.token, company: company.companyId, method: 'PUT', body: { email: srv.ordinary.email, role: 'viewer' }
  });
  assert.equal(otherRole.status, 404);
  const inventory = await srv.masterApi('/numbers');
  assert.equal(inventory.data.numbers.find((row) => row.recordId === number).companyId, company.companyId);
  const providerRoute = await srv.masterApi('/numbers/shared/route', { method: 'POST',
    body: { ...confirmation, companyId: company.companyId, versionId: drafts[0].versionId } });
  assert.equal(providerRoute.status, 409);
  assert.equal(providerRoute.data.code, 'LIVE_STORAGE_UNVERIFIED');
  assert.equal(srv.companyRegistry.liveCompanyId(), 'company-m2w');
  assert.equal(srv.dials(), 0);
});

test('platform usage, feature gates, workspace suspension and audit use persisted tenant data', async (t) => {
  const srv = await fixture(t);
  const initial = await srv.masterApi('/companies', { method: 'POST', body: onboarding() });
  assert.equal(initial.status, 201);
  const { companyId } = initial.data.company;
  assert.equal(initial.data.company.platformStatus, 'awaiting_owner');
  const accepted = await srv.api(`${base}/auth/accept-invite`, {
    method: 'POST', body: { token: initial.data.invitation.token, password }
  });
  assert.equal(accepted.status, 200);
  assert.equal(srv.companyRegistry.get(companyId).platformStatus, 'active');
  const workspace = srv.companyRegistry.storeFor(companyId);
  const agentId = (await workspace.listAgents())[0].agentId;
  const now = new Date().toISOString();
  await workspace.recordOrUpdateCall({ callId: 'test-real-attempt', channel: 'samvaad_outbound', direction: 'outbound',
    status: 'active', startedAt: now, durationSeconds: 90, agentId, userPhoneNumber: '+12025550121', transcriptText: 'PRIVATE FIXTURE TEXT' });
  await workspace.recordOrUpdateCall({ callId: 'test-browser-only', channel: 'browser_mic', durationSeconds: 200, startedAt: now });
  await workspace.recordOrUpdateCall({ callId: 'test-demo-only', channel: 'samvaad_outbound', durationSeconds: 120, startedAt: now, isSample: true });
  const monitor = await srv.masterApi('/calls/live');
  assert.equal(monitor.status, 200);
  assert.deepEqual(monitor.data.calls.map((call) => call.id), ['test-real-attempt']);
  assert.doesNotMatch(JSON.stringify(monitor.data), /12025550121|PRIVATE FIXTURE TEXT|userPhoneNumber|transcript/);
  const overview = await srv.masterApi('/overview');
  assert.equal(overview.data.metrics.totalCalls, 1);
  assert.equal(overview.data.metrics.callMinutes, 1.5);

  for (const endpoint of ['/plans', '/billing', '/revenue']) {
    assert.equal((await srv.masterApi(endpoint)).status, 404);
  }
  const usage = await srv.masterApi(`/usage?companyId=${companyId}`);
  assert.equal(usage.data.usage[0].callAttempts, 1);
  assert.equal(usage.data.usage[0].measuredMinutes, 1.5);
  assert.equal(Object.hasOwn(usage.data.usage[0], 'billableMinutes'), false);

  const apiCall = (endpoint) => srv.api(endpoint, { token: srv.crm(srv.master), company: companyId });
  const features = await srv.masterApi(`/features/${encodeURIComponent(`company:${companyId}`)}`, { method: 'PUT',
    body: { ...confirmation, expectedRevision: 0, flags: { advancedAnalytics: false, aiCalling: false } } });
  assert.equal(features.status, 200);
  assert.equal((await apiCall('/api/analytics/overview')).data.code, 'PLATFORM_FEATURE_DISABLED');
  assert.equal((await apiCall('/api/leads')).status, 200);
  const queued = await workspace.createCampaign({ name: 'Isolated scheduled campaign', status: 'scheduled', agentId, scheduledAt: now });
  const paused = await srv.masterApi(`/companies/${companyId}/status`, { method: 'POST',
    body: { ...confirmation, status: 'suspended' } });
  assert.equal(paused.data.pausedCampaigns, 1);
  assert.equal((await apiCall('/api/leads')).data.code, 'COMPANY_INACTIVE');
  await srv.queue.tickOnce();
  assert.equal(srv.dials(), 0);
  assert.equal((await workspace.getCampaign(queued.campaignId)).status, 'paused');
  assert.equal((await srv.masterApi(`/companies/${companyId}/status`, { method: 'POST', body: { ...confirmation, status: 'active' } })).status, 200);
  assert.equal((await workspace.getCampaign(queued.campaignId)).status, 'paused');

  const snapshot = await srv.masterApi(`/companies/${companyId}/backup`, { method: 'POST', body: confirmation });
  assert.equal(snapshot.status, 201);
  const backups = await srv.masterApi('/backups');
  assert.ok(backups.data.backups.some((row) => row.id === snapshot.data.backup.id && row.sizeBytes > 0));
  const log = await srv.masterApi('/audit');
  assert.equal(log.data.integrityVerified, true);
  assert.ok(log.data.entries.some((row) => row.action === 'companies.suspended' && row.companyId === companyId));
});

test('support access expires or closes, replies exclude notes, and notices respect workspace targeting', async (t) => {
  const srv = await fixture(t);
  const { data: initial } = await srv.masterApi('/companies', { method: 'POST', body: onboarding() });
  const companyId = initial.company.companyId;
  const { data: accepted } = await srv.api(`${base}/auth/accept-invite`, { method: 'POST', body: { token: initial.invitation.token, password } });
  const create = await srv.api('/api/support/tickets', { token: accepted.token, company: companyId, method: 'POST',
    body: { subject: 'Test provider issue', category: 'technical', priority: 'normal', message: 'This is a fixture support message.' } });
  assert.equal(create.status, 201, JSON.stringify(create.data));
  const ticketId = create.data.ticket.recordId;
  const note = await srv.masterApi(`/tickets/${ticketId}`, { method: 'PATCH',
    body: { action: 'note', text: 'Internal-only fixture note', expectedRevision: 1 } });
  assert.equal(note.status, 200);
  const reply = await srv.masterApi(`/tickets/${ticketId}`, { method: 'PATCH',
    body: { action: 'reply', text: 'Visible fixture response', expectedRevision: 2 } });
  assert.equal(reply.status, 200);
  const list = await srv.api('/api/support/tickets', { token: accepted.token, company: companyId });
  assert.equal(list.status, 200);
  assert.match(JSON.stringify(list.data.tickets), /Visible fixture response/);
  assert.doesNotMatch(JSON.stringify(list.data), /Internal-only fixture note/);
  const announce = await srv.masterApi('/announcements', { method: 'POST', body: {
    title: 'Workspace-only service update', message: 'Visible to the owner of this fixture workspace.', status: 'published',
    type: 'service', companyIds: [companyId], roles: ['owner'], confirm: true, expectedRevision: 0
  } });
  assert.equal(announce.status, 201);
  const notices = await srv.api('/api/notifications', { token: accepted.token, company: companyId });
  assert.match(JSON.stringify(notices.data.notifications), /Workspace-only service update/);
  assert.match(JSON.stringify(notices.data.notifications), /Support reply/);
  const unrelated = await srv.api('/api/notifications', { token: srv.crm(srv.ordinary), company: 'company-m2w' });
  assert.doesNotMatch(JSON.stringify(unrelated.data.notifications), /Workspace-only service update|Internal-only fixture note/);

  const supportLogin = await srv.login(srv.support);
  const session = await srv.masterApi('/support-sessions', { method: 'POST', token: supportLogin.data.token,
    body: { companyId, reason: 'Review the fixture workspace status' } });
  assert.equal(session.status, 201);
  const supportPath = `/support-sessions/${session.data.session.id}`;
  assert.equal((await srv.masterApi(supportPath)).status, 404);
  const visible = await srv.masterApi(supportPath, { token: supportLogin.data.token });
  assert.equal(visible.status, 200);
  assert.equal(visible.data.companyId, companyId);
  assert.doesNotMatch(JSON.stringify(visible.data), /owner@fixture|Internal-only fixture note/);
  await srv.masterApi(`${supportPath}/exit`, { token: supportLogin.data.token, method: 'POST' });
  assert.equal((await srv.masterApi(supportPath, { token: supportLogin.data.token })).status, 410);
});

test('queue retries revalidate DNC and only return eligible failed attempts to a paused queue', async (t) => {
  const srv = await fixture(t);
  await srv.companyRegistry.refresh(true);
  const companyId = 'company-m2w';
  await srv.companyRegistry.patchRecord(companyId, (row) => ({ settings: {
    ...row.settings, callingHours: { timezone: 'UTC', start: '00:00', end: '23:59',
      workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] }
  } }));
  const companyStore = srv.companyRegistry.storeFor(companyId);
  const blockedLead = await companyStore.createLead({
    name: 'Do Not Call fixture', phone: '+12025550122', consentBasis: 'Website opt-in fixture', doNotCall: true
  });
  const allowedLead = await companyStore.createLead({
    name: 'Consenting fixture', phone: '+12025550123', consentBasis: 'Website opt-in fixture'
  });
  const agentId = (await companyStore.listAgents())[0].agentId;
  const campaign = await companyStore.createCampaign({ name: 'Fixture paused queue', agentId, status: 'paused', maxRetries: 2 });
  const queued = [];
  for (const lead of [blockedLead, allowedLead]) {
    const callId = `retry-call-${lead.leadId}`;
    await companyStore.recordOrUpdateCall({ callId, status: 'no_answer', direction: 'outbound', channel: 'samvaad_outbound',
      startedAt: new Date().toISOString(), agentId });
    queued.push({ itemId: `retry-item-${lead.leadId}`, campaignId: campaign.campaignId, leadId: lead.leadId,
      leadPhone: lead.phone, status: 'failed', attempts: 1, callId });
  }
  await companyStore.replaceCampaignQueue(campaign.campaignId, queued);
  const retry = (itemId) => srv.masterApi(`/companies/${companyId}/queues/${campaign.campaignId}`, { method: 'POST',
    body: { ...confirmation, action: 'retry', itemId } });
  const blocked = await retry(queued[0].itemId);
  assert.equal(blocked.status, 409, JSON.stringify(blocked.data));
  assert.equal(blocked.data.code, 'RETRY_CONTACT_BLOCKED');
  assert.equal((await companyStore.listQueueItems(campaign.campaignId)).find((row) => row.itemId === queued[0].itemId).status, 'failed');
  const passed = await retry(queued[1].itemId);
  assert.equal(passed.status, 200, JSON.stringify(passed.data));
  assert.equal(passed.data.status, 'queued');
  assert.equal((await companyStore.getCampaign(campaign.campaignId)).status, 'paused');
  assert.equal(srv.dials(), 0);
});

test('shared line changes use one persistent lease and release it after failure', async (t) => {
  const srv = await fixture(t);
  let enter;
  let release;
  const entered = new Promise((resolve) => { enter = resolve; });
  const resume = new Promise((resolve) => { release = resolve; });
  const first = withSharedLineLease(srv.store, async () => {
    enter();
    await resume;
    throw new Error('fixture provider failure');
  });
  await entered;
  const second = withSharedLineLease(srv.store, () => assert.fail('Concurrent routing work must wait for a new request'));
  await assert.rejects(second, { code: 'SHARED_LINE_BUSY' });
  release();
  await assert.rejects(first, /fixture provider failure/);
  assert.equal(await withSharedLineLease(srv.store, () => 'released'), 'released');
});
