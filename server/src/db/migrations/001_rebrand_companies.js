import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

/**
 * Migration 001 — company rebrand + per-company profile/script initialisation.
 *
 * Safe by construction:
 *  - requires a mapping file with explicit company IDs (company IDs are never changed);
 *  - only touches: company display name, agent `business` label, legacy knowledge facts
 *    (quarantined, previous status preserved), and creates DRAFT scripts. Calls, leads,
 *    transcripts, recordings, campaigns, follow-ups and users are never modified;
 *  - idempotent: re-running changes nothing once applied;
 *  - `dryRun` reports the plan without writing.
 */
const require = createRequire(import.meta.url);

export function loadMapping(file = fileURLToPath(new URL('../../../config/company-mapping.json', import.meta.url))) {
  const mapping = require(file);
  if (!Array.isArray(mapping?.mappings) || mapping.mappings.length === 0) throw new Error('company-mapping.json has no mappings.');
  const ids = new Set();
  for (const m of mapping.mappings) {
    if (!m.companyId || !m.newName) throw new Error(`Invalid mapping entry: ${JSON.stringify(m)}`);
    if (ids.has(m.companyId)) throw new Error(`Duplicate companyId in mapping: ${m.companyId}`);
    ids.add(m.companyId);
  }
  const names = mapping.mappings.map((m) => m.newName.toLowerCase());
  if (new Set(names).size !== names.length) throw new Error('Mapping contains duplicate new names.');
  return mapping;
}

const LEGACY_FACT_RE = /m2w|bambora/i;

export async function runCompanyRebrandMigration({ registry, baseStore, mapping, dryRun = false, log = () => {} }) {
  await registry.refresh(true);
  const report = { dryRun, companies: [], legacyFactsQuarantined: 0 };

  // 1. Validate the whole mapping before touching anything.
  for (const m of mapping.mappings) {
    if (!registry.get(m.companyId)) throw new Error(`Mapping refers to unknown companyId ${m.companyId}. Nothing was changed.`);
  }
  const taken = registry.list().filter((c) => !mapping.mappings.some((m) => m.companyId === c.companyId)).map((c) => c.name.toLowerCase());
  for (const m of mapping.mappings) {
    if (taken.includes(m.newName.toLowerCase())) throw new Error(`New name "${m.newName}" already used by another company. Nothing was changed.`);
  }

  for (const m of mapping.mappings) {
    const before = registry.get(m.companyId);
    const entry = { companyId: m.companyId, from: before.name, to: m.newName, renamed: false, agentsRelabelled: 0, factsQuarantined: 0, draftCreated: false };
    const store = registry.storeFor(m.companyId);

    if (before.name !== m.newName) {
      entry.renamed = true;
      if (!dryRun) await registry.update(m.companyId, { name: m.newName });
    }

    for (const agent of (await store.listAgents?.()) || []) {
      const label = String(agent.business || '');
      if (label && label !== m.newName && (label === m.legacyName || label === before.name)) {
        entry.agentsRelabelled += 1;
        if (!dryRun) await store.updateAgent(agent.agentId, { business: m.newName });
      }
    }

    // Facts written for the previous brand must not be spoken for the new one until re-verified.
    if (m.legacyName && /m2w/i.test(m.legacyName)) {
      for (const item of (await store.listKnowledge?.()) || []) {
        const text = `${item.title || ''} ${item.claim || ''} ${item.project || ''}`;
        if (LEGACY_FACT_RE.test(text) && item.verificationStatus !== 'quarantined') {
          entry.factsQuarantined += 1;
          report.legacyFactsQuarantined += 1;
          if (!dryRun) {
            await store.updateKnowledge(item.itemId, {
              verificationStatus: 'quarantined',
              allowedToStateOnCall: false,
              quarantineReason: `Written for legacy brand "${m.legacyName}". Re-verify for ${m.newName} before use. (Previous status: ${item.verificationStatus}, allowed on call: ${Boolean(item.allowedToStateOnCall)})`
            });
          }
        }
      }
    }

    if (!dryRun) {
      const rec = registry.getRecord(m.companyId);
      if (!rec.scripts.versions.length) {
        await registry.regenerateScripts(m.companyId, { actor: 'migration-001', reason: 'post-rebrand initial draft' });
        entry.draftCreated = true;
      }
    }
    report.companies.push(entry);
    log(`${m.companyId}: ${entry.from} -> ${entry.to}`);
  }

  if (!dryRun) {
    await baseStore.logActivity?.({
      type: 'migration_001',
      title: 'Company rebrand migration applied',
      detail: JSON.stringify(report.companies.map((c) => ({ id: c.companyId, to: c.to, renamed: c.renamed }))),
      entityId: 'migration-001'
    }).catch(() => {});
  }
  return report;
}

// CLI defaults to a read-only plan. Apply only with the explicit --apply flag.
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
    const mapping = loadMapping();
    const report = await runCompanyRebrandMigration({ registry, baseStore, mapping, dryRun, log: (m) => console.log(m) });
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    console.error('Migration failed:', err.message);
    process.exitCode = 1;
  } finally {
    await registry.close();
    await baseStore.close();
  }
}

