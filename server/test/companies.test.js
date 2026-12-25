import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';
import { signAuthToken } from '../src/middleware/auth.js';
import { approveVersion, generateScriptBundle } from '../src/services/scriptEngine.js';

async function createServer(overrides = {}, { reuse = '' } = {}) {
  const tmpDir = reuse || await fs.mkdtemp(path.join(os.tmpdir(), 'm2w-company-test-'));
  const config = {
    nodeEnv: 'test', bypassWorkspaceAdminForLegacyTests: true, isProd: false, host: '127.0.0.1', port: 0, clientOrigin: 'http://localhost:5173',
    sarvamApiKey: '', mongodbUri: '', redisUrl: '', jwtSecret: 'test-jwt-secret-key-minimum-32-chars!!',
    jwtSecretFromEnv: true, allowDevAuth: true, n8nWebhookSecret: 'x',
    samvaadExpectedAppId: 'app-test-voice-001', samvaadExpectedDeploymentId: 'deployment-test-001',
    samvaadWebhookSecret: 'test-samvaad-secret-token-32chars!!', crmLookupToken: 'test-crm-lookup-token-32chars!!',
    sarvamOrgId: 'org-test', sarvamWorkspaceId: 'ws-test', samvaadApiKey: 'test-analytics-key', sarvamAnalyticsApiKey: 'test-analytics-key',
    samvaadApiKeyVar: 'SAMVAAD_API_KEY', samvaadReplayWindowSeconds: 300, recordingsDir: path.join(tmpDir, 'recordings'),
    skipSampleSeed: true, telephonyProvider: 'sarvam_samvaad', telephonyCallerId: '+14155550100',
    sarvamAgentPhoneNumber: '+14155550100', publicWebhookBaseUrl: '', callingHoursStart: '00:00', callingHoursEnd: '23:59',
    callingHoursTimezone: 'UTC', dataRetentionDays: 90, recordingConsentRequired: true, ...overrides
  };
  const store = await createDataStore(config, { dataFilePath: path.join(tmpDir, 'db.json'), forceLocalStore: true, skipSampleSeed: true });
  const queueManager = await createCampaignQueueManager(config, store);
  const { httpServer, companyRegistry, scopedStore } = createApp({ config, store, queueManager, companyStoreOptions: { forceLocalStore: true }, companyDataDir: tmpDir });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  const admin = signAuthToken({ userId: 'u-admin', role: 'admin', email: 'a@x.test' }, config);
  const agent = signAuthToken({ userId: 'u-agent', role: 'agent' }, config);
  const call = async (route, { method = 'GET', body, token = admin, company } = {}) => {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(company ? { 'X-Company-Id': company } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  return {
    baseUrl, config, store, tmpDir, admin, agent, call, registry: companyRegistry, scoped: scopedStore,
    close: async ({ cleanup = true } = {}) => {
      await new Promise((resolve) => httpServer.close(resolve));
      await queueManager.close();
      await store.close();
      if (cleanup) await fs.rm(tmpDir, { recursive: true, force: true });
    }
  };
}

test('companies: default is M2W; admins add a company with its own blank agent; agents cannot add', async () => {
  const srv = await createServer();
  try {
    const first = await srv.call('/api/companies');
    assert.equal(first.status, 200);
    assert.equal(first.data.companies.length, 1);
    assert.equal(first.data.active.name, 'Your Company'); // neutral default; real names come from the persisted record
    assert.equal(first.data.active.agentName, 'Priya');
    assert.equal(first.data.active.isLive, true);

    assert.equal((await srv.call('/api/companies', { method: 'POST', token: srv.agent, body: { name: 'Acme Marketing' } })).status, 403);
    const created = await srv.call('/api/companies', { method: 'POST', body: { name: 'Acme Marketing', agentName: 'Riya' } });
    assert.equal(created.status, 201);
    assert.equal((await srv.call('/api/companies', { method: 'POST', body: { name: 'acme marketing' } })).status, 409);
    const acme = created.data.company;
    assert.equal(acme.isLive, false);

    const agents = await srv.call('/api/agents', { company: acme.companyId });
    assert.equal(agents.data.agents.length, 1);
    assert.match(agents.data.agents[0].systemPrompt, /Riya/);
    assert.doesNotMatch(JSON.stringify(agents.data.agents), /Bambora|M2W|एम टू/);
  } finally {
    await srv.close();
  }
});

test('companies: leads, calls and DNC are isolated per company; users and auth stay global', async () => {
  const srv = await createServer();
  try {
    const acme = (await srv.call('/api/companies', { method: 'POST', body: {
      name: 'Acme Marketing', agentName: 'Riya',
      profile: {
        industry: 'Marketing',
        description: 'Acme Marketing helps local companies plan digital campaigns.',
        services: [{ name: 'Campaign Strategy', status: 'confirmed' }],
        contact: { email: 'hello@acme.test' }
      }
    } })).data.company;
    const scriptVersions = (await srv.call(`/api/companies/${acme.companyId}/scripts`, { company: acme.companyId })).data.versions || [];
    const draft = scriptVersions.find((version) => version.status === 'draft');
    assert.ok(draft);
    await srv.call(`/api/companies/${acme.companyId}/scripts/${draft.versionId}/approve`, { method: 'POST', company: acme.companyId });
    await srv.call('/api/leads', { method: 'POST', body: { name: 'M2W Buyer', phone: '+919811100001' } });
    await srv.call('/api/leads', { method: 'POST', body: { name: 'Acme Prospect', phone: '+919811100002' }, company: acme.companyId });

    const m2wLeads = (await srv.call('/api/leads')).data.leads.map((l) => l.name);
    const acmeLeads = (await srv.call('/api/leads', { company: acme.companyId })).data.leads.map((l) => l.name);
    assert.ok(m2wLeads.includes('M2W Buyer') && !m2wLeads.includes('Acme Prospect'));
    assert.deepEqual(acmeLeads, ['Acme Prospect']);

    // A DNC recorded for one company does not block the other company's own contact.
    await srv.call('/api/leads', { method: 'POST', body: { name: 'Opted out', phone: '+919811100003', doNotCall: true, consentBasis: 'Customer opted out' } });
    const m2wCheck = await srv.call('/api/telephony/outbound/eligibility', { method: 'POST', body: { phone: '+919811100003' } });
    const acmeCheck = await srv.call('/api/telephony/outbound/eligibility', { method: 'POST', body: { phone: '+919811100003' }, company: acme.companyId });
    assert.equal(m2wCheck.data.code, 'DNC_BLOCKED');
    assert.equal(acmeCheck.data.eligible, true);

    // Unknown company id is rejected, not silently treated as M2W.
    const bad = await srv.call('/api/leads', { company: 'company-nope' });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.code, 'COMPANY_NOT_FOUND');
    // Campaign management is available per company (it is no longer blocked with a 409).
    assert.notEqual((await srv.call('/api/campaigns', { method: 'POST', body: { name: 'x' }, company: acme.companyId })).status, 409);
  } finally {
    await srv.close();
  }
});

test('companies: outbound is blocked for an incomplete, unpublished company; companies survive a restart', async () => {
  const originalFetch = global.fetch;
  const sent = [];
  const first = await createServer();
  let second;
  try {
    global.fetch = async (url, init = {}) => {
      if (String(url).startsWith('http://127.0.0.1:')) return originalFetch(url, init);
      sent.push(String(url));
      return new Response('{}', { status: 500 });
    };
    const acme = (await first.call('/api/companies', { method: 'POST', body: { name: 'Acme Marketing', agentName: 'Riya' } })).data.company;
    const blocked = await first.call('/api/telephony/outbound', { method: 'POST', body: { phone: '+919811100004' }, company: acme.companyId });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.data.code, 'COMPANY_PROFILE_INCOMPLETE');
    assert.match(blocked.data.error, /Business description|Industry|product or service/);
    assert.equal(sent.length, 0, 'nothing is sent to Sarvam with the wrong company script');

    await first.call('/api/leads', { method: 'POST', body: { name: 'Persisted', phone: '+919811100005' }, company: acme.companyId });
    await first.close({ cleanup: false });

    second = await createServer({}, { reuse: first.tmpDir });
    const list = await second.call('/api/companies');
    assert.deepEqual(list.data.companies.map((c) => c.name), ['Your Company', 'Acme Marketing']);
    const leads = await second.call('/api/leads', { company: acme.companyId });
    assert.deepEqual(leads.data.leads.map((l) => l.name), ['Persisted']);
    await second.registry.setLive(acme.companyId);
    const afterLive = await second.call('/api/companies');
    assert.equal(afterLive.data.companies.find((c) => c.companyId === acme.companyId).isLive, true);
  } finally {
    global.fetch = originalFetch;
    if (second) await second.close();
    else await first.close();
  }
});

test('companies: a live company dials with its own records and provider webhooks land in the owning company', async () => {
  const originalFetch = global.fetch;
  const srv = await createServer({ sarvamAppVersion: null, sarvamConnectionId: '' });
  try {
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const deployment = {
      deployment_id: 'deployment-test-001', name: 'Inbound', app_id: 'app-test-voice-001', app_name: 'Agent', app_version: 3,
      status: 'active', phone_numbers: ['+14155550100'],
      connection_configs: [{ connection_id: 'conn-1', phone_numbers: ['+14155550100'], is_outbound_available: true }]
    };
    global.fetch = async (url, init = {}) => {
      const target = String(url);
      if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
      if (target.endsWith('/deployments')) return json({ items: [deployment] });
      if (target.includes('/deployments/')) return json(deployment);
      if (target.endsWith('/outbounds')) return json({ attempt_id: 'att-acme-1' }, 201);
      return new Response('Not Found', { status: 404 });
    };
    const acme = (await srv.call('/api/companies', { method: 'POST', body: {
      name: 'Acme Marketing', agentName: 'Riya',
      profile: {
        industry: 'Marketing',
        description: 'Acme Marketing helps local companies plan digital campaigns.',
        services: [{ name: 'Campaign Strategy', status: 'confirmed' }],
        contact: { email: 'hello@acme.test' }
      }
    } })).data.company;
    const scriptVersions = (await srv.call(`/api/companies/${acme.companyId}/scripts`, { company: acme.companyId })).data.versions || [];
    const draft = scriptVersions.find((version) => version.status === 'draft');
    assert.ok(draft);
    const legacyDraft = srv.registry.getRecord(acme.companyId).scripts.versions.find((version) => version.status === 'draft');
    await srv.registry.patchRecord(acme.companyId, (record) => ({ scripts: approveVersion(record.scripts, legacyDraft.versionId, 'test') }));
    await srv.registry.setLive(acme.companyId);

    const dial = await srv.call('/api/telephony/outbound', { method: 'POST', body: { phone: '+919811100006' }, company: acme.companyId });
    assert.equal(dial.status, 201, JSON.stringify(dial.data));
    const inAcme = (await srv.call('/api/calls?direction=outbound', { company: acme.companyId })).data.calls;
    const inM2w = (await srv.call('/api/calls?direction=outbound')).data.calls;
    assert.equal(inAcme.length, 1);
    assert.equal(inM2w.length, 0, 'the call is not recorded under M2W');

    // Completion webhook has no company header: it is routed by the attempt's owner.
    const hook = await originalFetch(`${srv.baseUrl}/api/webhooks/samvaad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-samvaad-secret': srv.config.samvaadWebhookSecret },
      body: JSON.stringify({
        attempt_id: 'att-acme-1', status: 'connected', interaction_id: '20261123/acme-1', duration: 20,
        agent_phone_number: '+14155550100',
        interaction_transcript: [{ role: 'user', en_text: 'Yes, tell me more.' }]
      })
    });
    assert.equal(hook.status, 200, JSON.stringify(await hook.clone().json()));
    const acmeAfter = (await srv.call('/api/calls?direction=outbound', { company: acme.companyId })).data.calls;
    assert.equal(acmeAfter.length, 1);
    assert.equal(acmeAfter[0].status, 'completed');
    assert.equal((await srv.call('/api/calls')).data.calls.length, 0, 'nothing leaked into M2W');

    // A brand-new inbound call is owned by whichever company's script is live.
    const inbound = await originalFetch(`${srv.baseUrl}/api/webhooks/samvaad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-samvaad-secret': srv.config.samvaadWebhookSecret },
      body: JSON.stringify({
        app_id: 'app-test-voice-001', app_version: 3, deployment_id: 'deployment-test-001',
        interaction_id: '20261123/inbound-new', user_phone_number: '9811100007', agent_phone_number: '+14155550100', duration: 15,
        interaction_transcript: [{ role: 'user', en_text: 'Hello, I want details.' }]
      })
    });
    assert.equal(inbound.status, 200, JSON.stringify(await inbound.clone().json()));
    assert.equal((await srv.call('/api/calls', { company: acme.companyId })).data.calls.length, 2);
    assert.equal((await srv.call('/api/calls')).data.calls.length, 0);
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('companies: an admin switches the phone line back to a company with a published script; one without gets a clear message', async () => {
  const originalFetch = global.fetch;
  const srv = await createServer({ sarvamAppVersion: null, sarvamConnectionId: '' });
  try {
    let liveAppVersion = 9;
    const patches = [];
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const deployment = () => ({
      deployment_id: 'deployment-test-001', name: 'Inbound', app_id: 'app-test-voice-001', app_name: 'Agent', app_version: liveAppVersion,
      status: 'active', phone_numbers: ['+14155550100'],
      connection_configs: [{ connection_id: 'conn-1', phone_numbers: ['+14155550100'], is_outbound_available: true }]
    });
    global.fetch = async (url, init = {}) => {
      const target = String(url);
      if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
      if (target.includes('/deployments/') && init.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        patches.push(body.app_version);
        liveAppVersion = body.app_version;
        return json(deployment());
      }
      if (target.endsWith('/deployments')) return json({ items: [deployment()] });
      if (target.includes('/deployments/')) return json(deployment());
      return new Response('Not Found', { status: 404 });
    };
    const acme = (await srv.call('/api/companies', { method: 'POST', body: { name: 'Acme Marketing', agentName: 'Riya' } })).data.company;
    await srv.registry.setLive(acme.companyId);

    // Acme has never published: nothing to switch to, and nothing was changed on Sarvam.
    await srv.registry.setLive('company-m2w');
    const none = await srv.call(`/api/companies/${acme.companyId}/activate`, { method: 'POST', body: { confirm: true } });
    assert.equal(none.status, 409);
    assert.equal(none.data.code, 'NO_SAFE_PUBLISHED_SCRIPT');
    assert.equal(patches.length, 0);

    // Seed a published baseline version on the default company so activation has a live target to switch back to.
    const defaultAgent = await srv.store.getAgent();
    await srv.store.createScriptVersion({
      versionId: 'ver-default-live-2',
      agentId: defaultAgent.agentId,
      versionNumber: 2,
      label: 'Live v2',
      lifecycleStatus: 'live',
      sarvamAppVersion: 2,
      sarvamAppId: 'app-test-voice-001',
      sarvamDeploymentId: 'deployment-test-001',
      editedConfig: { systemPrompt: defaultAgent.systemPrompt, inboundGreeting: defaultAgent.inboundGreeting, outboundGreeting: defaultAgent.outboundGreeting }
    });
    await srv.registry.setLive(acme.companyId);
    assert.equal((await srv.call('/api/companies/company-m2w/activate', { method: 'POST', body: {}, token: srv.admin })).status, 400, 'explicit confirmation required');
    assert.equal((await srv.call('/api/companies/company-m2w/activate', { method: 'POST', body: { confirm: true }, token: srv.agent })).status, 403);
    const back = await srv.call('/api/companies/company-m2w/activate', { method: 'POST', body: { confirm: true } });
    assert.equal(back.status, 200, JSON.stringify(back.data));
    assert.equal(patches.length, 1);
    assert.equal(patches[0], back.data.appVersion);
    const list = await srv.call('/api/companies');
    assert.equal(list.data.liveCompanyId, 'company-m2w');
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('companies: a company never inherits M2W / Bambora text in its compiled script, and cannot pull another company\'s Sarvam draft', async () => {
  const srv = await createServer();
  try {
    const { composeSystemInstructionsFromSections } = await import('../src/services/scriptImport.js');
    const { assessScriptPronunciationCompliance } = await import('../src/services/scriptLifecycle.js');
    const acme = (await srv.call('/api/companies', { method: 'POST', body: { name: 'Acme Marketing', agentName: 'Riya' } })).data.company;
    const agent = (await srv.call('/api/agents', { company: acme.companyId })).data.agents[0];
    assert.equal(agent.assistantName, 'Riya');

    const compiled = await srv.scoped.runInCompany(acme.companyId, async () => ({
      prompt: composeSystemInstructionsFromSections({ baseAgent: agent, sections: { salesPitch: 'We build brands.' } }),
      pron: assessScriptPronunciationCompliance({ systemPrompt: 'x', pronunciations: agent.pronunciations })
    }));
    assert.match(compiled.prompt, /You are Riya, .* for Acme Marketing/);
    assert.doesNotMatch(compiled.prompt, /M2W|Bambora|plot sizes|RERA/);
    assert.equal(compiled.pron.compliant, true, 'the M2W pronunciation rule is not required for other companies');
    // The default company is compiled generically too (no hard-wired brand or real-estate wording).
    const m2wAgent = (await srv.call('/api/agents')).data.agents[0];
    assert.match(composeSystemInstructionsFromSections({ baseAgent: m2wAgent, sections: {} }), /Mandatory .* Accuracy/);

    // The shared Sarvam draft belongs to M2W until Acme pushes its own: pulling it into Acme is refused.
    const pull = await srv.call(`/api/agents/${agent.agentId}/versions/some-version/compare-sarvam`, { company: acme.companyId });
    assert.equal(pull.status === 409 || pull.status === 404, true);
    if (pull.status === 409) assert.equal(pull.data.code, 'REMOTE_SCRIPT_BELONGS_TO_OTHER_COMPANY');
    await assert.rejects(
      srv.scoped.runInCompany(acme.companyId, () => srv.scoped.assertRemoteScriptOwner()),
      (err) => err.code === 'REMOTE_SCRIPT_BELONGS_TO_OTHER_COMPANY'
    );
    await srv.scoped.runInCompany('company-m2w', () => srv.scoped.assertRemoteScriptOwner());
  } finally {
    await srv.close();
  }
});

test('real M2W Realty retains its own approved property knowledge while Oops and Almost filter legacy property content', () => {
  const propertyKnowledge = [{
    itemId: 'verified-property-fact',
    title: 'Bambora Farms',
    claim: 'Bambora Farms offers verified farm plots near Udaipur.',
    project: 'Bambora Farms',
    verificationStatus: 'verified',
    allowedToStateOnCall: true
  }];
  const m2wBundle = generateScriptBundle({
    company: { companyId: 'company-m2w', name: 'M2W Realty', agentName: 'Priya' },
    profile: { industry: 'Real Estate', preferredLanguage: 'hinglish' },
    knowledge: propertyKnowledge
  });
  assert.match(m2wBundle.systemPrompt, /Bambora Farms offers verified farm plots near Udaipur/);

  for (const company of [
    { companyId: 'company-oops-we-did-it-2f99dd6d', name: 'Oops! We Did It', agentName: 'Priya' },
    { companyId: 'company-almost-done-e8e2cb98', name: 'Almost Done', agentName: 'Vidhi' }
  ]) {
    const bundle = generateScriptBundle({ company, profile: { preferredLanguage: 'hinglish' }, knowledge: propertyKnowledge });
    assert.doesNotMatch(bundle.systemPrompt, /Bambora Farms offers verified farm plots near Udaipur/);
  }
});

test('companies: a misfiled call can be detached with a backup, and the periodic sync uses the company-aware store', async () => {
  const srv = await createServer();
  try {
    const acme = (await srv.call('/api/companies', { method: 'POST', body: { name: 'Acme Marketing', agentName: 'Riya' } })).data.company;
    await srv.store.recordOrUpdateCall({
      callId: 'call-misfiled-1', attemptId: 'att-x', interactionId: 'int-x', direction: 'inbound', status: 'completed',
      userPhoneNumber: '+919811100009', startedAt: new Date().toISOString(), isSample: false
    });
    await srv.store.upsertTranscript?.({ transcriptId: 'tr-1', callId: 'call-misfiled-1', interactionId: 'int-x', turns: [] }).catch(() => {});
    assert.equal((await srv.call('/api/calls')).data.calls.length, 1);

    assert.equal((await srv.call('/api/companies/company-m2w/detach-calls', { method: 'POST', body: { callIds: ['call-misfiled-1'] } })).status, 400, 'explicit confirmation required');
    assert.equal((await srv.call('/api/companies/company-m2w/detach-calls', { method: 'POST', body: { confirm: true, callIds: ['call-misfiled-1'] }, token: srv.agent })).status, 403);
    const res = await srv.call('/api/companies/company-m2w/detach-calls', { method: 'POST', body: { confirm: true, callIds: ['call-misfiled-1', 'does-not-exist'] } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.detached, ['call-misfiled-1']);
    const backup = JSON.parse(await fs.readFile(res.data.backupFile, 'utf8'));
    assert.equal(backup.bundles[0].call.callId, 'call-misfiled-1');
    await fs.rm(res.data.backupFile, { force: true });
    assert.equal((await srv.call('/api/calls')).data.calls.length, 0);

    // A call known to Acme by attempt id is owned by Acme even if another company also stored the interaction.
    await srv.store.recordOrUpdateCall({ callId: 'o-1', interactionId: 'int-shared', direction: 'inbound', status: 'completed', startedAt: new Date().toISOString(), userPhoneNumber: '+919811100010', isSample: false });
    await srv.scoped.runInCompany(acme.companyId, () => srv.scoped.recordOrUpdateCall({ callId: 'a-1', attemptId: 'att-acme', direction: 'outbound', status: 'initiated', startedAt: new Date().toISOString(), userPhoneNumber: '+919811100010', isSample: false }));
    assert.equal(await srv.registry.resolveOwner({ attemptId: 'att-acme', interactionId: 'int-shared' }), acme.companyId);
  } finally {
    await srv.close();
  }
});
