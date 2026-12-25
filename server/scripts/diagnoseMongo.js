import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { loadConfig } from '../src/config/env.js';
import { Models } from '../src/db/models.js';
import { diagnoseMongoConnectivity, classifyMongoError, parseMongoTargetSummary } from '../src/db/mongoHealth.js';
import { migrateLocalJsonWithBackupAndVerify } from '../src/db/migrateLocalToMongo.js';
import { DEFAULT_COMPANY_ID } from '../src/db/companies.js';

const config = loadConfig();
const target = parseMongoTargetSummary(config.mongodbUri);
const safePart = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const rootDir = fileURLToPath(new URL('..', import.meta.url));
const dataDir = path.join(rootDir, 'data');
const localSnapshotPath = target.host
  ? path.join(dataDir, `m2w-local-db--${safePart(target.host)}--${safePart(target.databaseName || 'default')}.json`)
  : path.join(dataDir, 'm2w-local-db.json');
const countFields = ['users', 'customers', 'leads', 'calls', 'transcripts', 'recordings', 'appointments', 'campaigns', 'followUps', 'scriptVersions'];
const ownershipModelKeys = ['Customer', 'Lead', 'CallRecord', 'Transcript', 'Recording', 'Appointment', 'Campaign', 'FollowUp'];

function ownershipCounts(rows = []) {
  return {
    total: rows.length,
    missingCompanyId: rows.filter((row) => !String(row?.companyId || '').trim()).length,
    missingCustomerAccountId: rows.filter((row) => !String(row?.customerAccountId || '').trim()).length
  };
}

async function readLocalAudit() {
  try {
    const [raw, stat] = await Promise.all([
      fs.readFile(localSnapshotPath, 'utf8'),
      fs.stat(localSnapshotPath)
    ]);
    const state = JSON.parse(raw);
    const companySnapshots = [];
    const companyDir = path.join(dataDir, 'companies');
    for (const companyId of await fs.readdir(companyDir).catch(() => [])) {
      const companyPath = path.join(companyDir, companyId, 'db.json');
      try {
        const companyState = JSON.parse(await fs.readFile(companyPath, 'utf8'));
        const companyStat = await fs.stat(companyPath);
        companySnapshots.push({
          companyId,
          updatedAt: companyStat.mtime.toISOString(),
          counts: Object.fromEntries(countFields.filter((key) => key !== 'users').map((key) => [key, Array.isArray(companyState[key]) ? companyState[key].length : 0])),
          browserPracticeCalls: (companyState.calls || []).filter((call) => call?.channel === 'browser_mic').length,
          pendingLocalSyncIds: Array.isArray(companyState.pendingMongoSyncIds) ? companyState.pendingMongoSyncIds.length : 0
        });
      } catch {
        companySnapshots.push({ companyId, error: 'Snapshot could not be parsed.' });
      }
    }
    return {
      available: true,
      updatedAt: stat.mtime.toISOString(),
      bytes: stat.size,
      counts: Object.fromEntries(countFields.map((key) => [key, Array.isArray(state[key]) ? state[key].length : 0])),
      pendingLocalSyncIds: Array.isArray(state.pendingMongoSyncIds) ? state.pendingMongoSyncIds.length : 0,
      companyMappings: [
        ...(state.settings?.defaultCompany ? [{
          companyId: state.settings.defaultCompany.companyId || DEFAULT_COMPANY_ID,
          name: state.settings.defaultCompany.name || '',
          accountId: state.settings.defaultCompany.accountId || ''
        }] : [{ companyId: DEFAULT_COMPANY_ID, name: state.settings?.businessProfile?.businessName || '', accountId: '' }]),
        ...(state.settings?.companies || []).map((company) => ({
          companyId: company.companyId || '',
          name: company.name || '',
          accountId: company.accountId || ''
        }))
      ],
      companySnapshots,
      ownershipAudit: Object.fromEntries(ownershipModelKeys.map((modelKey) => {
        const stateKey = modelKey === 'CallRecord' ? 'calls'
          : modelKey === 'AgentScriptVersion' ? 'scriptVersions'
            : modelKey[0].toLowerCase() + modelKey.slice(1) + 's';
        const rows = Array.isArray(state[stateKey]) ? state[stateKey] : [];
        return [stateKey, ownershipCounts(rows)];
      }))
    };
  } catch (err) {
    return {
      available: false,
      error: err?.code === 'ENOENT' ? 'No local snapshot file exists for the configured target.' : 'Local snapshot could not be parsed.'
    };
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  environment: {
    nodeVersion: process.version,
    opensslVersion: process.versions.openssl || '',
    mongooseVersion: mongoose.version,
    mongodbUriConfigured: Boolean(config.mongodbUri),
    connectionScheme: target.scheme || '',
    databaseName: target.databaseName || '',
    targetHost: target.host || '',
    authenticationConfigured: Boolean(target.hasAuth)
  },
  network: {},
  database: {
    pingOk: false,
    collectionsAvailable: false,
    collectionCounts: {},
    companyMappings: [],
    companyCollectionCounts: {},
    ownershipAudit: {},
    connectionLatencyMs: null
  },
  localSnapshot: await readLocalAudit(),
  migrationAudit: { status: 'not_run', readOnly: true }
};

if (!config.mongodbUri) {
  report.network = { configured: false, status: 'configuration_required' };
  console.log(JSON.stringify(report, null, 2));
  process.exit(2);
}

const connectivity = await diagnoseMongoConnectivity({ uri: config.mongodbUri, timeoutMs: 3500, checkPublicIp: true });
report.network = {
  configured: true,
  outboundIpv4: connectivity.outboundIpv4 || '',
  srvRecordCount: connectivity.srvRecords?.length || 0,
  dnsResolved: target.scheme === 'mongodb+srv://' ? Boolean(connectivity.srvRecords?.length) : !connectivity.dnsError,
  dnsError: connectivity.dnsError || '',
  tcpConnected: Boolean(connectivity.shardProbe?.tcpConnected),
  tlsConnected: Boolean(connectivity.shardProbe?.tlsConnected),
  tlsAuthorized: connectivity.shardProbe?.authorized ?? null,
  tlsProtocol: connectivity.shardProbe?.protocol || '',
  tlsError: connectivity.shardProbe?.error || '',
  shardProbes: (connectivity.shardProbes || []).map((probe) => ({
    host: probe?.host || '',
    tcpConnected: Boolean(probe?.tcpConnected),
    tlsConnected: Boolean(probe?.tlsConnected),
    tlsAuthorized: probe?.authorized ?? null,
    tlsProtocol: probe?.protocol || '',
    error: probe?.error || ''
  }))
};

if (report.localSnapshot.available) {
  report.localSnapshot.ownershipAudit = Object.fromEntries(Object.entries(Models)
    .filter(([key]) => ownershipModelKeys.includes(key))
    .map(([key]) => {
      const stateKey = key === 'CallRecord' ? 'calls' : `${key[0].toLowerCase()}${key.slice(1)}s`;
      return [stateKey, report.localSnapshot.ownershipAudit[stateKey] || { total: 0, missingCompanyId: 0, missingCustomerAccountId: 0 }];
    }));
}

let connected = false;
try {
  const startedAt = Date.now();
  await mongoose.connect(config.mongodbUri, {
    serverSelectionTimeoutMS: 9000,
    connectTimeoutMS: 9000,
    socketTimeoutMS: 10000,
    heartbeatFrequencyMS: 10000,
    maxPoolSize: 2,
    autoIndex: false,
    autoCreate: false,
    family: 4
  });
  const pingResult = await mongoose.connection.db.admin().command({ ping: 1 });
  report.database.connectionLatencyMs = Date.now() - startedAt;
  report.database.pingOk = pingResult?.ok === 1;
  if (!report.database.pingOk) throw new Error('MongoDB ping did not return ok: 1.');
  connected = true;

  const db = mongoose.connection.db;
  const collectionNames = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((item) => item.name));
  report.database.collectionsAvailable = collectionNames.size > 0;
  report.database.collectionNames = [...collectionNames].sort();
  for (const [key, model] of Object.entries(Models)) {
    const name = model.collection.collectionName;
    if (!collectionNames.has(name)) continue;
    report.database.collectionCounts[name] = await db.collection(name).countDocuments({});
  }

  const settingsName = Models.PlatformSettings.collection.collectionName;
  const settings = collectionNames.has(settingsName)
    ? await db.collection(settingsName).findOne({ key: 'default' }, {
        projection: { 'defaultCompany.companyId': 1, 'defaultCompany.name': 1, 'defaultCompany.accountId': 1, 'companies.companyId': 1, 'companies.name': 1, 'companies.accountId': 1 }
      })
    : null;
  const companyMappings = [
    ...(settings?.defaultCompany ? [{
      companyId: settings.defaultCompany.companyId || DEFAULT_COMPANY_ID,
      name: settings.defaultCompany.name || '',
      accountId: settings.defaultCompany.accountId || ''
    }] : []),
    ...(settings?.companies || []).map((company) => ({
      companyId: company.companyId || '',
      name: company.name || '',
      accountId: company.accountId || ''
    }))
  ];
  report.database.companyMappings = companyMappings;

  const tenantCollectionInventory = new Map();
  for (const name of collectionNames) {
    const separator = name.indexOf('__');
    if (separator < 0) continue;
    const companyId = name.slice(0, separator);
    const collectionName = name.slice(separator + 2);
    const inventory = tenantCollectionInventory.get(companyId) || { collectionCount: 0, documentCounts: {}, totalDocuments: 0 };
    const count = await db.collection(name).countDocuments({});
    inventory.collectionCount += 1;
    inventory.documentCounts[collectionName] = count;
    inventory.totalDocuments += count;
    tenantCollectionInventory.set(companyId, inventory);
  }
  const configuredCompanyIds = new Set(companyMappings.map((company) => String(company.companyId || '').trim()).filter(Boolean));
  report.database.tenantCollectionInventory = Object.fromEntries(tenantCollectionInventory.entries());
  report.database.orphanTenantCollectionIds = [...tenantCollectionInventory.keys()].filter((companyId) => !configuredCompanyIds.has(companyId));

  const ownershipAudit = {};
  const tenantCollectionCounts = {};
  for (const mapping of companyMappings) {
    const companyId = String(mapping.companyId || '').trim();
    if (!companyId) continue;
    const counts = {};
    for (const modelKey of ownershipModelKeys) {
      const model = Models[modelKey];
      if (!model) continue;
      const baseName = model.collection.collectionName;
      const name = companyId === DEFAULT_COMPANY_ID ? baseName : `${companyId}__${baseName}`;
      if (!collectionNames.has(name)) {
        counts[name] = 0;
        continue;
      }
      const collection = db.collection(name);
      counts[name] = await collection.countDocuments({});
      const entry = { total: counts[name] };
      if (model.schema.path('companyId')) {
        entry.missingCompanyId = await collection.countDocuments({ $or: [{ companyId: { $exists: false } }, { companyId: '' }, { companyId: null }] });
        entry.objectIdCompanyId = await collection.countDocuments({ companyId: { $type: 'objectId' } });
      }
      if (model.schema.path('customerAccountId')) {
        entry.missingCustomerAccountId = await collection.countDocuments({ $or: [{ customerAccountId: { $exists: false } }, { customerAccountId: '' }, { customerAccountId: null }] });
        entry.objectIdCustomerAccountId = await collection.countDocuments({ customerAccountId: { $type: 'objectId' } });
      }
      ownershipAudit[name] = entry;
    }
    tenantCollectionCounts[companyId] = counts;
  }
  report.database.companyCollectionCounts = tenantCollectionCounts;
  report.database.ownershipAudit = ownershipAudit;

  if (report.localSnapshot.available) {
    const migration = await migrateLocalJsonWithBackupAndVerify({
      localFilePath: localSnapshotPath,
      mongodbUri: config.mongodbUri,
      useExistingConnection: true,
      includeSample: false,
      dryRun: true,
      models: Models
    });
    report.migrationAudit = {
      status: migration.migrationNeeded || report.localSnapshot.pendingLocalSyncIds > 0 ? 'review_required' : 'no_changes_detected',
      readOnly: true,
      applied: false,
      migrationNeeded: Boolean(migration.migrationNeeded || report.localSnapshot.pendingLocalSyncIds > 0),
      pendingLocalSyncIds: report.localSnapshot.pendingLocalSyncIds,
      candidateInserts: migration.pendingInserts,
      candidateChanges: migration.pendingChanges,
      collectionDiff: Object.fromEntries(Object.entries(migration.report).map(([key, entry]) => [key, {
        candidates: Number(entry.totalCandidate || 0),
        inserts: Number(entry.inserted || 0),
        updates: Number(entry.updated || 0),
        skippedExisting: Number(entry.skippedExisting || 0)
      }])),
      verification: migration.verification
    };
  } else {
    report.migrationAudit = { status: 'no_local_snapshot', readOnly: true, applied: false };
  }
} catch (err) {
  const classified = classifyMongoError(err, config.mongodbUri);
  report.database.pingOk = false;
  report.database.errorCategory = classified.category;
  report.database.errorSummary = classified.summary;
  report.database.actionHint = classified.actionHint;
  report.migrationAudit = {
    status: 'blocked_database_unavailable',
    readOnly: true,
    applied: false,
    note: 'No migration or cloud record count was run without a verified MongoDB connection.'
  };
} finally {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect().catch(() => {});
}

console.log(JSON.stringify(report, null, 2));
if (!connected) process.exitCode = 1;
