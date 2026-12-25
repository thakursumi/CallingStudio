import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { runInCompany } from '../db/companies.js';
import { inspectCompanyAgentIdentity } from '../services/companyAgentIdentity.js';
import { assessOutboundEligibility } from '../services/outboundEligibility.js';
import { getCompanyTelephonyContext, testTelephonyConnection } from '../services/telephony.js';
import { deployApprovedVersion, rollbackDeploymentVersion } from '../services/scriptLifecycle.js';
import { chatCompletion } from '../services/sarvam.js';
import { withSharedLineLease } from '../services/sharedLineLease.js';
import { assertWorkspaceOperation, platformError } from '../services/platformPolicy.js';
import { publicVersion, timestamp, workspaceEditable, workspaceOrError } from '../services/platformAdministration.js';
import { mapWithConcurrency, uniquePlatformCalls } from '../services/platformOverview.js';
import { normalizeOutboundPhone } from '../utils/phone.js';
import * as schema from '../validation/masterAdmin.js';
import { z } from 'zod';

const publicCampaign = (company, campaign, calls) => {
  const cohort = calls.filter((call) => call.campaignId === campaign.campaignId);
  const connected = cohort.filter((call) => Number(call.durationSeconds) > 0 || ['active', 'connected'].includes(call.status)).length;
  const blocked = Number(campaign.stats?.dncSkipped || 0);
  return {
    companyId: company.companyId, company: company.name, campaignId: campaign.campaignId, name: campaign.name,
    agent: campaign.agentName || '', status: campaign.status, archived: Boolean(campaign.isArchived),
    scheduledAt: campaign.scheduledAt || '', attempts: cohort.length,
    connectionRate: cohort.length ? Math.round(connected / cohort.length * 100) : null,
    complete: campaign.stats?.completed || 0, total: campaign.stats?.total || 0,
    queued: campaign.stats?.queued || 0, active: campaign.stats?.inProgress || 0,
    failed: campaign.stats?.failed || 0, blocked
  };
};

export function mountMasterOperations({ config, baseStore, store, registry, queueManager, route, change, auditRead, loadOverview }) {
  const ownerCompanyId = () => registry.liveCompanyId() || registry.scriptOwnerId() || registry.list()[0]?.companyId || '';
  const phone = async () => (await getCompanyTelephonyContext(config, store, ownerCompanyId())).status.agentPhoneNumber;
  const publishInput = z.object({ ...schema.confirmation, expectedRevision: schema.compareVersion }).strict();
  const sharedRouteInput = z.object({ ...schema.confirmation, companyId: schema.id, versionId: schema.id }).strict();
  const queueAction = z.object({ ...schema.confirmation, action: z.enum(['pause', 'resume', 'cancel', 'retry']),
    itemId: schema.id.optional() }).strict();
  const textTest = z.object({ message: schema.required(1000), ...schema.confirmation }).strict();
  const activeSince = () => new Date(Date.now() - 60 * 60_000).toISOString();
  const summaryHealth = () => {
    const worker = queueManager.getStatus();
    return { mode: worker.mode, active: worker.autoDialerActive, lastTickAt: worker.lastTickAt, hadError: Boolean(worker.lastDialError) };
  };
  const exactAgent = async (workspace, id) => {
    const agent = (await workspace.listAgents()).find((entry) => entry.agentId === id);
    if (!agent) throw platformError('This agent does not exist in this workspace.', 404, 'AGENT_NOT_FOUND');
    return agent;
  };
  const exactVersion = async (workspace, agentId, versionId) => {
    const version = await workspace.getScriptVersion(versionId);
    if (!version || version.agentId !== agentId) throw platformError('This version does not exist in this workspace.', 404, 'VERSION_NOT_FOUND');
    return version;
  };
  const verifiedPublishingStorage = async () => {
    const db = await baseStore.verifyHealth();
    if (db.mode !== 'mongodb' || !db.verified || !db.pingOk) {
      throw platformError('Verified cloud storage is required before changing live routing or publishing.', 409, 'LIVE_STORAGE_UNVERIFIED');
    }
  };
  let sharedLineLock = Promise.resolve();
  const serializeRouting = (work) => {
    const next = sharedLineLock.then(work);
    sharedLineLock = next.catch(() => {});
    return next;
  };

  route('get', '/calls/live', 'calls.view', null, async () => {
    await registry.refresh();
    const workspaces = registry.list().filter((company) => !company.archived);
    const capturedAfter = activeSince();
    const groups = await mapWithConcurrency(workspaces, async (company) => {
      const workspace = registry.storeFor(company.companyId);
      const [raw, agents] = await Promise.all([
        workspace.listPlatformCallMetrics({ activeSince: capturedAfter, limit: 200 }), workspace.listAgents()
      ]);
      const names = new Map(agents.map((agent) => [agent.agentId, agent.name]));
      return uniquePlatformCalls(raw).filter((call) => !call.endedAt).map((call) => ({
        id: call.callId, companyId: company.companyId, company: company.name, agent: names.get(call.agentId) || '',
        direction: call.direction, status: call.status, startedAt: call.startedAt,
        durationSeconds: Math.max(0, Number(call.durationSeconds) || 0),
        provider: call.channel === 'telephony_sip' ? 'SIP' : 'Sarvam'
      }));
    });
    const calls = groups.flat().sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return { calls: calls.slice(0, 200), observedAt: timestamp(), source: 'Persisted provider call status', limit: 200 };
  });

  route('get', '/agents', 'agents.view', null, async () => {
    const [{ workspaces }, db] = await Promise.all([loadOverview(), baseStore.verifyHealth()]);
    const rows = await mapWithConcurrency(workspaces.filter(({ company }) => !company.archived), async ({ company, agents, calls }) => {
      const workspace = registry.storeFor(company.companyId);
      const assigned = await baseStore.listPlatformRecords('number', { companyId: company.companyId });
      const { status: telephony } = await getCompanyTelephonyContext(config, store, company.companyId);
      const performance = new Map();
      for (const call of calls) {
        if (!call.agentId) continue;
        const stat = performance.get(call.agentId) || { calls: 0, connected: 0 };
        stat.calls += 1;
        if (Number(call.durationSeconds) > 0 || ['active', 'connected'].includes(call.status)) stat.connected += 1;
        performance.set(call.agentId, stat);
      }
      return mapWithConcurrency(agents, async (agent) => {
        const versions = await workspace.listScriptVersions(agent.agentId);
        const live = versions.find((entry) => entry.lifecycleStatus === 'live');
        const customerAccountNumberAssigned = telephony.providerAccountMode === 'customer_account'
          && telephony.verified && telephony.isPhoneMatched && Boolean(telephony.agentPhoneNumber);
        const sharedNumberAssigned = customerAccountNumberAssigned || company.isLive || assigned.some((row) => row.value.status === 'registered'
          && row.value.number === telephony.agentPhoneNumber);
        const storageReady = db.mode === 'mongodb' && db.verified === true && db.pingOk === true;
        const selectedPublishedScript = telephony.publishedCompanyScript?.agentId === agent.agentId
          && telephony.publishedCompanyScript?.versionId === live?.versionId;
        const ready = company.platformStatus === 'active' && sharedNumberAssigned && telephony.outboundReady
          && storageReady && selectedPublishedScript;
        return {
          companyId: company.companyId, company: company.name, agentId: agent.agentId, name: agent.name,
          voice: agent.voice, language: agent.primaryLanguage, provider: 'Sarvam',
          number: sharedNumberAssigned ? telephony.agentPhoneNumber
            : assigned.find((row) => row.value.status === 'registered')?.value.number || '',
          readiness: ready ? 'ready' : agent.active === false ? 'inactive' : 'blocked',
          version: publicVersion(live || versions[0]),
          performance: performance.get(agent.agentId) || null
        };
      });
    });
    return { agents: rows.flat() };
  });
  route('get', '/companies/:companyId/agents/:agentId/versions/:versionId', 'agents.publish', null, async (req) => {
    const { companyId, agentId, versionId } = req.params;
    await registry.refresh();
    workspaceOrError(registry, companyId);
    const workspace = registry.storeFor(companyId);
    const agent = await exactAgent(workspace, agentId);
    const version = await exactVersion(workspace, agentId, versionId);
    await auditRead(req, { action: 'agents.configuration_viewed', companyId, resource: versionId });
    const script = version.editedConfig || {};
    return {
      agent: agent.name,
      version: publicVersion(version),
      configuration: {
        systemPrompt: script.systemPrompt || '',
        inboundGreeting: script.inboundGreeting || '',
        outboundGreeting: script.outboundGreeting || ''
      }
    };
  });
  route('post', '/companies/:companyId/agents/:agentId/versions/:versionId/test', 'agents.execute', textTest, async (req) => {
    const { companyId, agentId, versionId } = req.params;
    await registry.refresh();
    workspaceEditable(registry, companyId);
    return change(req, {
      action: 'agents.tested', companyId, resource: versionId, changes: { reason: req.validated.reason }
    }, async () => {
      const workspace = registry.storeFor(companyId);
      const providerConfig = typeof store.resolveProviderConfig === 'function'
        ? await runInCompany(companyId, () => store.resolveProviderConfig(config))
        : config;
      if (!providerConfig.sarvamApiKey) throw platformError('Configure the Sarvam model key before running a text test.', 409, 'MODEL_UNCONFIGURED');
      const [agent, version] = await Promise.all([exactAgent(workspace, agentId), exactVersion(workspace, agentId, versionId)]);
      const systemPrompt = version.editedConfig?.systemPrompt;
      if (!systemPrompt) throw platformError('The selected version has no conversation prompt.', 409, 'SCRIPT_MISSING');
      const response = await chatCompletion({ apiKey: providerConfig.sarvamApiKey, model: providerConfig.sarvamChatModel,
        messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: req.validated.message }],
        maxTokens: 250, timeoutMs: 15_000 });
      return { reply: response.reply, model: response.model, agent: agent.name, version: publicVersion(version) };
    });
  });
  route('post', '/companies/:companyId/agents/:agentId/versions/:versionId/approve', 'agents.approve', publishInput, async (req) => {
    const { companyId, agentId, versionId } = req.params;
    const { expectedRevision, reason } = req.validated;
    return change(req, { action: 'agents.script_review_approved', companyId, resource: versionId, changes: { reason, expectedRevision } }, async () => {
      await registry.refresh();
      const company = workspaceEditable(registry, companyId);
      const workspace = registry.storeFor(companyId);
      const [agent, version] = await Promise.all([exactAgent(workspace, agentId), exactVersion(workspace, agentId, versionId)]);
      if (Number(version.revision || 1) !== expectedRevision || version.lifecycleStatus === 'archived') {
        throw platformError('Select the latest revision of an active script version.', 409, 'SCRIPT_VERSION_CHANGED');
      }
      const identity = inspectCompanyAgentIdentity({ company, agent, version });
      if (!identity.ok) throw platformError('The script identity must match the selected workspace and assistant.', 409, 'SCRIPT_IDENTITY_MISMATCH');
      const id = `${companyId}:${agentId}:${versionId}`;
      const review = await baseStore.getPlatformRecord('script_review', id);
      const at = timestamp();
      await baseStore.savePlatformRecord('script_review', id, companyId,
        { scriptRevision: expectedRevision, actorId: req.masterAdmin.userId, at, reason }, review?.revision || 0);
      return { reviewedAt: at };
    });
  });
  route('post', '/companies/:companyId/agents/:agentId/versions/:versionId/publish', 'agents.publish', publishInput, async (req) => {
    const { companyId, agentId, versionId } = req.params;
    return change(req, { action: 'agents.published', companyId, resource: versionId, changes: { reason: req.validated.reason } },
      () => withSharedLineLease(baseStore, async () => {
        await verifiedPublishingStorage();
        await registry.refresh(true);
        workspaceEditable(registry, companyId);
        assertWorkspaceOperation(await registry.platformPolicy(companyId), 'aiCalling');
        const workspace = registry.storeFor(companyId);
        const [agent, version] = await Promise.all([exactAgent(workspace, agentId), exactVersion(workspace, agentId, versionId)]);
        if (agent.active === false || !agent.isDefault) throw platformError('Select the workspace’s active default agent for the shared line.', 409, 'AGENT_NOT_ROUTABLE');
        if (Number(version.revision || 1) !== req.validated.expectedRevision) throw platformError('The selected script has changed. Refresh and review it.', 409, 'SCRIPT_VERSION_CHANGED');
        const review = await baseStore.getPlatformRecord('script_review', `${companyId}:${agentId}:${versionId}`);
        if (review?.value.scriptRevision !== req.validated.expectedRevision) {
          throw platformError('Approve this exact script revision in Master Admin first.', 409, 'SCRIPT_REVIEW_REQUIRED');
        }
        return runInCompany(companyId, async () => {
          const result = await deployApprovedVersion({
            store, config, agentId, versionId, confirmDeploy: true, expectedRevision: req.validated.expectedRevision,
            approvedBy: req.masterAdmin.email, commitNotes: req.validated.reason, actor: req.masterAdmin
          });
          if (result.deploymentUpdated) await store.markCompanyLive({ scriptVersionId: versionId });
          return { published: true, version: publicVersion(result.version), verifiedLive: result.verifiedLive };
        });
      }));
  });

  route('get', '/numbers', 'numbers.view', null, async () => {
    await registry.refresh();
    const [registered, context, history, db] = await Promise.all([
      baseStore.listPlatformRecords('number'), getCompanyTelephonyContext(config, store, ownerCompanyId()),
      baseStore.listPlatformAudit({ actions: ['numbers.shared_reassigned', 'agents.live_script_changed', 'agents.published'], limit: 50 }),
      baseStore.verifyHealth()
    ]);
    const { status } = context;
    return {
      shared: {
        number: status.agentPhoneNumber, companyId: registry.liveCompanyId(),
        company: registry.get(registry.liveCompanyId())?.name || '', provider: 'Sarvam',
        status: status.verified && status.isPhoneMatched ? 'verified' : 'unverified',
        live: status.inboundActive, outboundReady: status.outboundReady && db.mode === 'mongodb' && db.verified === true && db.pingOk === true,
        verifiedAt: status.verifiedAt,
        history: history.filter((row) => row.result === 'success').map((row) => ({
          at: row.timestamp, companyId: row.companyId, action: row.action, reason: row.changes?.reason || ''
        }))
      },
      numbers: registered.map((row) => ({ ...row, company: registry.get(row.companyId)?.name || '' }))
    };
  });
  route('put', '/numbers', 'numbers.edit', schema.numberInput, async (req) => {
    const { number, companyId, expectedRevision, confirm, reason, ...next } = req.validated;
    if (number === await phone()) throw platformError('Use the shared line routing control for this number.', 409, 'NUMBER_CONFLICT');
    if (normalizeOutboundPhone(number) !== number) throw platformError('Enter a valid international number.', 400, 'NUMBER_INVALID');
    return change(req, { action: 'numbers.inventory_updated', companyId, resource: number, changes: { reason, status: next.status } },
      () => serializeRouting(async () => {
        await registry.refresh(true);
        const prior = await baseStore.getPlatformRecord('number', number);
        if (companyId) {
          workspaceEditable(registry, companyId);
          const policy = await registry.platformPolicy(companyId);
          const numbers = await baseStore.listPlatformRecords('number', { companyId });
          const alreadyHasNumber = registry.liveCompanyId() === companyId
            || numbers.some((item) => item.recordId !== number && item.value.status === 'registered');
          if (alreadyHasNumber && !policy.features.multipleNumbers && next.status === 'registered') {
            throw platformError('This workspace cannot have multiple number assignments.', 409, 'PLATFORM_FEATURE_DISABLED');
          }
        }
        const history = [...(prior?.value?.history || []), {
          at: timestamp(), companyId, previousCompanyId: prior?.companyId || '', status: next.status,
          actorId: req.masterAdmin.userId, reason
        }];
        return { number: await baseStore.savePlatformRecord('number', number, companyId,
          { number, ...next, history, providerVerified: false }, expectedRevision) };
      }));
  });
  route('post', '/numbers/shared/verify', 'numbers.execute', schema.confirmed, (req) => change(req, {
    action: 'numbers.shared_verified', resource: 'shared', changes: { reason: req.validated.reason }
  }, async () => {
    await verifiedPublishingStorage();
    const companyId = ownerCompanyId();
    const result = await runInCompany(companyId, async () => {
      const context = await getCompanyTelephonyContext(config, store, companyId);
      return testTelephonyConnection(context.providerConfig, context.settings, store);
    });
    return { verified: result.ok, inboundActive: result.inboundActive, outboundReady: result.outboundReady };
  }));
  route('post', '/numbers/shared/route', 'numbers.execute', sharedRouteInput, (req) => {
    const { companyId, versionId, reason } = req.validated;
    return change(req, { action: 'numbers.shared_reassigned', companyId, resource: versionId, changes: { reason } },
      () => withSharedLineLease(baseStore, async () => {
        await verifiedPublishingStorage();
        await registry.refresh(true);
        const company = workspaceEditable(registry, companyId);
        assertWorkspaceOperation(await registry.platformPolicy(companyId), 'aiCalling');
        const workspace = registry.storeFor(companyId);
        const agent = (await workspace.listAgents()).find((row) => row.isDefault && row.active !== false);
        if (!agent) throw platformError('Select a workspace with an active default agent.', 409, 'AGENT_NOT_ROUTABLE');
        const version = await exactVersion(workspace, agent.agentId, versionId);
        const appVersion = Number(version.sarvamAppVersion);
        if (!Number.isInteger(appVersion) || appVersion < 1 || version.lifecycleStatus !== 'live'
          || !inspectCompanyAgentIdentity({ company, agent, version }).ok) {
          throw platformError('Select a previously live version verified for this company and agent.', 409, 'SCRIPT_NOT_ROUTABLE');
        }
        return runInCompany(companyId, async () => {
          if ((await store.resolveProviderConfig(config)).providerAccountMode === 'customer_account') {
            throw platformError('Manage this company’s account deployment through its CRM publication.', 409, 'CUSTOMER_ACCOUNT_DEPLOYMENT');
          }
          const result = await rollbackDeploymentVersion({
            store, config, agentId: agent.agentId, targetVersionId: versionId, targetAppVersion: appVersion,
            confirmRollback: true, reason, approvedBy: req.masterAdmin.email, actor: req.masterAdmin
          });
          if (!result.deploymentUpdated) {
            throw platformError('This company does not own the selected inbound deployment.', 409, 'INBOUND_DEPLOYMENT_NOT_OWNED');
          }
          await registry.setLive(companyId, { scriptVersionId: versionId, claim: false });
          return { companyId, versionId, routed: true };
        });
      }));
  });

  route('get', '/campaigns', 'queues.view', null, async () => {
    const { workspaces } = await loadOverview();
    return {
      campaigns: workspaces.flatMap(({ company, campaigns, calls }) => campaigns.map((row) => publicCampaign(company, row, calls))),
      worker: summaryHealth()
    };
  });
  route('get', '/queues', 'queues.view', null, async () => {
    await registry.refresh();
    const groups = await mapWithConcurrency(registry.list().filter((company) => !company.archived), async (company) => {
      const workspace = registry.storeFor(company.companyId);
      const campaigns = (await workspace.listCampaigns()).filter((row) => !row.isSample && !row.isArchived);
      return mapWithConcurrency(campaigns, async (campaign) => {
        const items = await workspace.listQueueItems(campaign.campaignId);
        return {
          ...publicCampaign(company, campaign, []), queued: items.filter((row) => row.status === 'queued').length,
          active: items.filter((row) => row.status === 'in_progress').length,
          failed: items.filter((row) => row.status === 'failed').length,
          retry: items.filter((row) => row.status === 'queued' && Number(row.attempts) > 0).length
        };
      });
    });
    return { queues: groups.flat(), worker: summaryHealth() };
  });
  route('get', '/companies/:companyId/queues/:campaignId', 'queues.view', null, async (req) => {
    await registry.refresh();
    const { companyId, campaignId } = req.params;
    workspaceOrError(registry, companyId);
    const workspace = registry.storeFor(companyId);
    const campaign = await workspace.getCampaign(campaignId);
    if (!campaign || campaign.isSample) throw platformError('Campaign not found.', 404, 'CAMPAIGN_NOT_FOUND');
    const items = await workspace.listQueueItems(campaignId);
    return { items: items.slice(0, 250).map(({ itemId, status, attempts, lastAttemptAt, nextAttemptAt }) => ({
      itemId, status, attempts, lastAttemptAt, nextAttemptAt
    })), total: items.length };
  });
  route('post', '/companies/:companyId/queues/:campaignId', 'queues.execute', queueAction, (req) => {
    const { companyId, campaignId } = req.params;
    const { action, reason, itemId } = req.validated;
    return change(req, { action: `queues.${action}`, companyId, resource: campaignId, changes: { reason, itemId } }, async () => {
      await registry.refresh(true);
      workspaceEditable(registry, companyId);
      const workspace = registry.storeFor(companyId);
      const campaign = await workspace.getCampaign(campaignId);
      if (!campaign || campaign.isSample || campaign.isArchived) throw platformError('No operational campaign found.', 404, 'CAMPAIGN_NOT_FOUND');
      if (action === 'pause' && ['running', 'scheduled', 'paused'].includes(campaign.status)) {
        await workspace.updateCampaign(campaignId, { status: 'paused' });
        return { status: 'paused' };
      }
      if (action === 'cancel' && ['running', 'scheduled', 'paused', 'failed', 'cancelled'].includes(campaign.status)) {
        await runInCompany(companyId, () => queueManager.cancelCampaign(campaignId));
        return { status: 'cancelled' };
      }
      if (!['resume', 'retry'].includes(action) || campaign.status !== 'paused') {
        throw platformError('This action requires a paused campaign.', 409, 'QUEUE_ACTION_UNAVAILABLE');
      }
      assertWorkspaceOperation(await registry.platformPolicy(companyId), 'campaigns', 'aiCalling');
      return runInCompany(companyId, async () => {
        if (action === 'resume') {
          await verifiedPublishingStorage();
          const result = await queueManager.resumeCampaign(campaignId);
          return { status: result.campaign?.status || 'paused' };
        }
        const items = await workspace.listQueueItems(campaignId);
        const item = items.find((row) => row.itemId === itemId);
        const call = item?.callId ? await workspace.getCall(item.callId) : null;
        const attempts = Number(item?.attempts);
        if (item?.status !== 'failed' || !['busy', 'no_answer', 'unanswered', 'missed'].includes(call?.status)
          || !attempts || attempts > Number(campaign.maxRetries || 0)) {
          throw platformError('Only verified unanswered or busy attempts within the retry limit can retry.', 409, 'RETRY_NOT_ELIGIBLE');
        }
        const eligibility = await assessOutboundEligibility({ config, store, input: { leadId: item.leadId },
          actor: req.masterAdmin, callerPhone: await phone() });
        if (!eligibility.eligible || !eligibility.consentOnFile || eligibility.phone !== normalizeOutboundPhone(item.leadPhone)) {
          throw platformError('Current permission, destination or calling hours block this retry.', 409, 'RETRY_CONTACT_BLOCKED');
        }
        const updated = await workspace.retryPlatformQueueItem(itemId, campaignId, {
          status: 'queued', nextAttemptAt: timestamp(), errorReason: 'Approved retry is queued. Campaign is paused.'
        });
        if (!updated) throw platformError('The queue item changed. Refresh before retrying.', 409, 'QUEUE_ITEM_CHANGED');
        return { status: 'queued', campaignStatus: 'paused' };
      });
    });
  });

  route('get', '/backups', 'backups.view', null, async () => {
    const directory = baseStore.platformBackupDirectory();
    const files = await fs.readdir(directory).catch((error) => error.code === 'ENOENT' ? [] : Promise.reject(error));
    const names = files.filter((name) => /^workspace-\d{4}.*\.json$/.test(name)).sort().reverse().slice(0, 100);
    const backups = await mapWithConcurrency(names, async (name) => {
      const stat = await fs.lstat(path.join(directory, name)).catch(() => null);
      return stat?.isFile() ? { id: name, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() } : null;
    });
    return { backups: backups.filter(Boolean), restoreEnabled: false, scope: 'Workspace records snapshot' };
  });
  route('post', '/companies/:companyId/backup', 'backups.execute', schema.confirmed, (req) => {
    const { companyId } = req.params;
    return change(req, { action: 'backups.created', companyId, resource: companyId, changes: { reason: req.validated.reason } }, async () => {
      await registry.refresh(true);
      const company = workspaceOrError(registry, companyId);
      const workspace = registry.storeFor(companyId);
      if (config.isProd && workspace.getMode().mode !== 'mongodb') {
        throw platformError('The workspace primary database is unavailable.', 503, 'BACKUP_SOURCE_UNAVAILABLE');
      }
      const exportedAt = timestamp();
      const snapshot = await workspace.exportTenantDataSnapshot();
      const directory = baseStore.platformBackupDirectory();
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const id = `workspace-${exportedAt.replace(/[:.]/g, '-')}-${company.companyId}-${randomUUID().slice(0, 8)}.json`;
      const temporary = path.join(directory, `${id}.tmp`);
      try {
        await fs.writeFile(temporary, JSON.stringify({ companyId, name: company.name, exportedAt, snapshot }),
          { flag: 'wx', mode: 0o600 });
        await fs.rename(temporary, path.join(directory, id));
      } catch (error) {
        await fs.unlink(temporary).catch(() => {});
        throw error;
      }
      return { created: true, backup: { id, createdAt: exportedAt, source: workspace.getMode().mode } };
    });
  });
}
