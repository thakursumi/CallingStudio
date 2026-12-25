import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createDataStore } from '../src/db/store.js';
import { createCampaignQueueManager } from '../src/services/queue.js';
import { createApp } from '../src/app.js';
import { signAuthToken } from '../src/middleware/auth.js';

async function createScriptTestServer(overrides = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm2w-script-mgmt-test-'));
  const config = {
    nodeEnv: 'test', bypassWorkspaceAdminForLegacyTests: true,
    isProd: false,
    host: '127.0.0.1',
    port: 0,
    clientOrigin: 'http://localhost:5173',
    sarvamApiKey: '',
    sarvamChatModel: 'sarvam-105b-conversations',
    sarvamAnalysisModel: 'sarvam-105b-conversations',
    sarvamSttModel: 'saaras:v4',
    sarvamTtsModel: 'bulbul:v3',
    sarvamTtsSpeaker: 'priya',
    mongodbUri: '',
    redisUrl: '',
    jwtSecret: 'test-jwt-secret-key-minimum-32-chars!!',
    jwtSecretFromEnv: true,
    allowDevAuth: true,
    n8nWebhookUrl: '',
    n8nWebhookTestUrl: '',
    n8nFollowupWebhookUrl: '',
    n8nSiteVisitWebhookUrl: '',
    n8nCampaignWebhookUrl: '',
    n8nWebhookSecret: 'test-n8n-secret',
    samvaadExpectedAppId: 'app-test-voice-001',
    samvaadExpectedDeploymentId: 'deployment-test-001',
    samvaadWebhookSecret: 'test-samvaad-secret-token-32chars!!',
    crmLookupToken: 'test-crm-lookup-token-32chars!!',
    sarvamOrgId: 'org-test',
    sarvamWorkspaceId: 'ws-test',
    sarvamMcpUrl: 'https://mcp.sarvam.ai/voice-agents',
    samvaadApiKey: 'test-samvaad-key',
    sarvamAnalyticsApiKey: 'test-samvaad-key',
    samvaadApiKeyVar: 'SAMVAAD_API_KEY',
    samvaadReplayWindowSeconds: 300,
    recordingsDir: path.join(tmpDir, 'recordings'),
    skipSampleSeed: true,
    telephonyProvider: 'sarvam_samvaad',
    telephonyCallerId: '+14155550100',
    sarvamAgentPhoneNumber: '+14155550100',
    publicWebhookBaseUrl: '',
    callingHoursStart: '00:00',
    callingHoursEnd: '23:59',
    callingHoursTimezone: 'Asia/Kolkata',
    businessHoursStart: '00:00',
    businessHoursEnd: '23:59',
    businessTimezone: 'Asia/Kolkata',
    dataRetentionDays: 90,
    recordingConsentRequired: true,
    ...overrides
  };

  const store = await createDataStore(config, {
    dataFilePath: path.join(tmpDir, 'db.json'),
    forceLocalStore: true,
    skipSampleSeed: true
  });
  const queueManager = await createCampaignQueueManager(config, store);
  const { httpServer, scopedStore } = createApp({
    config,
    store,
    queueManager,
    companyStoreOptions: { forceLocalStore: true },
    companyDataDir: tmpDir
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  const adminToken = signAuthToken({ userId: 'u-admin', role: 'admin', email: 'admin@m2w.test', name: 'Sumit Admin' }, config);

  async function req(method, urlPath, body = null, { token = adminToken, company = '' } = {}) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(company ? { 'X-Company-Id': company } : {})
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {})
    });
    const text = await res.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }
    return { status: res.status, headers: res.headers, json, text };
  }

  async function close() {
    await new Promise((resolve) => httpServer.close(resolve));
    await queueManager.close().catch(() => {});
    await store.close().catch(() => {});
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  return { baseUrl, config, store, scopedStore, req, close };
}

test('Call Scripts: restores full active systemPrompt verbatim when salesPitch is empty, blocks empty overwrite, and supports full CRUD + export', async () => {
  const srv = await createScriptTestServer();
  try {
    const agent = await srv.store.getAgent();
    const hindiMultilinePrompt = [
      'Namaste! Aap एम टू डब्ल्यू रियल्टी (M2W Realty) ki taraf se Bambora Farms ke liye baat kar rahi hain.',
      'Customer name: {{user_name}}',
      'Always be polite, natural, and concise in Hinglish.',
      'Site visit confirm karne se pehle date aur time repeat karein.'
    ].join('\n');

    await srv.store.updateAgent(agent.agentId, {
      salesPitch: '',
      systemPrompt: hindiMultilinePrompt,
      outboundGreeting: 'Hello {{user_name}}, एम टू डब्ल्यू रियल्टी se Geetakshi baat kar rahi hoon.'
    });
    await srv.store.createScriptVersion({
      agentId: agent.agentId,
      versionNumber: 48,
      sarvamAppVersion: 48,
      label: 'Live v48',
      lifecycleStatus: 'live',
      editedConfig: {
        salesPitch: '',
        systemPrompt: hindiMultilinePrompt,
        outboundGreeting: 'Hello {{user_name}}, एम टू डब्ल्यू रियल्टी se Geetakshi baat kar rahi hoon.'
      }
    });

    // 1. Initial GET auto-hydrates complete active calling script verbatim
    const initial = await srv.req('GET', `/api/agents/${agent.agentId}/scripts`);
    assert.equal(initial.status, 200);
    assert.equal(initial.json.scripts.length, 1);
    const primary = initial.json.scripts[0];
    assert.equal(primary.isDefault, true);
    assert.equal(primary.publishedVersion, 48);
    assert.equal(primary.commonInstructions, hindiMultilinePrompt);
    assert.match(primary.commonInstructions, /एम टू डब्ल्यू रियल्टी/);
    assert.match(primary.commonInstructions, /\{\{user_name\}\}/);

    // 2. Blocking empty overwrite of an existing non-empty script
    const wiped = await srv.req('PATCH', `/api/agents/${agent.agentId}/scripts/${primary.scriptId}`, {
      commonInstructions: '   ',
      inboundScript: '',
      outboundScript: '',
      systemPrompt: ''
    });
    assert.equal(wiped.status, 400);
    assert.equal(wiped.json.code, 'EMPTY_SCRIPT_BLOCKED');

    // 3. Create new project script + edit + rename + duplicate + archive + export
    const created = await srv.req('POST', `/api/agents/${agent.agentId}/scripts`, {
      name: 'Bambora Farms — Customer Follow-up',
      project: 'Bambora Farms',
      callDirection: 'outbound',
      outboundGreeting: 'Namaste {{user_name}}, Bambora Farms site visit follow-up call hai.',
      commonInstructions: 'Follow up politely with warm leads and offer weekend site visit slots.'
    });
    assert.equal(created.status, 201);
    const followupId = created.json.script.scriptId;
    assert.equal(created.json.script.publishedVersion, null);
    assert.equal(created.json.script.draftVersion, 1);

    const renamed = await srv.req('PATCH', `/api/agents/${agent.agentId}/scripts/${followupId}`, {
      name: 'Bambora Farms — Weekend Follow-up',
      outboundScript: 'Confirm Saturday or Sunday site visit slot.'
    });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
    assert.equal(renamed.json.script.name, 'Bambora Farms — Weekend Follow-up');
    assert.equal(renamed.json.script.draftVersion, 2);

    const duplicated = await srv.req('POST', `/api/agents/${agent.agentId}/scripts/${followupId}/duplicate`, {
      name: 'Bambora Farms — VIP Follow-up'
    });
    assert.equal(duplicated.status, 201);
    assert.equal(duplicated.json.script.isDefault, false);
    assert.equal(duplicated.json.script.publishedVersion, null);

    const exportedMd = await srv.req('GET', `/api/agents/${agent.agentId}/scripts/${followupId}/export?format=md`);
    assert.equal(exportedMd.status, 200);
    assert.match(exportedMd.text, /# Bambora Farms — Weekend Follow-up/);
    assert.match(exportedMd.text, /Confirm Saturday or Sunday site visit slot\./);

    // Archive duplicate & confirm hidden unless includeArchived=true
    await srv.req('PATCH', `/api/agents/${agent.agentId}/scripts/${duplicated.json.script.scriptId}`, { status: 'archived' });
    const activeOnly = await srv.req('GET', `/api/agents/${agent.agentId}/scripts`);
    assert.equal(activeOnly.json.scripts.length, 2);
    const withArchived = await srv.req('GET', `/api/agents/${agent.agentId}/scripts?includeArchived=true`);
    assert.equal(withArchived.json.scripts.length, 3);
  } finally {
    await srv.close();
  }
});

test('Version History: restore-draft creates a fresh editable draft from any historical version without overwriting history', async () => {
  const srv = await createScriptTestServer();
  try {
    const agent = await srv.store.getAgent();
    const v1 = await srv.store.createScriptVersion({
      agentId: agent.agentId,
      versionNumber: 40,
      sarvamAppVersion: 40,
      label: 'Published v40',
      lifecycleStatus: 'archived',
      editedConfig: {
        systemPrompt: 'Historical v40 script for Bambora Farms plots.',
        outboundGreeting: 'Hello {{user_name}}, M2W Realty v40 greeting.'
      }
    });

    const restore = await srv.req('POST', `/api/agents/${agent.agentId}/versions/${v1.versionId}/restore-draft`);
    assert.equal(restore.status, 201);
    assert.equal(restore.json.ok, true);
    assert.equal(restore.json.version.lifecycleStatus, 'local_draft');
    assert.match(restore.json.version.label, /Restored Draft/);
    assert.match(restore.json.version.editedConfig.systemPrompt, /^Historical v40 script for Bambora Farms plots\./);

    const versions = await srv.store.listScriptVersions(agent.agentId);
    assert.ok(versions.some((v) => v.versionId === v1.versionId && v.lifecycleStatus === 'archived'));
    assert.ok(versions.some((v) => v.versionId === restore.json.version.versionId && v.lifecycleStatus === 'local_draft'));
  } finally {
    await srv.close();
  }
});

test('AI Improvements: groups repeated proposals, paginates cleanly, blocks unsafe/cross-company suggestions, and deduplicates draft-only apply', async () => {
  const srv = await createScriptTestServer();
  try {
    const agent = await srv.store.getAgent();
    const originalLivePrompt = 'Live M2W Realty Bambora Farms calling script.';
    await srv.store.updateAgent(agent.agentId, { systemPrompt: originalLivePrompt });
    const liveVer = await srv.store.createScriptVersion({
      agentId: agent.agentId,
      versionNumber: 48,
      sarvamAppVersion: 48,
      label: 'Live v48',
      lifecycleStatus: 'live',
      editedConfig: { systemPrompt: originalLivePrompt }
    });

    // Seed 5 repeated safe site-visit proposals + 1 unsafe PR Sparkz cross-company proposal + 1 unsafe qualification-before-transfer proposal
    for (let i = 0; i < 5; i += 1) {
      await srv.store.createPromptProposal({
        callId: `call-sv-${i + 1}`,
        agentId: agent.agentId,
        status: 'pending_review',
        improvementSummary: 'Repeat the confirmed site visit day and time window before ending the call.',
        suggestedPromptDelta: 'Always repeat the confirmed site visit date and time window before closing.'
      });
    }
    const unsafeCompany = await srv.store.createPromptProposal({
      callId: 'call-bad-1',
      agentId: agent.agentId,
      status: 'pending_review',
      improvementSummary: 'Introduce assistant as PR Sparkz digital marketing agency.',
      suggestedPromptDelta: 'Tell callers you are calling from PR Sparkz.'
    });
    const unsafeTransfer = await srv.store.createPromptProposal({
      callId: 'call-bad-2',
      agentId: agent.agentId,
      status: 'pending_review',
      improvementSummary: 'Ask budget before transferring when caller asks for human executive.',
      suggestedPromptDelta: 'Always ask budget qualification questions before transferring to a human executive.'
    });

    // 1. Grouped endpoint collapses 7 raw proposals into 3 groups (5 + 1 + 1)
    const grouped = await srv.req('GET', '/api/learning/proposals/grouped?status=pending&limit=10');
    assert.equal(grouped.status, 200);
    assert.equal(grouped.json.counts.totalRawPending, 7);
    assert.equal(grouped.json.total, 3);
    const svGroup = grouped.json.items.find((g) => g.supportingCallsCount === 5);
    assert.ok(svGroup, 'Expected 5 repeated proposals grouped into 1 row');
    assert.equal(svGroup.safetyBlocked, false);

    const badCoGroup = grouped.json.items.find((g) => g.proposalIds.includes(unsafeCompany.proposalId));
    assert.equal(badCoGroup.safetyBlocked, true);
    const badTrGroup = grouped.json.items.find((g) => g.proposalIds.includes(unsafeTransfer.proposalId));
    assert.equal(badTrGroup.safetyBlocked, true);

    // 2. Attempting to apply unsafe cross-company or transfer-blocking proposal is rejected
    const blockedCo = await srv.req('POST', '/api/learning/proposals/apply-group', {
      proposalIds: badCoGroup.proposalIds,
      agentId: agent.agentId
    });
    assert.equal(blockedCo.status, 400);
    assert.equal(blockedCo.json.code, 'UNSAFE_SUGGESTION');

    const blockedTr = await srv.req('POST', '/api/learning/proposals/apply-group', {
      proposalIds: badTrGroup.proposalIds,
      agentId: agent.agentId
    });
    assert.equal(blockedTr.status, 400);
    assert.equal(blockedTr.json.code, 'UNSAFE_SUGGESTION');

    // 3. Applying safe grouped proposal updates DRAFT only (never live v48!) & deduplicates on re-apply
    const applied = await srv.req('POST', '/api/learning/proposals/apply-group', {
      proposalIds: svGroup.proposalIds,
      agentId: agent.agentId
    });
    assert.equal(applied.status, 200);
    assert.equal(applied.json.ok, true);
    assert.equal(applied.json.appliedCount, 5);
    assert.equal(applied.json.alreadyPresent, false);

    // Verify live v48 was NOT touched
    const liveAfter = await srv.store.getScriptVersion(liveVer.versionId);
    assert.equal(liveAfter.editedConfig.systemPrompt, originalLivePrompt);

    // Verify new draft contains the applied line once
    const draftAfter = await srv.store.getScriptVersion(applied.json.draftVersion.versionId);
    assert.equal(draftAfter.lifecycleStatus, 'local_draft');
    assert.match(draftAfter.editedConfig.systemPrompt, /Always repeat the confirmed site visit date/);

    // Re-applying identical text from a new proposal deduplicates without appending a second copy
    const dupProp = await srv.store.createPromptProposal({
      callId: 'call-sv-6',
      agentId: agent.agentId,
      status: 'pending_review',
      improvementSummary: 'Repeat confirmed site visit slot clearly.',
      suggestedPromptDelta: 'Always repeat the confirmed site visit date and time window before closing.'
    });
    const reapplied = await srv.req('POST', '/api/learning/proposals/apply-group', {
      proposalIds: [dupProp.proposalId],
      agentId: agent.agentId
    });
    assert.equal(reapplied.status, 200);
    assert.equal(reapplied.json.alreadyPresent, true);

    // 4. Ignore unsafe proposals cleanly
    const ignored = await srv.req('POST', '/api/learning/proposals/ignore-group', {
      proposalIds: [...badCoGroup.proposalIds, ...badTrGroup.proposalIds],
      reviewNotes: 'Blocked by M2W Realty safety rules'
    });
    assert.equal(ignored.status, 200);
    assert.equal(ignored.json.ignoredCount, 2);
  } finally {
    await srv.close();
  }
});

test('Outbound Script Integration: blocks draft-only script, dials selected published script app_version + greeting override per call, and records script metadata on CallRecord', async () => {
  const srv = await createScriptTestServer();
  const realFetch = globalThis.fetch;
  const capturedSarvamRequests = [];
  try {
    const agent = await srv.store.getAgent();
    const liveVer = await srv.store.createScriptVersion({
      agentId: agent.agentId,
      versionNumber: 48,
      sarvamAppVersion: 48,
      label: 'Live Default v48',
      lifecycleStatus: 'live',
      editedConfig: {
        systemPrompt: 'Default live v48 script',
        outboundGreeting: 'Hello {{user_name}}, M2W Realty default live greeting.'
      }
    });
    const altVer = await srv.store.createScriptVersion({
      agentId: agent.agentId,
      versionNumber: 42,
      sarvamAppVersion: 42,
      label: 'Site Visit Confirmation v42',
      lifecycleStatus: 'committed',
      editedConfig: {
        systemPrompt: 'Site visit confirmation script v42',
        outboundGreeting: 'Namaste {{user_name}}, Bambora Farms site visit confirm karne ke liye call kiya hai.'
      }
    });
    const draftScript = await srv.store.createCallScript({
      agentId: agent.agentId,
      name: 'Unpublished Draft Script',
      callDirection: 'outbound',
      commonInstructions: 'Local draft only',
      publishedVersion: null,
      status: 'active'
    });
    const publishedAltScript = await srv.store.createCallScript({
      agentId: agent.agentId,
      name: 'Bambora Farms — Site Visit Confirmation',
      callDirection: 'outbound',
      outboundGreeting: 'Namaste {{user_name}}, Bambora Farms site visit confirm karne ke liye call kiya hai.',
      commonInstructions: 'Site visit confirmation script v42',
      publishedVersion: 42,
      linkedVersionId: altVer.versionId,
      status: 'active'
    });

    // Seed an opted-in lead
    await srv.store.createLead({
      name: 'Amit Sharma',
      phone: '+919811199901',
      consentStatus: 'opted_in',
      consentGranted: true
    });
    // 1. Draft-only script MUST be rejected before contacting Sarvam
    const draftRes = await srv.req('POST', '/api/telephony/outbound', {
      phone: '+919811199901',
      customerName: 'Amit Sharma',
      scriptId: draftScript.scriptId
    });
    assert.equal(draftRes.status, 409);
    assert.equal(draftRes.json.code, 'UNPUBLISHED_CALL_SCRIPT');

    // 2. Intercept only Sarvam Voice Agents API calls (leave localhost test server calls untouched)
    globalThis.fetch = async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes('sarvam.ai')) {
        const depObj = {
          deployment_id: 'deployment-test-001',
          name: 'M2W Realty Live',
          status: 'ACTIVE',
          app_id: 'app-test-voice-001',
          app_version: 48,
          connection_id: 'conn-test-123',
          agent_phone_number: '+14155550100',
          connection_configs: [{
            connection_id: 'conn-test-123',
            phone_numbers: ['+14155550100'],
            is_outbound_available: true
          }]
        };
        if (urlStr.endsWith('/deployments')) {
          return new Response(JSON.stringify({ items: [depObj] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (urlStr.includes('/deployments/')) {
          return new Response(JSON.stringify(depObj), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (urlStr.endsWith('/outbounds')) {
          const parsedBody = JSON.parse(String(init?.body || '{}'));
          capturedSarvamRequests.push(parsedBody);
          return new Response(JSON.stringify({
            attempt_id: 'att-script-42-test',
            status: 'INITIATED'
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (urlStr.includes('/apps/')) {
          return new Response(JSON.stringify({
            app_id: 'app-test-voice-001',
            name: 'M2W Realty Voice Agent'
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
      }
      return realFetch(url, init);
    };

    const callRes = await srv.req('POST', '/api/telephony/outbound', {
      phone: '+919811199901',
      customerName: 'Amit Sharma',
      scriptId: publishedAltScript.scriptId
    });
    assert.equal(callRes.status, 201, JSON.stringify(callRes.json));
    assert.equal(capturedSarvamRequests.length, 1);

    // Exact Sarvam payload uses selected script's app_version (42) & rendered greeting override (uses verified firstName)
    const sent = capturedSarvamRequests[0];
    assert.equal(sent.app_config.app_version, 42);
    assert.equal(
      sent.app_config.app_overrides.initial_bot_message,
      'Namaste Amit, Bambora Farms site visit confirm karne ke liye call kiya hai.'
    );

    // Persisted CallRecord records selected scriptId, scriptName, scriptVersionId, and appVersion
    const savedCall = await srv.store.getCall(callRes.json.callId);
    assert.equal(savedCall.scriptId, publishedAltScript.scriptId);
    assert.equal(savedCall.scriptName, 'Bambora Farms — Site Visit Confirmation');
    assert.equal(savedCall.scriptVersionId, altVer.versionId);
    assert.equal(savedCall.appVersion, '42');

    // Global live deployment version v48 remained completely untouched
    const liveStillIntact = await srv.store.getScriptVersion(liveVer.versionId);
    assert.equal(liveStillIntact.lifecycleStatus, 'live');
    assert.equal(liveStillIntact.sarvamAppVersion, 48);
  } finally {
    globalThis.fetch = realFetch;
    await srv.close();
  }
});

test('Customer account outbound pins the selected company’s verified CRM app version even when the shared inbound deployment is on another version', async () => {
  const srv = await createScriptTestServer({
    providerAccountMode: 'customer_account',
    sarvamConnectionId: 'conn-test-123',
    sarvamAppVersion: 48
  });
  const realFetch = globalThis.fetch;
  const capturedSarvamRequests = [];
  try {
    const agent = await srv.store.getAgent();
    const current = await srv.store.createScriptVersion({
      agentId: agent.agentId,
      versionNumber: 4,
      sarvamAppId: 'app-test-voice-001',
      sarvamAppVersion: 4,
      label: 'Oops CRM publication v4',
      lifecycleStatus: 'live',
      lastPublishResult: {
        status: 'outbound_verified',
        verified: true,
        scope: 'instant_outbound',
        attemptedVersion: 4,
        timestamp: new Date().toISOString()
      },
      editedConfig: {
        systemPrompt: 'Oops! We Did It software, website, application, and automation script.',
        outboundGreeting: 'Namaste, main Oops! We Did It se Priya bol rahi hoon.'
      }
    });
    const old = await srv.store.createScriptVersion({
      agentId: agent.agentId,
      versionNumber: 3,
      sarvamAppId: 'app-test-voice-001',
      sarvamAppVersion: 3,
      label: 'Old Oops CRM publication v3',
      lifecycleStatus: 'archived',
      editedConfig: { systemPrompt: 'Old company script.' }
    });
    const script = await srv.store.createCallScript({
      agentId: agent.agentId,
      name: 'Oops current CRM script',
      callDirection: 'outbound',
      publishedVersion: 4,
      linkedVersionId: current.versionId,
      status: 'active'
    });
    const second = await srv.req('POST', '/api/companies', { name: 'Almost Done', agentName: 'Vidhi' });
    assert.equal(second.status, 201);
    const secondCompanyId = second.json.company.companyId;
    const secondStore = srv.scopedStore.registry.storeFor(secondCompanyId);
    const secondAgent = await secondStore.getAgent();
    assert.ok(secondAgent);
    const secondVersion = await secondStore.createScriptVersion({
      agentId: secondAgent.agentId,
      label: 'Almost Done CRM publication',
      sarvamAppId: 'app-test-voice-001',
      sarvamAppVersion: 5,
      lifecycleStatus: 'live',
      lastPublishResult: { status: 'outbound_verified', verified: true, scope: 'instant_outbound' },
      editedConfig: { outboundGreeting: 'Hello, this is Vidhi from Almost Done calling about marketing.' }
    });
    await secondStore.createLead({ name: 'Amit Sharma', phone: '+919811199903', consentStatus: 'opted_in' });
    await srv.store.createLead({
      name: 'Amit Sharma',
      phone: '+919811199901',
      consentStatus: 'opted_in',
      consentGranted: true
    });
    await srv.store.createLead({
      name: 'Amit Sharma',
      phone: '+919811199902',
      consentStatus: 'opted_in',
      consentGranted: true
    });

    globalThis.fetch = async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes('sarvam.ai')) {
        const deployment = {
          deployment_id: 'deployment-test-001',
          name: 'Shared inbound line',
          status: 'ACTIVE',
          app_id: 'app-test-voice-001',
          app_version: 48,
          connection_id: 'conn-test-123',
          agent_phone_number: '+14155550100',
          connection_configs: [{ connection_id: 'conn-test-123', phone_numbers: ['+14155550100'], is_outbound_available: true }]
        };
        if (urlStr.endsWith('/deployments')) {
          return new Response(JSON.stringify({ items: [deployment] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (urlStr.includes('/deployments/')) {
          return new Response(JSON.stringify(deployment), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (urlStr.endsWith('/outbounds')) {
          capturedSarvamRequests.push(JSON.parse(String(init?.body || '{}')));
          return new Response(JSON.stringify({ attempt_id: `att-company-${capturedSarvamRequests.length}`, status: 'INITIATED' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (urlStr.includes('/apps/')) {
          return new Response(JSON.stringify({ app_id: 'app-test-voice-001', name: 'Company CRM Voice Agent' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
      }
      return realFetch(url, init);
    };

    const call = await srv.req('POST', '/api/telephony/outbound', {
      phone: '+919811199901', customerName: 'Amit Sharma', scriptId: script.scriptId
    });
    assert.equal(call.status, 201, JSON.stringify(call.json));
    assert.equal(capturedSarvamRequests.length, 1);
    assert.equal(capturedSarvamRequests[0].app_config.app_version, 4);
    assert.equal(capturedSarvamRequests[0].app_config.app_id, 'app-test-voice-001');
    const saved = await srv.store.getCall(call.json.callId);
    assert.equal(saved.scriptVersionId, current.versionId);
    assert.equal(saved.appVersion, '4');

    const stale = await srv.req('POST', '/api/telephony/outbound', {
      phone: '+919811199902', customerName: 'Amit Sharma', scriptVersionId: old.versionId
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, 'STALE_COMPANY_SCRIPT_SELECTED');
    assert.equal(capturedSarvamRequests.length, 1, 'stale company script must be blocked before provider dial');

    const almostOptions = await srv.req('GET', `/api/agents/${secondAgent.agentId}/calling-options`, null, { company: secondCompanyId });
    assert.deepEqual(almostOptions.json.versions.map((row) => row.versionId), [secondVersion.versionId]);
    const wrongCompany = await srv.req('POST', '/api/telephony/outbound', {
      phone: '+919811199903', scriptVersionId: current.versionId
    }, { company: secondCompanyId });
    assert.equal(wrongCompany.status, 404);
    assert.equal(capturedSarvamRequests.length, 1);

    const secondCall = await srv.req('POST', '/api/telephony/outbound', {
      phone: '+919811199903'
    }, { company: secondCompanyId });
    assert.equal(secondCall.status, 201, JSON.stringify(secondCall.json));
    assert.equal(capturedSarvamRequests[1].app_config.app_version, 5);
    assert.match(capturedSarvamRequests[1].app_config.app_overrides.initial_bot_message, /Vidhi from Almost Done/);
    assert.equal((await secondStore.getCall(secondCall.json.callId)).scriptVersionId, secondVersion.versionId);
  } finally {
    globalThis.fetch = realFetch;
    await srv.close();
  }
});

test('Multi-Company Isolation & Honest Call Transfer Status: scripts stay isolated per company and disconnected Sarvam never reports Synced & Confirmed', async () => {
  const srv = await createScriptTestServer();
  try {
    const m2wAgent = await srv.store.getAgent();
    // Create a second company
    const acmeRes = await srv.req('POST', '/api/companies', { name: 'Sunrise Villas', agentName: 'Ananya' });
    assert.equal(acmeRes.status, 201);
    const acmeId = acmeRes.json.company.companyId;
    const acmeAgents = await srv.req('GET', '/api/agents', null, { company: acmeId });
    const acmeAgentId = acmeAgents.json.agents[0].agentId;

    // Create scripts in both companies
    await srv.req('POST', `/api/agents/${m2wAgent.agentId}/scripts`, {
      name: 'Bambora Farms Exclusive Script',
      commonInstructions: 'M2W Realty Bambora script.'
    });
    await srv.req('POST', `/api/agents/${acmeAgentId}/scripts`, {
      name: 'Sunrise Villas Exclusive Script',
      commonInstructions: 'Sunrise Villas script.'
    }, { company: acmeId });

    const m2wScripts = await srv.req('GET', `/api/agents/${m2wAgent.agentId}/scripts`);
    const acmeScripts = await srv.req('GET', `/api/agents/${acmeAgentId}/scripts`, null, { company: acmeId });

    assert.ok(m2wScripts.json.scripts.some((s) => s.name === 'Bambora Farms Exclusive Script'));
    assert.ok(!m2wScripts.json.scripts.some((s) => s.name === 'Sunrise Villas Exclusive Script'));
    assert.ok(acmeScripts.json.scripts.some((s) => s.name === 'Sunrise Villas Exclusive Script'));
    assert.ok(!acmeScripts.json.scripts.some((s) => s.name === 'Bambora Farms Exclusive Script'));

    // Stale 'synced_to_sarvam' in DB when Sarvam Admin OAuth is NOT connected must NEVER report synced_to_sarvam
    await srv.store.updateAgent(m2wAgent.agentId, {
      humanTransferConfig: {
        enabled: true,
        destinationPhone: '+919818482556',
        executiveName: 'Senior Sales Executive',
        syncStatus: 'synced_to_sarvam',
        sarvamSyncStatus: 'synced_to_sarvam',
        lastSyncedAt: '2026-11-15T10:00:00.000Z'
      }
    });
    const trState = await srv.req('GET', `/api/agents/${m2wAgent.agentId}/human-transfer`);
    assert.equal(trState.status, 200);
    assert.notEqual(trState.json.config.syncStatus, 'synced_to_sarvam');
    assert.equal(trState.json.config.syncStatus, 'local_saved');
    assert.equal(trState.json.syncSummary.requiresSarvamReconnect, true);
  } finally {
    await srv.close();
  }
});
