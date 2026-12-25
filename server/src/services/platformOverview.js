import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { getCompanyTelephonyContext, getTelephonyStatus } from './telephony.js';
import { companyRoleForUser } from '../middleware/auth.js';

const validDate = (date) => Number.isFinite(Date.parse(date));
const minutes = (seconds) => Math.round(seconds / 6) / 10;
const sumSeconds = (calls) => calls.reduce((sum, call) => sum + Math.max(0, Number(call.durationSeconds) || 0), 0);
const connected = (call) => call.durationSeconds > 0 || ['active', 'connected'].includes(call.status);
const monthOf = (date) => validDate(date) ? String(date).slice(0, 7) : '';
const keyFor = (call) => call.interactionId || call.attemptId || call.callId;

export function uniquePlatformCalls(rows) {
  const calls = new Map();
  const attempts = new Set();
  for (const call of rows) {
    const key = keyFor(call);
    if (!key || calls.has(key) || (call.attemptId && attempts.has(call.attemptId))) continue;
    calls.set(key, call);
    if (call.attemptId) attempts.add(call.attemptId);
  }
  return [...calls.values()];
}

export function platformCompanySummary(company, users, agents, calls, campaigns) {
  const members = users.filter((user) => companyRoleForUser(user, user.role, company.companyId) !== ''
    && user.role !== 'admin');
  const owners = members.filter((user) => companyRoleForUser(user, user.role, company.companyId) === 'owner');
  return {
    companyId: company.companyId,
    name: company.name,
    industry: company.profile?.industry || '',
    owner: owners.find((user) => !['invited', 'suspended'].includes(user.status))?.name || owners[0]?.name || '',
    ownerStatus: owners[0]?.status || (owners.length ? 'active' : ''),
    users: members.length,
    agents: agents.length,
    activeAgents: agents.filter((agent) => agent.active !== false).length,
    calls: calls.length,
    callMinutes: minutes(sumSeconds(calls)),
    campaigns: campaigns.length,
    activeCampaigns: campaigns.filter((row) => row.status === 'running' && !row.isArchived).length,
    createdAt: company.createdAt || '',
    status: company.platformStatus,
    isLive: company.isLive,
    isHistoricalArchive: company.archived
  };
}

export async function mapWithConcurrency(rows, fn, concurrency = 5) {
  const result = new Array(rows.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(rows.length, concurrency) }, async () => {
    while (next < rows.length) {
      const index = next++;
      result[index] = await fn(rows[index]);
    }
  }));
  return result;
}

export async function loadWorkspaceMetrics(registry, company) {
  const store = registry.storeFor(company.companyId);
  const [agents, rawCalls, campaigns] = await Promise.all([
    store.listAgents(),
    store.listPlatformCallMetrics(),
    store.listCampaigns()
  ]);
  return { company, agents, calls: uniquePlatformCalls(rawCalls), campaigns: campaigns.filter((row) => !row.isSample) };
}

export function summarizePlatform(workspaces, users, now = new Date()) {
  const directory = workspaces.map(({ company, agents, calls, campaigns }) =>
    platformCompanySummary(company, users, agents, calls, campaigns));
  const current = directory.filter((company) => !company.isHistoricalArchive);
  const active = current.filter((company) => company.status === 'active');
  const series = new Map();
  for (let offset = 13; offset >= 0; offset -= 1) {
    const date = new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
    series.set(date, { date, calls: 0, connected: 0, companiesAdded: 0, seconds: 0 });
  }
  const providers = new Map();
  const agentPerformance = [];
  let allCalls = 0;
  let allSeconds = 0;
  let connectedCalls = 0;
  for (const { company, agents, calls } of workspaces) {
    const created = series.get(company.createdAt?.slice(0, 10));
    if (created && !company.archived) created.companiesAdded += 1;
    const byAgent = new Map();
    for (const call of calls) {
      const seconds = Math.max(0, Number(call.durationSeconds) || 0);
      allCalls += 1;
      allSeconds += seconds;
      if (connected(call)) connectedCalls += 1;
      const date = series.get(String(call.startedAt || '').slice(0, 10));
      if (date) {
        date.calls += 1;
        date.seconds += seconds;
        if (connected(call)) date.connected += 1;
      }
      const provider = call.channel === 'telephony_sip' ? 'SIP' : 'Sarvam';
      providers.set(provider, (providers.get(provider) || 0) + 1);
      if (!call.agentId) continue;
      if (!byAgent.has(call.agentId)) byAgent.set(call.agentId, { calls: 0, connected: 0, seconds: 0 });
      const stat = byAgent.get(call.agentId);
      stat.calls += 1;
      stat.seconds += seconds;
      if (connected(call)) stat.connected += 1;
    }
    for (const agent of agents) {
      const stat = byAgent.get(agent.agentId);
      if (stat) agentPerformance.push({
        companyId: company.companyId, company: company.name, agentId: agent.agentId, name: agent.name, ...stat
      });
    }
  }
  return {
    metrics: {
      totalCompanies: current.length,
      activeCompanies: active.length,
      totalUsers: users.length,
      activeAgents: active.reduce((sum, company) => sum + company.activeAgents, 0),
      totalCalls: allCalls,
      connectedCalls,
      callMinutes: minutes(allSeconds),
      activeCampaigns: active.reduce((sum, company) => sum + company.activeCampaigns, 0)
    },
    companyDirectory: directory,
    daily: [...series.values()],
    providerUsage: [...providers].map(([provider, calls]) => ({ provider, calls })),
    agentPerformance: agentPerformance.sort((a, b) => b.calls - a.calls).slice(0, 20)
  };
}

export async function workspaceUsage(store, rawCalls, teamSize, agents, period, now = new Date()) {
  const calls = uniquePlatformCalls(rawCalls).filter((call) => monthOf(call.startedAt) === period);
  const recordings = await store.listRecordings();
  const seconds = sumSeconds(calls);
  return {
    period,
    measuredAt: now.toISOString(),
    callAttempts: calls.length,
    measuredMinutes: minutes(seconds),
    storedRecordingBytes: recordings.filter((recording) => recording.status === 'stored' && !recording.isSample)
      .reduce((sum, recording) => sum + Math.max(0, Number(recording.sizeBytes) || 0), 0),
    agents,
    users: teamSize,
    calls: calls.map((call) => ({
      callId: call.callId, direction: call.direction, status: call.status, startedAt: call.startedAt,
      durationSeconds: call.durationSeconds || 0
    })).slice(0, 250)
  };
}

export async function getPlatformHealth({ config, baseStore, store = null, companyId = '', queueManager, settings, probe = false }) {
  const [db, recordingWritable] = await Promise.all([
    baseStore.verifyHealth({ forcePing: probe }),
    config.recordingsDir ? fs.access(config.recordingsDir, constants.R_OK | constants.W_OK).then(() => true).catch(() => false) : false
  ]);
  const providerSettings = await baseStore.getSettings();
  const telephony = store && companyId
    ? (await getCompanyTelephonyContext(config, store, companyId)).status
    : getTelephonyStatus(config, providerSettings);
  const worker = queueManager.getStatus();
  const lastTickAge = Date.now() - Date.parse(worker.lastTickAt || '');
  const recentTick = Number.isFinite(lastTickAge) && lastTickAge < 120_000;
  const model = providerSettings.sarvamModelStatus || {};
  const n8n = providerSettings.n8nStatus || {};
  const providerDatabaseReady = config.isTest || config.nodeEnv === 'test'
    || (db.mode === 'mongodb' && db.verified === true && db.pingOk === true);
  const row = (id, name, state, detail, lastSuccessAt = '') => ({ id, name, state, detail, lastSuccessAt });
  return [
    row('frontend', 'Frontend', 'unknown', 'Availability is measured by the client that opened this console.'),
    row('api', 'Backend', settings.maintenanceMode ? 'maintenance' : 'operational', 'The API responded to this check.', new Date().toISOString()),
    row('database', 'MongoDB', !config.mongodbUri ? 'unconfigured' : db.mode === 'mongodb' && db.verified && db.pingOk ? 'operational' : 'degraded',
      db.mode === 'mongodb' ? 'MongoDB storage'
        : db.errorCategory === 'network_or_cluster_blocked' ? 'The cloud connection was blocked. The local mirror is active.'
          : 'Cloud connectivity is unavailable. The local mirror is active.', db.lastPingAt || ''),
    row('auth', 'Authentication', 'operational', 'The current Master Admin session was verified.', new Date().toISOString()),
    row('telephony', 'Sarvam Voice Agents', !telephony.configured ? 'unconfigured' : telephony.outboundReady && providerDatabaseReady ? 'operational' : 'degraded',
      !telephony.configured ? 'Workspace, application, deployment and credentials are required.'
        : telephony.outboundReady && providerDatabaseReady ? 'Verified shared outbound line.' : (telephony.lastError || 'Check database, provider and live script readiness.'), telephony.verifiedAt),
    row('models', 'Sarvam AI', !config.sarvamApiKey ? 'unconfigured' : model.verified === true ? 'operational' : model.lastError ? 'degraded' : 'unknown',
      config.sarvamApiKey ? (model.lastError ? 'The last model connectivity check failed.' : 'Chat model credentials configured.') : 'Model key is required.',
      model.verified ? (model.checkedAt || '') : ''),
    row('stt', 'Speech to text', config.sarvamApiKey ? 'unknown' : 'unconfigured', config.sarvamApiKey ? 'Saaras is configured. No current speech check.' : 'Model key is required.'),
    row('tts', 'Text to speech', config.sarvamApiKey ? 'unknown' : 'unconfigured', config.sarvamApiKey ? 'Bulbul is configured. No current speech check.' : 'Model key is required.'),
    row('queue', 'Campaign worker', !worker.autoDialerActive ? 'degraded' : recentTick ? 'operational' : 'unknown',
      `${worker.mode}. ${worker.lastDialError ? 'The last dial reported an error.' : worker.autoDialerActive ? 'Worker enabled.' : 'Worker is stopped.'}`, worker.lastTickAt),
    row('storage', 'Recording storage', recordingWritable ? 'operational' : 'unknown',
      recordingWritable ? 'The recording path is readable and writable.' : 'No readable and writable recording path has been verified.'),
    row('webhooks', 'n8n webhooks', !config.n8nWebhookUrl ? 'unconfigured' : 'unknown',
      config.n8nWebhookUrl ? 'Webhook configured.' : 'Workflow endpoint is required.', n8n.lastSuccessAt || ''),
    row('email', 'Email', 'unconfigured', 'Invitations use a one-time link shared by the operator.'),
    row('calendar', 'Calendar provider', 'unconfigured', 'Appointments are stored in CRM. External calendar sync requires integration.')
  ];
}
