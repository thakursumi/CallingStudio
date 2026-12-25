import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';
import { signAuthToken } from '../src/middleware/auth.js';
import { runBusinessTransformation, loadSeeds } from '../src/db/migrations/002_business_transformation.js';
import { detectIndustryKey, qualificationFieldsFor } from '../src/services/industryTemplates.js';

const currentCompanyProfiles = loadSeeds().companies;
const testTransformationSeeds = (almostCompanyId) => ({ companies: {
  'company-m2w': currentCompanyProfiles['company-oops-we-did-it-2f99dd6d'],
  [almostCompanyId]: currentCompanyProfiles['company-almost-done-e8e2cb98']
} });

async function createServer(overrides = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'biz-transform-test-'));
  const config = {
    nodeEnv: 'test', bypassWorkspaceAdminForLegacyTests: true, isProd: false, host: '127.0.0.1', port: 0, clientOrigin: 'http://localhost:5173',
    sarvamApiKey: 'test-sarvam-key', mongodbUri: '', redisUrl: '', jwtSecret: 'test-jwt-secret-key-minimum-32-chars!!',
    jwtSecretFromEnv: true, allowDevAuth: true, n8nWebhookSecret: 'x', sarvamChatModel: 'test-model',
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
    config, store, registry: companyRegistry, call, tmpDir,
    close: async () => {
      await new Promise((resolve) => httpServer.close(resolve));
      await queueManager.close();
      await store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  };
}

const LEGACY_RE = /farm|plot|RERA|bambora|m2w|real estate|site.?visit|propert|udaipur|investment/i;

// Spoken-style simulated conversation: captures what the LLM would be given, with a stubbed LLM (no network).
async function simulateChat(srv, companyId, message, direction = 'outbound') {
  const original = global.fetch;
  const captured = [];
  global.fetch = async (url, init = {}) => {
    if (String(url).startsWith('http://127.0.0.1:')) return original(url, init);
    if (String(url).includes('api.sarvam.ai/v2/chat/completions')) {
      captured.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Ji, samajh gaya. Aapka business kis type ka hai?' } }], model: 'test-model' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected external request: ${url}`);
  };
  try {
    const res = await srv.call('/api/agent/chat', { method: 'POST', body: { message, direction }, company: companyId });
    return { res, system: captured[0]?.messages?.[0]?.content || '', user: captured[0]?.messages?.at(-1)?.content };
  } finally {
    global.fetch = original;
  }
}

test('migration 002: archives legacy business content non-destructively, pauses legacy campaigns, configures both companies from owner data, idempotent', async () => {
  const srv = await createServer();
  try {
    // simulate a legacy real-estate company-1 and an empty company-2
    const second = await srv.registry.create({ name: 'Old Second', agentName: 'Vidhi' });
    const agent = (await srv.store.listAgents())[0];
    await srv.store.updateAgent(agent.agentId, { name: 'Bambora Farms Sales Agent', systemPrompt: 'You sell Bambora Farms farmhouse plots. RERA approved.', inboundGreeting: 'Namaste, M2W Realty.' });
    const extra = await srv.store.createAgent?.({ agentId: 'agent-legacy-2', name: 'Bambora Farms Sales Agent (Draft)', business: 'M2W Realty', systemPrompt: 'farm plots', active: true });
    await srv.store.createKnowledge({ itemId: 'k-plot', title: 'Plot sizes', claim: 'Plots from 200 sq yards', verificationStatus: 'verified', allowedToStateOnCall: true, project: 'Bambora Farms', category: 'amenities' });
    await srv.store.createCallScript?.({ scriptId: 'cs-legacy', agentId: agent.agentId, name: 'Legacy plot script', status: 'active', isDefault: true });
    const lead = (await srv.call('/api/leads', { method: 'POST', body: { name: 'Old Buyer', phone: '+919811100001' } })).data.lead;
    const campaign = await srv.store.createCampaign?.({ campaignId: 'camp-old', name: 'Legacy plots', status: 'running', agentId: agent.agentId });

    const seeds = testTransformationSeeds(second.companyId);
    await srv.registry.update('company-m2w', { name: 'Oops! We Did It' });
    await srv.registry.update(second.companyId, { name: 'Almost Done' });
    const archiveDir = path.join(srv.tmpDir, 'archives');

    const dry = await runBusinessTransformation({ registry: srv.registry, baseStore: srv.store, seeds, dryRun: true, archiveDir });
    assert.equal(dry.companies[0].archivedKnowledge >= 1, true);
    assert.equal((await srv.store.listKnowledge()).find((k) => k.itemId === 'k-plot').verificationStatus, 'verified', 'dry run writes nothing');

    const report = await runBusinessTransformation({ registry: srv.registry, baseStore: srv.store, seeds, archiveDir });
    const first = report.companies.find((c) => c.companyId === 'company-m2w');
    assert.ok(first.scriptDrafted && first.profileApplied, JSON.stringify(first));
    assert.equal(first.scriptApproved, false, 'generated scripts require an explicit human approval');
    assert.ok(srv.registry.getRecord('company-m2w').profile.initialized.legacyArchivedAt);
    assert.ok((await fs.readdir(archiveDir)).some((f) => f.includes('company-m2w')), 'a full snapshot of the legacy content was written first');

    // legacy knowledge quarantined (kept, with reason) and cannot reach calls
    const k = (await srv.store.listKnowledge()).find((x) => x.itemId === 'k-plot');
    assert.equal(k.verificationStatus, 'quarantined');
    assert.equal(k.allowedToStateOnCall, false);
    assert.match(k.quarantineReason, /Previous status: verified/);
    if (extra) assert.equal((await srv.store.getAgent('agent-legacy-2')).active, false);
    if (campaign) assert.equal((await srv.store.listCampaigns()).find((c) => c.campaignId === 'camp-old').status, 'paused');

    // data untouched
    assert.deepEqual((await srv.call('/api/leads')).data.leads.map((l) => l.leadId), [lead.leadId]);
    const oldConsent = await srv.call('/api/telephony/outbound/eligibility', { method: 'POST', body: { leadId: lead.leadId }, company: 'company-m2w' });
    assert.equal(oldConsent.data.eligible, false);
    assert.equal(oldConsent.data.code, 'LEGACY_CONSENT_REVIEW_REQUIRED');
    const freshConsent = await srv.call('/api/telephony/outbound/eligibility', {
      method: 'POST', company: 'company-m2w',
      body: { leadId: lead.leadId, consentConfirmed: true, consentEvidence: { source: 'customer_enquiry', reference: 'Fresh permission for Oops company', occurredAt: new Date().toISOString() } }
    });
    assert.equal(freshConsent.data.eligible, true);

    // the active agent is now Oops! We Did It, with no legacy business in its runtime config
    const active = (await srv.store.listAgents()).find((a) => a.active !== false && a.isDefault !== false && a.agentId === agent.agentId);
    assert.ok(active);
    assert.doesNotMatch(`${active.name} ${active.business} ${active.systemPrompt} ${active.inboundGreeting} ${active.outboundGreeting}`.replaceAll('Real Estate Software Solutions', ''), LEGACY_RE);
    assert.match(active.systemPrompt, /Oops! We Did It/);
    assert.match(active.outboundGreeting, /Oops! We Did It ki AI assistant hoon/);

    // qualification schemas
    const oops = srv.registry.getRecord('company-m2w').profile;
    assert.deepEqual(oops.qualification.fields.map((f) => f.key), ['businessType', 'softwareRequired', 'existingTechnology', 'automationRequirements', 'projectBudget', 'projectTimeline', 'consultationStatus']);
    const almost = srv.registry.getRecord(second.companyId).profile;
    assert.deepEqual(almost.qualification.fields.map((f) => f.key), ['businessType', 'marketingRequirements', 'currentChannels', 'advertisingRequirements', 'monthlyBudget', 'targetAudience', 'growthObjectives', 'consultationStatus']);
    assert.equal(oops.services.length, 15);
    assert.ok(oops.services.every((s) => s.status === 'proposed'), 'Oops services also require explicit confirmation');
    assert.equal(almost.services.length, 16);
    assert.ok(almost.services.every((s) => s.status === 'proposed'), 'all Almost Done services need confirmation');

    // idempotent
    const again = await runBusinessTransformation({ registry: srv.registry, baseStore: srv.store, seeds, archiveDir });
    assert.ok(again.companies.every((c) => c.skippedLegacyArchive && !c.archivedKnowledge && !c.archivedCallScripts));
  } finally {
    await srv.close();
  }
});

test('conversations: each company gets only its own identity, services and rules (software inquiry vs marketing inquiry)', async () => {
  const srv = await createServer();
  try {
    const second = await srv.registry.create({ name: 'Almost Done', agentName: 'Vidhi' });
    await srv.registry.update('company-m2w', { name: 'Oops! We Did It' });
    const seeds = testTransformationSeeds(second.companyId);
    await runBusinessTransformation({ registry: srv.registry, baseStore: srv.store, seeds, archiveDir: path.join(srv.tmpDir, 'a') });

    const software = await simulateChat(srv, 'company-m2w', 'Mujhe apne business ke liye ek website aur CRM chahiye.');
    assert.equal(software.res.status, 200);
    assert.match(software.system, /Oops! We Did It/);
    assert.match(software.system, /Priya/);
    assert.doesNotMatch(software.system, /farmhouse|plot sizes|RERA|bambora|m2w realty|site visit|Almost Done|Website Development|Custom Software Development/i);
    assert.match(software.user, /website/);
    const softwareDraft = JSON.stringify(srv.registry.getRecord('company-m2w').scripts.versions[0]);
    assert.match(softwareDraft, /Software requirements/);
    assert.match(softwareDraft, /NOT yet confirmed — never mention or imply: Website Development/);
    assert.doesNotMatch(softwareDraft, /farmhouse plots|Bambora Farms|M2W Realty/i);

    const marketing = await simulateChat(srv, second.companyId, 'Humein Instagram aur Meta ads se leads chahiye.');
    assert.equal(marketing.res.status, 200);
    assert.match(marketing.system, /Almost Done/);
    const marketingDraft = JSON.stringify(srv.registry.getRecord(second.companyId).scripts.versions[0]);
    assert.match(marketingDraft, /marketing consultation/);
    assert.match(marketingDraft, /guaranteed leads, sales, revenue/i, 'marketing compliance rule is present');
    assert.match(marketingDraft, /NOT yet confirmed — never mention or imply: Digital Marketing/, 'proposed services are never advertised');
    assert.doesNotMatch(marketing.system, /Oops! We Did It|farmhouse|RERA|bambora/i);
    // proposed services are not offered as confirmed services
    assert.doesNotMatch(marketingDraft, /Link what you learned[^]*Meta Ads/);
  } finally {
    await srv.close();
  }
});

test('universal onboarding: a healthcare company gets industry-specific schema, KB, templates and scripts without code changes', async () => {
  const originalFetch = global.fetch;
  const external = [];
  const srv = await createServer();
  try {
    global.fetch = async (url, init = {}) => {
      if (String(url).startsWith('http://127.0.0.1:')) return originalFetch(url, init);
      external.push(String(url));
      return new Response('{}', { status: 500 });
    };
    assert.equal(detectIndustryKey('Healthcare clinic', ''), 'healthcare');
    assert.equal(detectIndustryKey('Coaching institute', 'courses for students'), 'education');
    assert.equal(detectIndustryKey('Underwater basket weaving', ''), 'generic');

    const created = await srv.call('/api/companies', {
      method: 'POST',
      body: {
        name: 'CarePlus Clinic', agentName: 'Anika',
        profile: {
          industry: 'Healthcare clinic',
          description: 'CarePlus is a multi-speciality clinic.',
          services: [{ name: 'General Consultation', status: 'confirmed' }, { name: 'Dental Checkup', status: 'confirmed' }, { name: 'Skin Clinic', status: 'proposed' }],
          faqs: [{ question: 'What are your timings?', answer: 'Monday to Saturday, 9am to 6pm.', approved: true }],
          pricing: [{ item: 'General Consultation', price: 'Rs 500', approved: true }],
          contact: { phone: '+919800000777' },
          objectives: ['Book appointments']
        }
      }
    });
    assert.equal(created.status, 201);
    const c = created.data.company;
    assert.equal(c.profile.industryKey, 'healthcare');
    assert.deepEqual(c.profile.qualification.fields.map((f) => f.key), qualificationFieldsFor({ industryKey: 'healthcare' }).map((f) => f.key));
    assert.ok(c.profile.initialized.campaignTemplates.length >= 1);
    assert.equal(c.profile.initialized.followUpWorkflow.autoStart, false);

    // knowledge base built from the profile (confirmed/approved only)
    const kb = (await srv.call('/api/knowledge', { company: c.companyId })).data;
    const items = kb.items || kb.knowledge || [];
    const claims = items.map((i) => `${i.title}: ${i.claim}`).join('\n');
    assert.match(claims, /General Consultation/);
    assert.match(claims, /Monday to Saturday/);
    assert.doesNotMatch(claims, /Skin Clinic/);

    const draft = (await srv.call(`/api/companies/${c.companyId}/scripts`)).data.versions[0];
    const text = JSON.stringify(draft);
    assert.match(text, /CarePlus Clinic/);
    assert.match(text, /Never give medical advice/);
    assert.match(text, /Rs 500/);
    assert.match(text, /NOT yet confirmed — never mention or imply: Skin Clinic/);
    assert.doesNotMatch(text, /Oops|Almost Done|Website Development|farmhouse|RERA/i);
    assert.equal(draft.status, 'draft', 'new companies start with a draft that needs approval');

    // no calls, no campaigns, no provider traffic
    assert.equal((await srv.call('/api/calls', { company: c.companyId })).data.calls.length, 0);
    assert.deepEqual(external, []);

    const savedLead = await srv.call('/api/leads', { method: 'POST', company: c.companyId, body: { name: 'Schema History', phone: '+919800000778', qualification: { preferredService: 'Dental Checkup' } } });
    assert.equal(savedLead.status, 201);
    const update = await srv.call(`/api/companies/${c.companyId}/profile`, { method: 'PUT', body: { qualification: { fields: [{ key: 'newNeed', label: 'New Need', type: 'text' }] } } });
    assert.equal(update.status, 200);
    assert.ok(update.data.company.profile.qualification.archivedFields.some((field) => field.key === 'preferredService'));
    const preservedLead = (await srv.call('/api/leads', { company: c.companyId })).data.leads.find((lead) => lead.name === 'Schema History');
    assert.equal(preservedLead.qualification.preferredService, 'Dental Checkup');
    assert.deepEqual(update.data.company.profile.qualification.fields.map((field) => field.key), ['newNeed']);
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('dynamic lead qualification: post-call analysis extracts company-specific qualification fields for Oops! We Did It vs Almost Done with strict tenant isolation', async () => {
  const originalFetch = global.fetch;
  const srv = await createServer();
  const capturedPrompts = [];
  try {
    const second = await srv.registry.create({ name: 'Almost Done', agentName: 'Vidhi' });
    await srv.registry.update('company-m2w', { name: 'Oops! We Did It' });
    const seeds = testTransformationSeeds(second.companyId);
    await runBusinessTransformation({ registry: srv.registry, baseStore: srv.store, seeds, archiveDir: path.join(srv.tmpDir, 'a2') });

    global.fetch = async (url, init = {}) => {
      if (String(url).startsWith('http://127.0.0.1:')) return originalFetch(url, init);
      if (String(url).includes('api.sarvam.ai/v2/chat/completions')) {
        const body = JSON.parse(init.body);
        const sysPrompt = body.messages?.[0]?.content || '';
        capturedPrompts.push(sysPrompt);
        if (sysPrompt.includes('Oops! We Did It')) {
          return new Response(JSON.stringify({
            choices: [{
              message: {
                content: JSON.stringify({
                  customer_name: 'Vikram Patel',
                  intent: 'inquiry',
                  qualification: {
                    businessType: 'Logistics & Distribution',
                    softwareRequired: 'CRM Development and WhatsApp Automation',
                    existingTechnology: 'Excel sheets only',
                    automationRequirements: 'Lead follow-up and order tracking',
                    projectBudget: '3 to 5 lakh',
                    projectTimeline: '2 months',
                    consultationStatus: 'interested'
                  },
                  interest_level: 'HOT',
                  sentiment: 'Positive',
                  appointment_requested: true,
                  preferred_appointment_time: 'Tomorrow 4 PM',
                  summary: 'Vikram Patel runs a logistics business and wants CRM Development and WhatsApp Automation.',
                  next_action: 'Schedule technical consultation'
                })
              }
            }]
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                customer_name: 'Meera Kapoor',
                intent: 'inquiry',
                qualification: {
                  businessType: 'Boutique Skincare Brand',
                  marketingRequirements: 'Social Media Management and Meta Ads',
                  currentChannels: 'Organic Instagram only',
                  advertisingRequirements: 'Meta Ads for online orders',
                  monthlyBudget: '75000 INR',
                  targetAudience: 'Women aged 22-40 in metro cities',
                  growthObjectives: 'Increase qualified website traffic',
                  consultationStatus: 'interested'
                },
                interest_level: 'HOT',
                sentiment: 'Positive',
                appointment_requested: true,
                preferred_appointment_time: 'Friday 11 AM',
                summary: 'Meera Kapoor wants digital marketing and Meta Ads consultation for her skincare brand.',
                next_action: 'Schedule marketing consultation'
              })
            }
          }]
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`unexpected external call: ${url}`);
    };

    const swRes = await srv.call('/api/calls/analyze', {
      method: 'POST',
      company: 'company-m2w',
      body: {
        call_id: 'sim-sw-001',
        direction: 'outbound',
        mode: 'direct',
        from_number: '+919811100111',
        transcript: 'AI: Hello, main Oops! We Did It ki taraf se baat kar raha hoon.\nCustomer: Main Vikram Patel bol raha hoon, logistics business hai. CRM aur WhatsApp automation chahiye, budget 3-5 lakh, tomorrow 4 PM consultation rakh dijiye.'
      }
    });
    assert.equal(swRes.status, 200);
    assert.equal(swRes.data.qualification.softwareRequired, 'CRM Development and WhatsApp Automation');
    assert.equal(swRes.data.qualification.projectBudget, '3 to 5 lakh');

    const mktRes = await srv.call('/api/calls/analyze', {
      method: 'POST',
      company: second.companyId,
      body: {
        call_id: 'sim-mkt-001',
        direction: 'outbound',
        mode: 'direct',
        from_number: '+919811100222',
        transcript: 'AI: Hello, main Almost Done ki taraf se baat kar raha hoon.\nCustomer: Hi, Meera Kapoor here, skincare brand. Need Meta Ads and Instagram growth, monthly budget 75k, Friday 11 AM consultation.'
      }
    });
    assert.equal(mktRes.status, 200);
    assert.equal(mktRes.data.qualification.marketingRequirements, 'Social Media Management and Meta Ads');
    assert.equal(mktRes.data.qualification.monthlyBudget, '75000 INR');

    // Verify extraction prompts used each company's own qualification schema and zero real-estate terms
    assert.match(capturedPrompts[0], /softwareRequired/);
    assert.doesNotMatch(capturedPrompts[0], /marketingRequirements|Bambora|farmhouse|RERA/i);
    assert.match(capturedPrompts[1], /marketingRequirements/);
    assert.doesNotMatch(capturedPrompts[1], /softwareRequired|Bambora|farmhouse|RERA/i);

    // Verify strict tenant isolation of leads & qualification answers
    const oopsLeads = (await srv.call('/api/leads', { company: 'company-m2w' })).data.leads;
    const almostLeads = (await srv.call('/api/leads', { company: second.companyId })).data.leads;
    assert.ok(oopsLeads.some((l) => l.name === 'Vikram Patel' && l.qualification?.softwareRequired?.includes('CRM')));
    assert.ok(!oopsLeads.some((l) => l.name === 'Meera Kapoor'));
    assert.ok(almostLeads.some((l) => l.name === 'Meera Kapoor' && l.qualification?.monthlyBudget === '75000 INR'));
    assert.ok(!almostLeads.some((l) => l.name === 'Vikram Patel'));
    const filteredSoftware = await srv.call(`/api/leads?${new URLSearchParams({ 'qualification.softwareRequired': 'CRM Development and WhatsApp Automation' })}`, { company: 'company-m2w' });
    assert.equal(filteredSoftware.data.total, 1);
    assert.equal(filteredSoftware.data.leads[0].name, 'Vikram Patel');
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});
