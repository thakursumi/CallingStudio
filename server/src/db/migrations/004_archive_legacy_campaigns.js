import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMongoTargetSummary } from '../mongoHealth.js';

const DEFAULT_BACKUP_DIR = fileURLToPath(new URL('../../../data/backups', import.meta.url));
const LEGACY_CAMPAIGN_RE = /\b(?:bambora(?:\s+farms?|\s+farmhouse)?|m2w(?:\s+realty)?)\b/i;

/**
 * Migration 004 archives campaigns whose saved business identity is retired.
 * It snapshots each affected tenant before mutation, preserves status/queue/call history,
 * and adds an archive marker so workers cannot start or resume the old script.
 */
export async function archiveLegacyCampaigns({ registry, dryRun = false, backupDir = DEFAULT_BACKUP_DIR, now = new Date(), log = () => {} }) {
  await registry.refresh(true);
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const report = { dryRun, archived: [], skipped: [] };

  for (const companyId of registry.companyIdsForWork()) {
    const store = registry.storeFor(companyId);
    const campaigns = await store.listCampaigns();
    const candidates = campaigns.filter((campaign) => !campaign.isArchived
      && LEGACY_CAMPAIGN_RE.test(`${campaign.name || ''} ${campaign.purpose || ''} ${campaign.objective || ''}`));
    if (!candidates.length) continue;

    const backupFile = path.join(backupDir, `pre-migration-004-${stamp}-${companyId}.json`);
    if (!dryRun) {
      await fs.mkdir(backupDir, { recursive: true });
      const snapshot = await store.exportTenantDataSnapshot();
      await fs.writeFile(backupFile, JSON.stringify({ migration: '004', companyId, backedUpAt: now.toISOString(), snapshot }, null, 2));
    }

    for (const campaign of candidates) {
      report.archived.push({ companyId, campaignId: campaign.campaignId, name: campaign.name, priorStatus: campaign.status, backupFile: dryRun ? '' : backupFile });
      if (!dryRun) {
        await store.updateCampaign(campaign.campaignId, {
          isArchived: true,
          archivedAt: campaign.archivedAt || now.toISOString(),
          archiveReason: 'Legacy business campaign archived by migration 004; prior status and call results preserved.'
        });
      }
    }
    log(`${companyId}: archived ${candidates.length} legacy campaign(s)${dryRun ? ' (dry run)' : `; backup ${backupFile}`}`);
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
  const dryRun = args.has('--dry-run');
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
      throw new Error('MongoDB is unavailable. Run --local-only only when you intentionally want to migrate the local development mirror.');
    }
    const report = await archiveLegacyCampaigns({ registry, dryRun, log: console.log });
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    console.error('Migration failed:', err.message);
    process.exitCode = 1;
  } finally {
    await registry.close();
    await baseStore.close();
  }
}
