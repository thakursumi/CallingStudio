import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDataStore } from '../src/db/store.js';
import { createCompanyRegistry } from '../src/db/companies.js';
import { repairAgentConfigurations } from '../src/db/migrations/005_repair_agent_configuration.js';

const ALL_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const config = {
  nodeEnv: 'test', isProd: false, mongodbUri: '', skipSampleSeed: true,
  sarvamTtsModel: 'bulbul:v4-flash', sarvamTtsSpeaker: 'simran_enhi_customer',
  callingHoursStart: '00:00', callingHoursEnd: '23:59', callingHoursTimezone: 'Asia/Kolkata',
  dataRetentionDays: 90, recordingConsentRequired: true
};
const OOPS_ID = 'company-oops-we-did-it-2f99dd6d';
const ALMOST_ID = 'company-almost-done-e8e2cb98';

test('migration 005 backs up and repairs agent identities without changing call/contact history; rerun is idempotent', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-repair-005-'));
  const baseStore = await createDataStore(config, {
    forceLocalStore: true,
    skipSampleSeed: true,
    dataFilePath: path.join(tmpDir, 'base.json')
  });
  const registry = createCompanyRegistry({
    config,
    baseStore,
    storeOptions: { forceLocalStore: true },
    dataDir: tmpDir
  });
  try {
    await baseStore.updateSettings({
      defaultCompany: { name: 'M2W Realty', agentName: 'Priya', profile: {
        industryKey: 'real_estate', industry: 'Real Estate'
      }, settings: { callingHours: { start: '00:00', end: '23:59', timezone: 'Asia/Kolkata', workingDays: ALL_DAYS } } },
      companies: [
        {
          companyId: OOPS_ID, name: 'Oops! We Did It', agentName: 'Priya',
          profile: { industryKey: 'software', industry: 'Software Development and Technology', description: 'Software and technology services for businesses.', services: [{ name: 'CRM Solutions', status: 'confirmed' }] },
          settings: { callingHours: { start: '00:00', end: '23:59', timezone: 'Asia/Kolkata', workingDays: ALL_DAYS } },
          scripts: { versions: [] }
        },
        {
          companyId: ALMOST_ID, name: 'Almost Done', agentName: 'Vidhi',
          profile: { industryKey: 'marketing', industry: 'Marketing, Branding and Digital Growth', description: 'Marketing and growth services.' },
          settings: { callingHours: { start: '00:00', end: '23:59', timezone: 'Asia/Kolkata', workingDays: ALL_DAYS } },
          scripts: { versions: [] }
        }
      ],
      liveCompanyId: OOPS_ID,
      liveScriptIdentityVerified: true,
      liveScriptIdentityCompanyId: OOPS_ID,
      liveScriptIdentityVersionId: 'ver-old-live'
    });
    await registry.refresh(true);

    const firstStore = registry.storeFor(OOPS_ID);
    const firstAgent = (await firstStore.listAgents())[0];
    await firstStore.updateAgent(firstAgent.agentId, {
      business: 'M2W Realty', assistantName: 'Geetakshi',
      inboundGreeting: 'Namaste M2W Realty, welcome to Bambora Farms.',
      outboundGreeting: 'M2W Realty calling about Bambora Farms.',
      systemPrompt: 'You are Geetakshi for M2W Realty and Bambora Farms.'
    });
    await firstStore.createScriptVersion({
      versionId: 'ver-old-live', agentId: firstAgent.agentId, versionNumber: 40,
      label: 'Legacy live script', lifecycleStatus: 'live', sarvamAppVersion: 40,
      editedConfig: { business: 'M2W Realty', assistantName: 'Geetakshi', systemPrompt: 'M2W Realty and Bambora Farms.' }
    });
    await firstStore.createKnowledge({
      itemId: 'legacy-kb-1', title: 'Bambora Farms', claim: 'Bambora Farms plots are available.',
      verificationStatus: 'verified', allowedToStateOnCall: true
    });
    await registry.patchRecord(OOPS_ID, () => ({ scripts: {
      activeVersionId: 'company-legacy-v1',
      versions: [{ versionId: 'company-legacy-v1', status: 'approved', systemPrompt: 'M2W Realty and Bambora Farms.' }]
    } }));
    const lead = await firstStore.createLead({ leadId: 'lead-history-1', name: 'Historical Contact', phone: '+919811100001', consentBasis: 'recorded original consent' });
    await firstStore.recordOrUpdateCall({ callId: 'call-history-1', leadId: lead.leadId, status: 'completed', transcriptText: 'Historical call transcript' });

    const backupDir = path.join(tmpDir, 'backups');
    const dry = await repairAgentConfigurations({ registry, baseStore, backupDir, dryRun: true, log: () => {} });
    assert.equal(dry.companies.find((item) => item.companyId === OOPS_ID).archivedLegacyVersions.length, 1);
    assert.equal((await firstStore.getScriptVersion('ver-old-live')).lifecycleStatus, 'live', 'dry run changes nothing');

    const result = await repairAgentConfigurations({ registry, baseStore, backupDir, log: () => {} });
    assert.equal(result.liveProviderChanged, false);
    assert.equal(result.companies.every((item) => item.backupFile), true);
    const repairedAgent = await firstStore.getAgent(firstAgent.agentId);
    assert.equal(repairedAgent.business, 'Oops! We Did It');
    assert.equal(repairedAgent.assistantName, 'Priya');
    assert.match(repairedAgent.outboundGreeting, /Priya/);
    assert.doesNotMatch(JSON.stringify(repairedAgent), /M2W|Bambora/i);
    assert.equal((await firstStore.getScriptVersion('ver-old-live')).lifecycleStatus, 'archived');
    assert.equal((await firstStore.getKnowledge('legacy-kb-1')).allowedToStateOnCall, false);
    assert.equal(registry.getRecord(OOPS_ID).scripts.versions[0].status, 'archived');
    const hours = registry.getRecord(OOPS_ID).settings.callingHours;
    assert.equal(hours.start, '09:30');
    assert.equal(hours.end, '19:00');
    assert.deepEqual(hours.workingDays, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    assert.equal((await firstStore.getCall('call-history-1')).transcriptText, 'Historical call transcript');
    assert.equal((await firstStore.getLead('lead-history-1')).consentBasis, 'recorded original consent');
    assert.equal((await baseStore.getSettings()).liveScriptIdentityVerified, false);

    const versionCountBefore = (await firstStore.listScriptVersions(firstAgent.agentId)).length;
    const rerun = await repairAgentConfigurations({ registry, baseStore, backupDir, log: () => {} });
    assert.equal(rerun.companies.every((item) => !item.changed), true, JSON.stringify(rerun.companies.map(({ companyId, changed, draftVersionId }) => ({ companyId, changed, draftVersionId }))));
    assert.equal((await firstStore.listScriptVersions(firstAgent.agentId)).length, versionCountBefore);
  } finally {
    await registry.close();
    await baseStore.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
