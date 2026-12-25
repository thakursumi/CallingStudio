import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { EJSON } from 'bson';
import { loadConfig } from '../src/config/env.js';
import { parseMongoTargetSummary } from '../src/db/mongoHealth.js';

const APPLY = process.argv.includes('--apply');
const CONFIRMED = process.argv.includes('--confirm-sample-cleanup');
const SAFE_SAMPLE_SUFFIXES = new Set([
  'customers', 'activitylogs', 'callrecords', 'callsummaries', 'transcripts', 'recordings',
  'appointments', 'promptproposals', 'calltransfers', 'callevents', 'followups', 'agentmemories'
]);
const PRACTICE_CHILD_SUFFIXES = new Set([
  'callsummaries', 'transcripts', 'recordings', 'appointments', 'followups', 'callevents',
  'activitylogs', 'promptproposals', 'calltransfers'
]);
const LOCAL_ARRAYS = new Set([
  'customers', 'leads', 'calls', 'transcripts', 'recordings', 'appointments', 'followUps',
  'agentMemories', 'callEvents', 'activities', 'promptProposals', 'transfers', 'callSummaries'
]);
const rootDir = fileURLToPath(new URL('..', import.meta.url));
const dataDir = path.join(rootDir, 'data');
const safePart = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const idString = (value) => (value == null ? '' : String(value));
const suffixOf = (name) => name.includes('__') ? name.slice(name.lastIndexOf('__') + 2) : name;
const isSuffix = (name, suffix) => name === suffix || name.endsWith(`__${suffix}`);
const localIdFields = {
  customers: 'customerId', leads: 'leadId', calls: 'callId', transcripts: 'transcriptId',
  recordings: 'recordingId', appointments: 'appointmentId', followUps: 'followUpId',
  agentMemories: 'memoryId', callEvents: 'eventId', activities: 'activityId',
  promptProposals: 'proposalId', transfers: 'transferId', callSummaries: 'summaryId'
};

function addMongoCandidate(target, collectionName, doc) {
  if (!target.has(collectionName)) target.set(collectionName, new Map());
  target.get(collectionName).set(idString(doc._id), doc);
}

function removeMongoCandidate(target, collectionName, doc) {
  target.get(collectionName)?.delete(idString(doc._id));
}

function memoryHasOnlyNoInteractionState(memory) {
  return Number(memory?.interactionCount || 0) === 0
    && memory?.doNotCall !== true
    && !memory?.outboundOptOutId
    && !memory?.outboundOptOutAt
    && !memory?.optOutAt;
}

async function auditMongo(database) {
  const collectionNames = (await database.listCollections({}, { nameOnly: true }).toArray()).map((entry) => entry.name);
  const candidates = new Map();
  const skippedSampleRecords = [];
  const practiceCalls = [];
  for (const name of collectionNames) {
    const collection = database.collection(name);
    if (isSuffix(name, 'callrecords')) {
      const calls = await collection.find({ channel: 'browser_mic' }).toArray();
      for (const call of calls) {
        practiceCalls.push({ collectionName: name, doc: call });
        addMongoCandidate(candidates, name, call);
      }
    }
    if (SAFE_SAMPLE_SUFFIXES.has(suffixOf(name))) {
      const samples = await collection.find({ isSample: true }).toArray();
      for (const sample of samples) {
        if (isSuffix(name, 'customers')) continue;
        addMongoCandidate(candidates, name, sample);
      }
    }
  }

  const callIds = [...new Set(practiceCalls.map(({ doc }) => idString(doc.callId)).filter(Boolean))];
  const interactionIds = [...new Set(practiceCalls.map(({ doc }) => idString(doc.interactionId)).filter(Boolean))];
  for (const name of collectionNames) {
    if (![...PRACTICE_CHILD_SUFFIXES].some((suffix) => isSuffix(name, suffix))) continue;
    const terms = [];
    if (callIds.length) terms.push({ callId: { $in: callIds } }, { sourceCallId: { $in: callIds } });
    if (interactionIds.length) terms.push({ interactionId: { $in: interactionIds } });
    if (isSuffix(name, 'activitylogs') && callIds.length) terms.push({ entityId: { $in: callIds } });
    if (!terms.length) continue;
    for (const doc of await database.collection(name).find({ $or: terms }).toArray()) addMongoCandidate(candidates, name, doc);
  }

  const sampleCustomers = [];
  for (const name of collectionNames.filter((entry) => isSuffix(entry, 'customers'))) {
    const samples = await database.collection(name).find({ isSample: true }).toArray();
    sampleCustomers.push(...samples.map((doc) => ({ collectionName: name, doc })));
  }
  for (const { collectionName, doc: customer } of sampleCustomers) {
    const customerId = idString(customer.customerId);
    if (!customerId) {
      skippedSampleRecords.push({ collection: collectionName, id: idString(customer._id), reason: 'sample customer has no stable customerId' });
      continue;
    }
    let blocked = false;
    const safeMemories = [];
    for (const name of collectionNames) {
      const related = await database.collection(name).find({ $or: [{ customerId }, { entityId: customerId }] }).toArray();
      for (const row of related) {
        if (isSuffix(name, 'customers') && idString(row._id) === idString(customer._id)) continue;
        const childOfPractice = callIds.includes(idString(row.callId))
          || callIds.includes(idString(row.sourceCallId))
          || interactionIds.includes(idString(row.interactionId))
          || (isSuffix(name, 'activitylogs') && callIds.includes(idString(row.entityId)));
        if (childOfPractice) continue;
        if (isSuffix(name, 'activitylogs') && row.isSample === true) continue;
        if (isSuffix(name, 'agentmemories') && idString(row.customerId) === customerId && memoryHasOnlyNoInteractionState(row)) {
          safeMemories.push({ collectionName: name, doc: row });
          continue;
        }
        blocked = true;
      }
    }
    if (blocked) {
      skippedSampleRecords.push({ collection: collectionName, id: idString(customer._id), reason: 'linked non-practice history or consent-related data exists' });
      continue;
    }
    addMongoCandidate(candidates, collectionName, customer);
    for (const { collectionName: memoryCollection, doc: memory } of safeMemories) addMongoCandidate(candidates, memoryCollection, memory);
  }

  const targetCollectionNames = [...candidates.keys()];
  const candidateDocs = [];
  for (const collectionName of targetCollectionNames) {
    for (const doc of candidates.get(collectionName).values()) candidateDocs.push({ collectionName, doc });
  }
  return { collectionNames, candidates, candidateDocs, practiceCalls, skippedSampleRecords };
}

function localSampleCustomerIsSafe(state, customer) {
  const customerId = idString(customer?.customerId);
  if (!customerId) return false;
  const practiceCalls = (state.calls || []).filter((row) => row?.channel === 'browser_mic');
  const practiceCallIds = new Set(practiceCalls.map((row) => idString(row.callId)));
  const interactionIds = new Set(practiceCalls.map((row) => idString(row.interactionId)));
  for (const key of LOCAL_ARRAYS) {
    for (const row of state[key] || []) {
      if (key === 'customers' && row === customer) continue;
      if (idString(row?.customerId) !== customerId && idString(row?.entityId) !== customerId) continue;
      const childOfPractice = practiceCallIds.has(idString(row?.callId))
        || practiceCallIds.has(idString(row?.sourceCallId))
        || interactionIds.has(idString(row?.interactionId))
        || (key === 'activities' && practiceCallIds.has(idString(row?.entityId)));
      if (childOfPractice || (key === 'activities' && row?.isSample === true)) continue;
      if (key === 'agentMemories' && memoryHasOnlyNoInteractionState(row)) continue;
      return false;
    }
  }
  return true;
}

function auditLocalSnapshot(state, filePath) {
  const rowsByArray = new Map();
  const add = (key, index) => {
    if (!rowsByArray.has(key)) rowsByArray.set(key, new Set());
    rowsByArray.get(key).add(index);
  };
  const skippedSampleRecords = [];
  for (const key of LOCAL_ARRAYS) {
    const rows = Array.isArray(state[key]) ? state[key] : [];
    for (let index = 0; index < rows.length; index += 1) {
      if (rows[index]?.isSample !== true || key === 'customers') continue;
      add(key, index);
    }
  }
  const practiceCalls = (state.calls || []).filter((row) => row?.channel === 'browser_mic');
  const callIds = new Set(practiceCalls.map((row) => idString(row.callId)).filter(Boolean));
  const interactionIds = new Set(practiceCalls.map((row) => idString(row.interactionId)).filter(Boolean));
  for (const key of PRACTICE_CHILD_SUFFIXES) {
    const localKey = ({ activitylogs: 'activities', promptproposals: 'promptProposals', calltransfers: 'transfers', callevents: 'callEvents', callsummaries: 'callSummaries', followups: 'followUps' })[key] || key;
    const rows = Array.isArray(state[localKey]) ? state[localKey] : [];
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      if (callIds.has(idString(row?.callId)) || interactionIds.has(idString(row?.interactionId))
        || (localKey === 'activities' && callIds.has(idString(row?.entityId)))) add(localKey, index);
    }
  }
  const customers = Array.isArray(state.customers) ? state.customers : [];
  for (let index = 0; index < customers.length; index += 1) {
    const customer = customers[index];
    if (customer?.isSample !== true) continue;
    if (!localSampleCustomerIsSafe(state, customer)) {
      skippedSampleRecords.push({ collection: path.basename(filePath), id: idString(customer.customerId) || `row-${index + 1}`, reason: 'linked non-practice history or consent-related data exists' });
      continue;
    }
    add('customers', index);
    const customerId = idString(customer.customerId);
    (state.agentMemories || []).forEach((memory, memoryIndex) => {
      if (idString(memory?.customerId) === customerId && memoryHasOnlyNoInteractionState(memory)) add('agentMemories', memoryIndex);
    });
  }
  practiceCalls.forEach((call) => {
    const index = state.calls.indexOf(call);
    if (index >= 0) add('calls', index);
  });
  return { rowsByArray, practiceCalls, skippedSampleRecords };
}

function summarizeLocalCandidates(state, audit, filePath) {
  const records = [];
  for (const [key, indices] of audit.rowsByArray.entries()) {
    for (const index of indices) {
      const row = state[key]?.[index];
      records.push({ collection: `${path.basename(filePath)}:${key}`, id: idString(row?.[localIdFields[key]]) || `row-${index + 1}` });
    }
  }
  return records;
}

async function writePrivateFile(filePath, content) {
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  await fs.chmod(path.dirname(filePath), 0o700).catch(() => {});
  await fs.writeFile(filePath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  await fs.chmod(filePath, 0o600);
  const saved = await fs.readFile(filePath, 'utf8');
  return saved;
}

async function makeBackups({ mongoCandidateDocs, localTargets, backupDir }) {
  const mongoBackupPath = path.join(backupDir, 'mongo-documents.ejson');
  const mongoContents = EJSON.stringify({
    createdAt: new Date().toISOString(),
    databaseName: mongoose.connection.name,
    documents: mongoCandidateDocs.map(({ collectionName, doc }) => ({ collectionName, doc }))
  }, { relaxed: false, indent: 2 });
  const savedMongo = await writePrivateFile(mongoBackupPath, mongoContents);
  const restoredMongo = EJSON.parse(savedMongo);
  if (restoredMongo.documents?.length !== mongoCandidateDocs.length) throw new Error('Mongo backup validation failed; no records were deleted.');

  const backedUpLocalPaths = [];
  for (const target of localTargets) {
    const source = await fs.readFile(target.filePath, 'utf8');
    if (crypto.createHash('sha256').update(source).digest('hex') !== target.sourceHash) throw new Error(`Local snapshot changed after audit; no records were deleted: ${path.basename(target.filePath)}`);
    const backupPath = path.join(backupDir, `local-${backedUpLocalPaths.length + 1}-${path.basename(target.filePath)}.json`);
    const saved = await writePrivateFile(backupPath, source);
    JSON.parse(saved);
    backedUpLocalPaths.push({ source: target.filePath, backupPath, bytes: Buffer.byteLength(saved) });
  }
  return {
    mongo: { backupPath: mongoBackupPath, documentCount: restoredMongo.documents.length, bytes: Buffer.byteLength(savedMongo) },
    localSnapshots: backedUpLocalPaths
  };
}

async function applyMongoDeletes(database, audit) {
  const deleted = {};
  for (const [collectionName, docs] of audit.candidates.entries()) {
    const ids = [...docs.values()].map((doc) => doc._id);
    if (!ids.length) continue;
    const result = await database.collection(collectionName).deleteMany({ _id: { $in: ids } });
    deleted[collectionName] = { requested: ids.length, deleted: result.deletedCount };
    if (result.deletedCount !== ids.length) throw new Error(`Delete verification failed in ${collectionName}; backup is available for recovery.`);
  }
  return deleted;
}

async function applyLocalSnapshot(target) {
  const currentRaw = await fs.readFile(target.filePath, 'utf8');
  if (crypto.createHash('sha256').update(currentRaw).digest('hex') !== target.sourceHash) throw new Error(`Local snapshot changed after backup; skipped: ${path.basename(target.filePath)}`);
  const state = JSON.parse(currentRaw);
  for (const [key, indexes] of target.audit.rowsByArray.entries()) {
    state[key] = (state[key] || []).filter((_row, index) => !indexes.has(index));
  }
  const output = JSON.stringify(state, null, 2);
  const validation = JSON.parse(output);
  for (const key of target.audit.rowsByArray.keys()) {
    const remaining = (validation[key] || []).filter((row) => target.records.some((entry) => entry.collection.endsWith(`:${key}`) && entry.id === idString(row?.[localIdFields[key]])));
    if (remaining.length) throw new Error(`Local cleanup verification failed in ${path.basename(target.filePath)}:${key}`);
  }
  const stat = await fs.stat(target.filePath);
  const tempPath = `${target.filePath}.${process.pid}.cleanup.tmp`;
  await fs.writeFile(tempPath, output, { encoding: 'utf8', mode: stat.mode & 0o777, flag: 'wx' });
  await fs.chmod(tempPath, stat.mode & 0o777);
  await fs.rename(tempPath, target.filePath);
  return Object.fromEntries([...target.audit.rowsByArray.entries()].map(([key, indexes]) => [key, indexes.size]));
}

const report = {
  generatedAt: new Date().toISOString(),
  mode: APPLY && CONFIRMED ? 'apply' : 'dry_run',
  mongo: { database: '', practiceCalls: 0, candidateCounts: {}, candidates: [] },
  localSnapshots: [],
  skippedSampleRecords: [],
  backup: null
};

const config = loadConfig();
if (!config.mongodbUri) {
  console.error('MONGODB_URI is not configured; cleanup cannot run.');
  process.exit(2);
}
if (APPLY && !CONFIRMED) {
  console.error('Apply mode requires both --apply and --confirm-sample-cleanup. No data was changed.');
  process.exit(2);
}

const target = parseMongoTargetSummary(config.mongodbUri);
const localPaths = [
  target.host ? path.join(dataDir, `m2w-local-db--${safePart(target.host)}--${safePart(target.databaseName || 'default')}.json`) : '',
  path.join(dataDir, 'm2w-local-db.json'),
  ...((await fs.readdir(path.join(dataDir, 'companies')).catch(() => []))
    .map((companyId) => path.join(dataDir, 'companies', companyId, 'db.json')))
].filter(Boolean);

try {
  await mongoose.connect(config.mongodbUri, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
  const database = mongoose.connection.db;
  const mongoAudit = await auditMongo(database);
  report.mongo.database = mongoose.connection.name;
  report.mongo.practiceCalls = mongoAudit.practiceCalls.length;
  report.mongo.candidateCounts = Object.fromEntries([...mongoAudit.candidates.entries()].map(([name, docs]) => [name, docs.size]));
  report.mongo.candidates = mongoAudit.candidateDocs.map(({ collectionName, doc }) => ({
    collection: collectionName,
    id: idString(doc._id),
    reason: isSuffix(collectionName, 'callrecords') && doc.channel === 'browser_mic'
      ? 'browser_mic practice call'
      : (isSuffix(collectionName, 'agentmemories')
        ? 'zero-interaction memory linked to explicitly marked sample customer'
        : (doc.isSample === true ? 'explicit isSample marker' : 'direct child of browser_mic practice call'))
  }));
  report.skippedSampleRecords.push(...mongoAudit.skippedSampleRecords);

  const localTargets = [];
  for (const filePath of [...new Set(localPaths)]) {
    const raw = await fs.readFile(filePath, 'utf8').catch(() => '');
    if (!raw) continue;
    let state;
    try { state = JSON.parse(raw); } catch { report.localSnapshots.push({ file: path.basename(filePath), error: 'invalid JSON; preserved' }); continue; }
    const audit = auditLocalSnapshot(state, filePath);
    const records = summarizeLocalCandidates(state, audit, filePath);
    if (records.length) localTargets.push({ filePath, state, audit, records, sourceHash: crypto.createHash('sha256').update(raw).digest('hex') });
    report.localSnapshots.push({ file: path.basename(filePath), practiceCalls: audit.practiceCalls.length, candidateCount: records.length, candidates: records });
    report.skippedSampleRecords.push(...audit.skippedSampleRecords);
  }

  if (APPLY && CONFIRMED && (mongoAudit.candidateDocs.length || localTargets.length)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDir = path.join(dataDir, 'backups', `practice-cleanup-${stamp}`);
    const backup = await makeBackups({ mongoCandidateDocs: mongoAudit.candidateDocs, localTargets, backupDir });
    report.backup = { directory: backupDir, ...backup };
    report.mongo.deleted = await applyMongoDeletes(database, mongoAudit);
    report.localSnapshotsApplied = [];
    for (const localTarget of localTargets) {
      report.localSnapshotsApplied.push({ file: path.basename(localTarget.filePath), deleted: await applyLocalSnapshot(localTarget) });
    }
    for (const [collectionName, count] of Object.entries(report.mongo.candidateCounts)) {
      const remaining = await database.collection(collectionName).countDocuments({ _id: { $in: [...mongoAudit.candidates.get(collectionName).keys()] } });
      if (remaining !== 0) throw new Error(`Post-cleanup verification failed in ${collectionName}.`);
      report.mongo.candidateCounts[collectionName] = { deleted: count, remaining: 0 };
    }
  }
} finally {
  await mongoose.disconnect().catch(() => {});
}

console.log(JSON.stringify(report, null, 2));
