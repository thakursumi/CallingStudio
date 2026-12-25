import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import JSZip from 'jszip';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';
import { signAuthToken } from '../src/middleware/auth.js';
import { enrichLeadCrmState, formatIndianBudget } from '../src/services/leadClassification.js';

async function createLeadsCrmTestServer() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm2w-leads-crm-test-'));
  const config = {
    nodeEnv: 'test',
    isProd: false,
    host: '127.0.0.1',
    port: 0,
    clientOrigin: 'http://localhost:5173',
    sarvamApiKey: '',
    mongodbUri: '',
    redisUrl: '',
    jwtSecret: 'test-jwt-secret-key-minimum-32-chars!!',
    jwtSecretFromEnv: true,
    allowDevAuth: true,
    n8nWebhookSecret: 'test-n8n-secret',
    samvaadExpectedAppId: 'app-test-voice-001',
    samvaadExpectedDeploymentId: 'deployment-test-001',
    samvaadWebhookSecret: 'test-samvaad-secret-token-32chars!!',
    crmLookupToken: 'test-crm-lookup-token-32chars!!',
    sarvamOrgId: 'org-test',
    sarvamWorkspaceId: 'ws-test',
    samvaadApiKey: 'test-samvaad-key',
    sarvamAnalyticsApiKey: 'test-samvaad-key',
    recordingsDir: path.join(tmpDir, 'recordings'),
    skipSampleSeed: true,
    telephonyProvider: 'sarvam_samvaad',
    telephonyCallerId: '+14155550100',
    sarvamAgentPhoneNumber: '+14155550100',
    dataRetentionDays: 90,
    recordingConsentRequired: true
  };

  const store = await createDataStore(config, {
    dataFilePath: path.join(tmpDir, 'db.json'),
    forceLocalStore: true,
    skipSampleSeed: true
  });
  const queueManager = await createCampaignQueueManager(config, store);
  const { httpServer } = createApp({
    config,
    store,
    queueManager,
    companyStoreOptions: { forceLocalStore: true },
    companyDataDir: tmpDir
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  const adminToken = signAuthToken({ userId: 'u-admin', role: 'admin', email: 'admin@m2w.test', name: 'Sumit Admin' }, config);

  async function req(method, urlPath, { body = null, token = adminToken, raw = false } = {}) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== null ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {})
    });
    if (raw) return { status: res.status, headers: res.headers, buffer: Buffer.from(await res.arrayBuffer()) };
    const text = await res.text();
    let json = {};
    try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
    return { status: res.status, headers: res.headers, json, text };
  }

  async function close() {
    await new Promise((resolve) => httpServer.close(resolve));
    await queueManager.close().catch(() => {});
    await store.close().catch(() => {});
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  return { store, req, close };
}

test('formatIndianBudget formats INR consistently, supports Hindi/Hinglish, and flags unusual/non-budget values without overwriting', () => {
  assert.equal(formatIndianBudget({ budget: '200000' }).display, '₹2 Lakh');
  assert.equal(formatIndianBudget({ budgetMin: 5_000_000, budgetMax: 5_000_000 }).display, '₹50 Lakh');
  assert.equal(formatIndianBudget({ budgetMin: 10_000_000, budgetMax: 10_000_000 }).display, '₹1 Crore');
  assert.equal(formatIndianBudget({ budget: '5 cr' }).display, '₹5 Crore');
  assert.equal(formatIndianBudget({ budget: '50 लाख से 75 लाख' }).display, '₹50 Lakh – ₹75 Lakh');
  assert.equal(formatIndianBudget({ budget: 'Negotiable' }).display, 'Negotiable');
  assert.equal(formatIndianBudget({}).display, 'Not Discussed');

  // Unusually large budget (203 crore) is preserved cleanly AND flagged for review
  const huge = formatIndianBudget({ budget: '203 crore' });
  assert.equal(huge.display, '₹203 Crore');
  assert.equal(huge.needsReview, true);

  // Project name mistakenly put in budget ("Bambora Farms") displays Not Discussed + review flag
  const noise = formatIndianBudget({ budget: 'Bambora Farms' });
  assert.equal(noise.display, 'Not Discussed');
  assert.equal(noise.needsReview, true);
});

test('enrichLeadCrmState separates 5 attributes cleanly and never misclassifies uncontacted imports as Interested, Cold, or Pending Follow-up', () => {
  const uncontactedImport = enrichLeadCrmState({
    name: 'Imported Prospect',
    phone: '+919811100501',
    classification: 'WARM',
    followUpStatus: 'pending',
    leadSource: 'csv_import',
    callDirection: 'manual',
    consentBasis: 'pending_verification'
  }, { calls: [] });

  assert.equal(uncontactedImport.contactStatus, 'not_yet_contacted');
  assert.equal(uncontactedImport.interestLevel, 'UNKNOWN');
  assert.equal(uncontactedImport.followupStatus, 'none');
  assert.equal(uncontactedImport.priorityCategory, 'Unqualified');
  assert.equal(uncontactedImport.communicationEligibility, 'restricted');

  const futureDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 3 * 86_400_000));
  const hotContacted = enrichLeadCrmState({
    name: 'Serious Buyer',
    phone: '+919811100502',
    classification: 'HOT',
    budget: '5 cr',
    siteVisitRequested: true,
    callbackTime: `${futureDate} 11:00`,
    followUpStatus: 'scheduled'
  }, { calls: [{ callId: 'c1', status: 'completed', durationSeconds: 95 }] });

  assert.equal(hotContacted.contactStatus, 'contacted');
  assert.equal(hotContacted.interestLevel, 'HOT');
  assert.equal(hotContacted.followupStatus, 'scheduled');
  assert.equal(hotContacted.priorityCategory, 'Hot Lead');
  assert.equal(hotContacted.budgetFormatted, '₹5 Crore');
  assert.ok(hotContacted.priorityReasons.length >= 2);
});

test('Customers & Leads API: duplicate phone merge (10-digit vs +91), bulk actions, import update_empty, filters, profile timeline, and CSV/Excel exports', async () => {
  const srv = await createLeadsCrmTestServer();
  try {
    // 1. Seed 10-digit vs +91 duplicate pair sharing same phone + an unrelated same-name lead with different phone
    const leadPrimary = await srv.store.createLead({
      name: 'Sumit',
      phone: '9267970341',
      normalizedPhone: '+919267970341',
      project: 'Bambora Farms',
      budget: '5 cr',
      classification: 'HOT'
    });
    const leadDup = await srv.store.createLead({
      name: 'Caller 0341',
      phone: '+919267970341',
      normalizedPhone: '+919267970341',
      project: 'Bambora Farms',
      email: 'sumit@example.com',
      notes: [{ noteId: 'n-dup', text: 'Duplicate note must survive merge', author: 'Team', createdAt: new Date().toISOString() }]
    });
    const sameNameDifferentPhone = await srv.store.createLead({
      name: 'Sumit',
      phone: '+919811100999',
      normalizedPhone: '+919811100999',
      project: 'Bambora Farms',
      budget: '200000'
    });
    const dncLead = await srv.store.createLead({
      name: '=CMD|calc OptOut User',
      phone: '+919811100888',
      normalizedPhone: '+919811100888',
      classification: 'DO_NOT_CALL',
      doNotCall: true
    });

    // Attach a genuine call to the duplicate lead before merge
    await srv.store.recordOrUpdateCall({
      callId: 'call-on-dup',
      interactionId: 'int-on-dup',
      leadId: leadDup.leadId,
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: 'completed',
      durationSeconds: 75,
      userPhoneNumber: '+919267970341',
      startedAt: new Date().toISOString()
    });

    // Duplicate detection MUST group ONLY normalized phone duplicates (NOT same-name different-phone!)
    const dupRes = await srv.req('GET', '/api/leads/duplicates');
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.json.totalGroups, 1);
    assert.equal(dupRes.json.groups[0].records.length, 2);

    // Blocking merge of unrelated phone numbers
    const badMerge = await srv.req('POST', '/api/leads/duplicates/merge', {
      body: { primaryLeadId: leadPrimary.leadId, duplicateLeadIds: [sameNameDifferentPhone.leadId] }
    });
    assert.equal(badMerge.status, 400);
    assert.equal(badMerge.json.code, 'PHONE_MISMATCH_MERGE_BLOCKED');

    // Valid safe merge preserves call, email, and notes, and soft-archives duplicate
    const mergeRes = await srv.req('POST', '/api/leads/duplicates/merge', {
      body: { primaryLeadId: leadPrimary.leadId, duplicateLeadIds: [leadDup.leadId] }
    });
    assert.equal(mergeRes.status, 200);
    assert.equal(mergeRes.json.relinkedCallsCount, 1);
    assert.equal(mergeRes.json.primaryLead.email, 'sumit@example.com');
    assert.equal(mergeRes.json.primaryLead.phone, '+919267970341');
    assert.ok(mergeRes.json.primaryLead.notes.some((n) => n.text === 'Duplicate note must survive merge'));
    assert.equal((await srv.store.getLead(leadDup.leadId)).archived, true);

    // 2. Profile lazy load includes relinked call, timeline, and formatted budget
    const profileRes = await srv.req('GET', `/api/leads/${leadPrimary.leadId}`);
    assert.equal(profileRes.status, 200);
    assert.equal(profileRes.json.calls.length, 1);
    assert.equal(profileRes.json.lead.budgetFormatted, '₹5 Crore');
    assert.ok(profileRes.json.timeline.length >= 2);

    // 3. Bulk actions: update_stage + assign_executive + add_tag + add_to_campaign (excludes DNC, creates draft campaign)
    const stageBulk = await srv.req('POST', '/api/leads/bulk', {
      body: { leadIds: [leadPrimary.leadId], action: 'update_stage', salesStage: 'negotiation' }
    });
    assert.equal(stageBulk.status, 200);
    assert.equal((await srv.store.getLead(leadPrimary.leadId)).salesStage, 'negotiation');
    assert.equal((await srv.store.getLead(leadPrimary.leadId)).stageHistory.length, 1);

    const assignBulk = await srv.req('POST', '/api/leads/bulk', {
      body: { leadIds: [leadPrimary.leadId, sameNameDifferentPhone.leadId], action: 'assign_executive', assignedAgent: 'Sumit' }
    });
    assert.equal(assignBulk.status, 200);
    assert.equal(assignBulk.json.updatedCount, 2);

    const campBulk = await srv.req('POST', '/api/leads/bulk', {
      body: { leadIds: [leadPrimary.leadId, dncLead.leadId], action: 'add_to_campaign', campaignName: 'VIP Draft' }
    });
    assert.equal(campBulk.status, 201);
    assert.equal(campBulk.json.updatedCount, 1);
    assert.equal(campBulk.json.skippedCount, 1);
    assert.equal(campBulk.json.campaign.status, 'draft');

    // 4. Import with update_empty updates blank city without overwriting verified budget; invalid email reported
    await srv.req('PATCH', `/api/leads/${leadPrimary.leadId}`, {
      body: { budget: '5 cr', markVerified: true }
    });
    const impRes = await srv.req('POST', '/api/leads/import', {
      body: {
        duplicateStrategy: 'update_empty',
        leads: [
          { name: 'Sumit', phone: '9267970341', city: 'Jaipur', budget: '10 lakh' },
          { name: 'Bad Email User', phone: '+919811100777', email: 'not-an-email' },
          { name: 'Fresh Imported Lead', phone: '9811100666', budget: '50 lakh' }
        ]
      }
    });
    assert.equal(impRes.status, 201);
    assert.equal(impRes.json.imported, 1);
    assert.equal(impRes.json.updatedCount, 1);
    assert.equal(impRes.json.invalidCount, 1);
    const afterImp = await srv.store.getLead(leadPrimary.leadId);
    assert.equal(afterImp.city, 'Jaipur');
    assert.equal(afterImp.budget, '5 cr', 'Manually verified budget must NOT be overwritten on import');

    // 5. Filters: budgetRange + assignedAgent + pagination
    const highBudget = await srv.req('GET', '/api/leads?budgetRange=1cr_5cr&assignedAgent=Sumit&limit=10');
    assert.equal(highBudget.status, 200);
    assert.equal(highBudget.json.total, 1);
    assert.equal(highBudget.json.leads[0].leadId, leadPrimary.leadId);

    // 6. Formula-injection-safe CSV & Excel (.xlsx) exports
    const csvRes = await srv.req('GET', '/api/leads/export?format=csv&scope=all');
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.text, /'=CMD\|calc OptOut User/);
    assert.match(csvRes.text, /₹5 Crore/);

    const xlsxRes = await srv.req('GET', `/api/leads/export?format=xlsx&scope=selected&leadIds=${leadPrimary.leadId}`, { raw: true });
    assert.equal(xlsxRes.status, 200);
    const zip = await JSZip.loadAsync(xlsxRes.buffer);
    const sheetXml = await zip.file('xl/worksheets/sheet1.xml').async('string');
    assert.match(sheetXml, /₹5 Crore/);
    assert.match(sheetXml, /Negotiation/);
    assert.ok(!sheetXml.includes('OptOut User'));
  } finally {
    await srv.close();
  }
});
