import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { activeApproved } from '../../services/scriptEngine.js';

/**
 * Migration 002 — business transformation.
 *
 *  1. Archives legacy real-estate business content so it can no longer influence calls:
 *     knowledge items -> quarantined (reason + previous status kept), call scripts -> archived,
 *     secondary legacy agents -> inactive, the primary agent keeps its ID (call history links to it)
 *     and is re-identified. Script versions are retained as archived history and a full JSON
 *     snapshot is written to server/data/archives/ first.
 *  2. Never touched: leads, calls, transcripts, recordings, summaries, follow-ups, appointments,
 *     campaign history, script version history, users.
 *  3. Pauses any legacy campaign that is running/scheduled so old leads are never auto-dialled
 *     under the new business.
 *  4. Applies the owner-specified company configuration (config/company-profiles.json), runs the
 *     industry-driven initialisation and creates company-specific DRAFT scripts. Human approval
 *     is required before a draft can be applied or used for a call.
 *  Idempotent: guarded by profile.initialized.legacyArchivedAt.
 */
const require = createRequire(import.meta.url);
const ARCHIVE_DIR = fileURLToPath(new URL('../../../data/archives', import.meta.url));

export function loadSeeds(file = fileURLToPath(new URL('../../../config/company-profiles.json', import.meta.url))) {
  const seeds = require(file);
  if (!seeds?.companies || typeof seeds.companies !== 'object') throw new Error('company-profiles.json has no companies.');
  return seeds;
}

export async function runBusinessTransformation({ registry, baseStore, seeds, dryRun = false, archiveDir = ARCHIVE_DIR, log = () => {}, actor = 'migration-002' }) {
  await registry.refresh(true);
  const report = { dryRun, companies: [] };
  for (const id of Object.keys(seeds.companies)) {
    if (!registry.get(id)) throw new Error(`company-profiles.json refers to unknown companyId ${id}. Nothing was changed.`);
  }

  for (const [companyId, seed] of Object.entries(seeds.companies)) {
    const rec = registry.getRecord(companyId);
    const store = registry.storeFor(companyId);
    const entry = { companyId, name: rec.name, archivedKnowledge: 0, archivedCallScripts: 0, archivedScriptVersions: 0, deactivatedAgents: 0, pausedCampaigns: 0, profileApplied: false, scriptDrafted: false, scriptApproved: false, skippedLegacyArchive: false };
    const alreadyArchived = Boolean(rec.profile?.initialized?.legacyArchivedAt);
    if (!dryRun && seed.agentName && seed.agentName !== rec.agentName) {
      await registry.patchRecord(companyId, () => ({ agentName: seed.agentName }));
    }
    const identity = registry.getRecord(companyId);

    if (alreadyArchived) {
      entry.skippedLegacyArchive = true;
    } else {
      const agents = (await store.listAgents?.()) || [];
      const knowledge = ((await store.listKnowledge?.()) || []).filter((k) => k.sourceReference !== 'company-profile');
      const callScripts = (await store.listCallScripts?.(undefined, { includeArchived: true }).catch(() => [])) || [];
      const campaigns = (await store.listCampaigns?.()) || [];
      const versions = (await store.listScriptVersions?.()) || [];
      const companyScriptVersions = rec.scripts?.versions || [];

      if (!dryRun && (agents.length || knowledge.length || callScripts.length)) {
        await fs.mkdir(archiveDir, { recursive: true });
        const file = path.join(archiveDir, `legacy-business-${companyId}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
        await fs.writeFile(file, JSON.stringify({ companyId, archivedAt: new Date().toISOString(), reason: 'business transformation (migration 002)', agents, knowledge, callScripts, scriptVersions: versions }, null, 2));
        entry.archiveFile = file;
      }

      for (const k of knowledge) {
        if (k.verificationStatus === 'quarantined' && !k.allowedToStateOnCall) continue;
        entry.archivedKnowledge += 1;
        if (!dryRun) {
          await store.updateKnowledge(k.itemId, {
            verificationStatus: 'quarantined',
            allowedToStateOnCall: false,
            quarantineReason: `Archived: legacy business content (migration 002). Previous status: ${k.verificationStatus}, allowed on call: ${Boolean(k.allowedToStateOnCall)}. Create new facts for ${rec.name}.`
          });
        }
      }
      for (const cs of callScripts) {
        if (cs.status === 'archived') continue;
        entry.archivedCallScripts += 1;
        if (!dryRun) await store.updateCallScript(cs.scriptId, { status: 'archived', isDefault: false });
      }
      entry.archivedScriptVersions = companyScriptVersions.filter((version) => version.status !== 'archived').length;
      if (!dryRun && entry.archivedScriptVersions) {
        await registry.patchRecord(companyId, (current) => ({
          scripts: {
            ...current.scripts,
            activeVersionId: '',
            versions: current.scripts.versions.map((version) => version.status === 'archived'
              ? version
              : {
                ...version,
                status: 'archived',
                archivedAt: new Date().toISOString(),
                archivedReason: 'Legacy business script archived during company transformation.'
              })
          }
        }));
      }
      const primary = agents.find((a) => a.isDefault) || agents.find((a) => a.active !== false) || agents[0];
      for (const a of agents) {
        if (primary && a.agentId === primary.agentId) continue;
        if (a.active === false) continue;
        entry.deactivatedAgents += 1;
        if (!dryRun) await store.updateAgent(a.agentId, { active: false, isDefault: false });
      }
      if (primary && !dryRun) {
        await store.updateAgent(primary.agentId, {
          name: `${identity.name} AI Agent`, business: identity.name, assistantName: identity.agentName, active: true, isDefault: true,
          knowledgeNotes: '', objectives: [],
          systemPrompt: `You are ${identity.agentName}, the AI assistant for ${identity.name}. Do not start a call until an administrator approves a company-specific script.`,
          inboundGreeting: `Namaste! ${identity.name} mein aapka swagat hai. Main ${identity.agentName}, ${identity.name} ki AI assistant hoon.`,
          outboundGreeting: `Namaste {{user_name}} ji, main ${identity.agentName}, ${identity.name} ki AI assistant hoon. Kya abhi baat karne ka convenient time hai?`
        });
      }
      for (const c of campaigns) {
        if (!['running', 'scheduled'].includes(c.status)) continue;
        entry.pausedCampaigns += 1;
        if (!dryRun) await store.updateCampaign(c.campaignId, { status: 'paused' });
      }
    }

    if (!dryRun) {
      await registry.updateProfile(companyId, seed.profile, { actor });
      await registry.initializeCompany(companyId, { actor });
      entry.profileApplied = true;
      await registry.patchRecord(companyId, (cur) => ({ profile: { ...cur.profile, initialized: { ...cur.profile.initialized, legacyArchivedAt: cur.profile.initialized?.legacyArchivedAt || new Date().toISOString() } } }));
      await registry.regenerateScripts(companyId, { actor, reason: 'business transformation draft', onlyIfStale: true });
      const cur = registry.getRecord(companyId);
      entry.scriptDrafted = Boolean(cur.scripts.versions.find((v) => v.status === 'draft'));
      entry.scriptApproved = Boolean(activeApproved(cur.scripts));
    }
    report.companies.push(entry);
    log(`${companyId}: ${JSON.stringify(entry)}`);
  }
  if (!dryRun) {
    await baseStore.logActivity?.({ type: 'migration_002', title: 'Business transformation applied', detail: JSON.stringify(report.companies.map((c) => ({ id: c.companyId, k: c.archivedKnowledge, s: c.archivedCallScripts, a: c.deactivatedAgents }))), entityId: 'migration-002' }).catch(() => {});
  }
  return report;
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  const { loadConfig } = await import('../../config/env.js');
  const { createDataStore } = await import('../store.js');
  const { createCompanyRegistry } = await import('../companies.js');
  const dryRun = !process.argv.includes('--apply');
  const config = loadConfig();
  const baseStore = await createDataStore(config, { deferInitialConnect: false });
  const registry = createCompanyRegistry({ config, baseStore });
  try {
    const report = await runBusinessTransformation({ registry, baseStore, seeds: loadSeeds(), dryRun, log: console.log });
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    console.error('Migration failed:', err.message);
    process.exitCode = 1;
  } finally {
    await registry.close();
    await baseStore.close();
  }
}
