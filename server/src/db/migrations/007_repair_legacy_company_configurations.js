import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { loadConfig } from '../../config/env.js';
import { createDataStore } from '../store.js';
import { createCompanyRegistry, createScopedStore, runInCompany, DEFAULT_COMPANY_ID } from '../companies.js';
import { CUSTOMER_ACCOUNT_RECORD_KIND, CUSTOMER_INTEGRATION_RECORD_KIND } from '../../services/customerAccounts.js';
import { inspectCompanyAgentIdentity } from '../../services/companyAgentIdentity.js';

export const MIGRATION_ID = '007_repair_legacy_company_configurations';
const MIGRATION_KIND = 'migration';
const DEFAULT_BACKUP_DIR = fileURLToPath(new URL('../../../data/backups', import.meta.url));
const nowIso = () => new Date().toISOString();

async function countHistoricalRecords(registry, companyIds) {
  const counts = {};
  for (const cid of companyIds) {
    const tenant = registry.storeFor(cid);
    const [calls, leads, customers, appointments, transcripts, recordings] = await Promise.all([
      tenant.listCalls({ includeSample: true }).catch(() => []),
      tenant.listLeads({ includeSample: true }).catch(() => []),
      tenant.listCustomers({ includeSample: true }).catch(() => []),
      tenant.listAppointments({ includeSample: true }).catch(() => []),
      tenant.listTranscripts ? tenant.listTranscripts().catch(() => []) : Promise.resolve([]),
      tenant.listRecordings ? tenant.listRecordings().catch(() => []) : Promise.resolve([])
    ]);
    counts[cid] = {
      calls: calls.length,
      leads: leads.length,
      customers: customers.length,
      appointments: appointments.length,
      transcripts: transcripts.length,
      recordings: recordings.length
    };
  }
  return counts;
}

function isLegacyVoiceSnapshot(voiceStatus, sharedAppId, sharedDeploymentId, sharedPhone) {
  if (!voiceStatus || typeof voiceStatus !== 'object' || Object.keys(voiceStatus).length === 0) return false;
  if (sharedAppId && voiceStatus.appId && voiceStatus.appId !== sharedAppId) return true;
  if (sharedDeploymentId && voiceStatus.deploymentId && voiceStatus.deploymentId !== sharedDeploymentId) return true;
  if (sharedPhone && voiceStatus.agentPhoneNumber && voiceStatus.agentPhoneNumber !== sharedPhone) return true;
  return false;
}

/**
 * Dry-run planner for migration 007.
 * Audits every company without writing anything, never fabricates Sarvam app versions,
 * and never copies scripts across companies.
 */
export async function planLegacyCompanyRepair({ baseStore, registry, targetAccountId = '' } = {}) {
  await registry.refresh(true);
  const settings = await baseStore.getSettings();
  const resolvedAccountId = String(targetAccountId || registry.config?.sarvamCustomerAccountId || '').trim();
  const integrationRow = resolvedAccountId
    ? await baseStore.getPlatformRecord(CUSTOMER_INTEGRATION_RECORD_KIND, resolvedAccountId)
    : null;
  const sharedVoice = integrationRow?.value?.voiceConfiguration || {};
  const sharedAppId = String(sharedVoice.appId || registry.config?.samvaadExpectedAppId || '').trim();
  const sharedDeploymentId = String(sharedVoice.deploymentId || registry.config?.samvaadExpectedDeploymentId || '').trim();
  const sharedOrgId = String(sharedVoice.orgId || registry.config?.sarvamOrgId || '').trim();
  const sharedWorkspaceId = String(sharedVoice.workspaceId || registry.config?.sarvamWorkspaceId || '').trim();
  const sharedPhone = String(sharedVoice.callingNumber || registry.config?.sarvamAgentPhoneNumber || '').trim();

  if (!sharedAppId || !sharedDeploymentId || !sharedOrgId || !sharedWorkspaceId) {
    throw new Error('Cannot plan migration 007: active shared Sarvam account voiceConfiguration is incomplete.');
  }

  const companyIds = registry.companyIds();
  const preCounts = await countHistoricalRecords(registry, companyIds);
  const actions = {
    clearRootVoiceStatus: isLegacyVoiceSnapshot(settings.sarvamVoiceStatus, sharedAppId, sharedDeploymentId, sharedPhone),
    companySettingsToClean: [],
    companyProviderToStandardize: [],
    companyAccountToAlign: [],
    scriptVerificationsToClear: [],
    duplicateCallScriptsToArchive: [],
    manualReviewFindings: []
  };

  const backupPayload = {
    capturedAt: nowIso(),
    migrationId: MIGRATION_ID,
    sharedAccount: {
      accountId: resolvedAccountId,
      orgId: sharedOrgId,
      workspaceId: sharedWorkspaceId,
      appId: sharedAppId,
      deploymentId: sharedDeploymentId,
      callingNumber: sharedPhone
    },
    preCounts,
    rootSarvamVoiceStatus: settings.sarvamVoiceStatus || null,
    defaultCompany: settings.defaultCompany || null,
    companies: settings.companies || [],
    affectedScriptVersions: [],
    affectedCallScripts: []
  };

  for (const cid of companyIds) {
    const rec = registry.getRecord(cid);
    const tenant = registry.storeFor(cid);
    if (!rec) continue;

    if (resolvedAccountId && rec.accountId !== resolvedAccountId) {
      actions.companyAccountToAlign.push({ companyId: cid, name: rec.name, from: rec.accountId || '', to: resolvedAccountId });
    }
    if (rec.profile?.provider && typeof rec.profile.provider === 'object' && Object.keys(rec.profile.provider).length > 0) {
      actions.companyProviderToStandardize.push({ companyId: cid, name: rec.name, oldProvider: rec.profile.provider });
    }
    if (isLegacyVoiceSnapshot(rec.settings?.sarvamVoiceStatus, sharedAppId, sharedDeploymentId, sharedPhone)) {
      actions.companySettingsToClean.push({
        companyId: cid,
        name: rec.name,
        staleAppId: rec.settings.sarvamVoiceStatus.appId || '',
        staleDeploymentId: rec.settings.sarvamVoiceStatus.deploymentId || '',
        stalePhone: rec.settings.sarvamVoiceStatus.agentPhoneNumber || ''
      });
    }

    const agents = await tenant.listAgents().catch(() => []);
    for (const agent of agents) {
      const versions = await tenant.listScriptVersions(agent.agentId).catch(() => []);
      for (const v of versions) {
        const ws = v.sarvamWorkspaceVerification;
        const appMismatch = Boolean(v.sarvamAppId && v.sarvamAppId !== sharedAppId);
        if (ws?.verified === true && (appMismatch || ws.appId !== sharedAppId || ws.orgId !== sharedOrgId || ws.workspaceId !== sharedWorkspaceId)) {
          actions.scriptVerificationsToClear.push({
            companyId: cid,
            companyName: rec.name,
            agentId: agent.agentId,
            versionId: v.versionId,
            versionNumber: v.versionNumber,
            legacyAppId: v.sarvamAppId || '',
            legacyAppVersion: v.sarvamAppVersion ?? null,
            sharedAppId,
            previousSource: ws.source || ''
          });
          backupPayload.affectedScriptVersions.push({ companyId: cid, version: v });
        }
      }

      if (agent.active !== false && agent.isDefault) {
        const liveVersion = versions
          .filter((v) => v.lifecycleStatus === 'live')
          .sort((a, b) => (Number(b.versionNumber) || 0) - (Number(a.versionNumber) || 0))[0] || null;
        if (liveVersion) {
          const identity = inspectCompanyAgentIdentity({
            company: {
              companyId: cid,
              name: rec.name,
              agentName: rec.agentName,
              identityAliases: rec.identityAliases || rec.profile?.identityAliases || []
            },
            agent,
            version: liveVersion
          });
          if (!identity.ok) {
            actions.manualReviewFindings.push({
              companyId: cid,
              companyName: rec.name,
              type: 'assistant_identity_mismatch',
              expectedAssistantName: identity.expected.assistantName,
              actualAssistantName: identity.actual.assistantName,
              greetingAssistantMismatch: identity.greetingAssistantMismatch,
              reasons: identity.reasons
            });
          }
          if (liveVersion.sarvamAppId && liveVersion.sarvamAppId !== sharedAppId) {
            actions.manualReviewFindings.push({
              companyId: cid,
              companyName: rec.name,
              type: 'requires_republish_to_shared_app',
              versionId: liveVersion.versionId,
              legacyAppId: liveVersion.sarvamAppId,
              legacyAppVersion: liveVersion.sarvamAppVersion ?? null,
              sharedAppId
            });
          }
        }
      }
    }

    // Detect duplicate active default callScripts: archive only unlinked auto-restored duplicates
    // when another active default callScript exists with a real linkedVersionId.
    const callScripts = typeof tenant.listCallScripts === 'function' ? await tenant.listCallScripts().catch(() => []) : [];
    const activeDefaults = callScripts.filter((s) => s && s.status === 'active' && s.isDefault);
    if (activeDefaults.length > 1) {
      const hasLinkedDefault = activeDefaults.some((s) => Boolean(String(s.linkedVersionId || '').trim()));
      if (hasLinkedDefault) {
        for (const dup of activeDefaults) {
          const isUnlinkedAutoRestored = !String(dup.linkedVersionId || '').trim()
            && /restored automatically/i.test(String(dup.notes || ''));
          if (isUnlinkedAutoRestored) {
            actions.duplicateCallScriptsToArchive.push({
              companyId: cid,
              companyName: rec.name,
              scriptId: dup.scriptId,
              name: dup.name,
              publishedVersion: dup.publishedVersion ?? null,
              reason: 'Unlinked auto-restored duplicate active default callScript'
            });
            backupPayload.affectedCallScripts.push({ companyId: cid, callScript: dup });
          }
        }
      }
    }

    // Check PR Sparkz / generic greeting naming mismatch against company name (report only — never rewrite script silently)
    const activeAgent = agents.find((a) => a.isDefault && a.active !== false) || agents.find((a) => a.active !== false);
    if (activeAgent && /main\s+[A-Za-z]+\s*,\s*Sumit\s+se\s+baat\s+kar/i.test(String(activeAgent.outboundGreeting || ''))) {
      actions.manualReviewFindings.push({
        companyId: cid,
        companyName: rec.name,
        type: 'greeting_company_phrase_review',
        detail: `Outbound greeting says "Sumit" instead of "${rec.name}". Update intentionally in AI Assistant before republishing.`
      });
    }
  }

  const totalChanges =
    Number(actions.clearRootVoiceStatus) +
    actions.companySettingsToClean.length +
    actions.companyProviderToStandardize.length +
    actions.companyAccountToAlign.length +
    actions.scriptVerificationsToClear.length +
    actions.duplicateCallScriptsToArchive.length;

  return {
    migrationId: MIGRATION_ID,
    sharedAccount: backupPayload.sharedAccount,
    preCounts,
    actions,
    totalChanges,
    backupPayload
  };
}

/**
 * Applies migration 007 with a full backup, idempotent execution, and post-migration
 * historical record count verification.
 */
export async function applyLegacyCompanyRepair({
  baseStore,
  registry,
  targetAccountId = '',
  backupDir = DEFAULT_BACKUP_DIR,
  dryRun = true,
  now = new Date()
} = {}) {
  const plan = await planLegacyCompanyRepair({ baseStore, registry, targetAccountId });
  if (dryRun) return { applied: false, dryRun: true, ...plan };

  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `migration-007-${stamp}.json`);
  if (plan.totalChanges > 0) {
    await fs.mkdir(backupDir, { recursive: true });
    await fs.writeFile(backupPath, JSON.stringify(plan.backupPayload, null, 2), 'utf8');
  }

  // 1. Clear stale root platformsettings.sarvamVoiceStatus (never touches acct integration record)
  if (plan.actions.clearRootVoiceStatus) {
    await baseStore.updateSettings({ clearSarvamVoiceStatus: true });
  }

  // 2. Clean stale per-company settings.sarvamVoiceStatus, align accountId, clear legacy profile.provider
  const needsCompanyPatch = new Set([
    ...plan.actions.companySettingsToClean.map((x) => x.companyId),
    ...plan.actions.companyAccountToAlign.map((x) => x.companyId),
    ...plan.actions.companyProviderToStandardize.map((x) => x.companyId)
  ]);
  for (const cid of needsCompanyPatch) {
    await registry.patchRecord(cid, (rec) => {
      const next = {};
      if (plan.actions.companySettingsToClean.some((x) => x.companyId === cid)) {
        next.settings = { ...(rec.settings || {}), sarvamVoiceStatus: {} };
      }
      const alignEntry = plan.actions.companyAccountToAlign.find((x) => x.companyId === cid);
      if (alignEntry) {
        next.accountId = alignEntry.to;
      }
      if (plan.actions.companyProviderToStandardize.some((x) => x.companyId === cid)) {
        next.profile = { ...(rec.profile || {}), provider: null };
      }
      return next;
    });
    if (cid === DEFAULT_COMPANY_ID) {
      const fresh = await baseStore.getSettings();
      const defPatch = { ...(fresh.defaultCompany || {}) };
      if (plan.actions.companySettingsToClean.some((x) => x.companyId === cid)) {
        defPatch.settings = { ...(defPatch.settings || {}), sarvamVoiceStatus: {} };
      }
      const alignEntry = plan.actions.companyAccountToAlign.find((x) => x.companyId === cid);
      if (alignEntry) defPatch.accountId = alignEntry.to;
      if (plan.actions.companyProviderToStandardize.some((x) => x.companyId === cid)) {
        defPatch.profile = { ...(defPatch.profile || {}), provider: null };
      }
      await baseStore.updateSettings({ defaultCompany: defPatch });
    }
  }

  // 3. Ensure aligned companies are listed in customer_account.companyIds
  if (plan.sharedAccount.accountId && plan.actions.companyAccountToAlign.length > 0 && typeof baseStore.getPlatformRecord === 'function') {
    const acctRow = await baseStore.getPlatformRecord(CUSTOMER_ACCOUNT_RECORD_KIND, plan.sharedAccount.accountId);
    if (acctRow?.value) {
      const merged = [...new Set([...(acctRow.value.companyIds || []), ...plan.actions.companyAccountToAlign.map((x) => x.companyId)])];
      await baseStore.savePlatformRecord(CUSTOMER_ACCOUNT_RECORD_KIND, plan.sharedAccount.accountId, '', {
        ...acctRow.value,
        companyIds: merged,
        updatedAt: now.toISOString()
      }, acctRow.revision);
    }
  }

  // 4. Clear bogus sarvamWorkspaceVerification from legacy-app script versions (preserving historical app/version fields!)
  for (const item of plan.actions.scriptVerificationsToClear) {
    const tenant = registry.storeFor(item.companyId);
    await tenant.updateScriptVersion(item.versionId, {
      sarvamWorkspaceVerification: {
        verified: false,
        appId: item.legacyAppId,
        appVersion: item.legacyAppVersion,
        orgId: plan.sharedAccount.orgId,
        workspaceId: plan.sharedAccount.workspaceId,
        expectedAppId: plan.sharedAccount.appId,
        checkedAt: now.toISOString(),
        source: 'migration_007_legacy_app_mismatch',
        error: `Legacy Sarvam app ${item.legacyAppId} does not exist in connected shared workspace (${plan.sharedAccount.appId}). Republish this script to activate calling.`
      }
    });
  }

  // 5. Archive unlinked auto-restored duplicate active default callScripts (non-destructive)
  for (const dup of plan.actions.duplicateCallScriptsToArchive) {
    const tenant = registry.storeFor(dup.companyId);
    if (typeof tenant.updateCallScript === 'function') {
      await tenant.updateCallScript(dup.scriptId, {
        status: 'archived',
        isDefault: false,
        notes: `${dup.reason} — archived non-destructively by migration ${MIGRATION_ID} on ${now.toISOString()}.`
      });
    }
  }

  await registry.refresh(true);
  const postCounts = await countHistoricalRecords(registry, registry.companyIds());
  for (const [cid, before] of Object.entries(plan.preCounts)) {
    const after = postCounts[cid] || {};
    for (const key of Object.keys(before)) {
      if (Number(after[key]) !== Number(before[key])) {
        throw new Error(`Safety check failed in ${cid}: ${key} count changed from ${before[key]} to ${after[key]}.`);
      }
    }
  }

  if (typeof baseStore.savePlatformRecord === 'function') {
    const existingLedger = await baseStore.getPlatformRecord(MIGRATION_KIND, MIGRATION_ID).catch(() => null);
    await baseStore.savePlatformRecord(MIGRATION_KIND, MIGRATION_ID, '', {
      migrationId: MIGRATION_ID,
      appliedAt: now.toISOString(),
      backupPath: plan.totalChanges > 0 ? backupPath : (existingLedger?.value?.backupPath || ''),
      totalChanges: plan.totalChanges,
      preCounts: plan.preCounts,
      postCounts,
      actionsApplied: plan.actions,
      manualReviewFindings: plan.actions.manualReviewFindings
    }, existingLedger?.revision || 0);
  }

  return {
    applied: true,
    dryRun: false,
    backupPath: plan.totalChanges > 0 ? backupPath : '',
    postCounts,
    ...plan
  };
}

const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectCli) {
  dotenv.config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)) });
  const apply = process.argv.includes('--apply');
  const config = loadConfig();
  const baseStore = await createDataStore(config, { deferInitialConnect: false });
  const registry = createCompanyRegistry({ config, baseStore });
  await registry.refresh(true);
  const result = await applyLegacyCompanyRepair({ baseStore, registry, dryRun: !apply });
  console.log(JSON.stringify({
    migrationId: result.migrationId,
    dryRun: result.dryRun,
    applied: result.applied,
    backupPath: result.backupPath || '',
    totalChanges: result.totalChanges,
    sharedAccount: result.sharedAccount,
    actions: result.actions,
    preCounts: result.preCounts,
    ...(result.postCounts ? { postCounts: result.postCounts } : {})
  }, null, 2));
  process.exit(0);
}
