import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { Models as DefaultModels } from './models.js';
import { createSeedData } from './seedData.js';
import { maskPhoneNumber, normalizePhoneNumber, outboundRecordPhone } from '../utils/phone.js';
import { storedCallRestriction } from '../utils/contactPermission.js';
import { normalizePronunciationsMap, resolveAgentPronunciations } from '../utils/pronunciations.js';
import {
  assessAppointmentDate,
  isIsoInIstRange,
  normalizeUtcIsoTimestamp,
  parseUtcEpochMs,
  resolveDateRangeWindow,
  toIstDateKey
} from '../utils/dateResolution.js';
import { classifyMongoError, parseMongoTargetSummary, pingMongoConnection } from './mongoHealth.js';
import { countMigrationTotalChanges, countMigrationTotalInserts, migrateLocalJsonWithBackupAndVerify } from './migrateLocalToMongo.js';
import { computeFollowUpCounts, enrichFollowUpTask } from '../services/followUpService.js';
import { shouldIgnoreStatusRegression } from '../services/callLifecycle.js';
import { hasPlainProviderCredentials, openProviderCredentials, sealProviderCredentials } from '../utils/credentialVault.js';

const nowIso = () => new Date().toISOString();
const withoutSampleRecords = (rows) => (Array.isArray(rows) ? rows.filter((row) => !row?.isSample) : []);
const withoutSampleRecord = (row) => (row?.isSample ? null : row);
const withoutPracticeCallRecord = (row) => (row?.isSample || row?.channel === 'browser_mic' ? null : row);
const withoutPracticeCallRecords = (rows) => withoutSampleRecords(rows).filter((row) => row?.channel !== 'browser_mic');

const providerCredentialKey = (config) => config?.providerCredentialsKey || config?.jwtSecret || '';

// Business records live in a company's own collection set. Platform users and the
// global settings document are intentionally excluded from tenant archive snapshots.
const TENANT_MODEL_BY_KEY = Object.freeze({
  agents: 'Agent',
  knowledge: 'KnowledgeItem',
  customers: 'Customer',
  leads: 'Lead',
  calls: 'CallRecord',
  transcripts: 'Transcript',
  recordings: 'Recording',
  appointments: 'Appointment',
  agentMemories: 'AgentMemory',
  outboundPermissions: 'OutboundPermission',
  callEvents: 'CallEvent',
  campaigns: 'Campaign',
  campaignQueue: 'CampaignQueueItem',
  activities: 'ActivityLog',
  promptProposals: 'PromptProposal',
  transfers: 'CallTransfer',
  followUps: 'FollowUp',
  callSummaries: 'CallSummary',
  scriptVersions: 'AgentScriptVersion',
  callScripts: 'CallScript',
  scriptAudits: 'ScriptAuditLog'
});

const cloneJson = (value) => JSON.parse(JSON.stringify(value ?? null));

const COLLECTION_TIMESTAMP_FIELDS = {
  calls: ['startedAt', 'endedAt', 'webhookReceivedAt', 'createdAt', 'updatedAt'],
  customers: ['lastCallAt', 'createdAt', 'updatedAt'],
  leads: ['createdAt', 'updatedAt'],
  transfers: ['transferAttemptedAt', 'transferConnectedAt', 'transferEndedAt', 'createdAt', 'updatedAt'],
  agentMemories: ['lastInteractionAt', 'createdAt', 'updatedAt'],
  recordings: ['fetchedAt', 'createdAt', 'updatedAt'],
  transcripts: ['createdAt', 'updatedAt'],
  callSummaries: ['createdAt', 'updatedAt'],
  appointments: ['createdAt', 'updatedAt'],
  followUps: ['scheduledAtIso', 'reminderTriggerAtIso', 'reminderSentAt', 'autoCallbackNextRunAtIso', 'completedAt', 'reopenedAt', 'cancelledAt', 'createdAt', 'updatedAt'],
  activities: ['createdAt'],
  callEvents: ['nextRetryAt', 'createdAt', 'updatedAt']
};

function normalizeDocTimestamps(key, doc) {
  if (!doc || typeof doc !== 'object') return doc;
  const fields = COLLECTION_TIMESTAMP_FIELDS[key] || ['createdAt', 'updatedAt'];
  let mutated = false;
  const copy = { ...doc };
  for (const field of fields) {
    const val = copy[field];
    if (typeof val === 'string' && val.trim()) {
      const normalized = normalizeUtcIsoTimestamp(val, val);
      if (normalized && normalized !== val) {
        copy[field] = normalized;
        mutated = true;
      }
    } else if (val instanceof Date && !Number.isNaN(val.getTime())) {
      copy[field] = val.toISOString();
      mutated = true;
    }
  }
  return mutated ? copy : doc;
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function cleanOptionalInteractionId(doc) {
  const next = { ...doc };
  if (!next.interactionId || !String(next.interactionId).trim()) {
    delete next.interactionId;
  } else {
    next.interactionId = String(next.interactionId).trim();
  }
  if (!next.attemptId || !String(next.attemptId).trim()) {
    delete next.attemptId;
  } else {
    next.attemptId = String(next.attemptId).trim();
  }
  return next;
}

function stripMongoMeta(doc) {
  if (!doc) return null;
  const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  delete obj._id;
  delete obj.__v;
  return obj;
}

/**
 * Dual-mode repository supporting MongoDB (Mongoose) when MONGODB_URI is reachable,
 * or persistent local JSON storage when running without MongoDB in development/testing.
 */
export async function createDataStore(config, options = {}) {
  const Models = options.models || DefaultModels;
  // Company workspaces start from a blank seed instead of the default seed.
  const makeSeed = options.createSeed || createSeedData;
  const targetSummary = parseMongoTargetSummary(config.mongodbUri);
  const mongoEnabled = Boolean(config.mongodbUri) && !options.forceLocalStore;
  const scopedFileName = mongoEnabled && targetSummary.host
    ? `m2w-local-db--${String(targetSummary.host).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}--${String(targetSummary.databaseName || 'default').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}.json`
    : 'm2w-local-db.json';
  const defaultFile = fileURLToPath(new URL(`../../data/${scopedFileName}`, import.meta.url));
  const dataFilePath = options.dataFilePath || defaultFile;
  // First start on a new MongoDB cluster: seed its local mirror from the previous mirror (copy, never move),
  // so existing leads/calls are preserved and can sync to the new cluster. The legacy file stays untouched.
  if (!options.dataFilePath && scopedFileName !== 'm2w-local-db.json') {
    try {
      const legacyFile = fileURLToPath(new URL('../../data/m2w-local-db.json', import.meta.url));
      if (!fsSync.existsSync(dataFilePath) && fsSync.existsSync(legacyFile)) fsSync.copyFileSync(legacyFile, dataFilePath);
    } catch {
      // fall back to a fresh seed
    }
  }
  const connectFn = options.connectFn || ((uri, opts) => mongoose.connect(uri, opts));
  const pingFn = options.pingFn || ((conn, opts) => pingMongoConnection(conn, opts));
  const readyStateFn = options.readyStateFn || (() => mongoose.connection?.readyState ?? 0);

  let mode = 'local-json';
  let mongoVerified = false;
  let mongoPingOk = false;
  let mongoError = '';
  let state = null;
  let writeLock = Promise.resolve();
  let closing = false;
  let connectPromise = null;
  let reconnectTimer = null;
  let mirrorTimer = null;
  let reconnectDelayMs = Math.min(60000, Math.max(2000, Number(options.reconnectIntervalMs || 15000)));
  let lastLocalBackupAt = '';
  let lastLocalSnapshotAt = '';
  let lastMongoWriteAt = '';
  let lastPersistenceError = '';
  let persistenceOverrideError = '';
  let mongoDiagnostics = {
    category: options.forceLocalStore ? 'forced_local' : (config.mongodbUri ? 'connecting' : 'missing_uri'),
    summary: options.forceLocalStore
      ? 'Forced local JSON store mode.'
      : (config.mongodbUri ? 'Connecting to MongoDB...' : 'MONGODB_URI is not configured in server/.env.'),
    actionHint: options.forceLocalStore
      ? ''
      : (config.mongodbUri ? '' : 'Add a valid MONGODB_URI in server/.env to enable MongoDB cloud storage.'),
    networkOrWhitelistLikely: false,
    detail: '',
    targetHost: targetSummary.host,
    databaseName: targetSummary.databaseName,
    lastAttemptAt: '',
    lastVerifiedAt: '',
    lastPingAt: '',
    lastPingLatencyMs: null,
    writeReadVerified: false,
    lastWriteReadAt: '',
    reconnectAttempts: 0,
    autoReconnectActive: false,
    migration: null
  };

  const canRunNativeWriteReadProbe = () =>
    Boolean(!options.connectFn && mongoose.connection?.readyState === 1 && typeof mongoose.connection?.db?.collection === 'function');

  const runSafeWriteReadProbe = async () => {
    const col = mongoose.connection.db.collection('_m2w_health_probes');
    const probeId = `m2w-probe-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await col.insertOne({ probeId, checkedAt: nowIso() });
    const found = await col.findOne({ probeId });
    await col.deleteOne({ probeId }).catch(() => { });
    if (!found || found.probeId !== probeId) {
      throw new Error('MongoDB safe test read/write verification failed.');
    }
    return true;
  };

  const scriptBackupDir = path.join(path.dirname(dataFilePath), 'backups');

  const writeStateToLocalFile = async (targetState) => {
    if (!targetState) return;
    writeLock = writeLock.catch(() => {}).then(async () => {
      try {
        await fs.mkdir(path.dirname(dataFilePath), { recursive: true, mode: 0o700 });
        await fs.chmod(path.dirname(dataFilePath), 0o700).catch(() => {});
        const tmp = `${dataFilePath}.${process.pid}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(targetState, null, 2), { encoding: 'utf8', mode: 0o600 });
        await fs.rename(tmp, dataFilePath);
        await fs.chmod(dataFilePath, 0o600).catch(() => {});
        lastLocalSnapshotAt = nowIso();
        lastLocalBackupAt = lastLocalSnapshotAt;
        lastPersistenceError = '';
      } catch (err) {
        lastPersistenceError = err?.message || 'Unable to persist local JSON store.';
        throw err;
      }
    });
    await writeLock;
  };

  const persistLocal = async () => {
    if (mode !== 'local-json' || !state) return;
    if (persistenceOverrideError) {
      lastPersistenceError = persistenceOverrideError;
      const err = new Error(persistenceOverrideError);
      err.code = 'PERSISTENCE_UNAVAILABLE';
      err.statusCode = 503;
      throw err;
    }
    await writeStateToLocalFile(state);
  };

  const canMirrorMongoToLocal = () =>
    Boolean(
      !closing &&
      mode === 'mongodb' &&
      config.enableLocalMongoMirror !== false &&
      !options.models &&
      !options.connectFn &&
      !config.isTest &&
      readyStateFn() === 1
    );

  let snapshotInFlight = null;

  const exportMongoSnapshotToLocalBackup = async () => {
    if (!canMirrorMongoToLocal()) return { synced: false };
    if (snapshotInFlight) return snapshotInFlight;

    snapshotInFlight = (async () => {
      try {
        await ensureLocalStateLoaded();
        const [users, agents, knowledge, customers] = await Promise.all([
          Models.User.find({}).lean(),
          Models.Agent.find({}).lean(),
          Models.KnowledgeItem.find({}).lean(),
          Models.Customer.find({}).lean()
        ]);
        const [leads, calls, transcripts, recordings] = await Promise.all([
          Models.Lead.find({}).lean(),
          Models.CallRecord.find({}).lean(),
          Models.Transcript.find({}).lean(),
          Models.Recording.find({}).lean()
        ]);
        const [appointments, agentMemories, callEvents, campaigns] = await Promise.all([
          Models.Appointment.find({}).lean(),
          Models.AgentMemory.find({}).lean(),
          Models.CallEvent.find({}).sort({ createdAt: -1 }).limit(500).lean(),
          Models.Campaign.find({}).lean()
        ]);
        const [campaignQueue, activities, promptProposals, transfers] = await Promise.all([
          Models.CampaignQueueItem.find({}).lean(),
          Models.ActivityLog.find({}).sort({ createdAt: -1 }).limit(250).lean(),
          Models.PromptProposal ? Models.PromptProposal.find({}).lean() : Promise.resolve([]),
          Models.CallTransfer ? Models.CallTransfer.find({}).lean() : Promise.resolve([])
        ]);
        const [callSummaries, scriptVersions, callScripts, scriptAudits, settingsDoc, outboundPermissions] = await Promise.all([
          Models.CallSummary ? Models.CallSummary.find({}).lean() : Promise.resolve([]),
          Models.AgentScriptVersion ? Models.AgentScriptVersion.find({}).sort({ versionNumber: -1 }).limit(12).select('-sarvamSyncMeta.authoringBundle -sourceImport.rawText').lean() : Promise.resolve([]),
          Models.CallScript ? Models.CallScript.find({}).lean() : Promise.resolve([]),
          Models.ScriptAuditLog ? Models.ScriptAuditLog.find({}).sort({ timestamp: -1 }).limit(300).lean() : Promise.resolve([]),
          Models.PlatformSettings.findOne({ key: 'default' }).lean(),
          Models.OutboundPermission.find({}).lean()
        ]);

        state = {
          ...(state || {}),
          storageSnapshotMeta: {
            source: 'mongodb',
            databaseName: mongoose.connection.name || '',
            verifiedAt: nowIso()
          },
          users: users.map(stripMongoMeta),
          agents: agents.map(stripMongoMeta),
          knowledge: knowledge.map(stripMongoMeta),
          customers: customers.map((d) => normalizeDocTimestamps('customers', stripMongoMeta(d))),
          leads: leads.map((d) => normalizeDocTimestamps('leads', stripMongoMeta(d))),
          calls: calls
            .map((d) => normalizeDocTimestamps('calls', stripMongoMeta(d)))
            .sort((a, b) => parseUtcEpochMs(b.startedAt || b.createdAt, 0) - parseUtcEpochMs(a.startedAt || a.createdAt, 0)),
          transcripts: transcripts.map((d) => normalizeDocTimestamps('transcripts', stripMongoMeta(d))),
          recordings: recordings.map((d) => normalizeDocTimestamps('recordings', stripMongoMeta(d))),
          appointments: appointments.map((d) => normalizeDocTimestamps('appointments', stripMongoMeta(d))),
          agentMemories: agentMemories.map((d) => normalizeDocTimestamps('agentMemories', stripMongoMeta(d))),
          outboundPermissions: outboundPermissions.map(stripMongoMeta),
          callEvents: callEvents.map((d) => normalizeDocTimestamps('callEvents', stripMongoMeta(d))),
          campaigns: campaigns.map(stripMongoMeta),
          campaignQueue: campaignQueue.map(stripMongoMeta),
          activities: activities.map((d) => normalizeDocTimestamps('activities', stripMongoMeta(d))),
          promptProposals: promptProposals.map(stripMongoMeta),
          transfers: transfers
            .map((d) => normalizeDocTimestamps('transfers', stripMongoMeta(d)))
            .sort((a, b) => parseUtcEpochMs(b.transferAttemptedAt || b.createdAt, 0) - parseUtcEpochMs(a.transferAttemptedAt || a.createdAt, 0)),
          callSummaries: callSummaries.map((d) => normalizeDocTimestamps('callSummaries', stripMongoMeta(d))),
          scriptVersions: scriptVersions.map(stripMongoMeta),
          callScripts: callScripts.map(stripMongoMeta),
          scriptAudits: scriptAudits.map(stripMongoMeta),
          settings: settingsDoc ? stripMongoMeta(settingsDoc) : (state?.settings || {}),
          pendingMongoSyncIds: []
        };

        await writeStateToLocalFile(state);
        return {
          synced: true,
          backedUpAt: lastLocalBackupAt,
          callsCount: state.calls.length,
          leadsCount: state.leads.length,
          customersCount: state.customers.length,
          summariesCount: state.callSummaries.length
        };
      } catch {
        return { synced: false };
      } finally {
        snapshotInFlight = null;
      }
    })();

    return snapshotInFlight;
  };

  const scheduleLocalStateFlush = () => {
    if (!canMirrorMongoToLocal() || mirrorTimer) return;
    mirrorTimer = setTimeout(() => {
      mirrorTimer = null;
      if (state) {
        writeStateToLocalFile(state).catch(() => { });
      }
    }, 2000);
    if (typeof mirrorTimer.unref === 'function') {
      mirrorTimer.unref();
    }
  };

  const mirrorDocToLocalBackup = (key, idField, doc, action = 'upsert') => {
    if (!canMirrorMongoToLocal() || !state || !Array.isArray(state[key])) return;
    if (action === 'remove') {
      state[key] = state[key].filter((item) => item?.[idField] !== doc);
      scheduleLocalStateFlush();
      return;
    }
    if (!doc || !doc[idField]) return;
    const idx = state[key].findIndex((item) => item?.[idField] === doc[idField]);
    if (idx === -1) {
      if (!Array.isArray(state[key])) state[key] = [];
      state[key].unshift(doc);
    } else {
      state[key][idx] = { ...state[key][idx], ...doc };
    }
    scheduleLocalStateFlush();
  };

  const writeScriptBackupSnapshot = async (reason = 'revision') => {
    if (!state) return null;
    try {
      await fs.mkdir(scriptBackupDir, { recursive: true, mode: 0o700 });
      await fs.chmod(scriptBackupDir, 0o700).catch(() => {});
      const snapshotPayload = {
        backedUpAt: nowIso(),
        reason,
        mode,
        pendingMongoSyncIds: Array.isArray(state.pendingMongoSyncIds) ? state.pendingMongoSyncIds : [],
        agents: (state.agents || []).map((a) => ({
          agentId: a.agentId,
          name: a.name,
          inboundGreeting: a.inboundGreeting,
          outboundGreeting: a.outboundGreeting,
          systemPrompt: a.systemPrompt,
          pronunciations: a.pronunciations || null,
          updatedAt: a.updatedAt
        })),
        scriptVersions: state.scriptVersions || [],
        scriptAudits: (state.scriptAudits || []).slice(0, 100)
      };
      const serialized = JSON.stringify(snapshotPayload, null, 2);
      const latestPath = path.join(scriptBackupDir, 'script-revisions-latest.json');
      const tmpLatest = `${latestPath}.${process.pid}.tmp`;
      await fs.writeFile(tmpLatest, serialized, { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmpLatest, latestPath);
      await fs.chmod(latestPath, 0o600).catch(() => {});

      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const stampedPath = path.join(scriptBackupDir, `script-revisions-${stamp}.json`);
      await fs.writeFile(stampedPath, serialized, { encoding: 'utf8', mode: 0o600 });
      await fs.chmod(stampedPath, 0o600).catch(() => {});
      lastLocalBackupAt = snapshotPayload.backedUpAt;

      const entries = (await fs.readdir(scriptBackupDir))
        .filter((f) => f.startsWith('script-revisions-20') && f.endsWith('.json'))
        .sort();
      if (entries.length > 15) {
        await Promise.all(
          entries.slice(0, entries.length - 15).map((oldName) =>
            fs.unlink(path.join(scriptBackupDir, oldName)).catch(() => { })
          )
        );
      }
      return latestPath;
    } catch (err) {
      lastPersistenceError = err?.message || 'Script revision backup write failed.';
      return null;
    }
  };

  const ensureLocalStateLoaded = async () => {
    if (state) return state;
    try {
      const raw = await fs.readFile(dataFilePath, 'utf8');
      state = JSON.parse(raw);
      const stat = await fs.stat(dataFilePath).catch(() => null);
      if (stat?.mtime) lastLocalSnapshotAt = stat.mtime.toISOString();
    } catch {
      state = makeSeed(config);
      await persistLocal();
    }
    const defaults = makeSeed(config);
    let schemaExtended = false;
    for (const key of Object.keys(defaults)) {
      if (state[key] === undefined) {
        state[key] = defaults[key];
        schemaExtended = true;
      }
    }
    if (!Array.isArray(state.scriptAudits)) {
      state.scriptAudits = [];
      schemaExtended = true;
    }
    if (!Array.isArray(state.callScripts)) {
      state.callScripts = [];
      schemaExtended = true;
    }
    if (!Array.isArray(state.pendingMongoSyncIds)) {
      state.pendingMongoSyncIds = [];
      schemaExtended = true;
    }
    if (schemaExtended) await persistLocal();
    if (!lastLocalBackupAt) {
      try {
        const latestPath = path.join(scriptBackupDir, 'script-revisions-latest.json');
        const snapRaw = await fs.readFile(latestPath, 'utf8');
        const snap = JSON.parse(snapRaw);
        if (snap?.backedUpAt) lastLocalBackupAt = String(snap.backedUpAt);
      } catch {
        // Seed initial safety backup on cold start when script revisions already exist
        if (Array.isArray(state.scriptVersions) && state.scriptVersions.length > 0 && !persistenceOverrideError) {
          await writeScriptBackupSnapshot('startup_baseline');
        }
      }
    }
    return state;
  };

  const clearReconnectTimer = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    mongoDiagnostics.autoReconnectActive = false;
  };

  const syncLocalAndSeedMongo = async () => {
    await writeLock;
    const hasDiskFile = await fileExists(dataFilePath);
    if (!options.skipLocalToMongoSync && (state || hasDiskFile)) {
      let snapshot = state;
      if (!snapshot && hasDiskFile) {
        try {
          snapshot = JSON.parse(await fs.readFile(dataFilePath, 'utf8'));
        } catch {
          snapshot = null;
        }
      }
      if (snapshot) {
        const [leadCount, callCount] = await Promise.all([
          Models.Lead.countDocuments(),
          Models.CallRecord.countDocuments()
        ]);
        const hasPendingSync = Array.isArray(snapshot.pendingMongoSyncIds) && snapshot.pendingMongoSyncIds.length > 0;
        // Startup must not silently migrate or rewrite CRM history. Always run an
        // identity-aware, read-only reconciliation; counts alone can hide mismatched
        // records when an unrelated database has more rows than the local snapshot.
        const mig = await migrateLocalJsonWithBackupAndVerify({
          localFilePath: dataFilePath,
          state: snapshot,
          useExistingConnection: true,
          includeSample: false,
          dryRun: true,
          models: Models
        });
        mongoDiagnostics.migration = {
          checkedAt: nowIso(),
          status: mig.migrationNeeded || hasPendingSync ? 'audit_only' : 'already_synchronized',
          applied: false,
          migrationNeeded: Boolean(mig.migrationNeeded || hasPendingSync),
          pendingInserts: mig.pendingInserts || 0,
          pendingChanges: mig.pendingChanges ?? mig.pendingInserts ?? 0,
          totalInserted: countMigrationTotalInserts(mig.report),
          totalChanged: countMigrationTotalChanges(mig.report),
          pendingLocalSyncIds: Array.isArray(snapshot.pendingMongoSyncIds) ? snapshot.pendingMongoSyncIds.length : 0,
          backupPath: '',
          verified: Boolean(mig.verification?.allVerified),
          counts: { calls: callCount, leads: leadCount, ...(mig.verification?.counts || {}) }
        };
      }
    }

    const seed = makeSeed(config);
    if ((await Models.Agent.countDocuments()) === 0) await Models.Agent.insertMany(seed.agents);
    if ((await Models.AgentScriptVersion.countDocuments()) === 0 && seed.scriptVersions?.length) {
      await Models.AgentScriptVersion.insertMany(seed.scriptVersions);
    }
    if ((await Models.KnowledgeItem.countDocuments()) === 0) await Models.KnowledgeItem.insertMany(seed.knowledge);
    if ((await Models.PlatformSettings.countDocuments()) === 0) await Models.PlatformSettings.create(seed.settings);
  };

  let scheduleReconnect = () => { };

  const connectAndVerifyMongo = async ({ reason = 'startup', timeoutMs } = {}) => {
    if (!mongoEnabled) {
      return { ok: false, mode: 'local-json' };
    }
    if (connectPromise) {
      return connectPromise;
    }

    connectPromise = (async () => {
      mongoDiagnostics.lastAttemptAt = nowIso();
      if (reason !== 'startup') {
        mongoDiagnostics.reconnectAttempts += 1;
      }
      try {
        if (readyStateFn() !== 1) {
          const selectionTimeout = Number(timeoutMs || options.serverSelectionTimeoutMS || config.mongoServerSelectionTimeoutMs || 10000);
          await connectFn(config.mongodbUri, {
            serverSelectionTimeoutMS: selectionTimeout,
            connectTimeoutMS: Number(options.connectTimeoutMS || config.mongoConnectTimeoutMs || selectionTimeout),
            socketTimeoutMS: Number(options.socketTimeoutMS || config.mongoSocketTimeoutMs || 30000),
            heartbeatFrequencyMS: Number(options.heartbeatFrequencyMS || config.mongoHeartbeatFrequencyMs || 10000),
            maxPoolSize: Number(options.maxPoolSize || config.mongoMaxPoolSize || 12),
            family: 4
          });
        }

        const pingRes = await pingFn(mongoose.connection, {
          timeoutMs: 8000,
          readProbe: () => Models.PlatformSettings.countDocuments(),
          ...(canRunNativeWriteReadProbe() ? { writeReadProbe: runSafeWriteReadProbe } : {})
        });
        if (!pingRes?.ok) {
          throw pingRes?.error || new Error('MongoDB admin ping verification failed.');
        }

        await syncLocalAndSeedMongo();

        const ts = nowIso();
        mode = 'mongodb';
        mongoVerified = true;
        mongoPingOk = true;
        mongoError = '';
        lastMongoWriteAt = lastMongoWriteAt || ts;
        reconnectDelayMs = Math.min(60000, Math.max(2000, Number(options.reconnectIntervalMs || 15000)));
        mongoDiagnostics = {
          ...mongoDiagnostics,
          category: 'connected',
          summary: 'Connected to MongoDB and verified via live database ping and read/write probe.',
          actionHint: '',
          networkOrWhitelistLikely: false,
          detail: '',
          databaseName: pingRes.databaseName || targetSummary.databaseName,
          lastVerifiedAt: ts,
          lastPingAt: ts,
          lastPingLatencyMs: pingRes.latencyMs,
          writeReadVerified: Boolean(pingRes.writeReadOk || !canRunNativeWriteReadProbe()),
          lastWriteReadAt: pingRes.writeReadOk ? ts : mongoDiagnostics.lastWriteReadAt
        };
        clearReconnectTimer();
        lastLocalBackupAt = lastLocalBackupAt || ts;
        if (!mongoDiagnostics.migration?.migrationNeeded) await exportMongoSnapshotToLocalBackup();
        return { ok: true, mode: 'mongodb', pingLatencyMs: pingRes.latencyMs };
      } catch (err) {
        const currentReady = readyStateFn();
        if (currentReady !== 0 && currentReady !== 1 && !options.connectFn) {
          await mongoose.disconnect().catch(() => { });
        }
        const classified = classifyMongoError(err, config.mongodbUri);
        mode = 'local-json';
        mongoVerified = false;
        mongoPingOk = false;
        mongoError = classified.summary;
        mongoDiagnostics = {
          ...mongoDiagnostics,
          category: classified.category,
          summary: classified.summary,
          actionHint: classified.actionHint,
          networkOrWhitelistLikely: classified.networkOrWhitelistLikely,
          detail: classified.detail,
          writeReadVerified: false
        };
        await ensureLocalStateLoaded();
        if (reason === 'startup' || !mongoError) {
          console.warn(`MongoDB connection failed [${classified.category}] (${classified.summary}); using local JSON backup store.`);
        }
        scheduleReconnect();
        return { ok: false, mode: 'local-json', error: classified.summary, category: classified.category };
      } finally {
        connectPromise = null;
      }
    })();

    return connectPromise;
  };

  scheduleReconnect = () => {
    if (closing || !mongoEnabled || options.disableAutoReconnect || reconnectTimer) {
      return;
    }
    mongoDiagnostics.autoReconnectActive = true;
    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null;
      mongoDiagnostics.autoReconnectActive = false;
      if (closing || mode === 'mongodb') return;
      reconnectDelayMs = Math.min(60000, Math.round(reconnectDelayMs * 1.5));
      const res = await connectAndVerifyMongo({ reason: 'auto_reconnect', timeoutMs: 5000 });
      if (res.ok) reconnectDelayMs = Math.min(60000, Math.max(2000, Number(options.reconnectIntervalMs || 15000)));
    }, reconnectDelayMs);
    if (typeof reconnectTimer.unref === 'function') {
      reconnectTimer.unref();
    }
  };

  const onMongoDisconnected = () => {
    if (closing) return;
    mode = 'local-json';
    mongoVerified = false;
    mongoPingOk = false;
    mongoError = mongoDiagnostics.summary && mongoDiagnostics.category !== 'connected'
      ? mongoDiagnostics.summary
      : 'MongoDB connection disconnected unexpectedly.';
    mongoDiagnostics = {
      ...mongoDiagnostics,
      category: mongoDiagnostics.category === 'connected' ? 'disconnected' : mongoDiagnostics.category,
      summary: mongoError,
      actionHint: mongoDiagnostics.actionHint || 'Checking automatic reconnection to MongoDB Atlas.'
    };
    ensureLocalStateLoaded().catch(() => { });
    scheduleReconnect();
  };

  const onMongoError = (err) => {
    if (closing) return;
    const classified = classifyMongoError(err, config.mongodbUri);
    mongoVerified = false;
    mongoPingOk = false;
    mongoError = classified.summary;
    mongoDiagnostics = {
      ...mongoDiagnostics,
      category: classified.category,
      summary: classified.summary,
      actionHint: classified.actionHint,
      networkOrWhitelistLikely: classified.networkOrWhitelistLikely,
      detail: classified.detail
    };
  };

  const onMongoReconnected = () => {
    if (closing) return;
    connectAndVerifyMongo({ reason: 'mongoose_reconnected' }).catch(() => { });
  };

  const seedInitialAdminIfNeeded = async () => {
    const adminEmail = String(config?.initialAdminEmail || '').trim().toLowerCase();
    const adminPassword = String(config?.initialAdminPassword || '');
    if (!adminEmail || adminPassword.length < 8) return { seeded: false };

    const adminName = String(config?.initialAdminName || '').trim() || 'Workspace Admin';
    if (mode === 'mongodb') {
      const count = await Models.User.countDocuments();
      if (count > 0) return { seeded: false };
      const existing = await Models.User.findOne({ email: adminEmail }).lean();
      if (existing) return { seeded: false };
      const ts = nowIso();
      const passwordHash = await bcrypt.hash(adminPassword, 10);
      await Models.User.create({
        userId: `usr-${randomUUID().slice(0, 8)}`,
        name: adminName,
        email: adminEmail,
        role: 'admin',
        passwordHash,
        createdAt: ts,
        updatedAt: ts
      });
      return { seeded: true, email: adminEmail, mode: 'mongodb' };
    }

    await ensureLocalStateLoaded();
    if ((state.users || []).length > 0) return { seeded: false };
    const ts = nowIso();
    const passwordHash = await bcrypt.hash(adminPassword, 10);
    state.users.push({
      userId: `usr-${randomUUID().slice(0, 8)}`,
      name: adminName,
      email: adminEmail,
      role: 'admin',
      passwordHash,
      createdAt: ts,
      updatedAt: ts
    });
    await persistLocal();
    return { seeded: true, email: adminEmail, mode: 'local-json' };
  };

  let initialConnectSettled = !mongoEnabled;
  let initialConnectPromise = Promise.resolve({ ok: false, mode: 'local-json' });

  if (mongoEnabled) {
    mongoose.connection.on('disconnected', onMongoDisconnected);
    mongoose.connection.on('error', onMongoError);
    mongoose.connection.on('reconnected', onMongoReconnected);
    if (options.deferInitialConnect) {
      await ensureLocalStateLoaded();
      const startupTimeoutMs = Number(options.startupTimeoutMs || (config.isProd ? 5000 : 2500));
      initialConnectPromise = connectAndVerifyMongo({ reason: 'startup', timeoutMs: startupTimeoutMs })
        .then(async (res) => {
          await seedInitialAdminIfNeeded().catch(() => { });
          return res;
        })
        .catch(() => ({ ok: false, mode }))
        .finally(() => {
          initialConnectSettled = true;
        });
    } else {
      await connectAndVerifyMongo({ reason: 'startup' });
      await seedInitialAdminIfNeeded();
      initialConnectSettled = true;
      initialConnectPromise = Promise.resolve({ ok: mode === 'mongodb', mode });
    }
  } else {
    await ensureLocalStateLoaded();
    await seedInitialAdminIfNeeded();
  }

  const logActivity = async ({ type, title, detail = '', entityId = '', isSample = false }) => {
    const entry = {
      activityId: `act-${randomUUID().slice(0, 8)}`,
      type,
      title,
      detail,
      entityId,
      isSample,
      createdAt: nowIso()
    };
    if (mode === 'mongodb') {
      await Models.ActivityLog.create(entry);
    } else {
      state.activities.unshift(entry);
      state.activities = state.activities.slice(0, 200);
      await persistLocal();
    }
    return entry;
  };

  // Helper to abstract simple CRUD across Mongo and local JSON store
  const sortItemsDesc = (items, sortField) => {
    return [...items].sort((a, b) => {
      const aVal = a?.[sortField] ?? a?.createdAt ?? '';
      const bVal = b?.[sortField] ?? b?.createdAt ?? '';
      const aEpoch = parseUtcEpochMs(aVal, NaN);
      const bEpoch = parseUtcEpochMs(bVal, NaN);
      if (Number.isFinite(aEpoch) && Number.isFinite(bEpoch) && aEpoch !== bEpoch) {
        return bEpoch - aEpoch;
      }
      return String(bVal || '').localeCompare(String(aVal || ''));
    });
  };

  const collectionReadCache = new Map();
  const collectionInFlight = new Map();
  const canUseReadCache = () =>
    Boolean(!options.models && !options.connectFn && !config.isTest && mode === 'mongodb' && readyStateFn() === 1);

  const invalidateCollectionCache = (key) => {
    for (const cacheKey of collectionReadCache.keys()) {
      if (cacheKey.startsWith(`${key}:`)) {
        collectionReadCache.delete(cacheKey);
      }
    }
    for (const flightKey of collectionInFlight.keys()) {
      if (flightKey.startsWith(`${key}:`)) {
        collectionInFlight.delete(flightKey);
      }
    }
  };

  const MAX_LIST_LIMITS = {
    callEvents: 250,
    activities: 250,
    scriptAudits: 250,
    scriptVersions: 10
  };

  const listFromLocalState = (key, filter = {}, sortField = 'createdAt') => {
    const filtered = (state?.[key] || [])
      .filter((item) => Object.entries(filter).every(([k, v]) => item[k] === v))
      .map((item) => normalizeDocTimestamps(key, item));
    return sortItemsDesc(filtered, sortField);
  };

  const col = (key, Model, idField) => ({
    async list(filter = {}, sortField = 'createdAt') {
      if (mode === 'mongodb') {
        const cacheKey = `${key}:${sortField}:${JSON.stringify(filter)}`;
        if (canUseReadCache()) {
          const cached = collectionReadCache.get(cacheKey);
          if (cached && Date.now() - cached.at < 4000) {
            return cached.items;
          }
          if (collectionInFlight.has(cacheKey)) {
            return collectionInFlight.get(cacheKey);
          }
        }
        const fetchPromise = (async () => {
          try {
            let query = Model.find(filter).sort({ [sortField]: -1 });
            if (key === 'scriptVersions' && typeof query.select === 'function') {
              query = query.select('-sarvamSyncMeta.authoringBundle -sourceImport.rawText');
            }
            const maxLimit = MAX_LIST_LIMITS[key];
            if (maxLimit && typeof query.limit === 'function') {
              query = query.limit(maxLimit);
            }
            const docs = await query.lean();
            const normalized = docs.map((d) => normalizeDocTimestamps(key, stripMongoMeta(d)));
            const sorted = sortItemsDesc(normalized, sortField);
            if (canUseReadCache()) {
              collectionReadCache.set(cacheKey, { at: Date.now(), items: sorted });
            }
            return sorted;
          } catch (err) {
            if (!options.models && !options.connectFn && !config.isTest && state && Array.isArray(state[key])) {
              return listFromLocalState(key, filter, sortField);
            }
            throw err;
          }
        })().finally(() => {
          collectionInFlight.delete(cacheKey);
        });
        if (canUseReadCache()) {
          collectionInFlight.set(cacheKey, fetchPromise);
        }
        return fetchPromise;
      }
      return listFromLocalState(key, filter, sortField);
    },
    async get(id) {
      if (mode === 'mongodb') {
        try {
          return normalizeDocTimestamps(key, stripMongoMeta(await Model.findOne({ [idField]: id }).lean()));
        } catch (err) {
          if (!options.models && !options.connectFn && !config.isTest && state && Array.isArray(state[key])) {
            const found = (state[key] || []).find((item) => item[idField] === id) || null;
            return found ? normalizeDocTimestamps(key, found) : null;
          }
          throw err;
        }
      }
      const found = (state[key] || []).find((item) => item[idField] === id) || null;
      return found ? normalizeDocTimestamps(key, found) : null;
    },
    async create(payload) {
      const ts = nowIso();
      const doc = normalizeDocTimestamps(key, {
        ...payload,
        createdAt: payload.createdAt || ts,
        updatedAt: ts
      });
      if (mode === 'mongodb') {
        const created = normalizeDocTimestamps(key, stripMongoMeta(await Model.create(doc)));
        lastMongoWriteAt = ts;
        invalidateCollectionCache(key);
        mirrorDocToLocalBackup(key, idField, created, 'upsert');
        return created;
      }
      if (!Array.isArray(state[key])) state[key] = [];
      state[key].unshift(doc);
      await persistLocal();
      return doc;
    },
    async update(id, patch) {
      const ts = nowIso();
      const normalizedPatch = normalizeDocTimestamps(key, { ...patch, updatedAt: ts });
      if (mode === 'mongodb') {
        const updated = normalizeDocTimestamps(
          key,
          stripMongoMeta(await Model.findOneAndUpdate({ [idField]: id }, normalizedPatch, { returnDocument: 'after' }).lean())
        );
        lastMongoWriteAt = ts;
        invalidateCollectionCache(key);
        mirrorDocToLocalBackup(key, idField, updated, 'upsert');
        return updated;
      }
      const idx = state[key].findIndex((item) => item[idField] === id);
      if (idx === -1) return null;
      state[key][idx] = normalizeDocTimestamps(key, { ...state[key][idx], ...normalizedPatch });
      await persistLocal();
      return state[key][idx];
    },
    async remove(id) {
      if (mode === 'mongodb') {
        const res = await Model.deleteOne({ [idField]: id });
        if (res.deletedCount > 0) {
          lastMongoWriteAt = nowIso();
          invalidateCollectionCache(key);
          mirrorDocToLocalBackup(key, idField, id, 'remove');
        }
        return res.deletedCount > 0;
      }
      const before = state[key].length;
      state[key] = state[key].filter((item) => item[idField] !== id);
      if (state[key].length !== before) await persistLocal();
      return state[key].length !== before;
    }
  });

  const usersCol = col('users', Models.User, 'userId');
  let platformWriteLock = Promise.resolve();
  const serializePlatformWrite = (work) => {
    const pending = platformWriteLock.then(work);
    platformWriteLock = pending.catch(() => {});
    return pending;
  };
  const platformStorageConflict = () => Object.assign(new Error('This platform record changed. Refresh and try again.'), {
    code: 'PLATFORM_RECORD_CONFLICT', statusCode: 409
  });
  const platformCollection = (name) => {
    if (options.tenantOnly) {
      throw Object.assign(new Error('Platform records require the global database context.'), { code: 'PLATFORM_SCOPE_REQUIRED', statusCode: 403 });
    }
    if (config.isProd && !config.isTest && mode !== 'mongodb') {
      throw Object.assign(new Error('Platform storage is offline.'), { code: 'PLATFORM_STORAGE_UNAVAILABLE', statusCode: 503 });
    }
    if (mode === 'mongodb') return Models[name];
    return null;
  };
  const agentsCol = col('agents', Models.Agent, 'agentId');
  const kbCol = col('knowledge', Models.KnowledgeItem, 'itemId');
  const customersCol = col('customers', Models.Customer, 'customerId');
  const leadsCol = col('leads', Models.Lead, 'leadId');
  const callsCol = col('calls', Models.CallRecord, 'callId');
  const summariesCol = col('callSummaries', Models.CallSummary, 'summaryId');
  const transcriptsCol = col('transcripts', Models.Transcript, 'transcriptId');
  const recordingsCol = col('recordings', Models.Recording, 'recordingId');
  const apptsCol = col('appointments', Models.Appointment, 'appointmentId');
  const followUpsCol = Models.FollowUp ? col('followUps', Models.FollowUp, 'followUpId') : null;
  const memoriesCol = col('agentMemories', Models.AgentMemory, 'memoryId');
  const eventsCol = col('callEvents', Models.CallEvent, 'eventId');
  const campaignsCol = col('campaigns', Models.Campaign, 'campaignId');
  const queueCol = col('campaignQueue', Models.CampaignQueueItem, 'itemId');
  const proposalsCol = col('promptProposals', Models.PromptProposal, 'proposalId');
  const scriptVersionsCol = col('scriptVersions', Models.AgentScriptVersion, 'versionId');
  const callScriptsCol = Models.CallScript ? col('callScripts', Models.CallScript, 'scriptId') : null;
  const scriptAuditsCol = Models.ScriptAuditLog ? col('scriptAudits', Models.ScriptAuditLog, 'auditId') : null;
  const transfersCol = col('transfers', Models.CallTransfer, 'transferId');

  const requireCurrentOutboundStorage = () => {
    if (mongoEnabled && (mode !== 'mongodb' || readyStateFn() !== 1)) {
      throw outboundStorageUnavailable();
    }
  };
  const outboundStorageUnavailable = () => Object.assign(
    new Error('The CRM cannot verify calling permissions while the configured database is unavailable.'),
    { code: 'OUTBOUND_STORAGE_UNAVAILABLE', statusCode: 503 }
  );

  const contactFields = 'phone normalizedPhone doNotCall classification consentBasis outboundOptOutId outboundOptOutAt createdAt updatedAt';

  const cleanOptionalTransferKeys = (doc) => {
    const next = cleanOptionalInteractionId(doc);
    if (!next.idempotencyKey || !String(next.idempotencyKey).trim()) {
      delete next.idempotencyKey;
    } else {
      next.idempotencyKey = String(next.idempotencyKey).trim();
    }
    return next;
  };

  const buildModeSnapshot = () => {
    const connected =
      mode === 'mongodb' &&
      mongoVerified &&
      mongoPingOk &&
      Boolean(mongoDiagnostics.writeReadVerified) &&
      readyStateFn() === 1;
    const effectiveMode = connected ? 'mongodb' : 'local-json';
    return {
      mode: effectiveMode,
      verified: connected,
      pingOk: connected,
      mongoError: connected ? '' : mongoError,
      errorCategory: connected ? 'connected' : mongoDiagnostics.category,
      summary: connected ? 'Database: MongoDB Connected' : mongoDiagnostics.summary,
      actionHint: connected ? '' : mongoDiagnostics.actionHint,
      networkOrWhitelistLikely: connected ? false : Boolean(mongoDiagnostics.networkOrWhitelistLikely),
      detail: connected ? '' : mongoDiagnostics.detail,
      targetHost: mongoDiagnostics.targetHost,
      databaseName: mongoDiagnostics.databaseName,
      lastAttemptAt: mongoDiagnostics.lastAttemptAt,
      lastVerifiedAt: mongoDiagnostics.lastVerifiedAt,
      lastPingAt: mongoDiagnostics.lastPingAt,
      lastPingLatencyMs: mongoDiagnostics.lastPingLatencyMs,
      writeReadVerified: connected ? Boolean(mongoDiagnostics.writeReadVerified) : false,
      lastWriteReadAt: mongoDiagnostics.lastWriteReadAt || '',
      lastMongoWriteAt: lastMongoWriteAt || mongoDiagnostics.lastWriteReadAt || mongoDiagnostics.lastVerifiedAt || '',
      reconnectAttempts: mongoDiagnostics.reconnectAttempts,
      autoReconnectActive: mongoDiagnostics.autoReconnectActive,
      migration: mongoDiagnostics.migration,
      persistentToCloud: connected,
      lastLocalBackupAt,
      lastLocalSnapshotAt,
      lastMongoVerifiedAt: state?.storageSnapshotMeta?.verifiedAt || '',
      localSnapshotVerified: Boolean(state?.storageSnapshotMeta?.source === 'mongodb' && state?.storageSnapshotMeta?.verifiedAt),
      lastPersistenceError,
      pendingCloudSyncCount: Array.isArray(state?.pendingMongoSyncIds) ? state.pendingMongoSyncIds.length : 0,
      message: connected
        ? 'Connected to MongoDB Cloud Database'
        : `Using local backup storage (${mongoError || mongoDiagnostics.summary || 'MongoDB unavailable'})`
    };
  };

  const verifyPersistenceWritable = async () => {
    if (persistenceOverrideError) {
      lastPersistenceError = persistenceOverrideError;
      return { ok: false, error: persistenceOverrideError, code: 'PERSISTENCE_UNAVAILABLE' };
    }
    if (typeof options.persistenceHealthCheck === 'function') {
      const custom = await options.persistenceHealthCheck({ mode, dataFilePath });
      if (custom && custom.ok === false) {
        lastPersistenceError = custom.error || 'Storage health check failed.';
        return { ok: false, error: lastPersistenceError, code: 'PERSISTENCE_UNAVAILABLE' };
      }
    }
    if (mode === 'mongodb') {
      const pingRes = await pingFn(mongoose.connection, {
        timeoutMs: 3000,
        readProbe: () => Models.PlatformSettings.countDocuments()
      });
      if (!pingRes?.ok) {
        const msg = pingRes?.error?.message || 'MongoDB write readiness check failed.';
        lastPersistenceError = msg;
        return { ok: false, error: msg, code: 'PERSISTENCE_UNAVAILABLE' };
      }
      lastPersistenceError = '';
      return { ok: true, mode: 'mongodb' };
    }
    try {
      await ensureLocalStateLoaded();
      await fs.mkdir(path.dirname(dataFilePath), { recursive: true });
      const probePath = `${dataFilePath}.${process.pid}.writecheck`;
      await fs.writeFile(probePath, 'ok', 'utf8');
      await fs.unlink(probePath).catch(() => { });
      lastPersistenceError = '';
      return { ok: true, mode: 'local-json', backupDir: scriptBackupDir };
    } catch (err) {
      lastPersistenceError = err?.message || 'Local persistent storage is not writable.';
      return { ok: false, error: lastPersistenceError, code: 'PERSISTENCE_UNAVAILABLE' };
    }
  };

  return {
    getMode: () => buildModeSnapshot(),
    verifyPersistenceWritable,
    setPersistenceFailureSimulation: (message = '') => {
      persistenceOverrideError = String(message || '').trim();
    },
    isInitialConnectSettled: () => initialConnectSettled,
    waitUntilReady: () => initialConnectPromise,

    async verifyHealth({ forcePing = false, attemptReconnect = false } = {}) {
      if ((attemptReconnect || readyStateFn() === 1) && mongoEnabled && (mode !== 'mongodb' || !mongoVerified || readyStateFn() !== 1)) {
        await connectAndVerifyMongo({ reason: 'manual_verify' });
        return buildModeSnapshot();
      }
      if (mode === 'mongodb' && mongoEnabled) {
        const recentPing = mongoPingOk && mongoDiagnostics.lastPingAt
          && (Date.now() - Date.parse(mongoDiagnostics.lastPingAt) < 20000);
        if (!forcePing && recentPing && readyStateFn() === 1) {
          return buildModeSnapshot();
        }
        let pingRes = await pingFn(mongoose.connection, {
          timeoutMs: 8000,
          readProbe: () => Models.PlatformSettings.countDocuments(),
          ...(forcePing && canRunNativeWriteReadProbe() ? { writeReadProbe: runSafeWriteReadProbe } : {})
        });
        if (!pingRes?.ok && !forcePing && readyStateFn() === 1) {
          pingRes = await pingFn(mongoose.connection, {
            timeoutMs: 8000,
            readProbe: () => Models.PlatformSettings.countDocuments()
          });
        }
        if (pingRes?.ok) {
          const ts = nowIso();
          mongoVerified = true;
          mongoPingOk = true;
          mongoError = '';
          mongoDiagnostics = {
            ...mongoDiagnostics,
            category: 'connected',
            summary: 'Connected to MongoDB and verified via live database ping and read/write probe.',
            actionHint: '',
            networkOrWhitelistLikely: false,
            detail: '',
            databaseName: pingRes.databaseName || mongoDiagnostics.databaseName,
            lastVerifiedAt: ts,
            lastPingAt: ts,
            lastPingLatencyMs: pingRes.latencyMs,
            writeReadVerified: pingRes.writeReadOk ? true : Boolean(mongoDiagnostics.writeReadVerified),
            lastWriteReadAt: pingRes.writeReadOk ? ts : mongoDiagnostics.lastWriteReadAt
          };
        } else {
          const classified = classifyMongoError(pingRes?.error, config.mongodbUri);
          mode = 'local-json';
          mongoVerified = false;
          mongoPingOk = false;
          mongoError = classified.summary;
          mongoDiagnostics = {
            ...mongoDiagnostics,
            category: classified.category,
            summary: classified.summary,
            actionHint: classified.actionHint,
            networkOrWhitelistLikely: classified.networkOrWhitelistLikely,
            detail: classified.detail
          };
          await ensureLocalStateLoaded();
          scheduleReconnect();
        }
      }
      return buildModeSnapshot();
    },

    async reconnectMongo({ force = true } = {}) {
      if (!mongoEnabled) {
        return {
          ok: false,
          ...buildModeSnapshot()
        };
      }
      const res = await connectAndVerifyMongo({ reason: force ? 'manual_verify' : 'reconnect' });
      return {
        ok: Boolean(res.ok),
        ...buildModeSnapshot()
      };
    },

    exportMongoSnapshotToLocalBackup,

    async reconcileAndSyncStores() {
      if (mongoEnabled && (mode !== 'mongodb' || readyStateFn() !== 1)) {
        await connectAndVerifyMongo({ reason: 'reconcile', timeoutMs: 8000 });
      }
      if (mode === 'mongodb' && readyStateFn() === 1) {
        await syncLocalAndSeedMongo();
        const localMigrationNeedsReview = Boolean(mongoDiagnostics.migration?.migrationNeeded);
        const mirrorRes = localMigrationNeedsReview
          ? { synced: false, skipped: true, reason: 'local_cloud_reconciliation_required' }
          : await exportMongoSnapshotToLocalBackup();
        return {
          ok: true,
          mode: 'mongodb',
          timestampsNormalized: { updatedCalls: 0, updatedCustomers: 0, updatedTransfers: 0 },
          mirror: mirrorRes,
          migration: mongoDiagnostics.migration
        };
      }
      await ensureLocalStateLoaded();
      if (state) {
        for (const k of Object.keys(COLLECTION_TIMESTAMP_FIELDS)) {
          if (Array.isArray(state[k])) {
            state[k] = state[k].map((item) => normalizeDocTimestamps(k, item));
          }
        }
        await persistLocal();
      }
      return {
        ok: true,
        mode: 'local-json',
        lastLocalBackupAt
      };
    },

    async close() {
      closing = true;
      clearReconnectTimer();
      if (mirrorTimer) {
        clearTimeout(mirrorTimer);
        mirrorTimer = null;
      }
      await writeLock.catch(() => { });
      if (mongoEnabled) {
        mongoose.connection.off('disconnected', onMongoDisconnected);
        mongoose.connection.off('error', onMongoError);
        mongoose.connection.off('reconnected', onMongoReconnected);
        if (readyStateFn() !== 0 && !options.connectFn) {
          await mongoose.disconnect().catch(() => { });
        }
      }
    },

    /**
     * Export only this workspace's business data for a verified, non-destructive tenant
     * archive. Users and platform credentials/settings remain in the global store.
     */
    async exportTenantDataSnapshot() {
      await ensureLocalStateLoaded();
      const snapshot = {};
      for (const [key, modelName] of Object.entries(TENANT_MODEL_BY_KEY)) {
        const Model = Models[modelName];
        if (mode === 'mongodb' && Model) {
          const docs = await Model.find({}).lean();
          snapshot[key] = docs.map((doc) => cloneJson(stripMongoMeta(doc)));
        } else {
          snapshot[key] = cloneJson(Array.isArray(state?.[key]) ? state[key] : []);
        }
      }
      return snapshot;
    },

    /**
     * Replace the business collections for a single workspace. Mongo writes use a session
     * transaction so a failed restore cannot leave a partially cleared tenant. Local JSON
     * writes use the store's atomic temp-file rename.
     */
    async replaceTenantDataSnapshot(snapshot = {}) {
      await ensureLocalStateLoaded();
      const next = {};
      for (const key of Object.keys(TENANT_MODEL_BY_KEY)) {
        next[key] = cloneJson(Array.isArray(snapshot?.[key]) ? snapshot[key] : []);
      }

      if (mode === 'mongodb') {
        const connection = Models.Agent?.db;
        if (!connection || connection.readyState !== 1 || typeof connection.startSession !== 'function') {
          throw Object.assign(new Error('MongoDB is not connected; tenant data was not changed.'), { code: 'DATABASE_UNAVAILABLE', statusCode: 503 });
        }
        const session = await connection.startSession();
        try {
          await session.withTransaction(async () => {
            for (const [key, modelName] of Object.entries(TENANT_MODEL_BY_KEY)) {
              const Model = Models[modelName];
              if (!Model) continue;
              await Model.deleteMany({}, { session });
              const docs = next[key].map((doc) => {
                const clean = { ...doc };
                delete clean._id;
                delete clean.__v;
                return clean;
              });
              if (docs.length) await Model.insertMany(docs, { ordered: true, session });
            }
          });
        } finally {
          await session.endSession();
        }
        for (const key of Object.keys(next)) invalidateCollectionCache(key);
      } else {
        for (const [key, rows] of Object.entries(next)) state[key] = rows;
        await persistLocal();
      }

      // Keep the local mirror aligned after direct Mongo collection writes.
      for (const [key, rows] of Object.entries(next)) state[key] = rows;
      if (mode === 'mongodb') await writeStateToLocalFile(state);
      return Object.fromEntries(Object.entries(next).map(([key, rows]) => [key, rows.length]));
    },

    // Users
    async countUsers() {
      if (mode === 'mongodb') return Models.User.countDocuments();
      return state.users.length;
    },
    async findUserByEmail(email) {
      const normalized = String(email || '').toLowerCase().trim();
      if (mode === 'mongodb') return stripMongoMeta(await Models.User.findOne({ email: normalized }).lean());
      return state.users.find((u) => u.email === normalized) || null;
    },
    async findUserById(userId) {
      return usersCol.get(userId);
    },
    async findCurrentUserById(userId) {
      if (mode === 'mongodb') return stripMongoMeta(await Models.User.findOne({ userId }).lean());
      return (state.users || []).find((user) => user.userId === userId) || null;
    },
    async listUsers() {
      return usersCol.list({}, 'createdAt');
    },
    async createUser(user) {
      const email = user.email.toLowerCase().trim();
      if (mode === 'mongodb') return usersCol.create({ ...user, email });
      if (state.users.some((row) => row.email === email)) {
        throw Object.assign(new Error('This email is already registered.'), { statusCode: 409, code: 'USER_EXISTS' });
      }
      return usersCol.create({ ...user, email });
    },
    async updateUser(userId, patch) {
      return usersCol.update(userId, patch);
    },
    async removeUser(userId) {
      return usersCol.remove(userId);
    },
    async revokePendingWorkspaceInviteUser(userId, invitationHash, companyId) {
      if (mode === 'mongodb') {
        const account = stripMongoMeta(await Models.User.findOneAndDelete({
          userId, status: 'invited', invitationHash, companyAccess: [companyId]
        }).lean());
        if (account) {
          lastMongoWriteAt = nowIso();
          invalidateCollectionCache('users');
          mirrorDocToLocalBackup('users', 'userId', account.userId, 'remove');
        }
        return Boolean(account);
      }
      return serializePlatformWrite(async () => {
        const account = state.users.find((user) => user.userId === userId && user.status === 'invited'
          && user.invitationHash === invitationHash && Array.isArray(user.companyAccess)
          && user.companyAccess.length === 1 && user.companyAccess[0] === companyId);
        if (!account) return false;
        return usersCol.remove(account.userId);
      });
    },
    async acceptUserInvitation(invitationHash, passwordHash) {
      const now = nowIso();
      if (mode === 'mongodb') {
        const user = stripMongoMeta(await Models.User.findOneAndUpdate({
          invitationHash, status: 'invited', invitationExpiresAt: { $gt: now }
        }, {
          $set: { status: 'active', passwordHash, lastLoginAt: now, invitationExpiresAt: '' },
          $unset: { invitationHash: 1 },
          $inc: { sessionVersion: 1 }
        }, { returnDocument: 'after' }).lean());
        if (user) {
          invalidateCollectionCache('users');
          mirrorDocToLocalBackup('users', 'userId', user, 'upsert');
        }
        return user;
      }
      return serializePlatformWrite(async () => {
        const user = state.users.find((row) => row.invitationHash === invitationHash
          && row.status === 'invited' && row.invitationExpiresAt > now);
        if (!user) return null;
        return usersCol.update(user.userId, {
          status: 'active', passwordHash, lastLoginAt: now, invitationExpiresAt: '',
          invitationHash: '', sessionVersion: Number(user.sessionVersion || 0) + 1
        });
      });
    },
    async verifyUserEmail(verificationHash) {
      const now = nowIso();
      if (mode === 'mongodb') {
        const user = stripMongoMeta(await Models.User.findOneAndUpdate({
          verificationHash, status: 'pending_verification', verificationExpiresAt: { $gt: now }
        }, {
          $set: { status: 'active', emailVerifiedAt: now, lastLoginAt: now, verificationExpiresAt: '' },
          $unset: { verificationHash: 1 }, $inc: { sessionVersion: 1 }
        }, { returnDocument: 'after' }).lean());
        if (user) {
          invalidateCollectionCache('users');
          mirrorDocToLocalBackup('users', 'userId', user, 'upsert');
        }
        return user;
      }
      return serializePlatformWrite(async () => {
        const user = state.users.find((row) => row.verificationHash === verificationHash
          && row.status === 'pending_verification' && row.verificationExpiresAt > now);
        if (!user) return null;
        return usersCol.update(user.userId, {
          status: 'active', emailVerifiedAt: now, lastLoginAt: now, verificationExpiresAt: '',
          verificationHash: '', sessionVersion: Number(user.sessionVersion || 0) + 1
        });
      });
    },
    async setPasswordResetToken(userId, passwordResetHash, passwordResetExpiresAt) {
      return usersCol.update(userId, { passwordResetHash, passwordResetExpiresAt });
    },
    async consumePasswordReset(passwordResetHash, passwordHash) {
      const now = nowIso();
      if (mode === 'mongodb') {
        const user = stripMongoMeta(await Models.User.findOneAndUpdate({
          passwordResetHash, status: 'active', passwordResetExpiresAt: { $gt: now }
        }, {
          $set: { passwordHash, passwordResetExpiresAt: '' },
          $unset: { passwordResetHash: 1 }, $inc: { sessionVersion: 1 }
        }, { returnDocument: 'after' }).lean());
        if (user) {
          invalidateCollectionCache('users');
          mirrorDocToLocalBackup('users', 'userId', user, 'upsert');
        }
        return user;
      }
      return serializePlatformWrite(async () => {
        const user = state.users.find((row) => row.passwordResetHash === passwordResetHash
          && row.status === 'active' && row.passwordResetExpiresAt > now);
        if (!user) return null;
        return usersCol.update(user.userId, {
          passwordHash, passwordResetHash: '', passwordResetExpiresAt: '',
          sessionVersion: Number(user.sessionVersion || 0) + 1
        });
      });
    },
    async revokeUserSessions(userId, patch = {}) {
      if (mode === 'mongodb') {
        const user = stripMongoMeta(await Models.User.findOneAndUpdate(
          { userId }, { $inc: { sessionVersion: 1 }, $set: patch }, { returnDocument: 'after' }
        ).lean());
        invalidateCollectionCache('users');
        if (user) mirrorDocToLocalBackup('users', 'userId', user, 'upsert');
        return user;
      }
      return serializePlatformWrite(async () => {
        const user = await usersCol.get(userId);
        return user ? usersCol.update(userId, { ...patch, sessionVersion: Number(user.sessionVersion || 0) + 1 }) : null;
      });
    },

    // Platform records are separate from the tenant snapshot and the CRM settings document.
    async getPlatformRecord(kind, recordId) {
      const model = platformCollection('PlatformRecord');
      if (model) return stripMongoMeta(await model.findOne({ kind, recordId }).lean());
      return (state.platformRecords || []).find((row) => row.kind === kind && row.recordId === recordId) || null;
    },
    async listPlatformRecords(kind, { companyId, limit = 500 } = {}) {
      const model = platformCollection('PlatformRecord');
      const filter = { kind, ...(companyId === undefined ? {} : { companyId }) };
      if (model) return (await model.find(filter).sort({ createdAt: -1 }).limit(limit).lean()).map(stripMongoMeta);
      return (state.platformRecords || []).filter((row) => row.kind === kind
        && (companyId === undefined || row.companyId === companyId))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, limit);
    },
    async retryPlatformQueueItem(itemId, campaignId, patch) {
      if (mode === 'mongodb') {
        const row = stripMongoMeta(await Models.CampaignQueueItem.findOneAndUpdate(
          { itemId, campaignId, status: 'failed' }, { $set: patch }, { returnDocument: 'after' }
        ).lean());
        if (row) invalidateCollectionCache('campaignQueue');
        return row;
      }
      const item = state.campaignQueue.find((row) => row.itemId === itemId && row.campaignId === campaignId && row.status === 'failed');
      return item ? queueCol.update(itemId, patch) : null;
    },
    async savePlatformRecord(kind, recordId, companyId, value, expectedRevision = 0) {
      return serializePlatformWrite(async () => {
        const model = platformCollection('PlatformRecord');
        const timestamp = nowIso();
        const next = { kind, recordId, companyId, value, revision: expectedRevision + 1, updatedAt: timestamp };
        if (model) {
          if (expectedRevision === 0) {
            try {
              return stripMongoMeta(await model.create(next));
            } catch (err) {
              if (err?.code === 11000) throw platformStorageConflict();
              throw err;
            }
          }
          const stored = await model.findOneAndUpdate(
            { kind, recordId, revision: expectedRevision }, { $set: next }, { returnDocument: 'after' }
          ).lean();
          if (!stored) throw platformStorageConflict();
          return stripMongoMeta(stored);
        }
        const previous = state.platformRecords || [];
        const row = previous.find((item) => item.kind === kind && item.recordId === recordId);
        if ((row?.revision || 0) !== expectedRevision) throw platformStorageConflict();
        const saved = { ...next, createdAt: row?.createdAt || timestamp };
        state.platformRecords = [...previous.filter((item) => item !== row), saved];
        try {
          await persistLocal();
        } catch (err) {
          state.platformRecords = previous;
          throw err;
        }
        return saved;
      });
    },
    async appendPlatformAudit(buildEntry) {
      return serializePlatformWrite(async () => {
        const model = platformCollection('PlatformAuditLog');
        if (model) {
          for (let attempt = 0; attempt < 5; attempt += 1) {
            const latest = await model.findOne({}).sort({ sequence: -1 }).lean();
            const entry = buildEntry(latest);
            try {
              return stripMongoMeta(await model.create(entry));
            } catch (err) {
              if (err?.code !== 11000) throw err;
            }
          }
          throw platformStorageConflict();
        }
        const previous = state.platformAudit || [];
        const entry = buildEntry(previous[0]);
        state.platformAudit = [entry, ...previous];
        try {
          await persistLocal();
        } catch (err) {
          state.platformAudit = previous;
          throw err;
        }
        return entry;
      });
    },
    async listPlatformAudit({ companyId = '', before = 0, limit = 100, actions = [] } = {}) {
      const model = platformCollection('PlatformAuditLog');
      const filter = {
        ...(companyId ? { companyId } : {}), ...(before ? { sequence: { $lt: before } } : {}),
        ...(actions.length ? { action: { $in: actions } } : {})
      };
      if (model) return (await model.find(filter).sort({ sequence: -1 }).limit(limit).lean()).map(stripMongoMeta);
      return (state.platformAudit || []).filter((row) => (!companyId || row.companyId === companyId)
        && (!before || row.sequence < before) && (!actions.length || actions.includes(row.action))).slice(0, limit);
    },
    platformBackupDirectory: () => path.join(scriptBackupDir, 'platform'),

    // Agents
    async listAgents() {
      const list = await agentsCol.list({}, 'updatedAt');
      return list.map((agent) => ({
        ...agent,
        pronunciations: resolveAgentPronunciations(agent?.pronunciations)
      }));
    },
    async getAgent(agentId) {
      let agent = null;
      if (agentId) {
        const found = await agentsCol.get(agentId);
        if (found) agent = found;
      }
      if (!agent) {
        const all = await agentsCol.list({}, 'updatedAt');
        agent = all.find((a) => a.isDefault && a.active) || all.find((a) => a.active) || all[0] || null;
      }
      return agent
        ? { ...agent, pronunciations: resolveAgentPronunciations(agent.pronunciations) }
        : null;
    },
    async createAgent(input) {
      const agentId = input.agentId || `agent-${randomUUID().slice(0, 8)}`;
      const pronunciations = resolveAgentPronunciations(input.pronunciations);
      const created = await agentsCol.create({ ...input, pronunciations, agentId });
      await logActivity({ type: 'agent', title: `AI Agent created: ${created.name}`, entityId: agentId });
      return { ...created, pronunciations: resolveAgentPronunciations(created.pronunciations) };
    },
    async updateAgent(agentId, patch) {
      const nextPatch = { ...patch };
      if (Object.prototype.hasOwnProperty.call(patch, 'pronunciations')) {
        nextPatch.pronunciations = patch.pronunciations === null
          ? null
          : normalizePronunciationsMap(patch.pronunciations);
      }
      const updated = await agentsCol.update(agentId, nextPatch);
      if (updated) await logActivity({ type: 'agent', title: `AI Agent updated: ${updated.name}`, entityId: agentId });
      return updated
        ? { ...updated, pronunciations: resolveAgentPronunciations(updated.pronunciations) }
        : null;
    },
    async deleteAgent(agentId) {
      return agentsCol.remove(agentId);
    },

    // Knowledge Base
    async listKnowledge(project) {
      return kbCol.list(project ? { project } : {}, 'updatedAt');
    },
    async getKnowledge(itemId) {
      return kbCol.get(itemId);
    },
    async createKnowledge(input) {
      const itemId = input.itemId || `kb-${randomUUID().slice(0, 8)}`;
      return kbCol.create({ ...input, itemId });
    },
    async updateKnowledge(itemId, patch) {
      return kbCol.update(itemId, patch);
    },
    async deleteKnowledge(itemId) {
      return kbCol.remove(itemId);
    },

    // Customers
    async readOutboundContactRecords({ requireCurrent = true, phone = '' } = {}) {
      if (requireCurrent) requireCurrentOutboundStorage();
      if (mode === 'local-json') {
        const sampleCustomerIds = new Set((state.customers || []).filter((customer) => customer.isSample).map((customer) => customer.customerId));
        return {
          leads: withoutSampleRecords(listFromLocalState('leads', {}, 'updatedAt')),
          customers: withoutSampleRecords(listFromLocalState('customers', {}, 'updatedAt')),
          memories: withoutSampleRecords(listFromLocalState('agentMemories', {}, 'updatedAt'))
            .filter((memory) => !sampleCustomerIds.has(memory.customerId)),
          permissions: (state.outboundPermissions || []).filter((entry) => !phone || entry.normalizedPhone === phone)
        };
      }
      // Only project contact fields. Parse the saved phone in code so legacy
      // formatting is supported without an unanchored query or a partial match.
      const [leads, customers, memories, permissions, sampleCustomers] = await Promise.all([
        Models.Lead.find({ isSample: { $ne: true } }, `${contactFields} leadId customerId isSample archived`).sort({ updatedAt: -1 }).lean(),
        Models.Customer.find({ isSample: { $ne: true } }, `${contactFields} customerId leadId isSample`).sort({ updatedAt: -1 }).lean(),
        Models.AgentMemory.find({ isSample: { $ne: true } }, `${contactFields} customerId memoryId isSample`).sort({ updatedAt: -1 }).lean(),
        Models.OutboundPermission
          ? Models.OutboundPermission.find(phone ? { normalizedPhone: phone } : {}, {
            normalizedPhone: 1, latestDecisionId: 1, history: { $slice: -1 }
          }).lean()
          : Promise.resolve([]),
        Models.Customer.find({ isSample: true }, { customerId: 1 }).lean()
      ]).catch(() => { throw outboundStorageUnavailable(); });
      const sampleCustomerIds = new Set(sampleCustomers.map((customer) => customer.customerId));
      return { leads, customers, memories: memories.filter((memory) => !sampleCustomerIds.has(memory.customerId)), permissions };
    },
    async appendOutboundPermission(phone, expectedDecisionId, decision) {
      requireCurrentOutboundStorage();
      const conflict = () => Object.assign(new Error('Calling preferences changed. Check this number again before continuing.'), {
        code: 'OUTBOUND_PREFERENCE_CHANGED',
        statusCode: 409
      });
      if (mode === 'mongodb') {
        await Models.OutboundPermission.init();
        try {
          const saved = await Models.OutboundPermission.findOneAndUpdate(
            { normalizedPhone: phone, latestDecisionId: expectedDecisionId },
            { $set: { latestDecisionId: decision.decisionId }, $push: { history: decision } },
            { upsert: !expectedDecisionId, returnDocument: 'after', runValidators: true }
          ).lean();
          if (!saved) throw conflict();
          lastMongoWriteAt = nowIso();
          mirrorDocToLocalBackup('outboundPermissions', 'normalizedPhone', stripMongoMeta(saved));
        } catch (error) {
          if (error?.code === 11000) throw conflict();
          throw error;
        }
      } else {
        const history = state.outboundPermissions;
        const index = history.findIndex((entry) => entry.normalizedPhone === phone);
        const current = history[index];
        if ((current?.latestDecisionId || '') !== expectedDecisionId) throw conflict();
        const next = {
          normalizedPhone: phone,
          latestDecisionId: decision.decisionId,
          history: [...(current?.history || []), decision]
        };
        if (index < 0) history.push(next);
        else history[index] = next;
        try {
          await persistLocal();
        } catch (error) {
          const failedIndex = history.indexOf(next);
          if (failedIndex >= 0) {
            if (current) history[failedIndex] = current;
            else history.splice(failedIndex, 1);
          }
          throw error;
        }
      }
      return decision;
    },
    async listCustomers(filters = {}) {
      const result = await this.listCustomersPaginated(filters);
      return result.items;
    },
    async listCustomersPaginated(filters = {}) {
      const page = Math.max(1, Number(filters.page || 1) || 1);
      const rawLimit = Number(filters.limit || 0) || 0;
      const limit = rawLimit > 0 ? Math.min(500, Math.max(1, rawLimit)) : 0;
      const classification = filters.classification ? String(filters.classification).trim() : '';
      const q = filters.q ? String(filters.q).trim() : '';
      if (mode === 'mongodb' && !q) {
        const query = { isSample: { $ne: true } };
        if (classification) query.classification = classification;
        const total = await Models.Customer.countDocuments(query);
        const totalPages = limit > 0 ? Math.max(1, Math.ceil(total / limit)) : 1;
        const safePage = Math.min(page, totalPages);
        let cursor = Models.Customer.find(query).sort({ updatedAt: -1 });
        if (limit > 0) cursor = cursor.skip((safePage - 1) * limit).limit(limit);
        const docs = await cursor.lean();
        const items = docs.map((d) => normalizeDocTimestamps('customers', stripMongoMeta(d)));
        return {
          items,
          total,
          page: safePage,
          limit: limit || total,
          totalPages,
          hasMore: limit > 0 && safePage < totalPages
        };
      }
      const all = withoutSampleRecords(await customersCol.list({}, 'updatedAt'));
      const needle = q.toLowerCase();
      const filtered = all.filter((c) => {
        if (classification && c.classification !== classification) return false;
        if (needle) {
          const hay = [c.name, c.phone, c.normalizedPhone, c.city, c.preferredLocation, c.budget, c.propertyInterest].join(' ').toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      });
      const total = filtered.length;
      const totalPages = limit > 0 ? Math.max(1, Math.ceil(total / limit)) : 1;
      const safePage = Math.min(page, totalPages);
      const items = limit > 0 ? filtered.slice((safePage - 1) * limit, safePage * limit) : filtered;
      return {
        items,
        total,
        page: safePage,
        limit: limit || total,
        totalPages,
        hasMore: limit > 0 && safePage < totalPages
      };
    },
    async getCustomer(customerId) {
      return withoutSampleRecord(await customersCol.get(customerId));
    },
    async findCustomerByPhone(phone) {
      const normalized = normalizePhoneNumber(phone);
      if (!normalized) return null;
      if (mode === 'mongodb') {
        const doc = await Models.Customer.findOne({ normalizedPhone: normalized, isSample: { $ne: true } }).lean();
        return doc ? normalizeDocTimestamps('customers', stripMongoMeta(doc)) : null;
      }
      const found = state.customers.find((c) => !c.isSample && (c.normalizedPhone === normalized || normalizePhoneNumber(c.phone) === normalized)) || null;
      return found ? normalizeDocTimestamps('customers', found) : null;
    },
    async upsertCustomerByPhone(phone, patch = {}, { expectedOutboundCustomerId = null } = {}) {
      const normalized = normalizePhoneNumber(phone || patch.normalizedPhone || '');
      if (!normalized) {
        throw new Error('Customer phone number is required.');
      }
      const existing = expectedOutboundCustomerId
        ? await customersCol.get(expectedOutboundCustomerId)
        : await this.findCustomerByPhone(normalized);
      if (expectedOutboundCustomerId !== null && (
        (existing && outboundRecordPhone(existing) !== normalized) ||
        (expectedOutboundCustomerId && !existing)
      )) {
        throw Object.assign(new Error('A saved contact has conflicting phone details. Review the contact before calling.'), {
          code: 'CONTACT_PHONE_CONFLICT',
          statusCode: 409
        });
      }
      const mergeUniqueList = (prev = [], incoming = []) => {
        const items = [...(Array.isArray(prev) ? prev : []), ...(Array.isArray(incoming) ? incoming : [])]
          .map((x) => String(x || '').trim())
          .filter(Boolean);
        return [...new Set(items)];
      };
      if (existing) {
        const doNotCall = Boolean(storedCallRestriction(patch) || storedCallRestriction(existing));
        const nextName = patch.name && patch.name !== 'Unknown Caller' && patch.name !== 'Caller'
          ? patch.name
          : existing.name;
        const nextPayload = {
          ...patch,
          name: nextName,
          phone: patch.phone || existing.phone || normalized,
          normalizedPhone: normalized,
          budget: patch.budget && patch.budget !== 'Not shared' ? patch.budget : existing.budget,
          city: patch.city || existing.city,
          preferredLocation: patch.preferredLocation || existing.preferredLocation,
          propertyInterest: patch.propertyInterest || existing.propertyInterest,
          objections: mergeUniqueList(existing.objections, patch.objections),
          doNotCall,
          classification: doNotCall ? 'DO_NOT_CALL' : (patch.classification || existing.classification),
          whatsappConsent: doNotCall ? false : Boolean(patch.whatsappConsent ?? existing.whatsappConsent),
          totalCalls: patch.incrementCalls ? (existing.totalCalls || 0) + 1 : (patch.totalCalls ?? existing.totalCalls ?? 0)
        };
        delete nextPayload.incrementCalls;
        return customersCol.update(existing.customerId, nextPayload);
      }
      const customerId = patch.customerId || `cust-${randomUUID().slice(0, 8)}`;
      const doNotCall = Boolean(storedCallRestriction(patch));
      const createdPayload = {
        customerId,
        normalizedPhone: normalized,
        phone: patch.phone || normalized,
        name: patch.name || `Caller ${normalized.slice(-4)}`,
        email: patch.email || '',
        businessName: patch.businessName || '',
        businessType: patch.businessType || '',
        website: patch.website || '',
        city: patch.city || '',
        preferredLocation: patch.preferredLocation || '',
        budget: patch.budget || '',
        propertyInterest: patch.propertyInterest || '',
        project: patch.project || '',
        serviceInterests: Array.isArray(patch.serviceInterests) ? patch.serviceInterests : [],
        objections: mergeUniqueList([], patch.objections),
        classification: doNotCall ? 'DO_NOT_CALL' : (patch.classification || 'WARM'),
        leadId: patch.leadId || '',
        whatsappConsent: doNotCall ? false : Boolean(patch.whatsappConsent),
        doNotCall,
        ...(patch.outboundOptOutId ? {
          outboundOptOutId: patch.outboundOptOutId,
          outboundOptOutAt: patch.outboundOptOutAt
        } : {}),
        totalCalls: patch.incrementCalls ? 1 : (patch.totalCalls ?? 0),
        lastCallAt: patch.lastCallAt || '',
        lastInteractionId: patch.lastInteractionId || '',
        isSample: Boolean(patch.isSample)
      };
      const created = await customersCol.create(createdPayload);
      await logActivity({
        type: 'customer',
        title: `Customer profile created: ${created.name}`,
        detail: maskPhoneNumber(created.normalizedPhone),
        entityId: customerId,
        isSample: Boolean(created.isSample)
      });
      return created;
    },

    // Leads
    async listLeads(filters = {}) {
      const all = withoutSampleRecords(await leadsCol.list({}, 'updatedAt'));
      const hasDateFilter = Boolean(filters.preset && filters.preset !== 'all') || Boolean(filters.dateFrom) || Boolean(filters.dateTo);
      const range = hasDateFilter
        ? resolveDateRangeWindow({
          preset: filters.preset || 'custom',
          dateFrom: filters.dateFrom || '',
          dateTo: filters.dateTo || ''
        })
        : null;
      return all.filter((lead) => {
        if (!filters.includeArchived && lead.archived) return false;
        if (filters.classification && lead.classification !== filters.classification) return false;
        if (filters.campaignId && lead.campaignId !== filters.campaignId) return false;
        if (range && !isIsoInIstRange(lead.updatedAt || lead.createdAt, range)) return false;
        if (filters.q) {
          const needle = filters.q.toLowerCase();
          const customVals = lead.customFields && typeof lead.customFields === 'object'
            ? Object.values(lead.customFields).join(' ')
            : '';
          const hay = [
            lead.name,
            lead.phone,
            lead.email,
            lead.city,
            lead.project,
            lead.budget,
            lead.propertyType,
            lead.requirementSummary,
            lead.leadSource,
            customVals
          ].join(' ').toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      });
    },
    async getLead(leadId) {
      return withoutSampleRecord(await leadsCol.get(leadId));
    },
    async findLeadByPhone(phone) {
      const normalized = normalizePhoneNumber(phone);
      if (!normalized) return null;
      if (mode === 'mongodb') {
        const direct = await Models.Lead.findOne({ normalizedPhone: normalized, isSample: { $ne: true } }).sort({ updatedAt: -1 }).lean();
        if (direct) return normalizeDocTimestamps('leads', stripMongoMeta(direct));
      }
      const all = withoutSampleRecords(await leadsCol.list({}));
      return all.find((l) => {
        if (l.normalizedPhone && l.normalizedPhone === normalized) return true;
        return normalizePhoneNumber(l.phone) === normalized;
      }) || null;
    },
    async createLead(input) {
      const leadId = input.leadId || `lead-${randomUUID().slice(0, 8)}`;
      const normalizedPhone = input.normalizedPhone || normalizePhoneNumber(input.phone);
      const doNotCall = Boolean(storedCallRestriction(input));
      const classification = doNotCall ? 'DO_NOT_CALL' : (input.classification || 'WARM');
      const doc = await leadsCol.create({
        ...input,
        leadId,
        normalizedPhone,
        classification,
        doNotCall,
        whatsappConsent: doNotCall ? false : Boolean(input.whatsappConsent),
        siteVisitConfirmed: Boolean(input.siteVisitConfirmed && !doNotCall && input.siteVisitRequested !== false)
      });
      await logActivity({ type: 'lead', title: `Lead created: ${doc.name}`, detail: `Status: ${doc.classification}`, entityId: leadId, isSample: Boolean(doc.isSample) });
      return doc;
    },
    async updateLead(leadId, patch) {
      const next = { ...patch };
      if (next.phone !== undefined && !next.normalizedPhone) {
        next.normalizedPhone = normalizePhoneNumber(next.phone);
      }
      if (next.doNotCall === true || next.classification === 'DO_NOT_CALL') {
        next.doNotCall = true;
        next.classification = 'DO_NOT_CALL';
        next.whatsappConsent = false;
      }
      const updated = await leadsCol.update(leadId, next);
      if (updated) await logActivity({ type: 'lead', title: `Lead updated: ${updated.name}`, detail: `Status: ${updated.classification}`, entityId: leadId });
      return updated;
    },
    async addLeadNote(leadId, { text, author }) {
      const existing = await leadsCol.get(leadId);
      if (!existing) return null;
      const notes = [{ noteId: `note-${randomUUID().slice(0, 6)}`, text, author: author || 'Team', createdAt: nowIso() }, ...(existing.notes || [])];
      return leadsCol.update(leadId, { notes });
    },
    async deleteLead(leadId) {
      return leadsCol.remove(leadId);
    },

    // Calls (idempotent by interactionId and callId!)
    async listPlatformCallMetrics({ activeSince = '', limit = 0 } = {}) {
      const channels = ['samvaad_inbound', 'samvaad_outbound', 'telephony_sip'];
      const activeStatuses = ['initiated', 'connected', 'active'];
      const fields = 'callId interactionId attemptId channel direction status agentId campaignId startedAt endedAt durationSeconds';
      if (mode === 'mongodb') {
        const filter = { isSample: { $ne: true }, channel: { $in: channels } };
        if (activeSince) Object.assign(filter, { startedAt: { $gte: activeSince }, status: { $in: activeStatuses } });
        const query = Models.CallRecord.find(filter).select(fields).sort({ startedAt: -1 });
        if (limit) query.limit(limit);
        return (await query.lean()).map(stripMongoMeta);
      }
      const rows = (state.calls || []).filter((call) => !call.isSample && channels.includes(call.channel)
        && (!activeSince || (String(call.startedAt) >= activeSince && activeStatuses.includes(call.status))));
      const sorted = sortItemsDesc(rows, 'startedAt');
      return (limit ? sorted.slice(0, limit) : sorted)
        .map((call) => Object.fromEntries(fields.split(' ').map((key) => [key, call[key]])));
    },

    async listCalls(filters = {}) {
      const all = withoutPracticeCallRecords(await callsCol.list({}, 'startedAt'));
      const hasDateFilter = Boolean(filters.preset && filters.preset !== 'all') || Boolean(filters.dateFrom) || Boolean(filters.dateTo);
      const range = hasDateFilter
        ? resolveDateRangeWindow({
          preset: filters.preset || 'custom',
          dateFrom: filters.dateFrom || '',
          dateTo: filters.dateTo || ''
        })
        : null;
      return all.filter((c) => {
        if (filters.direction && c.direction !== filters.direction) return false;
        if (filters.status && c.status !== filters.status) return false;
        if (filters.transferredOnly && !c.transferRequested && !c.transferStatus) return false;
        if (filters.transferStatus && c.transferStatus !== filters.transferStatus) return false;
        if (filters.channel) {
          if (filters.channel === 'telecom') {
            if (c.channel !== 'samvaad_inbound' && c.channel !== 'samvaad_outbound') return false;
          } else if (c.channel !== filters.channel) {
            return false;
          }
        }
        if (filters.customerId && c.customerId !== filters.customerId) return false;
        if (filters.classification) {
          const cls = c.interestClassification || c.classification || 'UNKNOWN';
          if (cls !== filters.classification) return false;
        }
        if (range && !isIsoInIstRange(c.startedAt || c.createdAt, range)) return false;
        if (filters.q) {
          const needle = filters.q.toLowerCase();
          const hay = [
            c.callId, c.interactionId, c.attemptId,
            c.userPhoneNumber, c.agentPhoneNumber, c.callerNumber, c.calleeNumber,
            c.agentName, c.aiSummary, c.transcriptText
          ].join(' ').toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      });
    },
    async getCall(callId) {
      return withoutPracticeCallRecord(await callsCol.get(callId));
    },
    async getCallByInteractionId(interactionId) {
      const key = String(interactionId || '').trim();
      if (!key) return null;
      if (mode === 'mongodb') {
        const doc = await Models.CallRecord.findOne({ interactionId: key, isSample: { $ne: true }, channel: { $ne: 'browser_mic' } }).lean();
        return doc ? normalizeDocTimestamps('calls', stripMongoMeta(doc)) : null;
      }
      const found = state.calls.find((c) => !c.isSample && c.channel !== 'browser_mic' && c.interactionId === key) || null;
      return found ? normalizeDocTimestamps('calls', found) : null;
    },
    async getCallByAttemptId(attemptId) {
      const key = String(attemptId || '').trim();
      if (!key) return null;
      if (mode === 'mongodb') {
        const doc = await Models.CallRecord.findOne({ attemptId: key, isSample: { $ne: true }, channel: { $ne: 'browser_mic' } }).lean();
        return doc ? normalizeDocTimestamps('calls', stripMongoMeta(doc)) : null;
      }
      const found = state.calls.find((c) => !c.isSample && c.channel !== 'browser_mic' && c.attemptId === key) || null;
      return found ? normalizeDocTimestamps('calls', found) : null;
    },
    async recordOrUpdateCall(callPayload, opts = {}) {
      const cleaned = cleanOptionalInteractionId(callPayload);
      const mergeWithoutClobberingIdentity = (existingCall) => {
        const { callId: _keepOriginalId, ...patch } = cleaned;
        if (existingCall.companyId && !patch.companyId) delete patch.companyId;
        if (existingCall.customerAccountId && !patch.customerAccountId) delete patch.customerAccountId;
        if (existingCall.routingSource && !patch.routingSource) delete patch.routingSource;
        if (existingCall.companyId && patch.companyId && existingCall.companyId !== patch.companyId) {
          patch.companyId = existingCall.companyId;
        }
        if (existingCall.scriptId && !patch.scriptId) delete patch.scriptId;
        if (existingCall.scriptName && !patch.scriptName) delete patch.scriptName;
        if (existingCall.scriptVersionId && !patch.scriptVersionId) delete patch.scriptVersionId;
        if (existingCall.appId && !patch.appId) delete patch.appId;
        if (existingCall.appVersion && !patch.appVersion) delete patch.appVersion;
        if (existingCall.agentId && (!patch.agentId || patch.agentId === 'agent-default')) delete patch.agentId;
        if (existingCall.agentName && (!patch.agentName || patch.agentName === 'AI Voice Agent')) delete patch.agentName;
        if (existingCall.agentPhoneNumber && !patch.agentPhoneNumber) delete patch.agentPhoneNumber;
        // Never overwrite a confirmed answer/connected timestamp with empty value
        if (existingCall.answeredAt && !patch.answeredAt) delete patch.answeredAt;
        if (existingCall.connectedAt && !patch.connectedAt) delete patch.connectedAt;
        if (existingCall.answeredAt && patch.answeredAt) {
          const prevMs = Date.parse(existingCall.answeredAt);
          const nextMs = Date.parse(patch.answeredAt);
          if (Number.isFinite(prevMs) && (!Number.isFinite(nextMs) || prevMs < nextMs)) {
            patch.answeredAt = existingCall.answeredAt;
          }
        }
        if (existingCall.connectedAt && patch.connectedAt) {
          const prevMs = Date.parse(existingCall.connectedAt);
          const nextMs = Date.parse(patch.connectedAt);
          if (Number.isFinite(prevMs) && (!Number.isFinite(nextMs) || prevMs < nextMs)) {
            patch.connectedAt = existingCall.connectedAt;
          }
        }
        // Monotonic lifecycle protection: never regress terminal calls or skip backwards in active states
        if (patch.status && shouldIgnoreStatusRegression(existingCall, patch.status)) {
          delete patch.status;
          delete patch.endedAt;
          delete patch.failureReason;
          delete patch.providerStatus;
        }
        return patch;
      };
      if (cleaned.interactionId) {
        const byInteraction = await this.getCallByInteractionId(cleaned.interactionId);
        if (byInteraction) {
          if (opts.ignoreIfExists) {
            return { call: byInteraction, duplicate: true };
          }
          return { call: await callsCol.update(byInteraction.callId, mergeWithoutClobberingIdentity(byInteraction)), duplicate: true };
        }
      }
      if (cleaned.attemptId) {
        const byAttempt = await this.getCallByAttemptId(cleaned.attemptId);
        if (byAttempt) {
          if (opts.ignoreIfExists) {
            return { call: byAttempt, duplicate: true };
          }
          return { call: await callsCol.update(byAttempt.callId, mergeWithoutClobberingIdentity(byAttempt)), duplicate: true };
        }
      }
      const callId = cleaned.callId || `call-${randomUUID().slice(0, 10)}`;
      const existing = await callsCol.get(callId);
      if (existing) {
        if (opts.ignoreIfExists) {
          return { call: existing, duplicate: true };
        }
        return { call: await callsCol.update(callId, mergeWithoutClobberingIdentity(existing)), duplicate: true };
      }
      const created = await callsCol.create({
        ...cleaned,
        callId,
        normalizedPhone: cleaned.normalizedPhone || normalizePhoneNumber(cleaned.userPhoneNumber),
        startedAt: cleaned.startedAt || nowIso()
      });
      await logActivity({
        type: 'call',
        title: `${created.direction === 'outbound' ? 'Outbound' : 'Inbound'} call (${created.channel})`,
        detail: `${created.status} · ${created.durationSeconds || 0}s · ${created.interestClassification || 'UNKNOWN'}`,
        entityId: callId,
        isSample: Boolean(created.isSample)
      });
      return { call: created, duplicate: false };
    },

    // Transcripts
    async listTranscripts(filters = {}) {
      const transcripts = withoutSampleRecords(await transcriptsCol.list(filters, 'createdAt'));
      const visibleCallIds = new Set((await this.listCalls()).map((call) => call.callId));
      return transcripts.filter((transcript) => !transcript.callId || visibleCallIds.has(transcript.callId));
    },
    async getTranscript(transcriptId) {
      const transcript = withoutSampleRecord(await transcriptsCol.get(transcriptId));
      return transcript?.callId && !(await this.getCall(transcript.callId)) ? null : transcript;
    },
    async getTranscriptByCallId(callId) {
      if (!callId) return null;
      if (!(await this.getCall(callId))) return null;
      if (mode === 'mongodb') {
        return withoutSampleRecord(stripMongoMeta(await Models.Transcript.findOne({ callId, isSample: { $ne: true } }).lean()));
      }
      return state.transcripts.find((t) => !t.isSample && t.callId === callId) || null;
    },
    async getTranscriptByInteractionId(interactionId) {
      const key = String(interactionId || '').trim();
      if (!key) return null;
      if (!(await this.getCallByInteractionId(key))) return null;
      if (mode === 'mongodb') {
        return withoutSampleRecord(stripMongoMeta(await Models.Transcript.findOne({ interactionId: key, isSample: { $ne: true } }).lean()));
      }
      return state.transcripts.find((t) => !t.isSample && t.interactionId === key) || null;
    },
    async upsertTranscript(payload) {
      const cleaned = cleanOptionalInteractionId(payload);
      let existing = cleaned.interactionId ? await this.getTranscriptByInteractionId(cleaned.interactionId) : null;
      if (!existing && cleaned.callId) existing = await this.getTranscriptByCallId(cleaned.callId);
      if (existing) {
        return transcriptsCol.update(existing.transcriptId, cleaned);
      }
      const transcriptId = cleaned.transcriptId || `tr-${randomUUID().slice(0, 8)}`;
      return transcriptsCol.create({ ...cleaned, transcriptId });
    },

    // Call Summaries (structured AI summary + lead extraction + admin correction audit trail)
    async listCallSummaries(filters = {}) {
      const all = withoutSampleRecords(await summariesCol.list({}, 'updatedAt'));
      const visibleCallIds = new Set((await this.listCalls()).map((call) => call.callId));
      return all.filter((s) => {
        if (!visibleCallIds.has(s.callId)) return false;
        if (filters.callId && s.callId !== filters.callId) return false;
        if (filters.analysisStatus && s.analysisStatus !== filters.analysisStatus) return false;
        if (filters.customerId && s.customerId !== filters.customerId) return false;
        if (filters.leadId && s.leadId !== filters.leadId) return false;
        if (filters.interestLevel && s.interestLevel !== filters.interestLevel) return false;
        return true;
      });
    },
    async getCallSummary(summaryId) {
      return withoutSampleRecord(await summariesCol.get(summaryId));
    },
    async getCallSummaryByCallId(callId) {
      const key = String(callId || '').trim();
      if (!key) return null;
      if (!(await this.getCall(key))) return null;
      if (mode === 'mongodb') {
        return withoutSampleRecord(stripMongoMeta(await Models.CallSummary.findOne({ callId: key, isSample: { $ne: true } }).lean()));
      }
      if (!Array.isArray(state.callSummaries)) state.callSummaries = [];
      return state.callSummaries.find((s) => !s.isSample && s.callId === key) || null;
    },
    async upsertCallSummary(payload = {}) {
      const callId = String(payload.callId || '').trim();
      if (!callId) throw new Error('callId is required for CallSummary.');
      if (!Array.isArray(state?.callSummaries) && mode === 'local-json') state.callSummaries = [];
      const existing = await this.getCallSummaryByCallId(callId);
      if (existing) {
        const nextPayload = {
          ...payload,
          callId,
          summaryId: existing.summaryId,
          correctionHistory: Array.isArray(payload.correctionHistory)
            ? payload.correctionHistory
            : (existing.correctionHistory || []),
          originalAiOutput: payload.originalAiOutput !== undefined
            ? payload.originalAiOutput
            : (existing.originalAiOutput || null)
        };
        return summariesCol.update(existing.summaryId, nextPayload);
      }
      const summaryId = payload.summaryId || `sum-${randomUUID().slice(0, 8)}`;
      return summariesCol.create({
        ...payload,
        summaryId,
        callId,
        correctionHistory: Array.isArray(payload.correctionHistory) ? payload.correctionHistory : [],
        adminEdited: Boolean(payload.adminEdited)
      });
    },
    async applyCallSummaryAdminCorrection(callId, { patch = {}, editor = {}, reason = '' } = {}) {
      const existing = await this.getCallSummaryByCallId(callId);
      if (!existing) return null;
      const ts = nowIso();
      const baseOriginal = existing.originalAiOutput || {
        summaryText: existing.summaryText || '',
        interestLevel: existing.interestLevel || 'UNKNOWN',
        sentiment: existing.sentiment || 'Unavailable',
        callOutcome: existing.callOutcome || '',
        objections: existing.objections || [],
        nextActions: existing.nextActions || [],
        pendingTeamActions: existing.pendingTeamActions || [],
        structuredLeadData: existing.structuredLeadData ? structuredClone(existing.structuredLeadData) : null
      };

      // `property` = legacy commercial fields kept for old records.
      const prevStructured = existing.structuredLeadData || { customer: {}, property: {}, qualification: {}, sales: {} };
      const nextCustomer = { ...(prevStructured.customer || {}), ...(patch.customer || {}) };
      const nextProperty = { ...(prevStructured.property || {}), ...(patch.property || {}) };
      const nextSales = { ...(prevStructured.sales || {}), ...(patch.sales || {}) };
      // Qualification answers survive admin corrections; non-empty edits overwrite, blanks never erase.
      const nextQualification = { ...(prevStructured.qualification || {}) };
      for (const [k, v] of Object.entries(patch.qualification || {})) {
        if (String(v ?? '').trim()) nextQualification[k] = String(v).trim();
      }
      const nextStructured = {
        customer: nextCustomer,
        property: nextProperty,
        qualification: nextQualification,
        sales: nextSales
      };

      const changedFields = [];
      const trackDiff = (label, before, after) => {
        if (JSON.stringify(before ?? null) !== JSON.stringify(after ?? null)) {
          changedFields.push({ field: label, before: before ?? null, after: after ?? null });
        }
      };

      for (const [k, v] of Object.entries(patch.customer || {})) {
        trackDiff(`customer.${k}`, prevStructured.customer?.[k], v);
      }
      for (const [k, v] of Object.entries(patch.property || {})) {
        trackDiff(`property.${k}`, prevStructured.property?.[k], v);
      }
      for (const [k, v] of Object.entries(patch.qualification || {})) {
        trackDiff(`qualification.${k}`, prevStructured.qualification?.[k], v);
      }
      for (const [k, v] of Object.entries(patch.sales || {})) {
        trackDiff(`sales.${k}`, prevStructured.sales?.[k], v);
      }

      const nextSummaryText = patch.summaryText !== undefined ? String(patch.summaryText || '') : existing.summaryText;
      trackDiff('summaryText', existing.summaryText, nextSummaryText);

      const nextInterestLevel = nextSales.interestLevel || patch.interestLevel || existing.interestLevel || 'UNKNOWN';
      nextSales.interestLevel = nextInterestLevel;
      const nextSentiment = nextSales.sentiment || patch.sentiment || existing.sentiment || 'Unavailable';
      nextSales.sentiment = nextSentiment;
      const nextOutcome = nextSales.callOutcome !== undefined ? nextSales.callOutcome : existing.callOutcome;
      nextSales.callOutcome = nextOutcome;
      const nextObjections = Array.isArray(nextSales.objections) ? nextSales.objections : (existing.objections || []);
      const nextActions = Array.isArray(nextSales.nextActions) ? nextSales.nextActions : (existing.nextActions || []);
      const nextPending = Array.isArray(nextSales.pendingTeamActions) ? nextSales.pendingTeamActions : (existing.pendingTeamActions || []);

      const correctionEntry = {
        correctionId: `corr-${randomUUID().slice(0, 8)}`,
        editedBy: editor.name || 'Administrator',
        editedByUserId: editor.userId || '',
        editedByRole: editor.role || 'admin',
        editedAt: ts,
        reason: String(reason || '').trim(),
        changedFields
      };

      return summariesCol.update(existing.summaryId, {
        originalAiOutput: baseOriginal,
        structuredLeadData: nextStructured,
        qualification: nextQualification,
        summaryText: nextSummaryText,
        interestLevel: nextInterestLevel,
        sentiment: nextSentiment,
        callOutcome: nextOutcome,
        objections: nextObjections,
        nextActions,
        pendingTeamActions: nextPending,
        adminEdited: true,
        correctionHistory: [correctionEntry, ...(existing.correctionHistory || [])].slice(0, 50)
      });
    },

    // Recordings
    async listRecordings(filters = {}) {
      return withoutSampleRecords(await recordingsCol.list(filters, 'createdAt'));
    },
    async getRecording(recordingId) {
      return withoutSampleRecord(await recordingsCol.get(recordingId));
    },
    async getRecordingByCallId(callId) {
      if (!callId) return null;
      if (mode === 'mongodb') {
        return withoutSampleRecord(stripMongoMeta(await Models.Recording.findOne({ callId, isSample: { $ne: true } }).lean()));
      }
      return state.recordings.find((r) => !r.isSample && r.callId === callId) || null;
    },
    async getRecordingByInteractionId(interactionId) {
      const key = String(interactionId || '').trim();
      if (!key) return null;
      if (mode === 'mongodb') {
        return withoutSampleRecord(stripMongoMeta(await Models.Recording.findOne({ interactionId: key, isSample: { $ne: true } }).lean()));
      }
      return state.recordings.find((r) => !r.isSample && r.interactionId === key) || null;
    },
    async upsertRecording(payload) {
      const cleaned = cleanOptionalInteractionId(payload);
      let existing = cleaned.interactionId ? await this.getRecordingByInteractionId(cleaned.interactionId) : null;
      if (!existing && cleaned.callId) existing = await this.getRecordingByCallId(cleaned.callId);
      if (existing) {
        return recordingsCol.update(existing.recordingId, cleaned);
      }
      const recordingId = cleaned.recordingId || `rec-${randomUUID().slice(0, 8)}`;
      return recordingsCol.create({ ...cleaned, recordingId });
    },

    // Agent Memory (per-customer; NEVER mutates system prompts or verified project KB)
    async listMemories(filters = {}) {
      const { customerIds, ...mongoFilters } = filters || {};
      const idList = Array.isArray(customerIds) ? customerIds.map((id) => String(id || '').trim()).filter(Boolean) : null;
      if (idList && idList.length === 0) return [];
      const query = idList ? { ...mongoFilters, customerId: { $in: idList } } : mongoFilters;
      const memories = mode === 'mongodb'
        ? withoutSampleRecords(await memoriesCol.list(query, 'updatedAt'))
        : withoutSampleRecords(await memoriesCol.list(mongoFilters, 'updatedAt'))
          .filter((m) => !idList || idList.includes(m.customerId));
      if (mode === 'mongodb') {
        const sampleQuery = idList ? { isSample: true, customerId: { $in: idList } } : { isSample: true };
        const sampleCustomers = await Models.Customer.find(sampleQuery, { customerId: 1 }).lean();
        const sampleCustomerIds = new Set(sampleCustomers.map((customer) => customer.customerId));
        return memories.filter((memory) => !sampleCustomerIds.has(memory.customerId));
      }
      const sampleCustomerIds = new Set((state.customers || []).filter((customer) => customer.isSample).map((customer) => customer.customerId));
      return memories.filter((memory) => !sampleCustomerIds.has(memory.customerId));
    },
    async getMemoryByCustomerId(customerId) {
      if (!customerId) return null;
      if (mode === 'mongodb') {
        const memory = withoutSampleRecord(stripMongoMeta(await Models.AgentMemory.findOne({ customerId, isSample: { $ne: true } }).lean()));
        if (!memory) return null;
        return await Models.Customer.exists({ customerId, isSample: true }) ? null : memory;
      }
      const memory = state.agentMemories.find((m) => !m.isSample && m.customerId === customerId) || null;
      return memory && (state.customers || []).some((customer) => customer.isSample && customer.customerId === customerId)
        ? null
        : memory;
    },
    async findMemoryByPhone(phone) {
      const normalized = normalizePhoneNumber(phone);
      if (!normalized) return null;
      if (mode === 'mongodb') {
        const memory = withoutSampleRecord(stripMongoMeta(await Models.AgentMemory.findOne({ normalizedPhone: normalized, isSample: { $ne: true } }).lean()));
        if (!memory || !memory.customerId) return memory;
        const linkedSample = await Models.Customer.exists({ customerId: memory.customerId, isSample: true });
        return linkedSample ? null : memory;
      }
      const memory = state.agentMemories.find((m) => !m.isSample && m.normalizedPhone === normalized) || null;
      return memory && (state.customers || []).some((customer) => customer.isSample && customer.customerId === memory.customerId)
        ? null
        : memory;
    },
    async upsertMemoryByCustomerId(customerId, patch = {}) {
      if (!customerId) throw new Error('customerId is required for AgentMemory');
      const existing = await this.getMemoryByCustomerId(customerId);
      const uniq = (a = [], b = []) => [...new Set([...(a || []), ...(b || [])].map((x) => String(x || '').trim()).filter(Boolean))];
      if (existing) {
        const historyEntry = patch.appendHistory ? [patch.appendHistory] : [];
        const followUpHistory = [...historyEntry, ...(existing.followUpHistory || [])].slice(0, 20);
        const next = {
          normalizedPhone: patch.normalizedPhone || existing.normalizedPhone,
          customerName: patch.customerName || existing.customerName,
          previousSummary: patch.previousSummary || existing.previousSummary,
          budget: patch.budget && patch.budget !== 'Not shared' ? patch.budget : existing.budget,
          propertyPreference: patch.propertyPreference || existing.propertyPreference,
          preferredLocation: patch.preferredLocation || existing.preferredLocation,
          objections: uniq(existing.objections, patch.objections),
          previousRequests: uniq(existing.previousRequests, patch.previousRequests).slice(-10),
          followUpHistory,
          interactionCount: patch.incrementCount ? (existing.interactionCount || 0) + 1 : (patch.interactionCount ?? existing.interactionCount),
          lastInteractionId: patch.lastInteractionId || existing.lastInteractionId,
          lastInteractionAt: patch.lastInteractionAt || existing.lastInteractionAt,
          reviewedByHuman: patch.reviewedByHuman ?? existing.reviewedByHuman,
          doNotCall: Boolean(storedCallRestriction(patch) || storedCallRestriction(existing)),
          outboundOptOutId: patch.outboundOptOutId || existing.outboundOptOutId,
          outboundOptOutAt: patch.outboundOptOutAt || existing.outboundOptOutAt
        };
        return memoriesCol.update(existing.memoryId, next);
      }
      const memoryId = `mem-${randomUUID().slice(0, 8)}`;
      const followUpHistory = patch.appendHistory ? [patch.appendHistory] : (patch.followUpHistory || []);
      return memoriesCol.create({
        memoryId,
        customerId,
        normalizedPhone: patch.normalizedPhone || '',
        customerName: patch.customerName || '',
        previousSummary: patch.previousSummary || '',
        budget: patch.budget || '',
        propertyPreference: patch.propertyPreference || '',
        preferredLocation: patch.preferredLocation || '',
        objections: uniq([], patch.objections),
        previousRequests: uniq([], patch.previousRequests).slice(-10),
        followUpHistory,
        interactionCount: patch.incrementCount ? 1 : (patch.interactionCount ?? 0),
        lastInteractionId: patch.lastInteractionId || '',
        lastInteractionAt: patch.lastInteractionAt || nowIso(),
        reviewedByHuman: Boolean(patch.reviewedByHuman),
        doNotCall: Boolean(storedCallRestriction(patch)),
        outboundOptOutId: patch.outboundOptOutId,
        outboundOptOutAt: patch.outboundOptOutAt
      });
    },

    // Call Events (audit trail, duplicate logs, n8n retry queue)
    async listCallEvents(filters = {}) {
      const limit = Number(filters.limit || 0) > 0 ? Math.min(500, Number(filters.limit)) : 0;
      if (mode === 'mongodb') {
        const query = { isSample: { $ne: true } };
        if (filters.status) query.status = String(filters.status);
        if (filters.eventType) query.eventType = String(filters.eventType);
        if (filters.interactionId) query.interactionId = String(filters.interactionId);
        if (filters.callId) query.callId = String(filters.callId);
        let cursor = Models.CallEvent.find(query).sort({ createdAt: -1 });
        if (limit > 0) cursor = cursor.limit(limit);
        const docs = await cursor.lean();
        return docs.map((e) => normalizeDocTimestamps('callEvents', stripMongoMeta(e)));
      }
      const all = await eventsCol.list({}, 'createdAt');
      const filtered = all.filter((e) => {
        if (e.isSample) return false;
        if (filters.status && e.status !== filters.status) return false;
        if (filters.eventType && e.eventType !== filters.eventType) return false;
        if (filters.interactionId && e.interactionId !== filters.interactionId) return false;
        if (filters.callId && e.callId !== filters.callId) return false;
        return true;
      });
      return limit > 0 ? filtered.slice(0, limit) : filtered;
    },
    async getCallEvent(eventId) {
      return withoutSampleRecord(await eventsCol.get(eventId));
    },
    async createCallEvent(input) {
      const eventId = input.eventId || `evt-${randomUUID().slice(0, 8)}`;
      return eventsCol.create({ ...input, eventId });
    },
    async updateCallEvent(eventId, patch) {
      return eventsCol.update(eventId, patch);
    },
    async listRetryPendingEvents() {
      return this.listCallEvents({ status: 'retry_pending' });
    },

    // Appointments / consultations (requests are never auto-confirmed!)
    async listAppointments(filters = {}) {
      const hasFilters = filters && typeof filters === 'object'
        && Boolean(filters.customerId || filters.leadId || filters.status || filters.sourceCallId || filters.matchOr);
      if (mode === 'mongodb') {
        const query = filters?.includeSample ? {} : { isSample: { $ne: true } };
        if (filters?.status) query.status = String(filters.status);
        if (filters?.sourceCallId) query.sourceCallId = String(filters.sourceCallId);
        if (filters?.matchOr && (filters.customerId || filters.leadId || filters.sourceCallId)) {
          const orClauses = [];
          if (filters.customerId) orClauses.push({ customerId: String(filters.customerId) });
          if (filters.leadId) orClauses.push({ leadId: String(filters.leadId) });
          if (filters.sourceCallId) orClauses.push({ sourceCallId: String(filters.sourceCallId) });
          delete query.sourceCallId;
          query.$or = orClauses;
        } else {
          if (filters?.customerId) query.customerId = String(filters.customerId);
          if (filters?.leadId) query.leadId = String(filters.leadId);
        }
        const docs = await Models.Appointment.find(query).sort({ createdAt: -1 }).lean();
        return docs.map((a) => normalizeDocTimestamps('appointments', stripMongoMeta(a)));
      }
      const raw = await apptsCol.list({}, 'createdAt');
      const all = filters?.includeSample ? raw : withoutSampleRecords(raw);
      if (!hasFilters) return all;
      return all.filter((a) => {
        if (filters.status && a.status !== filters.status) return false;
        if (filters.matchOr && (filters.customerId || filters.leadId || filters.sourceCallId)) {
          return Boolean(
            (filters.customerId && a.customerId === filters.customerId) ||
            (filters.leadId && a.leadId === filters.leadId) ||
            (filters.sourceCallId && a.sourceCallId === filters.sourceCallId)
          );
        }
        if (filters.customerId && a.customerId !== filters.customerId) return false;
        if (filters.leadId && a.leadId !== filters.leadId) return false;
        if (filters.sourceCallId && a.sourceCallId !== filters.sourceCallId) return false;
        return true;
      });
    },
    async getAppointment(appointmentId) {
      return withoutSampleRecord(await apptsCol.get(appointmentId));
    },
    async createAppointment(input) {
      const settings = await this.getSettings().catch(() => null);
      const timezone = input.timezone || settings?.callingHours?.timezone || 'Asia/Kolkata';
      const normalizedInputPhone = normalizePhoneNumber(input.leadPhone || '');
      const cleanRequested = String(input.requestedTime || '').trim().toLowerCase();
      const cleanSourceCall = String(input.sourceCallId || '').trim();

      // Idempotency guard: avoid creating duplicate pending appointments when the same
      // event or requested slot is processed repeatedly, while preserving distinct requests.
      if (!input.allowDuplicate) {
        const existingAppts = await apptsCol.list({}, 'createdAt');
        const duplicate = existingAppts.find((a) => {
          if (['cancelled', 'completed'].includes(a.status)) return false;
          const sameCustomer =
            (input.leadId && a.leadId && a.leadId === input.leadId) ||
            (normalizedInputPhone && normalizePhoneNumber(a.leadPhone || '') === normalizedInputPhone);
          if (!sameCustomer) return false;
          if (cleanSourceCall && a.sourceCallId && a.sourceCallId === cleanSourceCall) return true;
          const existingRequested = String(a.requestedTime || '').trim().toLowerCase();
          return Boolean(cleanRequested && existingRequested && existingRequested === cleanRequested);
        });
        if (duplicate) {
          const mergedNotes = [duplicate.notes, input.notes]
            .map((s) => String(s || '').trim())
            .filter(Boolean)
            .filter((v, idx, arr) => arr.indexOf(v) === idx)
            .join(' | ');
          const updated = await apptsCol.update(duplicate.appointmentId, {
            notes: mergedNotes || duplicate.notes,
            sourceCallId: duplicate.sourceCallId || cleanSourceCall,
            leadId: duplicate.leadId || input.leadId || ''
          });
          return updated || duplicate;
        }
      }

      const appointmentId = input.appointmentId || `appt-${randomUUID().slice(0, 8)}`;
      let refDateIso = input.referenceDateIso || '';
      if (!refDateIso && input.sourceCallId) {
        const sourceCall = await this.getCall(input.sourceCallId);
        refDateIso = sourceCall?.startedAt || sourceCall?.createdAt || '';
      }
      const assessment = assessAppointmentDate({
        requestedTime: input.requestedTime,
        referenceDateIso: refDateIso,
        confirmedDateIso: input.confirmedDateIso || '',
        confirmedTimeSlot: input.confirmedTimeSlot || input.confirmedTime || '',
        timezone
      });
      const confirmed = input.status === 'confirmed';
      const doc = await apptsCol.create({
        ...input,
        appointmentId,
        timezone,
        resolvedDateIso: input.resolvedDateIso ?? assessment.resolvedDateIso,
        dateNeedsConfirmation: confirmed ? false : (input.dateNeedsConfirmation ?? assessment.dateNeedsConfirmation),
        notificationSent: input.notificationSent ?? false,
        notificationChannel: input.notificationChannel || '',
        status: confirmed ? 'confirmed' : (input.status || 'requested'),
        // Keep legacy visit flag only when supplied by an older workflow. New appointments use status.
        siteVisitConfirmed: Boolean(input.siteVisitConfirmed)
      });
      await logActivity({ type: 'appointment', title: `Appointment ${confirmed ? 'confirmed' : 'request logged'}: ${doc.leadName}`, detail: doc.requestedTime, entityId: appointmentId, isSample: Boolean(doc.isSample) });
      return doc;
    },
    async updateAppointment(appointmentId, patch) {
      const existing = await apptsCol.get(appointmentId);
      if (!existing) return null;
      const next = { ...patch };
      const requestedTime = next.requestedTime ?? existing.requestedTime;
      const confirmedDateIso = next.confirmedDateIso ?? existing.confirmedDateIso ?? '';
      const confirmedTimeSlot = next.confirmedTimeSlot ?? next.confirmedTime ?? existing.confirmedTimeSlot ?? existing.confirmedTime ?? '';
      const assessment = assessAppointmentDate({
        requestedTime,
        referenceDateIso: existing.createdAt || '',
        confirmedDateIso,
        confirmedTimeSlot,
        timezone: next.timezone || existing.timezone || 'Asia/Kolkata'
      });
      if (next.status === 'confirmed') {
        next.dateNeedsConfirmation = false;
        if (confirmedDateIso) next.resolvedDateIso = confirmedDateIso;
      } else if (next.status === 'cancelled' || next.status === 'completed' || next.status === 'requested' || next.status === 'needs_confirmation' || next.status === 'pending_verification') {
        next.resolvedDateIso = next.resolvedDateIso ?? assessment.resolvedDateIso;
        next.dateNeedsConfirmation = assessment.dateNeedsConfirmation;
      }
      return apptsCol.update(appointmentId, next);
    },

    // Follow-ups (Authoritative persistent daily task queue in MongoDB)
    requireCurrentFollowUpStorage() {
      if (mongoEnabled && (mode !== 'mongodb' || readyStateFn() !== 1)) {
        throw Object.assign(
          new Error('Follow-up database storage (MongoDB Atlas) is temporarily unavailable. Retry once connected.'),
          { code: 'FOLLOWUP_STORAGE_UNAVAILABLE', statusCode: 503 }
        );
      }
    },
    async listFollowUps(filters = {}) {
      if (!followUpsCol) return [];
      const all = withoutSampleRecords(await followUpsCol.list({}, 'updatedAt'));
      return all.filter((f) => {
        if (filters.status && f.status !== filters.status) return false;
        if (filters.leadId && f.leadId !== filters.leadId) return false;
        if (filters.customerId && f.customerId !== filters.customerId) return false;
        if (filters.callId && f.callId !== filters.callId) return false;
        if (filters.transferId && f.transferId !== filters.transferId) return false;
        if (filters.assignedExecutive && f.assignedExecutive !== filters.assignedExecutive) return false;
        return true;
      });
    },
    async getFollowUp(followUpId) {
      if (!followUpsCol || !followUpId) return null;
      return withoutSampleRecord(await followUpsCol.get(followUpId));
    },
    async getFollowUpByIdempotencyKey(idempotencyKey) {
      const key = String(idempotencyKey || '').trim();
      if (!key || !followUpsCol) return null;
      if (mode === 'mongodb' && Models.FollowUp) {
        return normalizeDocTimestamps('followUps', stripMongoMeta(await Models.FollowUp.findOne({ idempotencyKey: key, isSample: { $ne: true } }).lean()));
      }
      if (!Array.isArray(state?.followUps)) return null;
      const found = state.followUps.find((f) => !f.isSample && f.idempotencyKey === key) || null;
      return found ? normalizeDocTimestamps('followUps', found) : null;
    },
    async createFollowUp(input = {}, { requireAuthoritative = false } = {}) {
      if (!followUpsCol) return null;
      if (requireAuthoritative) this.requireCurrentFollowUpStorage();
      const cleaned = { ...input };
      if (!cleaned.idempotencyKey || !String(cleaned.idempotencyKey).trim()) {
        delete cleaned.idempotencyKey;
      } else {
        cleaned.idempotencyKey = String(cleaned.idempotencyKey).trim();
        const existing = await this.getFollowUpByIdempotencyKey(cleaned.idempotencyKey);
        if (existing) return existing;
      }
      const followUpId = cleaned.followUpId || `fu-${randomUUID().slice(0, 8)}`;
      const doc = await followUpsCol.create({
        ...cleaned,
        followUpId,
        notes: Array.isArray(cleaned.notes) ? cleaned.notes : [],
        attempts: Array.isArray(cleaned.attempts) ? cleaned.attempts : [],
        rescheduleHistory: Array.isArray(cleaned.rescheduleHistory) ? cleaned.rescheduleHistory : [],
        autoCallbackHistory: Array.isArray(cleaned.autoCallbackHistory) ? cleaned.autoCallbackHistory : [],
        autoCallbackEnabled: Boolean(cleaned.autoCallbackEnabled),
        autoCallbackStatus: cleaned.autoCallbackEnabled ? (cleaned.autoCallbackStatus || 'scheduled') : 'disabled'
      });
      if (doc && cleaned.source !== 'system_sync_silent') {
        await logActivity({
          type: 'followup',
          title: `Follow-up created: ${doc.customerName || 'Customer'}`,
          detail: doc.reason || doc.scheduledDateIso || 'Pending callback',
          entityId: followUpId,
          isSample: Boolean(doc.isSample)
        }).catch(() => {});
      }
      return doc;
    },
    async updateFollowUp(followUpId, patch = {}, { requireAuthoritative = false } = {}) {
      if (!followUpsCol || !followUpId) return null;
      if (requireAuthoritative) this.requireCurrentFollowUpStorage();
      const cleaned = { ...patch };
      if (cleaned.idempotencyKey === '') delete cleaned.idempotencyKey;
      return followUpsCol.update(followUpId, cleaned);
    },
    async deleteFollowUp(followUpId, { requireAuthoritative = false } = {}) {
      if (!followUpsCol || !followUpId) return false;
      if (requireAuthoritative) this.requireCurrentFollowUpStorage();
      return followUpsCol.remove(followUpId);
    },

    // Campaigns & Queue
    async listCampaigns() {
      return withoutSampleRecords(await campaignsCol.list({}, 'updatedAt'));
    },
    async getCampaign(campaignId) {
      return withoutSampleRecord(await campaignsCol.get(campaignId));
    },
    async createCampaign(input) {
      const campaignId = input.campaignId || `camp-${randomUUID().slice(0, 8)}`;
      const created = await campaignsCol.create({
        ...input,
        campaignId,
        stats: input.stats || { total: (input.leadIds || []).length, queued: 0, completed: 0, failed: 0, hotLeads: 0, dncSkipped: 0 }
      });
      await logActivity({ type: 'campaign', title: `Campaign created: ${created.name}`, entityId: campaignId });
      return created;
    },
    async updateCampaign(campaignId, patch) {
      return campaignsCol.update(campaignId, patch);
    },
    async acquireCampaignWorkerLease(campaignId, workerId, leaseMs = 30_000) {
      const now = Date.now();
      const nowIsoValue = new Date(now).toISOString();
      const untilIso = new Date(now + leaseMs).toISOString();
      if (mode === 'mongodb') {
        const leased = await Models.Campaign.findOneAndUpdate(
          {
            campaignId,
            status: 'running',
            isArchived: { $ne: true },
            $or: [
              { workerLeaseUntil: '' },
              { workerLeaseUntil: { $exists: false } },
              { workerLeaseUntil: { $lte: nowIsoValue } },
              { workerLeaseId: workerId }
            ]
          },
          { $set: { workerLeaseId: workerId, workerLeaseUntil: untilIso, updatedAt: nowIsoValue } },
          { returnDocument: 'after' }
        ).lean();
        return leased ? stripMongoMeta(leased) : null;
      }
      const campaign = (state.campaigns || []).find((item) => item.campaignId === campaignId);
      const expires = Date.parse(campaign?.workerLeaseUntil || '');
      if (!campaign || campaign.status !== 'running' || campaign.isArchived
          || (campaign.workerLeaseId && Number.isFinite(expires) && expires > now && campaign.workerLeaseId !== workerId)) return null;
      Object.assign(campaign, { workerLeaseId: workerId, workerLeaseUntil: untilIso, updatedAt: nowIsoValue });
      await persistLocal();
      return campaign;
    },
    async claimDueScheduledCampaign(campaignId, workerId, leaseMs = 30_000) {
      const now = Date.now();
      const nowIsoValue = new Date(now).toISOString();
      const untilIso = new Date(now + leaseMs).toISOString();
      if (mode === 'mongodb') {
        const claimed = await Models.Campaign.findOneAndUpdate(
          {
            campaignId,
            status: 'scheduled',
            isArchived: { $ne: true },
            scheduledAt: { $lte: nowIsoValue },
            $or: [
              { workerLeaseUntil: '' },
              { workerLeaseUntil: { $exists: false } },
              { workerLeaseUntil: { $lte: nowIsoValue } },
              { workerLeaseId: workerId }
            ]
          },
          { $set: { workerLeaseId: workerId, workerLeaseUntil: untilIso, updatedAt: nowIsoValue } },
          { returnDocument: 'after' }
        ).lean();
        const normalized = stripMongoMeta(claimed);
        if (normalized) {
          lastMongoWriteAt = nowIsoValue;
          invalidateCollectionCache('campaigns');
          mirrorDocToLocalBackup('campaigns', 'campaignId', normalized, 'upsert');
        }
        return normalized;
      }
      const campaign = (state.campaigns || []).find((item) => item.campaignId === campaignId);
      const scheduledAt = Date.parse(campaign?.scheduledAt || '');
      const expires = Date.parse(campaign?.workerLeaseUntil || '');
      if (!campaign || campaign.status !== 'scheduled' || campaign.isArchived || !Number.isFinite(scheduledAt) || scheduledAt > now
          || (campaign.workerLeaseId && Number.isFinite(expires) && expires > now && campaign.workerLeaseId !== workerId)) return null;
      Object.assign(campaign, { workerLeaseId: workerId, workerLeaseUntil: untilIso, updatedAt: nowIsoValue });
      await persistLocal();
      return campaign;
    },
    async releaseCampaignWorkerLease(campaignId, workerId) {
      const now = nowIso();
      if (mode === 'mongodb') {
        const result = await Models.Campaign.updateOne({ campaignId, workerLeaseId: workerId }, { $set: { workerLeaseId: '', workerLeaseUntil: '', updatedAt: now } });
        return result.modifiedCount > 0;
      }
      const campaign = (state.campaigns || []).find((item) => item.campaignId === campaignId && item.workerLeaseId === workerId);
      if (!campaign) return false;
      Object.assign(campaign, { workerLeaseId: '', workerLeaseUntil: '', updatedAt: now });
      await persistLocal();
      return true;
    },
    async listQueueItems(campaignId) {
      return queueCol.list(campaignId ? { campaignId } : {}, 'createdAt');
    },
    async replaceCampaignQueue(campaignId, items) {
      if (mode === 'mongodb') {
        await Models.CampaignQueueItem.deleteMany({ campaignId });
        if (items.length > 0) await Models.CampaignQueueItem.insertMany(items);
      } else {
        state.campaignQueue = [...items, ...state.campaignQueue.filter((q) => q.campaignId !== campaignId)];
        await persistLocal();
      }
      return items;
    },
    async updateCampaignQueueItem(itemId, patch) {
      return queueCol.update(itemId, patch);
    },
    async claimCampaignQueueItem(itemId, patch) {
      const ts = nowIso();
      const normalizedPatch = normalizeDocTimestamps('campaignQueue', { ...patch, updatedAt: ts });
      if (mode === 'mongodb') {
        const claimed = await Models.CampaignQueueItem.findOneAndUpdate(
          { itemId, status: 'queued' },
          { $set: normalizedPatch },
          { returnDocument: 'after' }
        ).lean();
        const normalized = normalizeDocTimestamps('campaignQueue', stripMongoMeta(claimed));
        if (normalized) {
          lastMongoWriteAt = ts;
          invalidateCollectionCache('campaignQueue');
          mirrorDocToLocalBackup('campaignQueue', 'itemId', normalized, 'upsert');
        }
        return normalized;
      }
      const idx = state.campaignQueue.findIndex((item) => item.itemId === itemId && item.status === 'queued');
      if (idx < 0) return null;
      state.campaignQueue[idx] = normalizeDocTimestamps('campaignQueue', { ...state.campaignQueue[idx], ...normalizedPatch });
      await persistLocal();
      return state.campaignQueue[idx];
    },
    async cancelCampaignQueue(campaignId) {
      const items = await this.listQueueItems(campaignId);
      const now = nowIso();
      if (mode === 'mongodb') {
        await Models.CampaignQueueItem.updateMany(
          { campaignId, status: 'queued' },
          { $set: { status: 'cancelled', errorReason: 'Campaign cancelled by manager.', updatedAt: now } }
        );
      } else {
        state.campaignQueue = state.campaignQueue.map((item) => (
          item.campaignId === campaignId && item.status === 'queued'
            ? { ...item, status: 'cancelled', errorReason: 'Campaign cancelled by manager.', updatedAt: now }
            : item
        ));
        await persistLocal();
      }
      return items.length;
    },

    // Settings
    async getSettings() {
      const defaults = createSeedData(config).settings;
      if (mode === 'mongodb') {
        const doc = stripMongoMeta(await Models.PlatformSettings.findOne({ key: 'default' }).lean());
        if (!doc) return defaults;
        return openProviderCredentials({
          ...defaults,
          ...doc,
          businessProfile: { ...(defaults.businessProfile || {}), ...(doc.businessProfile || {}) },
          callingHours: { ...(defaults.callingHours || {}), ...(doc.callingHours || {}) },
          automationPreferences: { ...(defaults.automationPreferences || {}), ...(doc.automationPreferences || {}) },
          notificationPreferences: { ...(defaults.notificationPreferences || {}), ...(doc.notificationPreferences || {}) },
          sarvamMcpAuth: { ...(defaults.sarvamMcpAuth || {}), ...(doc.sarvamMcpAuth || {}) }
        }, providerCredentialKey(config));
      }
      return openProviderCredentials({
        ...defaults,
        ...(state.settings || {}),
        businessProfile: { ...(defaults.businessProfile || {}), ...(state.settings?.businessProfile || {}) },
        callingHours: { ...(defaults.callingHours || {}), ...(state.settings?.callingHours || {}) },
        automationPreferences: { ...(defaults.automationPreferences || {}), ...(state.settings?.automationPreferences || {}) },
        notificationPreferences: { ...(defaults.notificationPreferences || {}), ...(state.settings?.notificationPreferences || {}) },
        sarvamMcpAuth: { ...(defaults.sarvamMcpAuth || {}), ...(state.settings?.sarvamMcpAuth || {}) }
      }, providerCredentialKey(config));
    },
    async updateSettings(patch) {
      const current = await this.getSettings();
      const { clearSarvamMcpAuth, clearSarvamVoiceStatus, ...cleanPatch } = patch || {};
      const nextSarvamMcpAuth = clearSarvamMcpAuth
        ? {
          ...(createSeedData(config).settings.sarvamMcpAuth || {}),
          oauthClients: current.sarvamMcpAuth?.oauthClients || {}
        }
        : {
          ...(current.sarvamMcpAuth || {}),
          ...(cleanPatch.sarvamMcpAuth || {}),
          oauthClients: {
            ...(current.sarvamMcpAuth?.oauthClients || {}),
            ...(cleanPatch.sarvamMcpAuth?.oauthClients || {})
          }
        };
      const merged = {
        ...current,
        ...cleanPatch,
        telephonyConfig: { ...(current.telephonyConfig || {}), ...(cleanPatch.telephonyConfig || {}) },
        sarvamVoiceStatus: clearSarvamVoiceStatus ? {} : { ...(current.sarvamVoiceStatus || {}), ...(cleanPatch.sarvamVoiceStatus || {}) },
        sarvamModelStatus: { ...(current.sarvamModelStatus || {}), ...(cleanPatch.sarvamModelStatus || {}) },
        sarvamMcpAuth: nextSarvamMcpAuth,
        n8nStatus: { ...(current.n8nStatus || {}), ...(cleanPatch.n8nStatus || {}) },
        businessProfile: { ...(current.businessProfile || {}), ...(cleanPatch.businessProfile || {}) },
        callingHours: { ...(current.callingHours || {}), ...(cleanPatch.callingHours || {}) },
        automationPreferences: { ...(current.automationPreferences || {}), ...(cleanPatch.automationPreferences || {}) },
        notificationPreferences: { ...(current.notificationPreferences || {}), ...(cleanPatch.notificationPreferences || {}) },
        updatedAt: nowIso()
      };
      // Never persist plaintext SIP password in settings doc if omitted/masked
      if (merged.telephonyConfig?.sipPassword === '••••••••') {
        merged.telephonyConfig.sipPassword = current.telephonyConfig?.sipPassword || '';
      }
      const stored = sealProviderCredentials(merged, providerCredentialKey(config));
      if (mode === 'mongodb') {
        const fields = [...Object.keys(cleanPatch), ...(clearSarvamMcpAuth ? ['sarvamMcpAuth'] : []), ...(clearSarvamVoiceStatus ? ['sarvamVoiceStatus'] : []), 'updatedAt'];
        const updates = Object.fromEntries(fields.filter((field) => Object.hasOwn(stored, field)).map((field) => [field, stored[field]]));
        await Models.PlatformSettings.findOneAndUpdate({ key: 'default' }, { $set: updates }, { upsert: true, returnDocument: 'after' }).lean();
        return merged;
      }
      state.settings = stored;
      await persistLocal();
      return merged;
    },
    async protectProviderCredentialsAtRest() {
      if (!providerCredentialKey(config)) return { protected: false, reason: 'credential key is unavailable' };
      const settings = await this.getSettings();
      if (!hasPlainProviderCredentials(settings)) return { protected: false, alreadyProtected: true };
      await this.updateSettings({
        sarvamMcpAuth: settings.sarvamMcpAuth,
        telephonyConfig: settings.telephonyConfig
      });
      return { protected: true };
    },

    // Activities
    async listActivities(limit = 20) {
      if (mode === 'mongodb') {
        const docs = await Models.ActivityLog.find({ isSample: { $ne: true } }).sort({ createdAt: -1 }).limit(limit).lean();
        return docs.map(stripMongoMeta);
      }
      return withoutSampleRecords(state.activities).slice(0, limit);
    },
    logActivity,

    // Prompt & Strategy Improvement Proposals (human-reviewed; NEVER auto-published)
    async listPromptProposals(filters = {}) {
      const q = {};
      if (filters.status) q.status = filters.status;
      if (filters.callId) q.callId = filters.callId;
      return withoutSampleRecords(await proposalsCol.list(q, 'createdAt'));
    },
    async getPromptProposal(proposalId) {
      return withoutSampleRecord(await proposalsCol.get(proposalId));
    },
    async getPromptProposalByCallId(callId) {
      if (!callId) return null;
      if (mode === 'mongodb') {
        return withoutSampleRecord(stripMongoMeta(await Models.PromptProposal.findOne({ callId, isSample: { $ne: true } }).lean()));
      }
      return state.promptProposals.find((p) => !p.isSample && p.callId === callId) || null;
    },
    async createPromptProposal(payload) {
      const proposalId = payload.proposalId || `prop-${randomUUID().slice(0, 8)}`;
      const created = await proposalsCol.create({ ...payload, proposalId });
      await logActivity({
        type: 'learning_proposal',
        title: `Improvement proposal logged (${created.callId})`,
        detail: created.improvementSummary.slice(0, 140),
        entityId: proposalId,
        isSample: Boolean(created.isSample)
      });
      return created;
    },
    async updatePromptProposal(proposalId, patch) {
      return proposalsCol.update(proposalId, patch);
    },

    // Named Call Scripts Library (per-company isolated, multi-script management)
    async listCallScripts(agentId, filters = {}) {
      if (!callScriptsCol) return [];
      const q = agentId ? { agentId } : {};
      const items = await callScriptsCol.list(q, 'updatedAt');
      return items
        .filter((s) => (filters.includeArchived ? true : s.status !== 'archived'))
        .sort((a, b) => {
          if (Boolean(a.isDefault) !== Boolean(b.isDefault)) return a.isDefault ? -1 : 1;
          return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
        });
    },
    async getCallScript(scriptId) {
      if (!callScriptsCol || !scriptId) return null;
      return callScriptsCol.get(scriptId);
    },
    async createCallScript(payload) {
      if (!callScriptsCol) return null;
      const scriptId = payload.scriptId || `scr-${randomUUID().slice(0, 8)}`;
      if (payload.isDefault) {
        const existing = await this.listCallScripts(payload.agentId, { includeArchived: true });
        for (const item of existing) {
          if (item.isDefault && item.scriptId !== scriptId) {
            await callScriptsCol.update(item.scriptId, { isDefault: false });
          }
        }
      }
      return callScriptsCol.create({
        ...payload,
        scriptId,
        draftVersion: Number(payload.draftVersion || 1),
        status: payload.status || 'active'
      });
    },
    async updateCallScript(scriptId, patch) {
      if (!callScriptsCol) return null;
      const current = await callScriptsCol.get(scriptId);
      if (!current) return null;
      if (patch.isDefault === true) {
        const siblings = await this.listCallScripts(current.agentId, { includeArchived: true });
        for (const item of siblings) {
          if (item.isDefault && item.scriptId !== scriptId) {
            await callScriptsCol.update(item.scriptId, { isDefault: false });
          }
        }
      }
      const nextDraftVersion = patch.bumpDraftVersion
        ? Number(current.draftVersion || 1) + 1
        : Number(patch.draftVersion ?? current.draftVersion ?? 1);
      const cleanPatch = { ...patch, draftVersion: nextDraftVersion };
      delete cleanPatch.bumpDraftVersion;
      return callScriptsCol.update(scriptId, cleanPatch);
    },
    async deleteCallScript(scriptId) {
      if (!callScriptsCol) return false;
      return callScriptsCol.remove(scriptId);
    },

    // Agent Script Versions (v2 live baseline, v3+ drafts, Sarvam sync/commit/deploy/rollback)
    async listScriptVersions(agentId) {
      const q = agentId ? { agentId } : {};
      const items = await scriptVersionsCol.list(q, 'versionNumber');
      return items.sort((a, b) => (Number(b.versionNumber) || 0) - (Number(a.versionNumber) || 0));
    },
    async getScriptVersion(versionId) {
      return scriptVersionsCol.get(versionId);
    },
    async getScriptVersionBySarvamVersion(agentId, sarvamAppVersion) {
      const targetNum = Number(sarvamAppVersion);
      if (!Number.isInteger(targetNum) || targetNum < 1) return null;
      const list = await this.listScriptVersions(agentId);
      return list.find((v) => Number(v.sarvamAppVersion) === targetNum) || null;
    },
    async createScriptVersion(payload) {
      const existing = await this.listScriptVersions(payload.agentId);
      const maxVer = existing.reduce((acc, v) => Math.max(acc, Number(v.versionNumber) || 0), 2);
      const versionNumber = Number.isInteger(Number(payload.versionNumber))
        ? Number(payload.versionNumber)
        : maxVer + 1;
      const versionId = payload.versionId || `ver-${randomUUID().slice(0, 8)}`;
      const created = await scriptVersionsCol.create({
        ...payload,
        versionId,
        versionNumber,
        revision: Number(payload.revision || 1),
        label: payload.label || `v${versionNumber}`
      });
      if (mode === 'local-json' && state) {
        state.pendingMongoSyncIds = [...new Set([...(state.pendingMongoSyncIds || []), versionId])];
        await persistLocal();
        await writeScriptBackupSnapshot('version_created');
      }
      await logActivity({
        type: 'script_version',
        title: `Script version ${created.label} (${created.lifecycleStatus}) created`,
        detail: created.commitNotes || `Agent ${created.agentId}`,
        entityId: versionId
      });
      return created;
    },
    async updateScriptVersion(versionId, patch, concurrencyOptions = {}) {
      const checkConcurrency = (current) => {
        if (!current) return null;
        if (
          concurrencyOptions?.expectedRevision !== undefined &&
          concurrencyOptions?.expectedRevision !== null &&
          concurrencyOptions?.expectedRevision !== ''
        ) {
          const curRev = Number(current.revision || 1);
          if (curRev !== Number(concurrencyOptions.expectedRevision)) {
            const err = new Error(
              `Concurrent edit detected: this script version was updated by another session (expected revision ${concurrencyOptions.expectedRevision}, current revision ${curRev}). Reload the latest draft before saving.`
            );
            err.statusCode = 409;
            err.code = 'CONCURRENT_EDIT_CONFLICT';
            err.currentVersion = current;
            throw err;
          }
        }
        if (concurrencyOptions?.expectedUpdatedAt && current.updatedAt && current.updatedAt !== concurrencyOptions.expectedUpdatedAt) {
          const err = new Error(
            'Concurrent edit detected: this script version changed since you opened it. Reload the latest draft before saving.'
          );
          err.statusCode = 409;
          err.code = 'CONCURRENT_EDIT_CONFLICT';
          err.currentVersion = current;
          throw err;
        }
        return current;
      };

      const current = await scriptVersionsCol.get(versionId);
      if (!current) return null;
      checkConcurrency(current);

      const nextRevision = Number(current.revision || 1) + 1;
      const ts = nowIso();
      if (mode === 'mongodb') {
        const filter = { versionId };
        if (concurrencyOptions?.expectedRevision !== undefined && concurrencyOptions?.expectedRevision !== null && concurrencyOptions?.expectedRevision !== '') {
          filter.revision = Number(concurrencyOptions.expectedRevision);
        }
        const updatedDoc = stripMongoMeta(
          await Models.AgentScriptVersion.findOneAndUpdate(
            filter,
            { ...patch, revision: nextRevision, updatedAt: ts },
            { returnDocument: 'after' }
          ).lean()
        );
        if (!updatedDoc) {
          const latest = await scriptVersionsCol.get(versionId);
          checkConcurrency(latest);
          return null;
        }
        return updatedDoc;
      }

      const idx = state.scriptVersions.findIndex((item) => item.versionId === versionId);
      if (idx === -1) return null;
      checkConcurrency(state.scriptVersions[idx]);
      state.scriptVersions[idx] = {
        ...state.scriptVersions[idx],
        ...patch,
        revision: nextRevision,
        updatedAt: ts
      };
      state.pendingMongoSyncIds = [...new Set([...(state.pendingMongoSyncIds || []), versionId])];
      await persistLocal();
      await writeScriptBackupSnapshot('version_updated');
      return state.scriptVersions[idx];
    },
    async recordScriptAudit(entry) {
      const writeCheck = await verifyPersistenceWritable();
      if (!writeCheck.ok) {
        const err = new Error(writeCheck.error || 'Audit storage is currently unavailable.');
        err.statusCode = 503;
        err.code = 'PERSISTENCE_UNAVAILABLE';
        throw err;
      }
      const ts = entry?.timestamp || nowIso();
      const doc = {
        auditId: entry?.auditId || `aud-${randomUUID().slice(0, 10)}`,
        agentId: String(entry?.agentId || ''),
        versionId: String(entry?.versionId || ''),
        action: String(entry?.action || 'script_event'),
        editor: String(entry?.editor || 'Admin'),
        editorEmail: String(entry?.editorEmail || ''),
        editorRole: String(entry?.editorRole || ''),
        previousVersion: entry?.previousVersion ?? null,
        newVersion: entry?.newVersion ?? null,
        timestamp: ts,
        changes: entry?.changes ?? null,
        sarvamResponse: entry?.sarvamResponse ?? null,
        deploymentVerificationResult: entry?.deploymentVerificationResult ?? null,
        createdAt: ts,
        updatedAt: ts
      };
      if (mode === 'mongodb' && scriptAuditsCol) {
        return scriptAuditsCol.create(doc);
      }
      await ensureLocalStateLoaded();
      state.scriptAudits = [doc, ...(state.scriptAudits || [])].slice(0, 300);
      await persistLocal();
      await writeScriptBackupSnapshot(`audit_${doc.action}`);
      return doc;
    },
    async listScriptAudits(agentId = '', limit = 50) {
      if (mode === 'mongodb' && scriptAuditsCol) {
        const q = agentId ? { agentId } : {};
        const items = await scriptAuditsCol.list(q, 'timestamp');
        return items.slice(0, limit);
      }
      await ensureLocalStateLoaded();
      const all = Array.isArray(state.scriptAudits) ? state.scriptAudits : [];
      return all
        .filter((a) => (!agentId || a.agentId === agentId))
        .slice(0, limit);
    },
    async ensureBaselineScriptVersion(agent, sarvamStatus = null) {
      if (!agent?.agentId) return null;
      const versions = await this.listScriptVersions(agent.agentId);
      if (versions.length > 0) return versions;
      const liveAppVer = Number(sarvamStatus?.appVersion) || Number(config.sarvamAppVersion) || 2;
      const baseline = await this.createScriptVersion({
        versionId: `ver-${agent.agentId}-v${liveAppVer}`,
        agentId: agent.agentId,
        versionNumber: liveAppVer,
        label: `v${liveAppVer} (Sarvam Live Baseline)`,
        sarvamAppId: sarvamStatus?.appId || config.samvaadExpectedAppId || '',
        sarvamAppVersion: liveAppVer,
        sarvamDeploymentId: sarvamStatus?.deploymentId || config.samvaadExpectedDeploymentId || '',
        lifecycleStatus: sarvamStatus?.verified ? 'live' : 'committed',
        editedConfig: {
          name: agent.name,
          role: agent.role || '',
          primaryLanguage: agent.primaryLanguage || 'hi-IN',
          ttsModel: agent.ttsModel || 'bulbul:v4-flash',
          voice: agent.voice || 'simran_enhi_customer',
          sarvamVoiceInternalId: agent.sarvamVoiceInternalId || '01a0cf17-12bd-7de3-9df0-f607db604d52',
          voicePace: Number(agent.voicePace) || 1.03,
          voicePitch: Number.isFinite(Number(agent.voicePitch)) ? Number(agent.voicePitch) : 0,
          voiceLoudness: Number.isFinite(Number(agent.voiceLoudness)) ? Number(agent.voiceLoudness) : 1.0,
          interruptionEnabled: agent.interruptionEnabled !== false,
          interruptionSensitivity: agent.interruptionSensitivity || 'medium',
          silenceDetectionMs: Number(agent.silenceDetectionMs) || 850,
          minSpeechDurationMs: Number(agent.minSpeechDurationMs) || 180,
          silenceNudgeMessages: Array.isArray(agent.silenceNudgeMessages) ? agent.silenceNudgeMessages : [],
          inboundGreeting: agent.inboundGreeting || '',
          outboundGreeting: agent.outboundGreeting || '',
          systemPrompt: agent.systemPrompt || '',
          objectives: agent.objectives || [],
          knowledgeNotes: agent.knowledgeNotes || '',
          onStartToolEnabled: true,
          onEndWebhookEnabled: true
        },
        commitNotes: 'Baseline snapshot from existing active agent.',
        createdBy: 'System'
      });
      return [baseline];
    },

    // Everything stored for one call (used to move a misfiled call out of a company, with a backup first)
    async getCallBundle(callId) {
      const call = withoutPracticeCallRecord(await callsCol.get(callId));
      if (!call) return null;
      const [transcripts, summaries, recordings, events] = await Promise.all([
        this.listTranscripts({ callId }),
        this.listCallSummaries({ callId }),
        this.listRecordings({ callId }),
        eventsCol.list({ callId })
      ]);
      return { call, transcripts, summaries, recordings, events };
    },
    async removeCallBundle(callId) {
      const bundle = await this.getCallBundle(callId);
      if (!bundle) return null;
      for (const doc of bundle.transcripts) await transcriptsCol.remove(doc.transcriptId);
      for (const doc of bundle.summaries) await summariesCol.remove(doc.summaryId);
      for (const doc of bundle.recordings) await recordingsCol.remove(doc.recordingId);
      for (const doc of bundle.events) await eventsCol.remove(doc.eventId);
      await callsCol.remove(callId);
      return bundle;
    },

    // Human Call Transfers (idempotent by transferId, idempotencyKey, interactionId, forwardedInteractionId, or callId)
    async listTransfers(filters = {}) {
      const all = withoutSampleRecords(await transfersCol.list({}, 'transferAttemptedAt'));
      const hasDateFilter = Boolean(filters.preset && filters.preset !== 'all') || Boolean(filters.dateFrom) || Boolean(filters.dateTo);
      const range = hasDateFilter
        ? resolveDateRangeWindow({
          preset: filters.preset || 'custom',
          dateFrom: filters.dateFrom || '',
          dateTo: filters.dateTo || ''
        })
        : null;
      return all.filter((t) => {
        if (filters.status && t.transferStatus !== filters.status) return false;
        if (filters.callbackStatus && t.callbackStatus !== filters.callbackStatus) return false;
        if (filters.callbackRequired !== undefined && filters.callbackRequired !== '') {
          const want = filters.callbackRequired === true || filters.callbackRequired === 'true' || filters.callbackRequired === '1';
          if (Boolean(t.callbackRequired) !== want) return false;
        }
        if (filters.callId && t.callId !== filters.callId) return false;
        if (filters.leadId && t.leadId !== filters.leadId) return false;
        if (filters.customerId && t.customerId !== filters.customerId) return false;
        if (range && !isIsoInIstRange(t.transferAttemptedAt || t.createdAt, range)) return false;
        if (filters.q) {
          const needle = String(filters.q).toLowerCase();
          const hay = [
            t.transferId, t.callId, t.interactionId, t.forwardedInteractionId,
            t.customerName, t.customerPhone, t.executiveName, t.transferDestination,
            t.transferTriggerReason, t.transferStatus, t.failureReason
          ].join(' ').toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      });
    },
    async getTransfer(transferId) {
      return withoutSampleRecord(await transfersCol.get(transferId));
    },
    async getTransferByCallOrInteraction({ transferId, idempotencyKey, callId, interactionId, forwardedInteractionId } = {}) {
      if (transferId) {
        const byId = withoutSampleRecord(await transfersCol.get(transferId));
        if (byId) return byId;
      }
      const cleanKey = String(idempotencyKey || '').trim();
      const cleanInt = String(interactionId || '').trim();
      const cleanFwd = String(forwardedInteractionId || '').trim();
      const cleanCall = String(callId || '').trim();
      if (mode === 'mongodb') {
        const ors = [];
        if (cleanKey) ors.push({ idempotencyKey: cleanKey });
        if (cleanInt) ors.push({ interactionId: cleanInt }, { forwardedInteractionId: cleanInt });
        if (cleanFwd) ors.push({ forwardedInteractionId: cleanFwd }, { interactionId: cleanFwd });
        if (cleanCall) ors.push({ callId: cleanCall });
        if (!ors.length) return null;
        return withoutSampleRecord(stripMongoMeta(await Models.CallTransfer.findOne({ $and: [{ $or: ors }, { isSample: { $ne: true } }] }).lean()));
      }
      const list = Array.isArray(state.transfers) ? state.transfers : [];
      return list.find((t) => !t.isSample && (
        (cleanKey && t.idempotencyKey === cleanKey) ||
        (cleanInt && (t.interactionId === cleanInt || t.forwardedInteractionId === cleanInt)) ||
        (cleanFwd && (t.forwardedInteractionId === cleanFwd || t.interactionId === cleanFwd)) ||
        (cleanCall && t.callId === cleanCall)
      )) || null;
    },
    async upsertTransfer(payload) {
      const cleaned = cleanOptionalTransferKeys(payload);
      const existing = await this.getTransferByCallOrInteraction(cleaned);
      if (existing) {
        // Never downgrade a confirmed executive connection or overwrite completed callback
        const nextStatus = existing.transferStatus === 'connected_to_executive' && cleaned.transferStatus === 'status_not_confirmed'
          ? 'connected_to_executive'
          : (cleaned.transferStatus || existing.transferStatus);
        const nextCallbackCompleted = existing.callbackStatus === 'completed';
        const merged = {
          ...cleaned,
          transferId: existing.transferId,
          idempotencyKey: existing.idempotencyKey || cleaned.idempotencyKey || undefined,
          callId: existing.callId || cleaned.callId,
          interactionId: existing.interactionId || cleaned.interactionId || undefined,
          forwardedInteractionId: cleaned.forwardedInteractionId || existing.forwardedInteractionId || '',
          transferStatus: nextStatus,
          callbackRequired: nextCallbackCompleted ? false : Boolean(cleaned.callbackRequired ?? existing.callbackRequired),
          callbackStatus: nextCallbackCompleted ? 'completed' : (cleaned.callbackStatus || existing.callbackStatus),
          n8nNotified: Boolean(existing.n8nNotified || cleaned.n8nNotified)
        };
        const updated = await transfersCol.update(existing.transferId, merged);
        return { transfer: updated, created: false };
      }
      const transferId = cleaned.transferId || `tr-${randomUUID().slice(0, 10)}`;
      const created = await transfersCol.create({
        ...cleaned,
        transferId,
        transferAttemptedAt: cleaned.transferAttemptedAt || nowIso()
      });
      await logActivity({
        type: 'call_transfer',
        title: `Human call transfer ${created.transferStatus === 'connected_to_executive' ? 'connected' : 'logged'} (${created.callDirection})`,
        detail: `${created.customerName || created.customerPhone || created.callId} · Status: ${created.transferStatus}`,
        entityId: created.callId || transferId
      });
      return { transfer: created, created: true };
    },
    async updateTransfer(transferId, patch) {
      const updated = await transfersCol.update(transferId, patch);
      if (updated) {
        await logActivity({
          type: 'call_transfer',
          title: `Updated human transfer follow-up (${updated.callbackStatus})`,
          detail: `${updated.customerName || updated.callId} · ${updated.executiveName || ''}`,
          entityId: updated.callId || transferId
        });
      }
      return updated;
    },

    // Clear clearly-marked sample records
    async clearSampleData() {
      if (mode === 'mongodb') {
        const sampleCustomers = await Models.Customer.find({ isSample: true }, { customerId: 1 }).lean();
        const sampleCustomerIds = sampleCustomers.map((customer) => customer.customerId).filter(Boolean);
        await Promise.all([
          Models.Customer.deleteMany({ isSample: true }),
          Models.AgentMemory.deleteMany({ $or: [{ isSample: true }, ...(sampleCustomerIds.length ? [{ customerId: { $in: sampleCustomerIds } }] : [])] }),
          Models.Lead.deleteMany({ isSample: true }),
          Models.CallRecord.deleteMany({ isSample: true }),
          Models.Transcript.deleteMany({ isSample: true }),
          Models.Recording.deleteMany({ isSample: true }),
          Models.Appointment.deleteMany({ isSample: true }),
          Models.Campaign.deleteMany({ isSample: true }),
          Models.ActivityLog.deleteMany({ isSample: true }),
          Models.CallTransfer.deleteMany({ isSample: true })
        ]);
      } else {
        const sampleCustomerIds = new Set((state.customers || []).filter((customer) => customer.isSample).map((customer) => customer.customerId));
        state.customers = state.customers.filter((x) => !x.isSample);
        state.agentMemories = (state.agentMemories || []).filter((memory) => !memory.isSample && !sampleCustomerIds.has(memory.customerId));
        state.leads = state.leads.filter((x) => !x.isSample);
        state.calls = state.calls.filter((x) => !x.isSample);
        state.transcripts = state.transcripts.filter((x) => !x.isSample);
        state.recordings = state.recordings.filter((x) => !x.isSample);
        state.appointments = state.appointments.filter((x) => !x.isSample);
        state.followUps = (state.followUps || []).filter((x) => !x.isSample);
        state.campaigns = state.campaigns.filter((x) => !x.isSample);
        state.activities = state.activities.filter((x) => !x.isSample);
        state.transfers = (state.transfers || []).filter((x) => !x.isSample);
        await persistLocal();
      }
      return this.getAnalyticsOverview();
    },

    // Analytics overview (clearly distinguishes live vs sample metrics, and real telecom vs simulation)
    async getAnalyticsOverview(filters = {}) {
      const range = resolveDateRangeWindow({
        preset: filters.preset || (filters.dateFrom || filters.dateTo ? 'custom' : 'all'),
        dateFrom: filters.dateFrom || '',
        dateTo: filters.dateTo || ''
      });

      const [customers, leads, rawCalls, recordings, events, appointments, campaigns, activities, rawTransfers, rawFollowUps, agents] = await Promise.all([
        this.listCustomers(),
        this.listLeads(),
        this.listCalls(),
        this.listRecordings(),
        this.listCallEvents(),
        this.listAppointments(),
        this.listCampaigns(),
        this.listActivities(80),
        this.listTransfers(),
        this.listFollowUps ? this.listFollowUps() : Promise.resolve([]),
        this.listAgents ? this.listAgents() : Promise.resolve([])
      ]);

      // Deduplicate calls by interactionId when present, else attemptId, else callId
      const dedupedMap = new Map();
      for (const c of rawCalls) {
        const key = c.interactionId
          ? `int:${c.interactionId}`
          : (c.attemptId ? `att:${c.attemptId}` : `call:${c.callId}`);
        if (!dedupedMap.has(key)) dedupedMap.set(key, c);
      }
      const allDedupedCalls = [...dedupedMap.values()];

      const isTelecomCall = (c) => (
        c.channel === 'samvaad_inbound' ||
        c.channel === 'samvaad_outbound' ||
        (!c.channel && Boolean(c.userPhoneNumber || c.agentPhoneNumber))
      );

      // Build global contacted-lead lookup from ALL real phone calls so imported uncontacted
      // manual/CSV leads are never miscounted as call-generated interested leads or pending callbacks.
      const allTelecomCalls = allDedupedCalls.filter(isTelecomCall);
      const allContactedLeadIds = new Set();
      const allContactedPhones = new Set();
      for (const c of allTelecomCalls) {
        if (c.leadId) allContactedLeadIds.add(c.leadId);
        const norm = normalizePhoneNumber(c.normalizedPhone || c.userPhoneNumber || '');
        if (norm) allContactedPhones.add(norm);
      }

      const CALL_GENERATED_SOURCES = new Set([
        'samvaad_webhook',
        'sarvam_analytics_sync',
        'sarvam_attempts_sync',
        'inbound_call',
        'outbound_call',
        'phone_call'
      ]);

      const isLeadContacted = (lead) => {
        if (!lead) return false;
        if (allContactedLeadIds.has(lead.leadId)) return true;
        const norm = normalizePhoneNumber(lead.normalizedPhone || lead.phone || '');
        if (norm && allContactedPhones.has(norm)) return true;
        if (lead.lastInteractionId || Number(lead.lastCallDurationSeconds || 0) > 0) return true;
        if (lead.callDirection && lead.callDirection !== 'manual') return true;
        if (CALL_GENERATED_SOURCES.has(String(lead.leadSource || '').toLowerCase())) return true;
        return false;
      };

      const classifyLeadDisplayCategory = (lead) => {
        if (lead.doNotCall || lead.classification === 'DO_NOT_CALL') return 'DO_NOT_CALL';
        if (lead.classification === 'HOT') return 'HOT';
        if (lead.classification === 'NEEDS_HUMAN') return 'FOLLOW_UP';
        if (lead.classification === 'COLD' || lead.classification === 'NOT_INTERESTED') return 'NOT_INTERESTED';
        const contacted = isLeadContacted(lead);
        if (!contacted) return 'NOT_CONTACTED';
        if (lead.classification === 'WARM') return 'WARM';
        return 'NOT_CONTACTED';
      };

      const customerKeyForCall = (c) => {
        const norm = normalizePhoneNumber(c.normalizedPhone || c.userPhoneNumber || '');
        if (norm) return `ph:${norm}`;
        if (c.leadId) return `lead:${c.leadId}`;
        if (c.customerId) return `cust:${c.customerId}`;
        return `call:${c.callId}`;
      };

      const customerKeyForLead = (l) => {
        const norm = normalizePhoneNumber(l.normalizedPhone || l.phone || '');
        if (norm) return `ph:${norm}`;
        return `lead:${l.leadId}`;
      };

      const customerKeyForAppt = (a) => {
        const norm = normalizePhoneNumber(a.leadPhone || '');
        if (norm) return `ph:${norm}`;
        if (a.leadId) return `lead:${a.leadId}`;
        return `appt:${a.appointmentId}`;
      };

      const customerKeyForTransfer = (t) => {
        const norm = normalizePhoneNumber(t.customerPhone || '');
        if (norm) return `ph:${norm}`;
        if (t.leadId) return `lead:${t.leadId}`;
        return `name:${String(t.customerName || t.transferId || '').trim().toLowerCase()}`;
      };

      const directionFilter = ['inbound', 'outbound'].includes(filters.direction) ? filters.direction : '';
      const campaignFilter = String(filters.campaignId || '');
      const agentFilter = String(filters.agentId || '');
      const calls = (range.preset === 'all'
        ? allDedupedCalls
        : allDedupedCalls.filter((c) => isIsoInIstRange(c.startedAt || c.createdAt, range)))
        .filter((call) => !directionFilter || call.direction === directionFilter)
        .filter((call) => !campaignFilter || call.campaignId === campaignFilter)
        .filter((call) => !agentFilter || call.agentId === agentFilter);
      const baseScopedLeads = range.preset === 'all'
        ? leads
        : leads.filter((l) => isIsoInIstRange(l.createdAt || l.updatedAt, range));
      const reportFilterActive = Boolean(directionFilter || campaignFilter || agentFilter);
      const filteredLeadIds = new Set(calls.map((call) => call.leadId).filter(Boolean));
      const filteredPhones = new Set(calls.map((call) => normalizePhoneNumber(call.normalizedPhone || call.userPhoneNumber || '')).filter(Boolean));
      const linkedToFilteredCalls = (record) => filteredLeadIds.has(record.leadId)
        || (normalizePhoneNumber(record.normalizedPhone || record.phone || record.leadPhone || '') && filteredPhones.has(normalizePhoneNumber(record.normalizedPhone || record.phone || record.leadPhone || '')));
      const scopedLeads = reportFilterActive ? baseScopedLeads.filter(linkedToFilteredCalls) : baseScopedLeads;
      const baseScopedAppointments = range.preset === 'all'
        ? appointments
        : appointments.filter((a) => isIsoInIstRange(a.createdAt || a.updatedAt, range));
      const scopedAppointments = reportFilterActive ? baseScopedAppointments.filter(linkedToFilteredCalls) : baseScopedAppointments;
      const baseScopedTransfers = range.preset === 'all'
        ? rawTransfers
        : rawTransfers.filter((t) => isIsoInIstRange(t.transferAttemptedAt || t.createdAt, range));
      const filteredCallIds = new Set(calls.map((call) => call.callId));
      const scopedTransfers = reportFilterActive
        ? baseScopedTransfers.filter((transfer) => filteredCallIds.has(transfer.callId) || linkedToFilteredCalls(transfer))
        : baseScopedTransfers;
      const baseScopedFollowUps = range.preset === 'all'
        ? rawFollowUps
        : rawFollowUps.filter((f) => isIsoInIstRange(f.scheduledDateIso || f.createdAt || f.updatedAt, range));
      const scopedFollowUps = reportFilterActive ? baseScopedFollowUps.filter(linkedToFilteredCalls) : baseScopedFollowUps;

      const liveCalls = calls.filter((c) => !c.isSample && c.channel !== 'browser_mic');
      const liveLeads = scopedLeads.filter((l) => !l.isSample);
      const liveTransfers = scopedTransfers.filter((t) => !t.isSample);
      const liveFollowUps = scopedFollowUps.filter((f) => !f.isSample);
      const liveCustomers = customers.filter((c) => !c.isSample);
      const retryPendingEvents = events.filter((e) => e.status === 'retry_pending').length;
      const samvaadCallsCount = liveCalls.filter((c) => c.channel === 'samvaad_inbound' || c.channel === 'samvaad_outbound').length;
      const storedRecordingsCount = recordings.filter((r) => r.status === 'stored').length;

      const leadByPhone = new Map();
      const leadById = new Map();
      for (const l of leads) {
        leadById.set(l.leadId, l);
        const norm = normalizePhoneNumber(l.normalizedPhone || l.phone || '');
        if (norm && !leadByPhone.has(norm)) leadByPhone.set(norm, l);
      }

      const summarize = (callSubset, leadSubset, apptSubset, transferSubset = [], followUpSubset = []) => {
        const telecomSubset = callSubset.filter(isTelecomCall);
        const totalCalls = telecomSubset.length;
        const totalInbound = telecomSubset.filter((c) => c.direction === 'inbound').length;
        const totalOutbound = telecomSubset.filter((c) => c.direction === 'outbound').length;

        const isCompleted = (c) => c.status === 'completed';
        const isInProgress = (c) => ['active', 'connected', 'in_progress', 'ringing', 'queued', 'accepted', 'initiating'].includes(String(c.status || '').toLowerCase());
        const isNoAnswer = (c) => ['no_answer', 'missed', 'unanswered'].includes(String(c.status || '').toLowerCase());
        const isBusy = (c) => String(c.status || '').toLowerCase() === 'busy';
        const isFailed = (c) => ['failed', 'dropped', 'error', 'rejected'].includes(String(c.status || '').toLowerCase());

        const completedAi = telecomSubset.filter(isCompleted).length;
        const inProgressCalls = telecomSubset.filter(isInProgress).length;
        const noAnswerCalls = telecomSubset.filter(isNoAnswer).length;
        const busyCalls = telecomSubset.filter(isBusy).length;
        const failedCalls = telecomSubset.filter(isFailed).length;
        const unsuccessfulCalls = noAnswerCalls + busyCalls + failedCalls;
        const answered = telecomSubset.filter((c) => c.status === 'completed' || c.status === 'active').length;
        const missed = unsuccessfulCalls;

        // Average duration calculated strictly across valid connected calls with duration > 0
        const connectedWithDuration = telecomSubset.filter(
          (c) => (c.status === 'completed' || c.status === 'active') && Number(c.durationSeconds) > 0
        );
        const totalSec = telecomSubset.reduce((acc, c) => acc + (Number(c.durationSeconds) || 0), 0);
        const avgDurationSec = connectedWithDuration.length
          ? Math.round(connectedWithDuration.reduce((acc, c) => acc + Number(c.durationSeconds), 0) / connectedWithDuration.length)
          : 0;
        const totalCostUsd = Number(callSubset.reduce((acc, c) => acc + (Number(c.estimatedUsageCostUsd) || 0), 0).toFixed(4));

        // Distinguish contacted / call-generated leads from imported uncontacted database rows
        const contactedLeads = leadSubset.filter(isLeadContacted);
        const importedUncontactedLeads = leadSubset.filter((l) => !isLeadContacted(l));
        const hotLeads = leadSubset.filter((l) => !l.doNotCall && l.classification === 'HOT').length;
        const warmLeadsAll = leadSubset.filter((l) => !l.doNotCall && l.classification === 'WARM').length;
        const warmLeadsContacted = contactedLeads.filter((l) => !l.doNotCall && l.classification === 'WARM').length;
        const interestedCustomers = hotLeads + warmLeadsContacted;
        const coldLeads = leadSubset.filter((l) => l.classification === 'COLD' || l.classification === 'NOT_INTERESTED').length;
        const humanNeeded = leadSubset.filter((l) => !l.doNotCall && l.classification === 'NEEDS_HUMAN').length;
        const doNotCallCount = leadSubset.filter((l) => l.doNotCall || l.classification === 'DO_NOT_CALL').length;
        const notYetContactedLeads = leadSubset.filter((l) => classifyLeadDisplayCategory(l) === 'NOT_CONTACTED').length;

        // Genuine pending follow-ups: contacted leads with open follow-up OR explicitly HOT/NEEDS_HUMAN/scheduled callback,
        // plus unique customers with unresolved human transfer callbacks (deduplicated by customer).
        const pendingFollowupCustomerKeys = new Set();
        for (const l of leadSubset) {
          if (l.doNotCall || l.classification === 'DO_NOT_CALL') continue;
          if (l.followUpStatus === 'completed' || l.followUpStatus === 'none') continue;
          const isExplicitTask =
            l.classification === 'HOT' ||
            l.classification === 'NEEDS_HUMAN' ||
            Boolean(String(l.callbackTime || '').trim());
          if (isLeadContacted(l) || isExplicitTask) {
            pendingFollowupCustomerKeys.add(customerKeyForLead(l));
          }
        }
        const unresolvedTransferCustomerKeys = new Set();
        for (const t of transferSubset) {
          if (t.callbackRequired && t.callbackStatus !== 'completed') {
            const key = customerKeyForTransfer(t);
            unresolvedTransferCustomerKeys.add(key);
            pendingFollowupCustomerKeys.add(key);
          }
        }
        const legacyActionableFollowupsCount = pendingFollowupCustomerKeys.size;
        const legacyFollowupsCompleted = leadSubset.filter((l) => l.followUpStatus === 'completed').length;

        // Authoritative persistent FollowUp task statistics (Section 22: clearly distinguished metrics)
        const enrichedFus = followUpSubset.map((f) => enrichFollowUpTask(f, { lead: f.leadId ? leadById.get(f.leadId) : null }));
        const fuStats = computeFollowUpCounts(enrichedFus);
        const hasAuthoritativeFollowUps = followUpSubset.length > 0;
        const pendingFollowupTasks = hasAuthoritativeFollowUps ? fuStats.openTotal : legacyActionableFollowupsCount;
        const actionableFollowupsCount = pendingFollowupTasks;
        const followupsNeeded = pendingFollowupTasks;
        const followupsCompleted = hasAuthoritativeFollowUps ? fuStats.completed : legacyFollowupsCompleted;
        const overdueFollowupTasks = hasAuthoritativeFollowUps ? fuStats.overdue : 0;
        const dueTodayFollowupTasks = hasAuthoritativeFollowUps ? fuStats.dueToday : 0;
        const upcomingFollowupTasks = hasAuthoritativeFollowUps ? fuStats.upcoming : 0;
        const unscheduledFollowupTasks = hasAuthoritativeFollowUps ? fuStats.unscheduled : 0;
        const pendingExecutiveCallbacks = hasAuthoritativeFollowUps ? fuStats.seniorExecutive : unresolvedTransferCustomerKeys.size;
        const customersRequiringFollowup = hasAuthoritativeFollowUps ? fuStats.customersRequiringFollowup : legacyActionableFollowupsCount;

        const siteVisitRequests = apptSubset.filter((a) => a.status !== 'cancelled').length;
        const siteVisitsConfirmed = apptSubset.filter((a) => a.status === 'confirmed' || a.siteVisitConfirmed).length;
        const siteVisitsPending = apptSubset.filter((a) => a.status === 'requested' || a.status === 'needs_confirmation' || a.status === 'pending_verification').length;
        const successRatePct = telecomSubset.length ? Math.round((completedAi / telecomSubset.length) * 100) : 0;

        // Same-cohort Conversion Funnel (all stages scoped strictly to unique customers in the date range)
        const calledCustomerKeys = new Set();
        const connectedCustomerKeys = new Set();
        const interestedCohortKeys = new Set();
        for (const c of telecomSubset) {
          const key = customerKeyForCall(c);
          calledCustomerKeys.add(key);
          if (c.status === 'completed' || c.status === 'active') {
            connectedCustomerKeys.add(key);
          }
          const linkedLead = (c.leadId && leadById.get(c.leadId)) ||
            (normalizePhoneNumber(c.normalizedPhone || c.userPhoneNumber || '') && leadByPhone.get(normalizePhoneNumber(c.normalizedPhone || c.userPhoneNumber || '')));
          const callCls = String(c.interestClassification || c.classification || '').toUpperCase();
          const leadCls = String(linkedLead?.classification || '').toUpperCase();
          if (
            !linkedLead?.doNotCall &&
            (callCls === 'HOT' || callCls === 'WARM' || leadCls === 'HOT' || (leadCls === 'WARM' && connectedCustomerKeys.has(key)))
          ) {
            interestedCohortKeys.add(key);
          }
        }
        const visitRequestedCohortKeys = new Set();
        const visitConfirmedCohortKeys = new Set();
        for (const a of apptSubset) {
          if (a.status === 'cancelled') continue;
          const key = customerKeyForAppt(a);
          if (calledCustomerKeys.size === 0 || calledCustomerKeys.has(key)) {
            visitRequestedCohortKeys.add(key);
            if (a.status === 'confirmed' || a.siteVisitConfirmed) {
              visitConfirmedCohortKeys.add(key);
            }
          }
        }
        const uniqueCustomersCalled = calledCustomerKeys.size;
        const uniqueCustomersConnected = connectedCustomerKeys.size;
        const uniqueCustomersInterested = interestedCohortKeys.size;
        const uniqueCustomersVisitRequested = visitRequestedCohortKeys.size;
        const uniqueCustomersVisitConfirmed = visitConfirmedCohortKeys.size;

        const pctOf = (num, den) => (den > 0 ? Math.round((num / den) * 100) : 0);
        const conversionFunnel = [
          {
            stage: 'Unique Customers Called',
            count: uniqueCustomersCalled,
            pctOfStart: uniqueCustomersCalled > 0 ? 100 : 0,
            pctOfPrev: uniqueCustomersCalled > 0 ? 100 : 0
          },
          {
            stage: 'Connected Conversations',
            count: uniqueCustomersConnected,
            pctOfStart: pctOf(uniqueCustomersConnected, uniqueCustomersCalled),
            pctOfPrev: pctOf(uniqueCustomersConnected, uniqueCustomersCalled)
          },
          {
            stage: 'Interested Customers',
            count: uniqueCustomersInterested,
            pctOfStart: pctOf(uniqueCustomersInterested, uniqueCustomersCalled),
            pctOfPrev: pctOf(uniqueCustomersInterested, uniqueCustomersConnected)
          },
          {
            stage: 'Appointments Requested',
            count: uniqueCustomersVisitRequested,
            pctOfStart: pctOf(uniqueCustomersVisitRequested, uniqueCustomersCalled),
            pctOfPrev: pctOf(uniqueCustomersVisitRequested, uniqueCustomersInterested || uniqueCustomersConnected)
          },
          {
            stage: 'Appointments Confirmed',
            count: uniqueCustomersVisitConfirmed,
            pctOfStart: pctOf(uniqueCustomersVisitConfirmed, uniqueCustomersCalled),
            pctOfPrev: pctOf(uniqueCustomersVisitConfirmed, uniqueCustomersVisitRequested)
          }
        ];

        const transferRequests = transferSubset.length;
        const successfulTransfers = transferSubset.filter((t) => t.transferStatus === 'connected_to_executive').length;
        const unansweredTransfers = transferSubset.filter((t) => ['no_answer', 'failed', 'status_not_confirmed'].includes(t.transferStatus)).length;
        const callbacksPendingFromTransfers = unresolvedTransferCustomerKeys.size;

        return {
          totalCalls,
          totalInboundCalls: totalInbound,
          totalOutboundCalls: totalOutbound,
          answeredCalls: answered,
          missedCalls: missed,
          unsuccessfulCalls,
          noAnswerCalls,
          busyCalls,
          failedCalls,
          inProgressCalls,
          aiConversationsCompleted: completedAi,
          answeredCallsWithDurationCount: connectedWithDuration.length,
          completionRateDenominator: telecomSubset.length,
          uniqueCustomersCalled,
          uniqueCustomersConnected,
          uniqueCustomersInterested,
          totalLeadsInDatabase: leadSubset.length,
          contactedLeadsCount: contactedLeads.length,
          importedUncontactedLeadsCount: importedUncontactedLeads.length,
          notYetContactedLeads,
          interestedCustomers,
          hotLeads,
          warmLeads: warmLeadsContacted,
          warmLeadsAll,
          coldLeads,
          humanNeeded,
          doNotCallCount,
          followupsNeeded,
          actionableFollowupsCount,
          followupsCompleted,
          pendingFollowupTasks,
          overdueFollowupTasks,
          dueTodayFollowupTasks,
          upcomingFollowupTasks,
          unscheduledFollowupTasks,
          pendingExecutiveCallbacks,
          customersRequiringFollowup,
          siteVisitRequests,
          siteVisitsConfirmed,
          siteVisitsPending,
          avgCallDurationSeconds: avgDurationSec,
          totalCallMinutes: Number((totalSec / 60).toFixed(1)),
          estimatedApiUsageUsd: totalCostUsd,
          callSuccessRatePct: successRatePct,
          transferRequests,
          successfulTransfers,
          unansweredTransfers,
          callbacksPendingFromTransfers,
          conversionFunnel
        };
      };

      const dailyMap = new Map();
      for (const c of calls.filter(isTelecomCall)) {
        const day = toIstDateKey(c.startedAt || c.createdAt) || 'Unknown';
        const cur = dailyMap.get(day) || { date: day, inbound: 0, outbound: 0, completed: 0, unsuccessful: 0 };
        if (c.direction === 'inbound') cur.inbound += 1;
        else cur.outbound += 1;
        if (c.status === 'completed') cur.completed += 1;
        else if (['missed', 'no_answer', 'unanswered', 'busy', 'failed', 'dropped', 'error'].includes(String(c.status || '').toLowerCase())) {
          cur.unsuccessful += 1;
        }
        dailyMap.set(day, cur);
      }
      const dailyCallVolume = [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date));

      const leadBreakdown = ['HOT', 'WARM', 'COLD', 'UNKNOWN', 'NEEDS_HUMAN', 'NOT_INTERESTED', 'DO_NOT_CALL'].map((status) => ({
        name: status,
        value: scopedLeads.filter((l) => (l.classification || 'UNKNOWN') === status).length,
        live: liveLeads.filter((l) => (l.classification || 'UNKNOWN') === status).length
      })).filter((row) => row.value > 0);

      // Clear business interest breakdown separating contacted vs not-yet-contacted leads
      const interestCategoryDefs = [
        { key: 'HOT', label: 'Highly Interested', color: '#e11d48' },
        { key: 'WARM', label: 'Interested', color: '#0d9488' },
        { key: 'FOLLOW_UP', label: 'Follow-up Required', color: '#f59e0b' },
        { key: 'NOT_INTERESTED', label: 'Not Interested', color: '#64748b' },
        { key: 'NOT_CONTACTED', label: 'Not Yet Contacted', color: '#94a3b8' },
        { key: 'DO_NOT_CALL', label: 'Do Not Call', color: '#dc2626' }
      ];
      const leadInterestBreakdown = interestCategoryDefs.map((def) => {
        const count = liveLeads.filter((l) => classifyLeadDisplayCategory(l) === def.key).length;
        const pct = liveLeads.length > 0 ? Math.round((count / liveLeads.length) * 100) : 0;
        return { key: def.key, label: def.label, count, pct, color: def.color };
      }).filter((row) => row.count > 0);

      // Contacted-only interest breakdown (so charts aren't dwarfed by 470+ uncontacted CSV imports)
      const liveContactedLeads = liveLeads.filter(isLeadContacted);
      const contactedInterestBreakdown = interestCategoryDefs
        .filter((d) => d.key !== 'NOT_CONTACTED')
        .map((def) => {
          const count = liveContactedLeads.filter((l) => classifyLeadDisplayCategory(l) === def.key).length;
          const pct = liveContactedLeads.length > 0 ? Math.round((count / liveContactedLeads.length) * 100) : 0;
          return { key: def.key, label: def.label, count, pct, color: def.color };
        })
        .filter((row) => row.count > 0);

      const campaignPerformance = campaigns.filter((camp) => !campaignFilter || camp.campaignId === campaignFilter).map((camp) => {
        const campaignCalls = calls.filter((call) => call.campaignId === camp.campaignId && isTelecomCall(call));
        const deriveFromFilteredCalls = range.preset !== 'all' || Boolean(directionFilter || agentFilter);
        const completedFromCalls = campaignCalls.filter((call) => call.status === 'completed').length;
        const failedFromCalls = campaignCalls.filter((call) => ['failed', 'busy', 'no_answer', 'missed', 'dropped', 'error', 'rejected'].includes(String(call.status || '').toLowerCase())).length;
        const statsCompleted = Number(camp.stats?.completed || 0);
        const statsFailed = Number(camp.stats?.failed || 0);
        const statsHotLeads = Number(camp.stats?.hotLeads || 0);
        const qualifiedLeadIds = new Set(campaignCalls.flatMap((call) => {
          const linkedLead = (call.leadId && leadById.get(call.leadId))
            || leadByPhone.get(normalizePhoneNumber(call.normalizedPhone || call.userPhoneNumber || ''));
          const intent = String(call.interestClassification || call.classification || linkedLead?.classification || '').toUpperCase();
          return linkedLead?.leadId && !linkedLead.doNotCall && ['HOT', 'WARM'].includes(intent) ? [linkedLead.leadId] : [];
        }));
        const completed = deriveFromFilteredCalls ? completedFromCalls : Math.max(completedFromCalls, statsCompleted);
        const failed = deriveFromFilteredCalls ? failedFromCalls : Math.max(failedFromCalls, statsFailed);
        const total = deriveFromFilteredCalls ? campaignCalls.length : Math.max(campaignCalls.length, completed + failed);
        return {
          name: camp.name,
          total,
          completed,
          hotLeads: deriveFromFilteredCalls ? qualifiedLeadIds.size : Math.max(qualifiedLeadIds.size, statsHotLeads),
          failed
        };
      });

      const agentNameById = new Map((agents || []).map((agent) => [agent.agentId, agent.name]));
      const agentPerformanceMap = new Map();
      for (const call of liveCalls.filter(isTelecomCall)) {
        const agentId = String(call.agentId || 'unassigned');
        const row = agentPerformanceMap.get(agentId) || {
          agentId,
          agentName: call.agentName || agentNameById.get(agentId) || 'Unassigned agent',
          calls: 0,
          connected: 0,
          completed: 0,
          failed: 0,
          durationSeconds: 0,
          durationCount: 0,
          qualifiedLeadIds: new Set()
        };
        row.calls += 1;
        if (['completed', 'active'].includes(String(call.status || '').toLowerCase())) row.connected += 1;
        if (String(call.status || '').toLowerCase() === 'completed') row.completed += 1;
        if (['failed', 'busy', 'no_answer', 'missed', 'dropped', 'error', 'rejected'].includes(String(call.status || '').toLowerCase())) row.failed += 1;
        const duration = Math.max(0, Number(call.durationSeconds) || 0);
        if (duration > 0) { row.durationSeconds += duration; row.durationCount += 1; }
        const linkedLead = (call.leadId && leadById.get(call.leadId))
          || leadByPhone.get(normalizePhoneNumber(call.normalizedPhone || call.userPhoneNumber || ''));
        const callIntent = String(call.interestClassification || call.classification || '').toUpperCase();
        const leadIntent = String(linkedLead?.classification || '').toUpperCase();
        if (linkedLead?.leadId && !linkedLead.doNotCall && (['HOT', 'WARM'].includes(callIntent) || ['HOT', 'WARM'].includes(leadIntent))) row.qualifiedLeadIds.add(linkedLead.leadId);
        agentPerformanceMap.set(agentId, row);
      }
      const agentPerformance = [...agentPerformanceMap.values()].map((row) => ({
        ...row,
        qualifiedLeads: row.qualifiedLeadIds.size,
        averageDurationSeconds: row.durationCount ? Math.round(row.durationSeconds / row.durationCount) : 0
      })).map(({ qualifiedLeadIds, ...row }) => row).sort((a, b) => b.calls - a.calls);

      const recentActivities = range.preset === 'all'
        ? activities
        : activities.filter((a) => isIsoInIstRange(a.createdAt, range));

      // Hide technical developer events (webhooks, improvement proposals, OAuth/sync logs) from business activity feed
      const BUSINESS_ACTIVITY_TYPES = new Set(['call', 'lead', 'appointment', 'followup', 'campaign', 'call_transfer']);
      const TECHNICAL_TITLE_RE = /(improvement proposal|webhook|n8n|oauth|sarvam|sync|reconcil|token|json|draft readback|mcp|diagnostic)/i;
      const businessActivitiesRaw = recentActivities
        .filter((a) => {
          const t = String(a.type || '').toLowerCase();
          if (t === 'agent') return /publish|live/i.test(String(a.title || '')) && !TECHNICAL_TITLE_RE.test(String(a.title || ''));
          if (!BUSINESS_ACTIVITY_TYPES.has(t)) return false;
          if (TECHNICAL_TITLE_RE.test(String(a.title || ''))) return false;
          return true;
        });
      // Collapse repeated identical log entries for the same entity & title in the recent business summary
      const businessActivities = [];
      const seenBusinessActivityKeys = new Set();
      for (const act of businessActivitiesRaw) {
        const dedupeKey = `${act.type}|${act.title}|${act.entityId || ''}`;
        if (seenBusinessActivityKeys.has(dedupeKey)) continue;
        seenBusinessActivityKeys.add(dedupeKey);
        businessActivities.push(act);
        if (businessActivities.length >= 30) break;
      }

      const combinedSummary = summarize(calls, scopedLeads, scopedAppointments, scopedTransfers, scopedFollowUps);
      const liveSummary = summarize(liveCalls, liveLeads, scopedAppointments.filter((a) => !a.isSample), liveTransfers, liveFollowUps);

      return {
        isProduction: Boolean(config.isProd),
        timezone: 'Asia/Kolkata',
        hasLiveData: liveCalls.length > 0 || liveLeads.length > 0 || liveCustomers.length > 0,
        customersCount: liveCustomers.length,
        samvaadCallsCount,
        storedRecordingsCount,
        retryPendingEventsCount: retryPendingEvents,
        combined: combinedSummary,
        liveOnly: liveSummary,
        dailyCallVolume,
        leadClassification: leadBreakdown,
        leadInterestBreakdown,
        contactedInterestBreakdown,
        campaignPerformance,
        campaignOptions: campaigns.filter((campaign) => !campaign.isSample).map((campaign) => ({ campaignId: campaign.campaignId, name: campaign.name })),
        agentOptions: (agents || []).filter((agent) => agent.active !== false).map((agent) => ({ agentId: agent.agentId, name: agent.name })),
        agentPerformance,
        filters: { direction: directionFilter, campaignId: campaignFilter, agentId: agentFilter },
        businessActivities,
        recentActivities,
        meta: {
          dateRange: range,
          dbMode: mode,
          telecomOnlyForPhoneMetrics: true,
          avgDurationDenominator: 'completed_or_non_zero_telecom_calls',
          successRateFormula: 'completed_telecom_calls / total_telecom_calls'
        }
      };
    }
  };
}
