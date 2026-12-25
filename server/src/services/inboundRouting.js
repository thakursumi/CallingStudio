import { normalizePhoneNumber, phonesMatch } from '../utils/phone.js';
import {
  CUSTOMER_INTEGRATION_RECORD_KIND,
  LEGACY_CUSTOMER_ACCOUNT_ID,
  openCustomerIntegration
} from './customerAccounts.js';
import { inspectCompanyAgentIdentity } from './companyAgentIdentity.js';
import { isVerifiedPublishedCompanyVersion } from './publishedCompanyScript.js';
import { formatScriptDisplayStatus } from './providerAppMigration.js';
import { fetchSarvamDeploymentDetails, updateSarvamDeploymentVersion } from './samvaad.js';
import { withSharedLineLease, leaseOptionsForProviderConfig } from './sharedLineLease.js';
import { writePlatformAudit } from './platformAudit.js';
import { platformError } from './platformPolicy.js';

export const INBOUND_ROUTE_KIND = 'inbound_calling_route';
export const DEFAULT_INBOUND_ROUTE_ID = 'shared-default';

export function routeIdForPhone(phone = '') {
  const normalized = normalizePhoneNumber(phone);
  return normalized ? `phone:${normalized}` : DEFAULT_INBOUND_ROUTE_ID;
}

function extractDeploymentPhones(deployment = {}) {
  const connectionConfigs = Array.isArray(deployment.connection_configs)
    ? deployment.connection_configs
    : Array.isArray(deployment.connection_config)
      ? deployment.connection_config
      : Array.isArray(deployment.connections)
        ? deployment.connections
        : (deployment.connection_config && typeof deployment.connection_config === 'object')
          ? [deployment.connection_config]
          : [];
  const topPhones = Array.isArray(deployment.phone_numbers) ? deployment.phone_numbers : [];
  const connPhones = connectionConfigs.flatMap((c) => {
    const arr = Array.isArray(c?.phone_numbers) ? c.phone_numbers : [];
    const one = c?.phone_number || c?.agent_phone_number ? [c.phone_number || c.agent_phone_number] : [];
    return [...arr, ...one];
  });
  const singlePhone = deployment.phone_number || deployment.agent_phone_number
    ? [deployment.phone_number || deployment.agent_phone_number]
    : [];
  return [...new Set([...topPhones, ...connPhones, ...singlePhone].map((p) => String(p || '').trim()).filter(Boolean))];
}

function deploymentMatchesPhone(deployment = {}, expectedPhone = '') {
  const target = String(expectedPhone || '').trim();
  if (!target) return false;
  return extractDeploymentPhones(deployment).some((p) => phonesMatch(p, target));
}

function isMongoReady(config, dbHealth) {
  if (!config?.mongodbUri || config?.isTest || config?.nodeEnv === 'test') return true;
  return Boolean(dbHealth && dbHealth.mode === 'mongodb' && dbHealth.verified !== false && dbHealth.pingOk !== false);
}

/**
 * Resolves the installation's shared Sarvam deployment context WITHOUT leaking secrets.
 * Prefers an encrypted customer_account_integration record that owns the active deployment,
 * falling back to environment-configured shared credentials when present.
 */
export async function resolveSharedSarvamContext({ config, baseStore, registry = null } = {}) {
  const credentialKey = config?.providerCredentialsKey || config?.jwtSecret || '';
  const rows = typeof baseStore?.listPlatformRecords === 'function'
    ? await baseStore.listPlatformRecords(CUSTOMER_INTEGRATION_RECORD_KIND).catch(() => [])
    : [];

  let chosenRow = null;
  const preferredAccountId = String(config?.sarvamCustomerAccountId || '').trim();
  if (preferredAccountId) {
    const exact = rows.find((r) => r.recordId === preferredAccountId);
    if (exact?.value?.voiceConfiguration?.deploymentId) chosenRow = exact;
  }
  if (!chosenRow) {
    chosenRow = rows.find((r) => r.value?.voiceConfiguration?.deploymentId && (r.value?.voiceApiKey || r.value?.voiceApiKeyEncrypted)) || null;
  }

  if (chosenRow) {
    const opened = openCustomerIntegration(chosenRow.value, credentialKey) || chosenRow.value || {};
    const voice = opened.voiceConfiguration || {};
    const envMatches = Boolean(config?.samvaadExpectedDeploymentId && voice.deploymentId === config.samvaadExpectedDeploymentId);
    const apiKey = opened.voiceApiKey || (envMatches ? (config?.samvaadApiKey || config?.sarvamAnalyticsApiKey || '') : '');
    const callingNumber = String(voice.callingNumber || (envMatches ? config?.sarvamAgentPhoneNumber : '') || '').trim();
    return {
      connectionSource: opened.voiceApiKey ? 'customer_account' : (apiKey ? 'installation_shared' : 'unconfigured'),
      accountId: chosenRow.recordId,
      recordRevision: chosenRow.revision || 0,
      rawRecordValue: chosenRow.value || {},
      hasCredentials: Boolean(apiKey && (voice.orgId || config?.sarvamOrgId) && (voice.workspaceId || config?.sarvamWorkspaceId) && voice.deploymentId),
      apiKey,
      orgId: String(voice.orgId || (envMatches ? config?.sarvamOrgId : '') || '').trim(),
      workspaceId: String(voice.workspaceId || (envMatches ? config?.sarvamWorkspaceId : '') || '').trim(),
      appId: String(voice.appId || (envMatches ? config?.samvaadExpectedAppId : '') || '').trim(),
      deploymentId: String(voice.deploymentId || '').trim(),
      deploymentName: String(voice.deploymentName || '').trim(),
      connectionId: String(voice.connectionId || (envMatches ? config?.sarvamConnectionId : '') || '').trim(),
      callingNumber,
      configuredAppVersion: Number.isInteger(Number(voice.appVersion)) ? Number(voice.appVersion) : (config?.sarvamAppVersion ?? null),
      deploymentOwnerCompanyId: String(voice.deploymentOwnerCompanyId || '').trim(),
      mcpStatus: String(opened.sarvamMcpAuth?.status || 'disconnected'),
      mcpLastError: String(opened.sarvamMcpAuth?.lastError || ''),
      lastVerifiedAt: String(opened.lastVerifiedAt || ''),
      registryCount: registry ? registry.list().filter((c) => !c.archived).length : 0
    };
  }

  const envApiKey = config?.samvaadApiKey || config?.sarvamAnalyticsApiKey || '';
  const envCallingNumber = String(config?.sarvamAgentPhoneNumber || config?.telephonyCallerId || '').trim();
  const envDeploymentId = String(config?.samvaadExpectedDeploymentId || '').trim();
  return {
    connectionSource: envApiKey && envDeploymentId ? 'environment' : 'none',
    accountId: preferredAccountId || LEGACY_CUSTOMER_ACCOUNT_ID,
    recordRevision: 0,
    rawRecordValue: null,
    hasCredentials: Boolean(envApiKey && config?.sarvamOrgId && config?.sarvamWorkspaceId && envDeploymentId),
    apiKey: envApiKey,
    orgId: String(config?.sarvamOrgId || '').trim(),
    workspaceId: String(config?.sarvamWorkspaceId || '').trim(),
    appId: String(config?.samvaadExpectedAppId || '').trim(),
    deploymentId: envDeploymentId,
    deploymentName: '',
    connectionId: String(config?.sarvamConnectionId || '').trim(),
    callingNumber: envCallingNumber,
    configuredAppVersion: config?.sarvamAppVersion ?? null,
    deploymentOwnerCompanyId: '',
    mcpStatus: 'disconnected',
    mcpLastError: '',
    lastVerifiedAt: '',
    registryCount: registry ? registry.list().filter((c) => !c.archived).length : 0
  };
}

/**
 * Finds the best safe published script version for one company's active default agent.
 * Never approves draft/archived scripts or scripts with mismatched company/assistant identity.
 */
export async function resolveCompanyInboundScript({ store, company, sharedAppId = '', sharedOrgId = '', sharedWorkspaceId = '' } = {}) {
  if (!store || !company) {
    return {
      eligible: false,
      reasonCode: 'COMPANY_UNAVAILABLE',
      reason: 'Company workspace is unavailable.',
      blockers: [{ code: 'COMPANY_UNAVAILABLE', message: 'Company workspace is unavailable.' }],
      blockerCodes: ['COMPANY_UNAVAILABLE'],
      agent: null,
      version: null,
      appVersion: null,
      assistantName: '',
      scriptLabel: '',
      scriptDisplayStatus: 'Not Published',
      appIdMismatch: false
    };
  }
  const agents = typeof store.listAgents === 'function' ? await store.listAgents().catch(() => []) : [];
  const activeAgents = (Array.isArray(agents) ? agents : []).filter((a) => a && a.active !== false);
  const agent = activeAgents.find((a) => a.isDefault) || activeAgents[0] || null;
  if (!agent) {
    const msg = `${company.name} does not have an active AI assistant yet.`;
    return {
      eligible: false,
      reasonCode: 'ACTIVE_AGENT_REQUIRED',
      reason: msg,
      blockers: [{ code: 'ACTIVE_AGENT_REQUIRED', message: msg }],
      blockerCodes: ['ACTIVE_AGENT_REQUIRED'],
      agent: null,
      version: null,
      appVersion: null,
      assistantName: String(company.agentName || ''),
      scriptLabel: '',
      scriptDisplayStatus: 'Not Published',
      appIdMismatch: false
    };
  }

  const versions = typeof store.listScriptVersions === 'function'
    ? await store.listScriptVersions(agent.agentId).catch(() => [])
    : [];
  const rankVersions = (a, b) => {
    const aVerified = isVerifiedPublishedCompanyVersion(a) ? 1 : 0;
    const bVerified = isVerifiedPublishedCompanyVersion(b) ? 1 : 0;
    if (bVerified !== aVerified) return bVerified - aVerified;
    const aLive = a.lifecycleStatus === 'live' ? 1 : 0;
    const bLive = b.lifecycleStatus === 'live' ? 1 : 0;
    if (bLive !== aLive) return bLive - aLive;
    return (Number(b.versionNumber) || 0) - (Number(a.versionNumber) || 0)
      || (Number(b.sarvamAppVersion) || 0) - (Number(a.sarvamAppVersion) || 0);
  };
  const committedCandidates = (Array.isArray(versions) ? versions : [])
    .filter((v) => v && Number.isInteger(Number(v.sarvamAppVersion)) && Number(v.sarvamAppVersion) >= 1)
    .filter((v) => ['live', 'tested', 'committed'].includes(String(v.lifecycleStatus || '')))
    .sort(rankVersions);

  const identityValidCandidates = committedCandidates.filter(
    (v) => inspectCompanyAgentIdentity({ company, agent, version: v }).ok
  );

  // Prefer an identity-valid version matching the shared Sarvam appId when available
  const matchingApp = sharedAppId
    ? identityValidCandidates.find((v) => !v.sarvamAppId || v.sarvamAppId === sharedAppId)
    : null;
  const chosen = matchingApp || identityValidCandidates[0] || null;

  if (!chosen) {
    // Inspect the best published candidate even if identity failed so we report BOTH
    // ASSISTANT_IDENTITY_MISMATCH and SCRIPT_APP_MISMATCH instead of hiding them behind PUBLICATION_REQUIRED.
    const fallbackCandidate = committedCandidates[0] || null;
    const blockers = [];
    if (fallbackCandidate) {
      const idCheck = inspectCompanyAgentIdentity({ company, agent, version: fallbackCandidate });
      if (!idCheck.ok) {
        blockers.push({ code: 'ASSISTANT_IDENTITY_MISMATCH', message: idCheck.reasons.join(' ') });
      }
      if (sharedAppId && fallbackCandidate.sarvamAppId && fallbackCandidate.sarvamAppId !== sharedAppId) {
        blockers.push({
          code: 'SCRIPT_APP_MISMATCH',
          message: `${company.name}'s latest published script (${fallbackCandidate.sarvamAppId} v${fallbackCandidate.sarvamAppVersion}) does not belong to connected shared app ${sharedAppId}. Republication required.`
        });
      }
      if (fallbackCandidate.sarvamWorkspaceVerification?.verified === false) {
        blockers.push({
          code: 'PROVIDER_VERIFICATION_REQUIRED',
          message: `Published version ${fallbackCandidate.versionId} is not verified in the connected Sarvam workspace.`
        });
      }
    }
    blockers.push({
      code: 'PUBLICATION_REQUIRED',
      message: `${company.name} has no published script version matching ${company.name} / ${company.agentName || agent.assistantName || 'assistant'} on the connected Sarvam app. Publish a new script version in AI Assistant.`
    });

    const primaryBlocker = blockers[0];
    const hasAppMismatch = blockers.some((b) => b.code === 'SCRIPT_APP_MISMATCH');
    return {
      eligible: false,
      reasonCode: primaryBlocker.code,
      reason: blockers.map((b) => b.message).join(' '),
      blockers,
      blockerCodes: blockers.map((b) => b.code),
      agent,
      version: null,
      legacyVersion: fallbackCandidate,
      appVersion: null,
      assistantName: String(company.agentName || agent.assistantName || agent.name || ''),
      scriptLabel: fallbackCandidate ? String(fallbackCandidate.label || `v${fallbackCandidate.versionNumber || fallbackCandidate.sarvamAppVersion}`) : '',
      scriptDisplayStatus: formatScriptDisplayStatus(fallbackCandidate, { sharedAppId, sharedOrgId, sharedWorkspaceId }),
      appIdMismatch: hasAppMismatch
    };
  }

  const appIdMismatch = Boolean(sharedAppId && chosen.sarvamAppId && chosen.sarvamAppId !== sharedAppId);
  const needsVerification = Boolean(
    chosen.sarvamWorkspaceVerification?.verified === false
    || (sharedOrgId && sharedWorkspaceId && chosen.sarvamWorkspaceVerification && (
      chosen.sarvamWorkspaceVerification.orgId !== sharedOrgId
      || chosen.sarvamWorkspaceVerification.workspaceId !== sharedWorkspaceId
    ))
  );
  const blockers = [];
  if (appIdMismatch) {
    blockers.push({
      code: 'SCRIPT_APP_MISMATCH',
      message: `${company.name}'s published script belongs to Sarvam app ${chosen.sarvamAppId}, not the connected shared app ${sharedAppId}. Publish it to the connected Sarvam account before setting it as default.`
    });
  }
  if (needsVerification) {
    blockers.push({
      code: 'PROVIDER_VERIFICATION_REQUIRED',
      message: `Published version ${chosen.versionId} (app v${chosen.sarvamAppVersion}) has not been verified in the connected Sarvam workspace.`
    });
  }

  const displayStatus = formatScriptDisplayStatus(chosen, { sharedAppId, sharedOrgId, sharedWorkspaceId });
  return {
    eligible: blockers.length === 0,
    reasonCode: blockers[0]?.code || '',
    reason: blockers.map((b) => b.message).join(' '),
    blockers,
    blockerCodes: blockers.map((b) => b.code),
    agent,
    version: chosen,
    appVersion: Number(chosen.sarvamAppVersion),
    assistantName: String(chosen.editedConfig?.assistantName || company.agentName || agent.assistantName || agent.name || ''),
    scriptLabel: String(chosen.label || `v${chosen.versionNumber || chosen.sarvamAppVersion}`),
    scriptDisplayStatus: displayStatus,
    scriptNumber: Number(chosen.versionNumber || chosen.sarvamAppVersion),
    appIdMismatch
  };
}

/**
 * Loads the persisted inbound_calling_route record from MongoDB (never localStorage).
 */
export async function loadInboundRouteRecord(baseStore, callingNumber = '') {
  if (typeof baseStore?.getPlatformRecord !== 'function') return null;
  if (callingNumber) {
    const byPhone = await baseStore.getPlatformRecord(INBOUND_ROUTE_KIND, routeIdForPhone(callingNumber)).catch(() => null);
    if (byPhone?.value?.defaultCompanyId) return byPhone;
  }
  const list = typeof baseStore.listPlatformRecords === 'function'
    ? await baseStore.listPlatformRecords(INBOUND_ROUTE_KIND).catch(() => [])
    : [];
  if (list.length === 1 && list[0]?.value?.defaultCompanyId) return list[0];
  if (callingNumber) {
    const matched = list.find((r) => phonesMatch(r?.value?.callingNumber, callingNumber));
    if (matched?.value?.defaultCompanyId) return matched;
  }
  const fallback = await baseStore.getPlatformRecord(INBOUND_ROUTE_KIND, DEFAULT_INBOUND_ROUTE_ID).catch(() => null);
  return fallback?.value?.defaultCompanyId ? fallback : null;
}

/**
 * Fast resolver used by webhook / on_start routing: returns the immutable company ID
 * configured as the Default Incoming Call Company for a verified calling number or deployment.
 */
export async function resolveDefaultInboundCompanyId({ baseStore, callingNumber = '', deploymentId = '', appId = '', registry = null } = {}) {
  if (typeof baseStore?.listPlatformRecords !== 'function') return '';
  const rows = await baseStore.listPlatformRecords(INBOUND_ROUTE_KIND).catch(() => []);
  if (!rows.length) return '';

  const isUsable = (cid) => {
    if (!cid) return false;
    if (!registry) return true;
    const rec = registry.getRecord(cid);
    return Boolean(rec && !registry.isArchived(cid) && rec.platformStatus !== 'suspended');
  };

  if (callingNumber) {
    const byPhone = rows.find((r) => phonesMatch(r.value?.callingNumber, callingNumber) && isUsable(r.value?.defaultCompanyId));
    if (byPhone) return byPhone.value.defaultCompanyId;
  }
  if (deploymentId) {
    const byDep = rows.find((r) => r.value?.deploymentId === deploymentId
      && (!appId || !r.value?.appId || r.value.appId === appId)
      && isUsable(r.value?.defaultCompanyId));
    if (byDep) return byDep.value.defaultCompanyId;
  }
  if (appId) {
    const byApp = rows.find((r) => r.value?.appId === appId && isUsable(r.value?.defaultCompanyId));
    if (byApp) return byApp.value.defaultCompanyId;
  }
  return '';
}

/**
 * Computes honest, live-verified Inbound Call Routing status for every active company.
 */
export async function getInboundRoutingStatus({
  config,
  baseStore,
  registry,
  verifyWithProvider = false,
  fetchDeploymentFn = fetchSarvamDeploymentDetails
} = {}) {
  await registry.refresh();
  const dbHealth = baseStore.verifyHealth ? await baseStore.verifyHealth() : baseStore.getMode();
  const dbReady = isMongoReady(config, dbHealth);
  const shared = await resolveSharedSarvamContext({ config, baseStore, registry });
  const savedRouteRecord = await loadInboundRouteRecord(baseStore, shared.callingNumber);
  const savedRoute = savedRouteRecord?.value || null;
  const globalSettings = await baseStore.getSettings?.().catch(() => ({})) || {};

  // Live read-only provider verification when requested
  let liveProvider = {
    verified: false,
    reachable: false,
    appVersion: null,
    deploymentStatus: '',
    phoneMatched: false,
    webhookUrl: null,
    checkedAt: '',
    error: ''
  };

  if (verifyWithProvider && shared.hasCredentials) {
    try {
      const deployment = await fetchDeploymentFn({
        apiKey: shared.apiKey,
        orgId: shared.orgId,
        workspaceId: shared.workspaceId,
        deploymentId: shared.deploymentId
      });
      const phoneMatched = deploymentMatchesPhone(deployment, shared.callingNumber);
      liveProvider = {
        verified: true,
        reachable: true,
        appVersion: Number.isInteger(Number(deployment?.app_version)) ? Number(deployment.app_version) : null,
        deploymentStatus: String(deployment?.status || ''),
        phoneMatched,
        webhookUrl: deployment?.webhook_config?.url || null,
        checkedAt: new Date().toISOString(),
        error: phoneMatched ? '' : `Sarvam deployment ${shared.deploymentId} did not report calling number ${shared.callingNumber}.`
      };
    } catch (err) {
      liveProvider = {
        verified: false,
        reachable: false,
        appVersion: null,
        deploymentStatus: '',
        phoneMatched: false,
        webhookUrl: null,
        checkedAt: new Date().toISOString(),
        error: err?.httpStatus === 402
          ? 'Sarvam account returned HTTP 402 (credits or billing required).'
          : (err?.message || 'Could not reach Sarvam deployment API.')
      };
    }
  }

  const effectiveDefaultCompanyId = savedRoute?.defaultCompanyId
    || shared.deploymentOwnerCompanyId
    || globalSettings.liveCompanyId
    || registry.liveCompanyId();

  const authorizedAllowlist = Array.isArray(savedRoute?.authorizedCompanyIds) && savedRoute.authorizedCompanyIds.length > 0
    ? new Set(savedRoute.authorizedCompanyIds)
    : null;

  const activeCompanies = registry.list().filter((c) => !c.archived && c.platformStatus !== 'suspended');
  const companiesStatus = [];

  for (const company of activeCompanies) {
    const companyRecord = registry.getRecord(company.companyId);
    const tenantStore = registry.storeFor(company.companyId);
    const scriptInfo = await resolveCompanyInboundScript({
      store: tenantStore,
      company: companyRecord || company,
      sharedAppId: shared.appId,
      sharedOrgId: shared.orgId,
      sharedWorkspaceId: shared.workspaceId
    });
    const isAuthorized = authorizedAllowlist ? authorizedAllowlist.has(company.companyId) : true;
    const isPersistedDefault = company.companyId === effectiveDefaultCompanyId;
    const isExplicitlyPersistedRoute = Boolean(savedRoute?.defaultCompanyId && savedRoute.defaultCompanyId === company.companyId);
    const sharesAccount = Boolean(companyRecord?.accountId === shared.accountId);

    const providerMatchesScript = verifyWithProvider
      ? Boolean(liveProvider.reachable && liveProvider.phoneMatched && scriptInfo.appVersion !== null && liveProvider.appVersion === scriptInfo.appVersion)
      : Boolean(savedRoute?.status === 'verified' && isExplicitlyPersistedRoute && scriptInfo.appVersion !== null && Number(savedRoute.verifiedAppVersion) === scriptInfo.appVersion);

    let routingStatus = 'not_default';
    let routingStatusLabel = 'Not Default';
    if (!isAuthorized) {
      routingStatus = 'unauthorized';
      routingStatusLabel = 'Not Authorized';
    } else if (isPersistedDefault) {
      if (!scriptInfo.version) {
        routingStatus = 'publication_required';
        routingStatusLabel = 'Publication Required';
      } else if (scriptInfo.appIdMismatch || !isExplicitlyPersistedRoute || !providerMatchesScript || (verifyWithProvider && !liveProvider.reachable)) {
        routingStatus = 'verification_required';
        routingStatusLabel = 'Verification Required';
      } else {
        routingStatus = 'active_default';
        routingStatusLabel = 'Active for Incoming Calls';
      }
    } else if (!scriptInfo.version) {
      routingStatus = 'publication_required';
      routingStatusLabel = 'Publication Required';
    } else if (scriptInfo.appIdMismatch) {
      routingStatus = 'verification_required';
      routingStatusLabel = 'Verification Required';
    } else {
      routingStatus = 'not_default';
      routingStatusLabel = 'Not Default';
    }

    companiesStatus.push({
      companyId: company.companyId,
      name: company.name,
      accountId: companyRecord?.accountId || LEGACY_CUSTOMER_ACCOUNT_ID,
      sharesActiveAccount: sharesAccount,
      authorized: isAuthorized,
      isDefaultIncoming: isPersistedDefault,
      isVerifiedActive: routingStatus === 'active_default',
      routingStatus,
      routingStatusLabel,
      eligibleToActivate: Boolean(isAuthorized && scriptInfo.eligible && shared.hasCredentials && dbReady),
      assistantName: scriptInfo.assistantName,
      agentId: scriptInfo.agent?.agentId || '',
      scriptVersionId: scriptInfo.version?.versionId || '',
      scriptLabel: scriptInfo.scriptLabel,
      scriptDisplayStatus: scriptInfo.scriptDisplayStatus || '',
      scriptNumber: scriptInfo.scriptNumber ?? null,
      sarvamAppId: scriptInfo.version?.sarvamAppId || scriptInfo.legacyVersion?.sarvamAppId || '',
      appVersion: scriptInfo.appVersion,
      appIdMismatch: scriptInfo.appIdMismatch,
      blockers: scriptInfo.blockers || [],
      blockerCodes: scriptInfo.blockerCodes || [],
      blockerReason: !isAuthorized
        ? 'Not authorized to use this shared calling number.'
        : (scriptInfo.reason || (verifyWithProvider && isPersistedDefault && !providerMatchesScript
          ? (liveProvider.error || `Live Sarvam deployment reports app_version ${liveProvider.appVersion ?? 'unknown'}, expected v${scriptInfo.appVersion}.`)
          : (!isExplicitlyPersistedRoute && isPersistedDefault ? 'Legacy default has not been confirmed through verified Incoming Call Routing activation yet.' : '')))
    });
  }

  const activeEntry = companiesStatus.find((c) => c.companyId === effectiveDefaultCompanyId) || null;
  const limitations = [
    'One shared Sarvam deployment handles incoming calls on the connected calling number by pointing to one active published app_version at a time.',
    'Outbound calls remain independent when placed through Sarvam Instant Outbound API because each outbound request explicitly passes the calling company’s app_version and agent variables.'
  ];
  if (shared.configuredAppVersion !== null && liveProvider.appVersion !== null && shared.configuredAppVersion !== liveProvider.appVersion) {
    limitations.push(`Stored app_version (v${shared.configuredAppVersion}) differs from live Sarvam deployment (v${liveProvider.appVersion}).`);
  }
  if (verifyWithProvider && liveProvider.reachable && !liveProvider.webhookUrl) {
    limitations.push('Sarvam live deployment webhook_config.url is currently empty; real-time inbound webhooks depend on configuring a stable HTTPS webhook URL.');
  }

  return {
    ok: true,
    dbReady,
    databaseStatus: dbReady ? 'operational' : 'unavailable',
    provider: {
      connectionSource: shared.connectionSource,
      accountId: shared.accountId,
      connected: Boolean(shared.hasCredentials),
      orgId: shared.orgId,
      workspaceId: shared.workspaceId,
      appId: shared.appId,
      deploymentId: shared.deploymentId,
      deploymentName: shared.deploymentName,
      callingNumber: shared.callingNumber,
      configuredAppVersion: shared.configuredAppVersion,
      mcpStatus: shared.mcpStatus,
      mcpLastError: shared.mcpLastError,
      lastVerifiedAt: liveProvider.checkedAt || savedRoute?.lastVerifiedAt || shared.lastVerifiedAt || '',
      liveReadback: liveProvider
    },
    route: savedRoute
      ? {
          ...savedRoute,
          persisted: true,
          routeId: savedRouteRecord.recordId,
          revision: savedRouteRecord.revision
        }
      : {
          routeId: routeIdForPhone(shared.callingNumber),
          persisted: false,
          defaultCompanyId: effectiveDefaultCompanyId,
          defaultCompanyName: activeEntry?.name || '',
          status: 'verification_required',
          callingNumber: shared.callingNumber,
          deploymentId: shared.deploymentId,
          appId: shared.appId,
          verifiedAppVersion: null,
          lastVerifiedAt: '',
          activatedAt: '',
          activatedBy: '',
          lastError: ''
        },
    activeCompany: activeEntry,
    companies: companiesStatus,
    limitations
  };
}

/**
 * Executes the 9-step safe activation workflow for changing the Default Incoming Call Company
 * under a persistent distributed lease (`withSharedLineLease`).
 * Never simulates success and never updates the persisted default unless Sarvam read-back confirms it.
 */
export async function activateDefaultIncomingCompany({
  config,
  baseStore,
  registry,
  companyId,
  actor,
  confirm = false,
  fetchDeploymentFn = fetchSarvamDeploymentDetails,
  updateDeploymentFn = updateSarvamDeploymentVersion
} = {}) {
  if (confirm !== true) {
    throw platformError('Explicit administrator confirmation is required to change incoming call routing.', 400, 'CONFIRMATION_REQUIRED');
  }
  const targetCompanyId = String(companyId || '').trim();
  if (!targetCompanyId) {
    throw platformError('Select a target company workspace.', 400, 'COMPANY_REQUIRED');
  }

  const preflightShared = await resolveSharedSarvamContext({ config, baseStore, registry }).catch(() => null);
  const leaseOptions = leaseOptionsForProviderConfig({
    customerAccountId: preflightShared?.accountId || config?.sarvamCustomerAccountId || '',
    sarvamAgentPhoneNumber: preflightShared?.callingNumber || config?.sarvamAgentPhoneNumber || '',
    samvaadExpectedDeploymentId: preflightShared?.deploymentId || config?.samvaadExpectedDeploymentId || ''
  });

  return withSharedLineLease(baseStore, async () => {
    const steps = [];
    const recordStep = (step, label, status, detail = '') => {
      steps.push({ step, label, status, detail, at: new Date().toISOString() });
    };

    // 1. Verify administrator permissions & target company
    await registry.refresh(true);
    const companyRecord = registry.getRecord(targetCompanyId);
    if (!companyRecord || registry.isArchived(targetCompanyId) || companyRecord.platformStatus === 'suspended') {
      throw platformError('The selected company workspace is unavailable or inactive.', 404, 'COMPANY_NOT_FOUND');
    }
    recordStep(1, 'Administrator permissions and target company verified', 'ok', companyRecord.name);

    // 2. Verify MongoDB connectivity
    const dbHealth = baseStore.verifyHealth ? await baseStore.verifyHealth() : baseStore.getMode();
    if (!isMongoReady(config, dbHealth)) {
      recordStep(2, 'MongoDB connectivity check failed', 'failed', 'Database is unavailable.');
      throw Object.assign(platformError('MongoDB is unavailable; incoming call routing cannot be changed safely.', 503, 'DATABASE_UNAVAILABLE'), { steps });
    }
    recordStep(2, 'MongoDB connectivity verified', 'ok', dbHealth.databaseName || dbHealth.mode);

    // 3. Verify shared Sarvam account credentials
    const shared = await resolveSharedSarvamContext({ config, baseStore, registry });
    if (!shared.hasCredentials) {
      recordStep(3, 'Shared Sarvam credentials missing', 'failed', 'No active Sarvam API credentials and deployment ID configured.');
      throw Object.assign(platformError('Shared Sarvam Voice Agents credentials or deployment ID are not configured.', 503, 'PROVIDER_NOT_CONFIGURED'), { steps });
    }
    recordStep(3, 'Shared Sarvam account verified', 'ok', `${shared.deploymentId} (${shared.accountId})`);

    // Check explicit calling number authorization
    const existingRouteRecord = await loadInboundRouteRecord(baseStore, shared.callingNumber);
    const existingRoute = existingRouteRecord?.value || null;
    if (Array.isArray(existingRoute?.authorizedCompanyIds) && existingRoute.authorizedCompanyIds.length > 0 && !existingRoute.authorizedCompanyIds.includes(targetCompanyId)) {
      recordStep(4, 'Calling number authorization rejected', 'failed', `${companyRecord.name} is not authorized on ${shared.callingNumber}.`);
      throw Object.assign(platformError(`${companyRecord.name} is not authorized to use calling number ${shared.callingNumber}.`, 403, 'COMPANY_NOT_AUTHORIZED_FOR_NUMBER'), { steps });
    }

    // 4. Verify calling number ownership on live Sarvam deployment
    let beforeDeployment;
    try {
      beforeDeployment = await fetchDeploymentFn({
        apiKey: shared.apiKey,
        orgId: shared.orgId,
        workspaceId: shared.workspaceId,
        deploymentId: shared.deploymentId
      });
    } catch (err) {
      const msg = err?.httpStatus === 402
        ? 'Sarvam returned HTTP 402 (credits or billing activation required).'
        : (err?.message || 'Could not reach Sarvam deployment API.');
      recordStep(4, 'Calling number ownership verification failed', 'failed', msg);
      throw Object.assign(platformError(`Could not verify live Sarvam deployment: ${msg}`, err?.httpStatus === 402 ? 402 : 502, err?.httpStatus === 402 ? 'PROVIDER_PAYMENT_REQUIRED' : 'PROVIDER_UNAVAILABLE'), { steps });
    }
    if (!deploymentMatchesPhone(beforeDeployment, shared.callingNumber)) {
      recordStep(4, 'Calling number ownership mismatch', 'failed', `Deployment does not report ${shared.callingNumber}.`);
      throw Object.assign(platformError(`Safety abort: live Sarvam deployment ${shared.deploymentId} does not own calling number ${shared.callingNumber}.`, 409, 'CALLING_NUMBER_OWNERSHIP_MISMATCH'), { steps });
    }
    const previousAppVersion = Number.isInteger(Number(beforeDeployment?.app_version)) ? Number(beforeDeployment.app_version) : null;
    const previousDefaultCompanyId = existingRoute?.defaultCompanyId || shared.deploymentOwnerCompanyId || registry.liveCompanyId();
    recordStep(4, 'Calling number ownership verified', 'ok', `${shared.callingNumber} (current live v${previousAppVersion ?? 'unknown'})`);

    // 5. Verify target company's published script & assistant identity
    const tenantStore = registry.storeFor(targetCompanyId);
    const scriptInfo = await resolveCompanyInboundScript({
      store: tenantStore,
      company: companyRecord,
      sharedAppId: shared.appId,
      sharedOrgId: shared.orgId,
      sharedWorkspaceId: shared.workspaceId
    });
    if (!scriptInfo.version || !scriptInfo.eligible) {
      const code = scriptInfo.reasonCode || 'PUBLICATION_REQUIRED';
      recordStep(5, 'Published script verification failed', 'failed', scriptInfo.reason);
      throw Object.assign(platformError(scriptInfo.reason, 409, code), {
        steps,
        blockers: scriptInfo.blockers || [],
        blockerCodes: scriptInfo.blockerCodes || []
      });
    }
    recordStep(5, 'Published script and assistant identity verified', 'ok', `${scriptInfo.assistantName} · ${scriptInfo.scriptLabel} (app v${scriptInfo.appVersion})`);

    // 6 & 7. Apply supported Sarvam deployment update & read back live configuration
    let updateResult;
    try {
      updateResult = await updateDeploymentFn({
        apiKey: shared.apiKey,
        orgId: shared.orgId,
        workspaceId: shared.workspaceId,
        deploymentId: shared.deploymentId,
        targetAppVersion: scriptInfo.appVersion,
        expectedPhone: shared.callingNumber,
        currentDeployment: beforeDeployment,
        refreshActiveRouting: true
      });
      if (Number(updateResult?.verifiedAppVersion) !== scriptInfo.appVersion) {
        throw platformError(
          `Provider read-back mismatch: expected app_version v${scriptInfo.appVersion}, observed v${updateResult?.verifiedAppVersion ?? 'unknown'}.`,
          502,
          'SARVAM_DEPLOYMENT_READBACK_MISMATCH'
        );
      }
      recordStep(6, 'Applied Sarvam live inbound deployment update', 'ok', `Requested app_version v${scriptInfo.appVersion}`);
      recordStep(7, 'Read back and verified live Sarvam configuration', 'ok', `Confirmed live app_version v${updateResult.verifiedAppVersion}`);
    } catch (err) {
      const failureMsg = err?.httpStatus === 402
        ? 'Sarvam returned HTTP 402 (insufficient credits or billing activation required).'
        : (err?.message || 'Failed to update Sarvam live deployment.');
      recordStep(6, 'Provider activation failed', 'failed', failureMsg);

      // Reconcile actual provider state honestly & preserve previous working configuration
      let observedVersion = null;
      let preserved = false;
      try {
        const reconciled = await fetchDeploymentFn({
          apiKey: shared.apiKey,
          orgId: shared.orgId,
          workspaceId: shared.workspaceId,
          deploymentId: shared.deploymentId
        });
        observedVersion = Number.isInteger(Number(reconciled?.app_version)) ? Number(reconciled.app_version) : null;
        if (observedVersion === previousAppVersion) {
          preserved = true;
        } else if (previousAppVersion !== null && observedVersion === scriptInfo.appVersion && deploymentMatchesPhone(reconciled, shared.callingNumber)) {
          // Attempt safe rollback to previous working version when read-back shows partial change
          const rollbackRes = await updateDeploymentFn({
            apiKey: shared.apiKey,
            orgId: shared.orgId,
            workspaceId: shared.workspaceId,
            deploymentId: shared.deploymentId,
            targetAppVersion: previousAppVersion,
            expectedPhone: shared.callingNumber,
            currentDeployment: reconciled
          }).catch(() => null);
          if (Number(rollbackRes?.verifiedAppVersion) === previousAppVersion) {
            observedVersion = previousAppVersion;
            preserved = true;
          }
        }
      } catch {
        // Leave observedVersion null — never fabricate reconciliation state
      }
      recordStep(7, 'Reconciled provider state after failure', preserved ? 'ok' : 'warning',
        preserved
          ? `Previous working inbound configuration preserved (live v${observedVersion}).`
          : `Provider read-back shows app_version ${observedVersion ?? 'unknown'}; verify Sarvam deployment before retrying.`);

      if (existingRouteRecord && typeof baseStore.savePlatformRecord === 'function') {
        await baseStore.savePlatformRecord(INBOUND_ROUTE_KIND, existingRouteRecord.recordId, previousDefaultCompanyId || '', {
          ...existingRoute,
          lastReconciledAt: new Date().toISOString(),
          lastError: failureMsg,
          observedAppVersion: observedVersion
        }, existingRouteRecord.revision).catch(() => {});
      }

      throw Object.assign(
        platformError(
          `${failureMsg} ${preserved ? 'Previous working inbound configuration was preserved.' : 'Check live provider state before retrying.'}`,
          err?.statusCode || (err?.httpStatus === 402 ? 402 : 502),
          err?.code || (err?.httpStatus === 402 ? 'PROVIDER_PAYMENT_REQUIRED' : 'INBOUND_ACTIVATION_FAILED')
        ),
        { steps, previousPreserved: preserved, observedAppVersion: observedVersion }
      );
    }

    // 8. Persist confirmed default incoming company in MongoDB (immutable companyId)
    const nowIso = new Date().toISOString();
    const routeId = routeIdForPhone(shared.callingNumber);
    const persistedRoute = {
      routeId,
      defaultCompanyId: targetCompanyId,
      defaultCompanyName: companyRecord.name,
      providerAccountId: shared.accountId,
      orgId: shared.orgId,
      workspaceId: shared.workspaceId,
      appId: shared.appId,
      deploymentId: shared.deploymentId,
      connectionId: shared.connectionId,
      callingNumber: shared.callingNumber,
      activeAgentId: scriptInfo.agent.agentId,
      activeAssistantName: scriptInfo.assistantName,
      scriptVersionId: scriptInfo.version.versionId,
      scriptLabel: scriptInfo.scriptLabel,
      scriptNumber: scriptInfo.scriptNumber,
      verifiedAppVersion: Number(updateResult.verifiedAppVersion),
      verifiedDeploymentStatus: String(updateResult.after?.status || 'active'),
      authorizedCompanyIds: Array.isArray(existingRoute?.authorizedCompanyIds) ? existingRoute.authorizedCompanyIds : [],
      previousDefaultCompanyId,
      previousAppVersion,
      activatedAt: nowIso,
      activatedBy: actor?.email || actor?.name || actor?.userId || 'admin',
      lastVerifiedAt: nowIso,
      lastReconciledAt: nowIso,
      lastError: '',
      status: 'verified'
    };

    const currentRev = existingRouteRecord?.recordId === routeId ? (existingRouteRecord.revision || 0) : 0;
    await baseStore.savePlatformRecord(INBOUND_ROUTE_KIND, routeId, targetCompanyId, persistedRoute, currentRev);

    // Keep legacy pointers synchronized for existing callers without breaking company-specific outbound calls
    await registry.setLive(targetCompanyId, { claim: false, scriptVersionId: scriptInfo.version.versionId }).catch(() => {});
    if (shared.rawRecordValue && shared.accountId) {
      const updatedVoice = {
        ...(shared.rawRecordValue.voiceConfiguration || {}),
        appVersion: Number(updateResult.verifiedAppVersion),
        deploymentOwnerCompanyId: targetCompanyId,
        deploymentStatus: persistedRoute.verifiedDeploymentStatus
      };
      await baseStore.savePlatformRecord(CUSTOMER_INTEGRATION_RECORD_KIND, shared.accountId, '', {
        ...shared.rawRecordValue,
        voiceConfiguration: updatedVoice,
        lastVerifiedAt: nowIso,
        lastError: ''
      }, shared.recordRevision || 0).catch(() => {});
    }
    recordStep(8, 'Persisted Default Incoming Company in MongoDB', 'ok', `${companyRecord.name} (${targetCompanyId})`);

    // 9. Audit log & refreshed application status
    await writePlatformAudit(baseStore, config, actor, {
      action: 'inbound_routing.default_company_changed',
      companyId: targetCompanyId,
      resource: routeId,
      changes: {
        previousDefaultCompanyId,
        defaultCompanyId: targetCompanyId,
        callingNumber: shared.callingNumber,
        previousAppVersion,
        verifiedAppVersion: Number(updateResult.verifiedAppVersion),
        scriptVersionId: scriptInfo.version.versionId
      }
    }).catch(() => {});

    await tenantStore.logActivity?.({
      type: 'inbound_routing_activated',
      title: `Set as Default Incoming Company (${shared.callingNumber})`,
      detail: `${scriptInfo.assistantName} · ${scriptInfo.scriptLabel} (app v${updateResult.verifiedAppVersion}) verified live.`,
      entityId: targetCompanyId
    }).catch(() => {});

    const status = await getInboundRoutingStatus({ config, baseStore, registry, verifyWithProvider: false });
    recordStep(9, 'Application routing status updated', 'ok', `${companyRecord.name} is Active for Incoming Calls`);

    return {
      ok: true,
      steps,
      route: persistedRoute,
      status
    };
  }, leaseOptions);
}

/**
 * Synchronizes the persisted inbound_calling_route record after a verified live deployment
 * update/rollback (never called for instant_outbound publications).
 * Preserves authorizedCompanyIds and previous owner metadata; returns { updated, warning }.
 */
export async function syncInboundRouteAfterDeploymentUpdate({
  store,
  config,
  company = null,
  agent = null,
  versionDoc = null,
  afterSummary = null,
  actor = null
} = {}) {
  if (!store || typeof store.savePlatformRecord !== 'function') {
    return { updated: false, warning: 'Platform record store unavailable; inbound_calling_route not updated.' };
  }
  const phone = String(afterSummary?.phoneNumbers?.[0] || config?.sarvamAgentPhoneNumber || config?.telephonyCallerId || '').trim();
  const routeId = routeIdForPhone(phone);
  const appVersion = Number(afterSummary?.appVersion);
  if (!Number.isInteger(appVersion) || appVersion < 1) {
    return { updated: false, warning: 'Missing confirmed live app_version on provider readback; inbound_calling_route left unchanged.' };
  }

  try {
    const existingRecord = await loadInboundRouteRecord(store, phone);
    const existing = existingRecord?.value || null;
    const companyId = String(company?.companyId || '').trim();
    if (existing?.defaultCompanyId && companyId && existing.defaultCompanyId !== companyId) {
      // Never silently steal inbound ownership from a different pinned company.
      return { updated: false, warning: `inbound_calling_route is pinned to ${existing.defaultCompanyId}; refusing implicit reassignment to ${companyId}.` };
    }
    const resolvedCompanyId = companyId || existing?.defaultCompanyId || '';
    const nowIso = new Date().toISOString();
    const updatedRoute = {
      ...(existing || {}),
      routeId,
      defaultCompanyId: resolvedCompanyId,
      defaultCompanyName: String(company?.name || existing?.defaultCompanyName || '').trim(),
      providerAccountId: String(config?.customerAccountId || config?.sarvamCustomerAccountId || existing?.providerAccountId || '').trim(),
      orgId: String(config?.sarvamOrgId || existing?.orgId || '').trim(),
      workspaceId: String(config?.sarvamWorkspaceId || existing?.workspaceId || '').trim(),
      appId: String(afterSummary?.appId || config?.samvaadExpectedAppId || existing?.appId || '').trim(),
      deploymentId: String(afterSummary?.deploymentId || config?.samvaadExpectedDeploymentId || existing?.deploymentId || '').trim(),
      connectionId: String(config?.sarvamConnectionId || existing?.connectionId || '').trim(),
      callingNumber: phone || existing?.callingNumber || '',
      activeAgentId: String(agent?.agentId || existing?.activeAgentId || '').trim(),
      activeAssistantName: String(versionDoc?.editedConfig?.assistantName || agent?.assistantName || existing?.activeAssistantName || '').trim(),
      scriptVersionId: String(versionDoc?.versionId || existing?.scriptVersionId || '').trim(),
      scriptLabel: String(versionDoc?.label || existing?.scriptLabel || '').trim(),
      scriptNumber: Number(versionDoc?.versionNumber || versionDoc?.sarvamAppVersion || existing?.scriptNumber || appVersion),
      verifiedAppVersion: appVersion,
      observedAppVersion: appVersion,
      verifiedDeploymentStatus: String(afterSummary?.status || existing?.verifiedDeploymentStatus || 'active'),
      authorizedCompanyIds: Array.isArray(existing?.authorizedCompanyIds) ? existing.authorizedCompanyIds : [],
      activatedAt: existing?.activatedAt || nowIso,
      activatedBy: existing?.activatedBy || actor?.editor || actor?.email || actor?.name || 'admin',
      lastVerifiedAt: nowIso,
      lastReconciledAt: nowIso,
      lastError: '',
      status: 'verified'
    };
    const rev = existingRecord?.recordId === routeId ? (existingRecord.revision || 0) : 0;
    const saved = await store.savePlatformRecord(INBOUND_ROUTE_KIND, routeId, resolvedCompanyId, updatedRoute, rev);
    return { updated: true, warning: '', route: saved?.value || updatedRoute };
  } catch (err) {
    return {
      updated: false,
      warning: `Provider deployment updated to v${appVersion}, but persisting inbound_calling_route failed: ${err?.message || 'unknown error'}. Run Reconcile Routing before making further changes.`
    };
  }
}

/**
 * Read-only reconciliation against Sarvam's live deployment state without mutating the provider.
 * When live provider readback confirms a verified committed script owned by the current default
 * company (matching appId, appVersion, and assistant identity), updates the stale DB pointer cleanly.
 */
export async function reconcileInboundRouting({
  config,
  baseStore,
  registry,
  fetchDeploymentFn = fetchSarvamDeploymentDetails
} = {}) {
  const status = await getInboundRoutingStatus({ config, baseStore, registry, verifyWithProvider: true, fetchDeploymentFn });
  const existingRecord = await loadInboundRouteRecord(baseStore, status.provider.callingNumber);
  if (existingRecord && typeof baseStore.savePlatformRecord === 'function') {
    const liveVer = status.provider.liveReadback.appVersion;
    const defaultCid = existingRecord.value?.defaultCompanyId || '';
    const exactMatch = Boolean(
      status.provider.liveReadback.reachable
      && status.provider.liveReadback.phoneMatched
      && liveVer !== null
      && Number(existingRecord.value?.verifiedAppVersion) === liveVer
    );

    let reconciledPatch = null;
    if (!exactMatch && status.provider.liveReadback.reachable && status.provider.liveReadback.phoneMatched && liveVer !== null && defaultCid) {
      const companyRecord = registry?.getRecord?.(defaultCid);
      const tenantStore = registry?.storeFor?.(defaultCid);
      if (companyRecord && tenantStore && typeof tenantStore.listAgents === 'function') {
        const agents = await tenantStore.listAgents().catch(() => []);
        const agent = agents.find((a) => a.isDefault) || agents[0] || null;
        const versions = agent && typeof tenantStore.listScriptVersions === 'function'
          ? await tenantStore.listScriptVersions(agent.agentId).catch(() => [])
          : [];
        const matchedVersion = (Array.isArray(versions) ? versions : [])
          .filter((v) => Number(v.sarvamAppVersion) === liveVer && (!status.provider.appId || v.sarvamAppId === status.provider.appId))
          .filter((v) => ['live', 'tested', 'committed'].includes(String(v.lifecycleStatus || '')))
          .filter((v) => inspectCompanyAgentIdentity({ company: companyRecord, agent, version: v }).ok)
          .sort((a, b) => (b.lifecycleStatus === 'live' ? 1 : 0) - (a.lifecycleStatus === 'live' ? 1 : 0) || (Number(b.versionNumber) || 0) - (Number(a.versionNumber) || 0))[0] || null;
        if (matchedVersion) {
          const nowIso = new Date().toISOString();
          reconciledPatch = {
            activeAgentId: agent.agentId,
            activeAssistantName: String(matchedVersion.editedConfig?.assistantName || agent.assistantName || existingRecord.value?.activeAssistantName || ''),
            scriptVersionId: matchedVersion.versionId,
            scriptLabel: String(matchedVersion.label || `v${matchedVersion.versionNumber || liveVer}`),
            scriptNumber: Number(matchedVersion.versionNumber || liveVer),
            verifiedAppVersion: liveVer,
            observedAppVersion: liveVer,
            verifiedDeploymentStatus: String(status.provider.liveReadback.deploymentStatus || 'active'),
            lastVerifiedAt: nowIso,
            lastReconciledAt: nowIso,
            status: 'verified',
            lastError: ''
          };
        }
      }
    }

    await baseStore.savePlatformRecord(INBOUND_ROUTE_KIND, existingRecord.recordId, defaultCid, {
      ...existingRecord.value,
      ...(reconciledPatch || {
        lastReconciledAt: new Date().toISOString(),
        observedAppVersion: liveVer,
        status: exactMatch ? 'verified' : 'verification_required',
        lastError: exactMatch ? '' : (status.provider.liveReadback.error || `Live Sarvam deployment reports v${liveVer ?? 'unknown'}, expected v${existingRecord.value?.verifiedAppVersion ?? 'unknown'}.`)
      })
    }, existingRecord.revision).catch(() => {});
  }
  return getInboundRoutingStatus({ config, baseStore, registry, verifyWithProvider: true, fetchDeploymentFn });
}

/**
 * Updates explicit shared-number authorization for one company without altering the active default.
 */
export async function setCompanyInboundAuthorization({ config, baseStore, registry, companyId, authorized, actor } = {}) {
  await registry.refresh();
  const target = registry.getRecord(companyId);
  if (!target || registry.isArchived(companyId)) {
    throw platformError('Company workspace not found.', 404, 'COMPANY_NOT_FOUND');
  }
  const shared = await resolveSharedSarvamContext({ config, baseStore, registry });
  const existingRecord = await loadInboundRouteRecord(baseStore, shared.callingNumber);
  const existing = existingRecord?.value || {};
  if (!authorized && existing.defaultCompanyId === companyId) {
    throw platformError('Change the Default Incoming Company before revoking calling number authorization for this company.', 409, 'CANNOT_REVOKE_DEFAULT_INBOUND');
  }
  const currentList = Array.isArray(existing.authorizedCompanyIds) && existing.authorizedCompanyIds.length > 0
    ? new Set(existing.authorizedCompanyIds)
    : new Set(registry.list().filter((c) => !c.archived).map((c) => c.companyId));
  if (authorized) currentList.add(companyId);
  else currentList.delete(companyId);

  const routeId = existingRecord?.recordId || routeIdForPhone(shared.callingNumber);
  await baseStore.savePlatformRecord(INBOUND_ROUTE_KIND, routeId, existing.defaultCompanyId || '', {
    ...existing,
    routeId,
    callingNumber: existing.callingNumber || shared.callingNumber,
    authorizedCompanyIds: [...currentList]
  }, existingRecord?.revision || 0);

  await writePlatformAudit(baseStore, config, actor, {
    action: 'inbound_routing.authorization_updated',
    companyId,
    resource: routeId,
    changes: { companyId, authorized: Boolean(authorized) }
  }).catch(() => {});

  return getInboundRoutingStatus({ config, baseStore, registry, verifyWithProvider: false });
}
