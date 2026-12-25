import dotenv from 'dotenv';
dotenv.config({ path: new URL('../../.env', import.meta.url).pathname });
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config/env.js';
import { createDataStore } from '../db/store.js';
import { createCompanyRegistry } from '../db/companies.js';
import { analyzeDuplicateLeads, mergeDuplicateLeadGroup, MERGE_CONFIRMATION_TOKEN } from '../services/leadMerge.js';

const args = process.argv.slice(2);
const flag = (name) => {
  const pref = `--${name}=`;
  const found = args.find((a) => a.startsWith(pref));
  return found ? found.slice(pref.length) : '';
};

const companyId = flag('company-id');
const confirmMerge = flag('confirm-merge');
const execute = args.includes('--execute') && confirmMerge === MERGE_CONFIRMATION_TOKEN;
const backupDir = fileURLToPath(new URL('../../data/backups', import.meta.url));

if (!companyId) {
  console.error('Usage: node server/src/scripts/reviewMergeDuplicateLeads.js --company-id=<id> [--execute --confirm-merge=YES_MERGE_DUPLICATES]');
  process.exit(1);
}

const config = loadConfig();
const baseStore = await createDataStore(config, { deferInitialConnect: false });
try {
  const registry = createCompanyRegistry({ config, baseStore, dataDir: path.join(config.dataDir || 'data', 'companies') });
  await registry.refresh(true);
  const companyStore = registry.storeFor(companyId);
  const analysis = await analyzeDuplicateLeads(companyStore);

  if (!execute) {
    console.log(JSON.stringify({ mode: 'dry_run', companyId, ...analysis }, null, 2));
    process.exit(0);
  }

  const results = [];
  for (const group of analysis.duplicateGroups) {
    results.push(await mergeDuplicateLeadGroup({
      store: companyStore,
      primaryLeadId: group.recommendedPrimaryLeadId,
      secondaryLeadIds: group.secondaryLeadIds,
      dryRun: false,
      confirmMerge,
      backupDir,
      actor: 'approved_cli_merge'
    }));
  }
  console.log(JSON.stringify({ mode: 'executed', companyId, results }, null, 2));
} finally {
  await baseStore.close();
}
