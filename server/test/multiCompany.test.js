import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';
import { signAuthToken } from '../src/middleware/auth.js';
import { runCompanyRebrandMigration, loadMapping } from '../src/db/migrations/001_rebrand_companies.js';
import { runLegacyHistoryArchive } from '../src/db/migrations/003_archive_legacy_company_history.js';
import { LEGACY_ARCHIVE_COMPANY_ID } from '../src/db/companies.js';
import { approveVersion, generateScriptBundle } from '../src/services/scriptEngine.js';

const OOPS_COMPANY_ID = 'company-oops-we-did-it-2f99dd6d';

async function createServer(overrides = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'multi-company-test-'));
  const config = {
    nodeEnv: 'test', bypassWorkspaceAdminForLegacyTests: true, isProd: false, host: '127.0.0.1', port: 0, clientOrigin: 'http://localhost:5173',
    sarvamApiKey: '', mongodbUri: '', redisUrl: '', jwtSecret: 'test-jwt-secret-key-minimum-32-chars!!',
    jwtSecretFromEnv: true, allowDevAuth: true, n8nWebhookSecret: 'x',
    samvaadExpectedAppId: 'app-test', samvaadExpectedDeploymentId: 'dep-test',
    samvaadWebhookSecret: 'test-samvaad-secret-token-32chars!!', crmLookupToken: 'test-crm-lookup-token-32chars!!',
    sarvamOrgId: 'org-test', sarvamWorkspaceId: 'ws-test', samvaadApiKey: 'test-key', sarvamAnalyticsApiKey: 'test-key',
    samvaadApiKeyVar: 'SAMVAAD_API_KEY', samvaadReplayWindowSeconds: 300, recordingsDir: path.join(tmpDir, 'recordings'),
    skipSampleSeed: true, telephonyProvider: 'sarvam_samvaad', telephonyCallerId: '+14155550100',
    sarvamAgentPhoneNumber: '+14155550100', publicWebhookBaseUrl: '', callingHoursStart: '00:00', callingHoursEnd: '23:59',
    callingHoursTimezone: 'UTC', dataRetentionDays: 90, recordingConsentRequired: true, ...overrides
  };
  const store = await createDataStore(config, { dataFilePath: path.join(tmpDir, 'db.json'), forceLocalStore: true, skipSampleSeed: true });
  const queueManager = await createCampaignQueueManager(config, store);
  const { httpServer, companyRegistry } = createApp({ config, store, queueManager, companyStoreOptions: { forceLocalStore: true }, companyDataDir: tmpDir });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  const admin = signAuthToken({ userId: 'u-admin', role: 'admin', email: 'admin@x.test' }, config);
  const call = async (route, { method = 'GET', body, token = admin, company } = {}) => {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(company ? { 'X-Company-Id': company } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  return {
    config, store, registry: companyRegistry, call, admin,
    close: async () => {
      await new Promise((resolve) => httpServer.close(resolve));
      await queueManager.close();
      await store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  };
}

const ACME_PROFILE = {
  description: 'Acme runs home-cleaning visits.',
  industry: 'Home services',
  services: [{ name: 'Deep cleaning', status: 'confirmed' }, { name: 'Sofa cleaning', status: 'confirmed' }],
  website: 'https://acme.example',
  contact: { phone: '+919800000001', hours: '9am-6pm Mon-Sat' },
  objectives: ['Book a free inspection']
};
const BETA_PROFILE = {
  description: 'Beta teaches music online.',
  industry: 'Education',
  products: ['Guitar course'],
  contact: { email: 'hello@beta.example' }
};

test('migration 001: explicit-ID rename, legacy facts quarantined, data untouched, idempotent, dry-run safe', async () => {
  const srv = await createServer();
  try {
    await srv.registry.update('company-m2w', { name: 'Legacy Co' });
    const second = await srv.registry.create({ name: 'Old Second', agentName: 'Vidhi' });
    const agentBefore = (await srv.store.listAgents())[0];
    await srv.store.updateAgent(agentBefore.agentId, { business: 'Legacy Co' });
    await srv.store.createKnowledge({ itemId: 'k-legacy', title: 'Plots', claim: 'Legacy Co sells farm plots', verificationStatus: 'verified', allowedToStateOnCall: true, project: 'Bambora Farms', category: 'faq' });
    await srv.store.createKnowledge({ itemId: 'k-other', title: 'Hours', claim: 'Open 9 to 6', verificationStatus: 'verified', allowedToStateOnCall: true, project: 'General', category: 'faq' });
    const lead = (await srv.call('/api/leads', { method: 'POST', body: { name: 'Keep Me', phone: '+919811100001' } })).data.lead;

    const mapping = { mappings: [
      { companyId: 'company-m2w', legacyName: 'M2W Realty', newName: 'Oops! We Did It' },
      { companyId: second.companyId, legacyName: 'Old Second', newName: 'Almost Done' }
    ] };

    // dry run changes nothing
    const dry = await runCompanyRebrandMigration({ registry: srv.registry, baseStore: srv.store, mapping, dryRun: true });
    assert.equal(dry.companies[0].renamed, true);
    assert.equal(srv.registry.get('company-m2w').name, 'Legacy Co');

    // unknown id aborts before touching anything
    await assert.rejects(runCompanyRebrandMigration({ registry: srv.registry, baseStore: srv.store, mapping: { mappings: [{ companyId: 'company-nope', newName: 'X' }, mapping.mappings[0]] } }), /unknown companyId/);
    assert.equal(srv.registry.get('company-m2w').name, 'Legacy Co');

    const applied = await runCompanyRebrandMigration({ registry: srv.registry, baseStore: srv.store, mapping });
    assert.deepEqual(srv.registry.list().map((c) => [c.companyId, c.name]), [['company-m2w', 'Oops! We Did It'], [second.companyId, 'Almost Done']]);
    assert.equal(applied.companies[0].agentsRelabelled, 1);
    assert.ok(srv.registry.list().every((c) => c.scriptStatus.versions >= 1), 'every company has a draft script after the migration');
    const versionsAfter = srv.registry.getRecord('company-m2w').scripts.versions.length;
    const items = await srv.store.listKnowledge();
    assert.equal(items.find((k) => k.itemId === 'k-other').verificationStatus, 'verified', 'unrelated facts untouched');
    assert.equal(items.find((k) => k.itemId === 'k-legacy').verificationStatus, 'quarantined');
    assert.equal(items.find((k) => k.itemId === 'k-legacy').allowedToStateOnCall, false);
    assert.match(items.find((k) => k.itemId === 'k-legacy').quarantineReason, /Previous status: verified/);
    // existing data preserved (same ids, same count)
    const leads = (await srv.call('/api/leads')).data.leads;
    assert.deepEqual(leads.map((l) => l.leadId), [lead.leadId]);

    // idempotent
    const again = await runCompanyRebrandMigration({ registry: srv.registry, baseStore: srv.store, mapping });
    assert.ok(again.companies.every((c) => !c.renamed && !c.agentsRelabelled && !c.factsQuarantined && !c.draftCreated));
    assert.equal(srv.registry.getRecord('company-m2w').scripts.versions.length, versionsAfter, 're-running adds no versions');
  } finally {
    await srv.close();
  }
});

test('the shipped mapping file validates all four current companies by stable ID without renaming or legacy relabeling', () => {
  const mapping = loadMapping();
  assert.deepEqual(mapping.mappings.map((m) => [m.companyId, m.newName]), [
    ['company-m2w', 'M2W Realty'],
    ['company-pr-sparkz-oqdf', 'PR Sparkz'],
    ['company-oops-we-did-it-2f99dd6d', 'Oops! We Did It'],
    ['company-almost-done-e8e2cb98', 'Almost Done']
  ]);
  assert.ok(mapping.mappings.every((item) => !item.legacyName), 'the current map must not perform an unverified rebrand');
});

test('company scripts: canonical AgentScriptVersion drafts stay grounded and isolated across profile updates', async () => {
  const srv = await createServer();
  try {
    const acme = (await srv.call('/api/companies', { method: 'POST', body: { name: 'Acme Cleaning', agentName: 'Riya', profile: ACME_PROFILE } })).data.company;
    const beta = (await srv.call('/api/companies', { method: 'POST', body: { name: 'Beta Music', agentName: 'Neha', profile: BETA_PROFILE } })).data.company;

    const acmeScripts = (await srv.call(`/api/companies/${acme.companyId}/scripts`)).data;
    assert.equal(acmeScripts.versions.length, 1, 'initial draft is generated at creation');
    const v1 = acmeScripts.versions[0];
    assert.equal(v1.status, 'draft');
    const text = JSON.stringify(v1);
    assert.match(text, /Acme Cleaning/);
    assert.match(text, /Deep cleaning/);
    assert.doesNotMatch(text, /Beta Music|Guitar|M2W|Bambora|Priya/);
    assert.deepEqual(v1.warnings, [], 'a complete profile with confirmed services needs no warnings');
    assert.match(v1.systemPrompt, /Deep cleaning/i, 'confirmed services from the company profile are available to the script');
    assert.ok(!/₹|Rs\.?\s?\d|%/.test(text), 'no price or percentage invented');

    // isolation: Beta's script knows nothing about Acme
    const betaText = JSON.stringify((await srv.call(`/api/companies/${beta.companyId}/scripts`)).data.versions);
    assert.match(betaText, /Guitar course/);
    assert.doesNotMatch(betaText, /Acme|Deep cleaning/);

    // Legacy company script endpoints are read-only; edits go through the Agent Studio version store.
    assert.equal((await srv.call(`/api/companies/${acme.companyId}/scripts/${v1.versionId}/approve`, { method: 'POST' })).status, 410);
    const edit = await srv.call(`/api/companies/${acme.companyId}/scripts/${v1.versionId}`, { method: 'PATCH', body: { sections: { closing: 'x' } } });
    assert.equal(edit.status, 410);

    // Changing company information adds a draft without changing the first saved version.
    const upd = await srv.call(`/api/companies/${acme.companyId}/profile`, { method: 'PUT', body: {
      services: [
        { name: 'Deep cleaning', status: 'confirmed' },
        { name: 'Sofa cleaning', status: 'confirmed' },
        { name: 'Window cleaning', status: 'proposed' }
      ]
    } });
    assert.equal(upd.status, 200);
    const after = (await srv.call(`/api/companies/${acme.companyId}/scripts`)).data;
    assert.equal(after.versions.length, 2);
    const draft = after.versions.find((v) => v.status === 'draft');
    assert.doesNotMatch(draft.sections.outboundGreeting, /Window cleaning/, 'proposed services stay out of customer greetings');
    assert.match(draft.systemPrompt, /NOT yet confirmed — never mention or imply: Window cleaning/);
    assert.match(JSON.stringify(after.versions.find((v) => v.versionId === v1.versionId)), /Deep cleaning/);

    const confirmed = await srv.call(`/api/companies/${acme.companyId}/profile`, { method: 'PUT', body: {
      services: [
        { name: 'Deep cleaning', status: 'confirmed' },
        { name: 'Sofa cleaning', status: 'confirmed' },
        { name: 'Window cleaning', status: 'confirmed' }
      ]
    } });
    assert.equal(confirmed.status, 200);
    const final = (await srv.call(`/api/companies/${acme.companyId}/scripts`)).data.versions;
    assert.ok(final.some((version) => version.status === 'draft' && /Window cleaning/.test(version.systemPrompt)));
  } finally {
    await srv.close();
  }
});

test('approved facts only: unverified / quarantined knowledge never enters a script', () => {
  const bundle = generateScriptBundle({
    company: { name: 'Acme', agentName: 'Riya' },
    profile: ACME_PROFILE,
    knowledge: [
      { itemId: 'a', title: 'Visit fee', claim: 'The inspection is free', verificationStatus: 'verified', allowedToStateOnCall: true },
      { itemId: 'b', title: 'Discount', claim: 'Everything is 50% off', verificationStatus: 'unverified', allowedToStateOnCall: false },
      { itemId: 'c', title: 'Legacy', claim: 'Old brand claim', verificationStatus: 'quarantined', allowedToStateOnCall: false }
    ]
  });
  const text = JSON.stringify(bundle);
  assert.match(text, /inspection is free/);
  assert.doesNotMatch(text, /50% off|Old brand claim/);
  assert.deepEqual(bundle.groundedFacts, ['a']);
});

test('server-side company authorization: a user restricted to one company cannot open another, even with the header', async () => {
  const srv = await createServer();
  try {
    const acme = (await srv.call('/api/companies', { method: 'POST', body: { name: 'Acme Cleaning', profile: ACME_PROFILE } })).data.company;
    const beta = (await srv.call('/api/companies', { method: 'POST', body: { name: 'Beta Music', profile: BETA_PROFILE } })).data.company;
    const user = await srv.store.createUser({ userId: 'u-mgr', email: 'mgr@x.test', name: 'Mgr', role: 'manager', passwordHash: 'x', companyAccess: [acme.companyId] });
    const token = signAuthToken(user, srv.config);

    await srv.call('/api/leads', { method: 'POST', body: { name: 'Acme Lead', phone: '+919811100011' }, company: acme.companyId });
    await srv.call('/api/leads', { method: 'POST', body: { name: 'Beta Lead', phone: '+919811100012' }, company: beta.companyId });

    const own = await srv.call('/api/leads', { token, company: acme.companyId });
    assert.equal(own.status, 200);
    assert.deepEqual(own.data.leads.map((l) => l.name), ['Acme Lead']);
    const other = await srv.call('/api/leads', { token, company: beta.companyId });
    assert.equal(other.status, 403);
    assert.equal(other.data.code, 'COMPANY_FORBIDDEN');
    // default company is also off-limits and no data leaks
    assert.equal((await srv.call('/api/leads', { token, company: 'company-m2w' })).status, 403);
    // the company list only shows allowed companies and hides provider config
    const list = await srv.call('/api/companies', { token, company: acme.companyId });
    assert.deepEqual(list.data.companies.map((c) => c.companyId), [acme.companyId]);
    assert.equal(list.data.companies[0].profile.provider, undefined);
    const acmeSettings = await srv.call('/api/settings', { token, company: acme.companyId });
    assert.equal(acmeSettings.data.settings.businessProfile.businessName, 'Acme Cleaning');
    assert.equal(acmeSettings.data.settings.companyId, acme.companyId);
    assert.equal(acmeSettings.data.settings.companies, undefined, 'settings must not expose the global company registry');
    const acmeUsage = await srv.call(`/api/companies/${acme.companyId}/usage`, { token, company: acme.companyId });
    assert.equal(acmeUsage.status, 200);
    assert.equal(acmeUsage.data.usage.leads, 1);
    assert.equal(acmeUsage.data.usage.subscription.status, 'not_configured');
    assert.equal((await srv.call(`/api/companies/${beta.companyId}/usage`, { token, company: beta.companyId })).status, 403);
    // Managers may edit workspace configuration and create a local script draft, but cannot publish or edit billing.
    assert.equal((await srv.call(`/api/companies/${acme.companyId}/profile`, { method: 'PUT', token, body: { industry: 'x' } })).status, 200);
    assert.equal((await srv.call(`/api/companies/${acme.companyId}/scripts/generate`, { method: 'POST', token, body: {} })).status, 201);
    assert.equal((await srv.call(`/api/companies/${acme.companyId}/subscription`, { method: 'PATCH', token, body: { plan: 'growth', status: 'active' } })).status, 404);
    assert.equal((await srv.call(`/api/companies/${acme.companyId}/access`, { token })).status, 403, 'only owners and company admins can manage team roles');
    assert.equal((await srv.call(`/api/companies/${beta.companyId}/usage`, { token })).status, 403, 'company path cannot bypass tenant membership when no header is supplied');
    // admins can grant access and it is enforced immediately
    assert.equal((await srv.call(`/api/companies/${beta.companyId}/access`, { method: 'PUT', body: { email: 'mgr@x.test', grant: true } })).status, 200);
    assert.equal((await srv.call('/api/leads', { token, company: beta.companyId })).status, 200);
    assert.equal((await srv.call(`/api/companies/${acme.companyId}/subscription`, { method: 'PATCH', body: { plan: 'growth', status: 'active', billingCycle: 'annual', monthlyCallLimit: 2000 } })).status, 404,
      'subscription management is not exposed in the customer workspace API');
  } finally {
    await srv.close();
  }
});

test('company roles: owner manages membership, viewer is read-only, and last owner is protected', async () => {
  const srv = await createServer();
  try {
    const company = (await srv.call('/api/companies', { method: 'POST', body: { name: 'Role Test Co', profile: ACME_PROFILE } })).data.company;
    const owner = await srv.store.createUser({
      userId: 'u-company-owner', email: 'owner@roles.test', name: 'Owner', role: 'agent', passwordHash: 'x',
      companyAccess: [company.companyId], companyRoles: { [company.companyId]: 'owner' }
    });
    const viewer = await srv.store.createUser({
      userId: 'u-company-viewer', email: 'viewer@roles.test', name: 'Viewer', role: 'agent', passwordHash: 'x',
      companyAccess: [company.companyId], companyRoles: { [company.companyId]: 'viewer' }
    });
    const ownerToken = signAuthToken(owner, srv.config);
    const viewerToken = signAuthToken(viewer, srv.config);

    const firstNotifications = await srv.call('/api/notifications', { token: ownerToken, company: company.companyId });
    const storageAlert = firstNotifications.data.notifications.find((item) => item.id === 'db-local-backup');
    assert.ok(storageAlert, 'database state alert is sourced from current storage health');
    assert.equal(storageAlert.isRead, false);
    assert.equal((await srv.call('/api/notifications/read', {
      method: 'PATCH', token: ownerToken, company: company.companyId, body: { ids: [storageAlert.id], read: true }
    })).status, 200);
    const reread = await srv.call('/api/notifications', { token: ownerToken, company: company.companyId });
    assert.equal(reread.data.notifications.find((item) => item.id === storageAlert.id).isRead, true);

    const secondCompany = await srv.registry.create({ name: 'Notification Scope Co', profile: ACME_PROFILE });
    await srv.store.updateUser(owner.userId, {
      companyAccess: [company.companyId, secondCompany.companyId],
      companyRoles: { [company.companyId]: 'owner', [secondCompany.companyId]: 'viewer' }
    });
    const otherTenantNotifications = await srv.call('/api/notifications', { token: ownerToken, company: secondCompany.companyId });
    assert.equal(otherTenantNotifications.data.notifications.find((item) => item.id === storageAlert.id).isRead, false, 'notification read state is isolated by company');

    const companyList = await srv.call('/api/companies', { token: ownerToken, company: company.companyId });
    assert.equal(companyList.data.active.accessRole, 'owner');
    assert.equal((await srv.call(`/api/companies/${company.companyId}/access`, { token: ownerToken })).status, 200);
    assert.equal((await srv.call(`/api/companies/${company.companyId}/access`, {
      method: 'PUT', token: ownerToken, body: { email: 'viewer@roles.test', role: 'sales_executive' }
    })).data.role, 'sales_executive');
    assert.equal((await srv.call(`/api/companies/${company.companyId}/profile`, {
      method: 'PUT', token: viewerToken, body: { industry: 'Unauthorised edit' }
    })).status, 403, 'sales executives cannot edit company configuration');
    assert.equal((await srv.call(`/api/companies/${company.companyId}/access`, {
      method: 'PUT', token: ownerToken, body: { email: 'viewer@roles.test', role: 'viewer' }
    })).data.role, 'viewer');

    const leads = await srv.call('/api/leads', { token: viewerToken, company: company.companyId });
    assert.equal(leads.status, 200);
    const createLead = await srv.call('/api/leads', {
      method: 'POST', token: viewerToken, company: company.companyId, body: { name: 'Read Only', phone: '+919811100055' }
    });
    assert.equal(createLead.status, 403);
    assert.equal(createLead.data.code, 'ROLE_FORBIDDEN');
    assert.equal((await srv.call(`/api/companies/${company.companyId}/access`, { token: viewerToken })).status, 403);
    assert.equal((await srv.call(`/api/companies/${company.companyId}/subscription`, {
      method: 'PATCH', token: ownerToken, body: { plan: 'growth', status: 'active' }
    })).status, 404, 'subscription management is not exposed in the customer workspace API');

    const lastOwner = await srv.call(`/api/companies/${company.companyId}/access`, {
      method: 'PUT', token: ownerToken, body: { email: 'owner@roles.test', role: null }
    });
    assert.equal(lastOwner.status, 409);
    assert.equal(lastOwner.data.code, 'LAST_COMPANY_OWNER');
  } finally {
    await srv.close();
  }
});

test('legacy history archive backs up and preserves tenant records and consent before resetting active workspace', async () => {
  const srv = await createServer();
  const backupDir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'tenant-archive-test-')), 'backups');
  try {
    await srv.store.updateSettings({
      companies: [{ companyId: OOPS_COMPANY_ID, name: 'Oops! We Did It', agentName: 'Priya', profile: { industry: 'Software Development' } }],
      liveCompanyId: OOPS_COMPANY_ID
    });
    await srv.registry.refresh(true);
    const sourceStore = srv.registry.storeFor(OOPS_COMPANY_ID);
    const lead = (await srv.call('/api/leads', { method: 'POST', company: OOPS_COMPANY_ID, body: { name: 'Historical Contact', phone: '+919811100019', consentBasis: 'documented' } })).data.lead;
    const call = (await sourceStore.recordOrUpdateCall({
      callId: 'call-historical-1', interactionId: 'interaction-historical-1', leadId: lead.leadId,
      direction: 'inbound', channel: 'samvaad_inbound', status: 'completed', startedAt: '2025-05-01T10:00:00.000Z',
      userPhoneNumber: '+919811100019', durationSeconds: 74, transcriptText: 'Original historical transcript.'
    })).call;
    await sourceStore.upsertTranscript({
      transcriptId: 'transcript-historical-1', callId: call.callId, interactionId: call.interactionId,
      fullText: 'Original historical transcript.', createdAt: '2025-05-01T10:01:00.000Z'
    });
    await sourceStore.upsertRecording({
      recordingId: 'recording-historical-1', callId: call.callId, interactionId: call.interactionId,
      status: 'stored', storagePath: 'historical/call.wav', consentGranted: true, consentBasis: 'explicit_caller_consent'
    });
    await sourceStore.createAppointment({
      appointmentId: 'appointment-historical-1', leadId: lead.leadId, leadName: lead.name,
      leadPhone: lead.phone, requestedTime: '2025-05-02 11:00', sourceCallId: call.callId
    });
    await sourceStore.appendOutboundPermission('+919811100019', '', {
      decisionId: 'permission-historical-1', action: 'confirmed', recordedAt: '2025-05-01T10:00:00.000Z',
      recordedBy: 'historical-agent', purpose: 'Customer requested an appointment follow-up',
      source: 'recorded_call', reference: 'interaction-historical-1', occurredAt: '2025-05-01T10:00:00.000Z', reviewedRestrictions: []
    });

    const before = await sourceStore.exportTenantDataSnapshot();
    const beforeCounts = Object.fromEntries(Object.entries(before).map(([key, rows]) => [key, rows.length]));
    const dry = await runLegacyHistoryArchive({ registry: srv.registry, baseStore: srv.store, mapping: loadMapping(), sourceCompanyId: OOPS_COMPANY_ID, dryRun: true, backupDir });
    assert.equal(dry.dryRun, true);
    assert.equal((await sourceStore.listLeads()).length, 1, 'dry run cannot alter the active tenant');

    const archived = await runLegacyHistoryArchive({ registry: srv.registry, baseStore: srv.store, mapping: loadMapping(), sourceCompanyId: OOPS_COMPANY_ID, backupDir });
    assert.equal(archived.activeCompanyReset, true);
    assert.deepEqual(archived.counts, beforeCounts);
    assert.equal((await sourceStore.listLeads()).length, 0, 'unrelated contacts are removed from the active workspace');
    assert.equal((await sourceStore.listCalls()).length, 0);
    assert.equal((await sourceStore.readOutboundContactRecords({ requireCurrent: false })).permissions.length, 0);

    const archive = srv.registry.storeFor(LEGACY_ARCHIVE_COMPANY_ID);
    const after = await archive.exportTenantDataSnapshot();
    assert.deepEqual(after, before, 'archive copy preserves record IDs, transcript, recording, appointment and consent content');
    assert.equal((await archive.readOutboundContactRecords({ requireCurrent: false })).permissions[0].history[0].decisionId, 'permission-historical-1');
    const archiveRead = await srv.call('/api/leads', { company: LEGACY_ARCHIVE_COMPANY_ID });
    assert.equal(archiveRead.status, 200);
    assert.equal(archiveRead.data.leads[0].leadId, lead.leadId);
    const archiveWrite = await srv.call('/api/leads', { method: 'POST', company: LEGACY_ARCHIVE_COMPANY_ID, body: { name: 'No Write', phone: '+919811100020' } });
    assert.equal(archiveWrite.status, 409);
    assert.equal(archiveWrite.data.code, 'COMPANY_READ_ONLY');

    const nonAdmin = await srv.store.createUser({ userId: 'u-archive', email: 'archive@x.test', name: 'Archive User', role: 'agent', passwordHash: 'x', companyAccess: [LEGACY_ARCHIVE_COMPANY_ID] });
    const nonAdminToken = signAuthToken(nonAdmin, srv.config);
    assert.equal((await srv.call('/api/leads', { token: nonAdminToken, company: LEGACY_ARCHIVE_COMPANY_ID })).status, 403);
    const rerun = await runLegacyHistoryArchive({ registry: srv.registry, baseStore: srv.store, mapping: loadMapping(), sourceCompanyId: OOPS_COMPANY_ID, backupDir });
    assert.equal(rerun.alreadyApplied, true, 'completed migration reruns verify the archive without changing records');
  } finally {
    await srv.close();
    await fs.rm(path.dirname(backupDir), { recursive: true, force: true });
  }
});

test('provider verification cannot report live calling ready without verified database storage', async () => {
  const srv = await createServer({ nodeEnv: 'development' });
  try {
    await srv.store.createUser({ userId: 'u-admin', email: 'admin@x.test', name: 'Admin', role: 'admin', passwordHash: 'x' });
    await srv.store.updateSettings({
      sarvamVoiceStatus: {
        verified: true,
        appId: srv.config.samvaadExpectedAppId,
        deploymentId: srv.config.samvaadExpectedDeploymentId,
        connectionId: 'connection-test',
        appVersion: 5,
        outboundReady: true,
        deploymentStatus: 'active',
        isPhoneMatched: true
      }
    });
    const status = await srv.call('/api/telephony/status');
    assert.equal(status.data.providerVerified, true);
    assert.equal(status.data.databaseReady, false);
    assert.equal(status.data.telephonyReady, false);
    assert.match(status.data.databaseBlocker, /MongoDB storage is unavailable/);

    const dial = await srv.call('/api/telephony/outbound', {
      method: 'POST', body: { phone: '+919811100029' }
    });
    assert.equal(dial.status, 503);
    assert.equal(dial.data.code, 'DATABASE_UNAVAILABLE');
  } finally {
    await srv.close();
  }
});

test('new company onboarding: profile validated, secrets refused, draft generated, no calls started, readiness reports exact blockers', async () => {
  const originalFetch = global.fetch;
  const external = [];
  const srv = await createServer();
  try {
    global.fetch = async (url, init = {}) => {
      if (String(url).startsWith('http://127.0.0.1:')) return originalFetch(url, init);
      external.push(String(url));
      return new Response('{}', { status: 500 });
    };
    const bad = await srv.call('/api/companies', { method: 'POST', body: { name: 'Gamma', profile: { provider: { apiKeyEnvVar: 'sk_live_abc123secret' } } } });
    assert.equal(bad.status, 400, 'a raw key-looking value is rejected: only env var NAMES are accepted');
    assert.equal((await srv.call('/api/companies', { method: 'POST', body: { name: 'Gamma', profile: { website: 'javascript:alert(1)' } } })).status, 400);
    assert.equal((await srv.call('/api/companies', { method: 'POST', body: { name: 'Gamma', profile: { bogus: 1 } } })).status, 400, 'unknown fields rejected');

    const gamma = (await srv.call('/api/companies', { method: 'POST', body: { name: 'Gamma Test', agentName: 'Tara', profile: ACME_PROFILE } })).data.company;
    assert.equal(gamma.scriptStatus.versions, 1);
    assert.equal(gamma.isLive, false);
    assert.equal((await srv.call('/api/calls', { company: gamma.companyId })).data.calls.length, 0);
    assert.equal((await srv.call('/api/campaigns', { company: gamma.companyId })).data.campaigns?.length ?? 0, 0);
    assert.deepEqual(external, [], 'creating a company makes no provider/outbound request');

    const ready = (await srv.call(`/api/companies/${gamma.companyId}/readiness`)).data;
    assert.equal(ready.provider.ready, false);
    assert.match(ready.provider.blockers.join(' '), /does not own the shared phone line/);
    assert.equal(ready.profile.complete, true);

    // dedicated provider without credentials/env var: exact blockers, never "ready"
    await srv.call(`/api/companies/${gamma.companyId}/profile`, { method: 'PUT', body: { provider: { apiKeyEnvVar: 'GAMMA_KEY_NOT_SET', callingNumber: '+919800000009' } } });
    const ready2 = (await srv.call(`/api/companies/${gamma.companyId}/readiness`)).data;
    assert.equal(ready2.provider.mode, 'dedicated');
    assert.equal(ready2.provider.ready, false);
    assert.match(ready2.provider.blockers.join(' '), /GAMMA_KEY_NOT_SET is not set/);

    // outbound for a non-live company is refused before any provider call
    const blocked = await srv.call('/api/telephony/outbound', { method: 'POST', body: { phone: '+919811100099' }, company: gamma.companyId });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.data.code, 'COMPANY_SCRIPT_NOT_APPROVED');
    assert.deepEqual(external, []);
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('call context: a live company with an unroutable dedicated provider is refused with the exact blocker; no provider request is made', async () => {
  const originalFetch = global.fetch;
  const external = [];
  const srv = await createServer();
  try {
    global.fetch = async (url, init = {}) => {
      if (String(url).startsWith('http://127.0.0.1:')) return originalFetch(url, init);
      external.push(String(url));
      return new Response('{}', { status: 500 });
    };
    await srv.call('/api/companies/company-m2w/profile', { method: 'PUT', body: {
      ...ACME_PROFILE,
      provider: { apiKeyEnvVar: 'DEFAULT_CO_KEY_NOT_SET' }
    } });
    const legacyVersions = srv.registry.getRecord('company-m2w').scripts.versions;
    const draft = legacyVersions.find((version) => version.status === 'draft');
    assert.ok(draft);
    await srv.registry.patchRecord('company-m2w', (record) => ({ scripts: approveVersion(record.scripts, draft.versionId, 'test') }));
    const res = await srv.call('/api/telephony/outbound', { method: 'POST', body: { phone: '+919811100098' } });
    assert.equal(res.status, 409);
    assert.equal(res.data.code, 'COMPANY_PROVIDER_NOT_ROUTABLE');
    assert.match(res.data.error, /provider configuration is incomplete/);
    assert.deepEqual(external, []);
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('campaigns are per company: each company only sees and dials its own', async () => {
  const srv = await createServer();
  try {
    const acme = (await srv.call('/api/companies', { method: 'POST', body: { name: 'Acme Cleaning', profile: ACME_PROFILE } })).data.company;
    const created = await srv.call('/api/campaigns', { method: 'POST', body: { name: 'Acme Spring', agentId: (await srv.call('/api/agents', { company: acme.companyId })).data.agents[0].agentId, leadIds: [] }, company: acme.companyId });
    assert.notEqual(created.status, 409, 'non-default companies are no longer blocked from campaign management');
    const defaultList = (await srv.call('/api/campaigns')).data.campaigns || [];
    assert.ok(!defaultList.some((c) => c.name === 'Acme Spring'), 'no cross-company campaign leakage');
  } finally {
    await srv.close();
  }
});
