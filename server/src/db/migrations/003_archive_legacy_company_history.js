import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCompanySeed, defaultWorkspaceSettings, DEFAULT_COMPANY_ID, LEGACY_ARCHIVE_COMPANY_ID } from '../companies.js';
import { loadMapping } from './001_rebrand_companies.js';
import { parseMongoTargetSummary } from '../mongoHealth.js';

const DEFAULT_BACKUP_DIR = fileURLToPath(new URL('../../../data/backups', import.meta.url));

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

export function tenantSnapshotHash(snapshot = {}) {
  const normalized = Object.fromEntries(Object.keys(snapshot).sort().map((key) => {
    const rows = Array.isArray(snapshot[key]) ? snapshot[key] : [];
    return [key, rows.map(canonical).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))];
  }));
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export function tenantSnapshotCounts(snapshot = {}) {
  return Object.fromEntries(Object.keys(snapshot).sort().map((key) => [key, Array.isArray(snapshot[key]) ? snapshot[key].length : 0]));
}

async function resetPlatformBusinessProfile(baseStore, config = {}) {
  await baseStore.updateSettings({
    businessProfile: { businessName: 'Your Company', projectName: '', city: '', supportPhone: '' },
    callingHours: {
      start: config.callingHoursStart || '09:30',
      end: config.callingHoursEnd || '19:00',
      timezone: config.callingHoursTimezone || 'Asia/Kolkata',
      workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      respectDnd: true
    },
    privacyNotice: 'Company workspaces keep their own customer records and consent evidence. Follow each workspace retention policy and customer preferences.'
  });
}

async function writePrivateBackup({ sourceCompanyId, sourceCompany, sourceWorkspaceSettings, snapshot, backupDir }) {
  await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
  await fs.chmod(backupDir, 0o700).catch(() => {});
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `tenant-history-${sourceCompanyId}-${stamp}.json`);
  const payload = JSON.stringify({
    backedUpAt: new Date().toISOString(),
    sourceCompany,
    sourceWorkspaceSettings,
    tenantSnapshot: snapshot
  }, null, 2);
  await fs.writeFile(backupPath, payload, { encoding: 'utf8', mode: 0o600 });
  await fs.chmod(backupPath, 0o600).catch(() => {});
  return backupPath;
}

/**
 * Move old business data out of the active software workspace into a separate read-only
 * tenant. The full snapshot is backed up first, copied and verified, and only then replaced
 * with a clean active-company seed. Original IDs, consent evidence and relationships survive.
 */
export async function runLegacyHistoryArchive({
  registry,
  baseStore,
  mapping = loadMapping(),
  sourceCompanyId = DEFAULT_COMPANY_ID,
  archiveCompanyId = LEGACY_ARCHIVE_COMPANY_ID,
  dryRun = false,
  backupDir = DEFAULT_BACKUP_DIR,
  log = () => {}
} = {}) {
  await registry.refresh(true);
  const source = registry.get(sourceCompanyId);
  if (!source) throw new Error(`Source company ${sourceCompanyId} was not found. Nothing was changed.`);
  if (registry.isArchived(sourceCompanyId)) throw new Error('An archived company cannot be used as a migration source.');
  const mappingRow = mapping.mappings.find((row) => row.companyId === sourceCompanyId);
  if (!mappingRow || source.name !== mappingRow.newName) {
    throw new Error(`Company mapping must be applied first: ${sourceCompanyId} must be named "${mappingRow?.newName || 'the mapped company'}". Nothing was changed.`);
  }

  const settings = await baseStore.getSettings();
  const sourceRecord = registry.getRecord(sourceCompanyId);
  const legacyWorkspaceSettings = settings.defaultCompany?.settings || {
    retentionDays: settings.retentionDays,
    recordingEnabledByDefault: settings.recordingEnabledByDefault,
    requireExplicitRecordingConsent: settings.requireExplicitRecordingConsent,
    defaultN8nMode: settings.defaultN8nMode,
    businessProfile: settings.businessProfile || {},
    callingHours: settings.callingHours || {},
    automationPreferences: settings.automationPreferences || {},
    notificationPreferences: settings.notificationPreferences || {},
    privacyNotice: settings.privacyNotice || ''
  };
  const migrationState = settings.legacyArchiveMigrations?.[sourceCompanyId] || null;
  const sourceStore = registry.storeFor(sourceCompanyId);
  if (typeof sourceStore.exportTenantDataSnapshot !== 'function' || typeof sourceStore.replaceTenantDataSnapshot !== 'function') {
    throw new Error('The data store does not support verified tenant snapshots. Nothing was changed.');
  }

  if (migrationState?.status === 'completed') {
    const archiveStore = registry.storeFor(migrationState.archiveCompanyId);
    const archiveSnapshot = await archiveStore.exportTenantDataSnapshot();
    const archiveHash = tenantSnapshotHash(archiveSnapshot);
    if (archiveHash !== migrationState.archiveHash) {
      throw new Error('The archived history no longer matches the completed migration manifest. No data was changed.');
    }
    return { dryRun, alreadyApplied: true, sourceCompanyId, archiveCompanyId: migrationState.archiveCompanyId, counts: tenantSnapshotCounts(archiveSnapshot), archiveHash };
  }

  const snapshot = await sourceStore.exportTenantDataSnapshot();
  const sourceHash = tenantSnapshotHash(snapshot);
  const counts = tenantSnapshotCounts(snapshot);
  const hasData = Object.values(counts).some((count) => count > 0);
  if (!hasData) throw new Error('The source workspace has no tenant records to archive. Nothing was changed.');

  const existingArchive = registry.get(archiveCompanyId);
  if (existingArchive && (!existingArchive.archived || existingArchive.archiveSourceCompanyId !== sourceCompanyId)) {
    throw new Error(`Reserved archive id ${archiveCompanyId} belongs to another workspace. Nothing was changed.`);
  }
  const existingArchiveSnapshot = existingArchive
    ? await registry.storeFor(archiveCompanyId).exportTenantDataSnapshot()
    : null;
  const existingArchiveHasData = existingArchiveSnapshot && Object.values(tenantSnapshotCounts(existingArchiveSnapshot)).some((count) => count > 0);

  if (migrationState?.status === 'ready_to_reset') {
    if (!existingArchiveSnapshot || tenantSnapshotHash(existingArchiveSnapshot) !== migrationState.archiveHash) {
      throw new Error('The verified archive copy is missing or changed. The active workspace was not reset.');
    }
    const currentHash = tenantSnapshotHash(snapshot);
    if (![migrationState.sourceHash, migrationState.resetHash].includes(currentHash)) {
      throw new Error('The source workspace changed after archive verification. Review it and rerun; no data was cleared.');
    }
    if (dryRun) return { dryRun, resumePendingReset: true, sourceCompanyId, archiveCompanyId, counts, archiveHash: migrationState.archiveHash };
    const activeRecord = registry.getRecord(sourceCompanyId);
    const resetSnapshot = migrationState.resetHash === currentHash
      ? null
      : createCompanySeed(registry.config, activeRecord);
    if (resetSnapshot) await sourceStore.replaceTenantDataSnapshot(resetSnapshot);
    await registry.patchRecord(sourceCompanyId, (record) => ({ settings: defaultWorkspaceSettings(registry.config, record) }));
    const approved = activeRecord.scripts?.versions?.find((version) => version.versionId === activeRecord.scripts.approvedVersionId && version.status === 'approved');
    if (approved) await registry.applyScriptToAgent(sourceCompanyId, approved.versionId);
    await resetPlatformBusinessProfile(baseStore, registry.config);
    const latest = await baseStore.getSettings();
    const nextMigrations = { ...(latest.legacyArchiveMigrations || {}), [sourceCompanyId]: { ...migrationState, status: 'completed', completedAt: new Date().toISOString() } };
    const maintenance = { ...(latest.tenantMaintenance || {}) };
    delete maintenance[sourceCompanyId];
    await baseStore.updateSettings({ legacyArchiveMigrations: nextMigrations, tenantMaintenance: maintenance });
    return { dryRun, resumed: true, sourceCompanyId, archiveCompanyId, counts, archiveHash: migrationState.archiveHash };
  }

  if (existingArchiveHasData && tenantSnapshotHash(existingArchiveSnapshot) !== sourceHash && migrationState?.status !== 'copying') {
    throw new Error('The reserved archive already contains different data. Nothing was overwritten or cleared.');
  }

  const resetSnapshot = createCompanySeed(registry.config, registry.getRecord(sourceCompanyId));
  const resetHash = tenantSnapshotHash(resetSnapshot);
  if (dryRun) {
    return {
      dryRun: true,
      sourceCompanyId,
      sourceCompanyName: source.name,
      archiveCompanyId,
      archiveWillBeCreated: !existingArchive,
      counts,
      archiveHash: sourceHash,
      activeWorkspaceAfterMigration: 'clean company seed; no historical contacts or consent records'
    };
  }

  const backupPath = await writePrivateBackup({ sourceCompanyId, sourceCompany: sourceRecord, sourceWorkspaceSettings: legacyWorkspaceSettings, snapshot, backupDir });
  const maintenance = { ...(settings.tenantMaintenance || {}), [sourceCompanyId]: { operation: 'legacy_history_archive', startedAt: new Date().toISOString() } };
  const copyMarker = {
    status: 'copying', sourceCompanyId, archiveCompanyId, sourceHash, counts, backupPath,
    preparedAt: new Date().toISOString()
  };
  await baseStore.updateSettings({
    tenantMaintenance: maintenance,
    legacyArchiveMigrations: { ...(settings.legacyArchiveMigrations || {}), [sourceCompanyId]: copyMarker }
  });
  if (!existingArchive) await registry.createHistoricalArchive({ companyId: archiveCompanyId, sourceCompanyId, settings: legacyWorkspaceSettings });
  const archiveStore = registry.storeFor(archiveCompanyId);
  const beforeArchive = await archiveStore.exportTenantDataSnapshot();
  if (!Object.values(tenantSnapshotCounts(beforeArchive)).some((count) => count > 0) || tenantSnapshotHash(beforeArchive) !== sourceHash) {
    await archiveStore.replaceTenantDataSnapshot(snapshot);
  }
  const verifiedArchive = await archiveStore.exportTenantDataSnapshot();
  const archiveHash = tenantSnapshotHash(verifiedArchive);
  if (archiveHash !== sourceHash) {
    throw new Error(`Archive verification failed. Backup saved at ${backupPath}; source data remains in place.`);
  }

  const latestSource = await sourceStore.exportTenantDataSnapshot();
  if (tenantSnapshotHash(latestSource) !== sourceHash) {
    throw new Error(`Source changed while copying. Backup saved at ${backupPath}; source data remains in place. Rerun after writes settle.`);
  }

  const latestSettings = await baseStore.getSettings();
  const nextMigrations = {
    ...(latestSettings.legacyArchiveMigrations || {}),
    [sourceCompanyId]: {
      status: 'ready_to_reset',
      sourceCompanyId,
      archiveCompanyId,
      sourceHash,
      archiveHash,
      resetHash,
      counts,
      backupPath,
      preparedAt: new Date().toISOString()
    }
  };
  await baseStore.updateSettings({ legacyArchiveMigrations: nextMigrations });
  await sourceStore.replaceTenantDataSnapshot(resetSnapshot);
  const activeRecord = registry.getRecord(sourceCompanyId);
  await registry.patchRecord(sourceCompanyId, (record) => ({ settings: defaultWorkspaceSettings(registry.config, record) }));
  const approved = activeRecord.scripts?.versions?.find((version) => version.versionId === activeRecord.scripts.approvedVersionId && version.status === 'approved');
  if (approved) await registry.applyScriptToAgent(sourceCompanyId, approved.versionId);
  await resetPlatformBusinessProfile(baseStore, registry.config);
  const completedSettings = await baseStore.getSettings();
  const completedMaintenance = { ...(completedSettings.tenantMaintenance || {}) };
  delete completedMaintenance[sourceCompanyId];
  await baseStore.updateSettings({
    tenantMaintenance: completedMaintenance,
    legacyArchiveMigrations: {
      ...(completedSettings.legacyArchiveMigrations || {}),
      [sourceCompanyId]: { ...nextMigrations[sourceCompanyId], status: 'completed', completedAt: new Date().toISOString() }
    }
  });

  const report = { dryRun, sourceCompanyId, archiveCompanyId, counts, archiveHash, backupPath, activeCompanyReset: true };
  log(`Archived ${sourceCompanyId} to ${archiveCompanyId}: ${JSON.stringify(counts)}`);
  return report;
}

function safeMongoSegment(value) {
  return String(value || 'default').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function localMirrorPath(config) {
  const target = String(config.mongodbUri || '').trim();
  if (!target) return fileURLToPath(new URL('../../../data/m2w-local-db.json', import.meta.url));
  const summary = parseMongoTargetSummary(target);
  const file = `m2w-local-db--${safeMongoSegment(summary.host)}--${safeMongoSegment(summary.databaseName || 'default')}.json`;
  return fileURLToPath(new URL(`../../../data/${file}`, import.meta.url));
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
  const localOptions = localOnly ? { forceLocalStore: true, dataFilePath: localMirrorPath(config) } : {};
  const baseStore = await createDataStore(config, { deferInitialConnect: false, ...localOptions });
  const registry = createCompanyRegistry({
    config,
    baseStore,
    ...(localOnly ? { storeOptions: { forceLocalStore: true } } : {})
  });
  try {
    if (!dryRun && !localOnly && baseStore.getMode().mode !== 'mongodb') {
      throw new Error('MongoDB is unavailable. The live migration did not run. Use --local-only only for an intentional offline local migration after stopping the API.');
    }
    const report = await runLegacyHistoryArchive({ registry, baseStore, dryRun, log: console.log });
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    console.error('Migration failed:', err.message);
    process.exitCode = 1;
  } finally {
    await registry.close();
    await baseStore.close();
  }
}
