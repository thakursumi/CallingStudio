import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMongoTargetSummary } from '../mongoHealth.js';
import { saveLocalDraftVersion } from '../../services/scriptLifecycle.js';
import { generateScriptBundle } from '../../services/scriptEngine.js';
import { inspectCompanyAgentIdentity } from '../../services/companyAgentIdentity.js';

const DEFAULT_BACKUP_DIR = fileURLToPath(new URL('../../../data/backups', import.meta.url));
const REQUIRED_COMPANIES = {
  'company-oops-we-did-it-2f99dd6d': { name: 'Oops! We Did It', agentName: 'Priya' },
  'company-almost-done-e8e2cb98': { name: 'Almost Done', agentName: 'Vidhi' }
};
const RETIRED_BUSINESS_RE = /\b(?:m2w(?:\s+realty)?|bambora(?:\s+farms?|\s+farmhouse)?)\b/i;
const LEGACY_PROPERTY_RE = /\b(?:farmhouse\s+(?:plots?|selling|investment)|plot\s+(?:selling|investment|booking)|property\s+investment\s+pitch|site\s+visit\s+(?:booking|sales))\b/i;
const SAFE_START = '09:30';
const SAFE_END = '19:00';
const SAFE_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

function safeKnowledgeNotes(items = []) {
  return (items || [])
    .filter((item) => item.verificationStatus === 'verified' && item.allowedToStateOnCall && item.claim
      && !RETIRED_BUSINESS_RE.test(JSON.stringify(item)) && !LEGACY_PROPERTY_RE.test(JSON.stringify(item)))
    .map((item) => `- ${item.title ? `${item.title}: ` : ''}${item.claim}`)
    .join('\n');
}

function languageCode(profile = {}) {
  const value = profile.preferredLanguage || profile.voice?.language || 'hinglish';
  return value === 'hinglish' ? 'en-hi' : value;
}

/**
 * Archive only legacy active script configurations, then save a company grounded local draft.
 * It never syncs, commits or deploys to the phone provider and leaves CRM/call records untouched.
 */
export async function repairAgentConfigurations({
  registry,
  baseStore,
  dryRun = false,
  backupDir = DEFAULT_BACKUP_DIR,
  now = new Date(),
  log = () => {}
}) {
  await registry.refresh(true);
  const plan = [];
  for (const [companyId, expected] of Object.entries(REQUIRED_COMPANIES)) {
    const company = registry.get(companyId);
    const record = registry.getRecord(companyId);
    const store = registry.storeFor(companyId);
    if (!company || !record) throw new Error(`Required stable company ID ${companyId} is missing. Nothing was changed.`);
    if (company.name !== expected.name) {
      throw new Error(`Company mapping mismatch: ${companyId} is ${company.name}, expected ${expected.name}. Nothing was changed.`);
    }
    const agents = await store.listAgents();
    const primary = agents.find((item) => item.isDefault) || agents.find((item) => item.active !== false);
    if (!primary) throw new Error(`${company.name} has no active AI agent. Nothing was changed.`);
    const versions = (await store.listScriptVersions(primary.agentId)) || [];
    const knowledge = await store.listKnowledge();
    const legacyKnowledge = knowledge.filter((item) => item.verificationStatus !== 'quarantined'
      && (RETIRED_BUSINESS_RE.test(JSON.stringify(item)) || LEGACY_PROPERTY_RE.test(JSON.stringify(item))));
    const companyScriptState = record.scripts || { versions: [] };
    const legacyCompanyScriptVersions = (companyScriptState.versions || []).filter((version) => version.status !== 'archived'
      && (RETIRED_BUSINESS_RE.test(JSON.stringify(version)) || LEGACY_PROPERTY_RE.test(JSON.stringify(version))));
    const bundle = generateScriptBundle({ company: record, profile: record.profile, knowledge });
    const identity = { name: expected.name, agentName: expected.agentName };
    const legacyVersions = versions.filter((version) => version.lifecycleStatus !== 'archived'
      && !inspectCompanyAgentIdentity({ company: identity, agent: primary, version }).ok);
    const secondaryLegacyAgents = agents.filter((agent) => agent.agentId !== primary.agentId && agent.active !== false
      && !inspectCompanyAgentIdentity({ company: identity, agent }).ok);
    const secondaryAgentVersions = (await Promise.all(secondaryLegacyAgents.map(async (agent) => ({
      agentId: agent.agentId,
      versions: await store.listScriptVersions(agent.agentId)
    })))).flatMap(({ agentId, versions: rows }) => (rows || [])
      .filter((version) => version.lifecycleStatus !== 'archived')
      .map((version) => ({ ...version, _agentId: agentId })));
    const allActiveLegacy = legacyVersions.length || secondaryAgentVersions.length || legacyCompanyScriptVersions.length
      || legacyKnowledge.length || secondaryLegacyAgents.length || !inspectCompanyAgentIdentity({
      company: identity,
      agent: primary
    }).ok;
    const hours = record.settings?.callingHours || {};
    const hoursNeedRepair = (hours.start === '00:00' && hours.end === '23:59')
      || (Array.isArray(hours.workingDays) && hours.workingDays.length === 7);
    const existingSafeDraft = versions.find((version) => version.lifecycleStatus === 'local_draft'
      && version.label === `${expected.name} identity safe draft`
      && version.editedConfig?.business === expected.name
      && version.editedConfig?.assistantName === expected.agentName
      && inspectCompanyAgentIdentity({ company: identity, agent: primary, version }).ok);
    const agentNeedsRepair = primary.business !== expected.name
      || primary.assistantName !== expected.agentName
      || primary.systemPrompt !== bundle.systemPrompt
      || primary.inboundGreeting !== bundle.agentFields.inboundGreeting
      || primary.outboundGreeting !== bundle.agentFields.outboundGreeting
      || primary.active === false
      || primary.isDefault !== true;
    const needsChange = Boolean(allActiveLegacy || hoursNeedRepair || agentNeedsRepair || !existingSafeDraft);
    plan.push({
      companyId,
      expected,
      record,
      store,
      primary,
      agents,
      versions,
      legacyVersions,
      secondaryAgentVersions,
      legacyCompanyScriptVersions,
      legacyKnowledge,
      secondaryLegacyAgents,
      allActiveLegacy: Boolean(allActiveLegacy),
      hoursNeedRepair,
      knowledge,
      bundle,
      existingSafeDraft,
      agentNeedsRepair,
      needsChange
    });
  }

  const report = { dryRun, liveProviderChanged: false, companies: [] };
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  for (const item of plan) {
    const entry = {
      companyId: item.companyId,
      company: item.expected.name,
      agentName: item.expected.agentName,
      primaryAgentId: item.primary.agentId,
      archivedLegacyVersions: item.legacyVersions.map((version) => version.versionId),
      archivedSecondaryVersions: item.secondaryAgentVersions.map((version) => version.versionId),
      archivedCompanyScriptVersions: item.legacyCompanyScriptVersions.map((version) => version.versionId),
      quarantinedLegacyKnowledge: item.legacyKnowledge.map((knowledge) => knowledge.itemId),
      deactivatedLegacyAgents: item.secondaryLegacyAgents.map((agent) => agent.agentId),
      callingHoursReset: item.hoursNeedRepair,
      draftVersionId: '',
      backupFile: '',
      changed: item.needsChange
    };
    if (!dryRun && item.needsChange) {
      await fs.mkdir(backupDir, { recursive: true });
      const backupFile = path.join(backupDir, `pre-migration-005-${stamp}-${item.companyId}.json`);
      const globalSettings = await baseStore.getSettings();
      const metadata = item.companyId === registry.DEFAULT_COMPANY_ID
        ? globalSettings.defaultCompany || {}
        : (globalSettings.companies || []).find((company) => company.companyId === item.companyId) || {};
      await fs.writeFile(backupFile, JSON.stringify({
        migration: '005',
        companyId: item.companyId,
        backedUpAt: now.toISOString(),
        companyMetadata: metadata,
        routingMetadata: {
          liveCompanyId: globalSettings.liveCompanyId || registry.liveCompanyId(),
          sarvamScriptOwnerCompanyId: globalSettings.sarvamScriptOwnerCompanyId || registry.scriptOwnerId(),
          liveScriptIdentityVerified: globalSettings.liveScriptIdentityVerified === true,
          liveScriptIdentityCompanyId: globalSettings.liveScriptIdentityCompanyId || '',
          liveScriptIdentityVersionId: globalSettings.liveScriptIdentityVersionId || ''
        },
        tenantSnapshot: await item.store.exportTenantDataSnapshot()
      }, null, 2));
      entry.backupFile = backupFile;

      if (item.record.agentName !== item.expected.agentName) {
        await registry.update(item.companyId, { agentName: item.expected.agentName });
      }

      for (const version of item.legacyVersions) {
        await item.store.updateScriptVersion(version.versionId, {
          lifecycleStatus: 'archived',
          retiredIdentityArchivedAt: now.toISOString(),
          retiredIdentityArchiveReason: 'Retired M2W/Bambora prompt archived during company agent identity repair. The immutable provider deployment was not changed.'
        });
      }
      for (const version of item.secondaryAgentVersions) {
        await item.store.updateScriptVersion(version.versionId, {
          lifecycleStatus: 'archived',
          retiredIdentityArchivedAt: now.toISOString(),
          retiredIdentityArchiveReason: 'Retired company identity prompt archived during company agent identity repair.'
        });
      }
      if (item.legacyCompanyScriptVersions.length) {
        await registry.patchRecord(item.companyId, (record) => ({
          scripts: {
            ...(record.scripts || {}),
            versions: (record.scripts?.versions || []).map((version) => item.legacyCompanyScriptVersions.some((old) => old.versionId === version.versionId)
              ? { ...version, status: 'archived', archivedAt: now.toISOString(), archiveReason: 'Retired business prompt archived during company identity repair.' }
              : version)
          }
        }));
      }
      for (const knowledge of item.legacyKnowledge) {
        await item.store.updateKnowledge(knowledge.itemId, {
          verificationStatus: 'quarantined',
          allowedToStateOnCall: false,
          quarantineReason: `Retired M2W/Bambora business content preserved but removed from active AI retrieval. Previous status: ${knowledge.verificationStatus}.`
        });
      }
      for (const agent of item.secondaryLegacyAgents) {
        await item.store.updateAgent(agent.agentId, { active: false, isDefault: false });
      }

      const currentCompany = registry.getRecord(item.companyId);
      const knowledge = item.knowledge;
      const bundle = item.bundle;
      const language = languageCode(currentCompany.profile);
      const patchedAgent = await item.store.updateAgent(item.primary.agentId, {
        name: `${currentCompany.name} AI Agent`,
        assistantName: currentCompany.agentName,
        business: currentCompany.name,
        role: `AI voice assistant for ${currentCompany.name}`,
        primaryLanguage: language,
        inboundGreeting: bundle.agentFields.inboundGreeting,
        outboundGreeting: bundle.agentFields.outboundGreeting,
        systemPrompt: bundle.systemPrompt,
        objectives: bundle.agentFields.objectives,
        knowledgeNotes: safeKnowledgeNotes(knowledge),
        active: true,
        isDefault: true
      });
      const draft = item.existingSafeDraft || await saveLocalDraftVersion({
        store: item.store,
        config: registry.config,
        agentId: patchedAgent.agentId,
        createdBy: 'migration-005',
        actor: { name: 'migration-005', role: 'admin' },
        input: {
          label: `${currentCompany.name} identity safe draft`,
          commitNotes: 'Company identity and approved knowledge draft. Provider publication requires live database and provider verification.',
          editedConfig: {
            name: patchedAgent.name,
            assistantName: currentCompany.agentName,
            business: currentCompany.name,
            role: patchedAgent.role,
            primaryLanguage: language,
            ttsModel: patchedAgent.ttsModel || registry.config.sarvamTtsModel || 'bulbul:v4-flash',
            voice: patchedAgent.voice || registry.config.sarvamTtsSpeaker || 'simran_enhi_customer',
            voicePace: Number(patchedAgent.voicePace) || 1.03,
            inboundGreeting: bundle.agentFields.inboundGreeting,
            outboundGreeting: bundle.agentFields.outboundGreeting,
            systemPrompt: bundle.systemPrompt,
            promptMode: 'exact_sarvam',
            objectives: bundle.agentFields.objectives,
            knowledgeNotes: safeKnowledgeNotes(knowledge)
          }
        }
      });
      entry.draftVersionId = draft.versionId;

      if (item.hoursNeedRepair) {
        await registry.patchRecord(item.companyId, (record) => ({
          settings: {
            ...(record.settings || {}),
            callingHours: {
              ...(record.settings?.callingHours || {}),
              start: SAFE_START,
              end: SAFE_END,
              workingDays: Array.isArray(record.settings?.callingHours?.workingDays)
                && record.settings.callingHours.workingDays.length
                && record.settings.callingHours.workingDays.length < 7
                ? record.settings.callingHours.workingDays
                : SAFE_DAYS
            }
          }
        }));
      }
    }
    report.companies.push(entry);
    log(`${item.companyId}: ${JSON.stringify({ archivedLegacyVersions: entry.archivedLegacyVersions.length, deactivatedLegacyAgents: entry.deactivatedLegacyAgents.length, callingHoursReset: entry.callingHoursReset, draftVersionId: entry.draftVersionId, dryRun })}`);
  }

  if (!dryRun && plan.some((item) => item.needsChange)) {
    // Force a fresh manual publish/verification. Saved provider state may predate the repaired identity.
    await baseStore.updateSettings({
      liveScriptIdentityVerified: false,
      liveScriptIdentityCompanyId: '',
      liveScriptIdentityVersionId: '',
      liveScriptIdentityVerifiedAt: ''
    });
    await baseStore.logActivity?.({
      type: 'migration_005',
      title: 'Company AI agent identities repaired',
    detail: JSON.stringify(report.companies.map((item) => ({ companyId: item.companyId, draftVersionId: item.draftVersionId, archived: item.archivedLegacyVersions.length }))),
      entityId: 'migration-005'
    }).catch(() => {});
  }
  return report;
}

function localMirrorPath(config) {
  const target = String(config.mongodbUri || '').trim();
  if (!target) return fileURLToPath(new URL('../../../data/m2w-local-db.json', import.meta.url));
  const safe = (value) => String(value || 'default').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const summary = parseMongoTargetSummary(target);
  return fileURLToPath(new URL(`../../../data/m2w-local-db--${safe(summary.host)}--${safe(summary.databaseName || 'default')}.json`, import.meta.url));
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  const args = new Set(process.argv.slice(2));
  const dryRun = !args.has('--apply');
  const localOnly = args.has('--local-only');
  const [{ loadConfig }, { createDataStore }, { createCompanyRegistry }] = await Promise.all([
    import('../../config/env.js'), import('../store.js'), import('../companies.js')
  ]);
  const config = loadConfig();
  const baseStore = await createDataStore(config, {
    deferInitialConnect: false,
    ...(localOnly ? { forceLocalStore: true, dataFilePath: localMirrorPath(config) } : {})
  });
  const registry = createCompanyRegistry({ config, baseStore, ...(localOnly ? { storeOptions: { forceLocalStore: true } } : {}) });
  try {
    if (!dryRun && !localOnly && baseStore.getMode().mode !== 'mongodb') {
      throw new Error('MongoDB is unavailable. Run --local-only only when intentionally repairing the local development mirror.');
    }
    const report = await repairAgentConfigurations({ registry, baseStore, dryRun, log: console.log });
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    console.error('Migration failed:', err.message);
    process.exitCode = 1;
  } finally {
    await registry.close();
    await baseStore.close();
  }
}
