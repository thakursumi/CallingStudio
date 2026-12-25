import { verifySarvamVoiceAgentsSetup } from './samvaad.js';
import { runInCompany } from '../db/companies.js';
import { classifySarvamProviderError } from '../utils/sarvamErrors.js';

/** Resolve the shared account and company-owned script in the selected workspace context. */
export async function getCompanyTelephonyContext(config, store, companyId) {
  const resolve = async () => {
    const providerConfig = typeof store?.resolveProviderConfig === 'function'
      ? await store.resolveProviderConfig(config)
      : config;
    const settings = typeof store?.getSettings === 'function' ? await store.getSettings() : {};
    return { providerConfig, settings, status: getTelephonyStatus(providerConfig, settings) };
  };
  return companyId ? runInCompany(companyId, resolve) : resolve();
}

/** Sarvam Voice Agents telephony adapter, scoped to the verified configured workspace. */
export function getTelephonyStatus(config, settings = {}) {
  const rawVoiceStatus = settings?.sarvamVoiceStatus || {};
  const voiceStatusMatchesEnv = Boolean(
    (!config.samvaadExpectedAppId || !rawVoiceStatus.appId || rawVoiceStatus.appId === config.samvaadExpectedAppId) &&
    (!config.samvaadExpectedDeploymentId || !rawVoiceStatus.deploymentId || rawVoiceStatus.deploymentId === config.samvaadExpectedDeploymentId) &&
    (!config.sarvamConnectionId || !rawVoiceStatus.connectionId || rawVoiceStatus.connectionId === config.sarvamConnectionId) &&
    (config.providerAccountMode !== 'customer_account' || rawVoiceStatus.agentPhoneNumber === config.sarvamAgentPhoneNumber)
  );
  const voiceStatus = voiceStatusMatchesEnv ? rawVoiceStatus : {};
  const orgIdConfigured = Boolean(config.sarvamOrgId);
  const workspaceIdConfigured = Boolean(config.sarvamWorkspaceId);
  const agentPhoneNumber = String(config.sarvamAgentPhoneNumber || config.telephonyCallerId || '').trim();
  const apiKeyVar = config.samvaadApiKeyVar || 'SAMVAAD_API_KEY';
  const apiKeyConfigured = Boolean(config.samvaadApiKey || config.sarvamAnalyticsApiKey);
  const appId = config.samvaadExpectedAppId || voiceStatus.appId || '';
  const deploymentId = config.samvaadExpectedDeploymentId || voiceStatus.deploymentId || '';
  const deploymentName = voiceStatus.deploymentName || 'AI Voice Deployment';
  const agentName = voiceStatus.agentName || 'AI Voice Agent';
  const connectionId = config.sarvamConnectionId || voiceStatus.connectionId || '';
  const appVersion = voiceStatus.verified && voiceStatus.appVersion !== undefined && voiceStatus.appVersion !== null
    ? voiceStatus.appVersion
    : (config.sarvamAppVersion ?? voiceStatus.appVersion ?? null);
  const lastHttpStatus = voiceStatus.lastHttpStatus ?? null;

  const credentialsConfigured = Boolean(orgIdConfigured && workspaceIdConfigured && apiKeyConfigured && appId && deploymentId && agentPhoneNumber);
  // NEVER claim Ready/Active unless a live authenticated request to Sarvam Voice Agents succeeded
  const verified = Boolean(voiceStatus.verified && credentialsConfigured);
  const liveCompanyId = String(settings?.liveCompanyId || '').trim();
  const scriptIdentityCompanyId = String(settings?.liveScriptIdentityCompanyId || '').trim();
  const scriptIdentityVersionId = String(settings?.liveScriptIdentityVersionId || '').trim();
  const companyScript = settings?.publishedCompanyScriptStatus || {};
  const testMode = config?.isTest === true || config?.nodeEnv === 'test';
  const scriptAppMismatch = Boolean(
    companyScript.appIdMismatch
    || (config.providerAccountMode === 'customer_account' && appId && companyScript.appId && companyScript.appId !== appId)
  );
  const scriptIdentityVerified = config.providerAccountMode === 'customer_account'
    ? (testMode || (companyScript.ready === true && !scriptAppMismatch))
    : (!liveCompanyId || Boolean(
    settings?.liveScriptIdentityVerified === true &&
    scriptIdentityCompanyId === liveCompanyId &&
    scriptIdentityVersionId
    ));
  const scriptIdentityError = scriptIdentityVerified
    ? ''
    : (companyScript.identityError || (scriptAppMismatch
      ? `This company’s published script (${companyScript.appId}${companyScript.appVersion ? ` v${companyScript.appVersion}` : ''}) belongs to a legacy Sarvam app, not the connected app (${appId}). Republish this company’s script to the connected Sarvam workspace before calling.`
      : (companyScript.published && !companyScript.workspaceVerified
        ? 'The company script is published but has not been verified in the connected Sarvam workspace.'
        : 'This company has no verified, identity-safe published CRM script.')));
  const billing = settings?.sarvamBillingStatus || {};
  const creditState = testMode ? 'available' : String(billing.state || 'unknown').toLowerCase();
  const creditsAvailable = creditState === 'available';
  const billingClassification = !creditsAvailable && Number(billing.httpStatus) === 402
    ? classifySarvamProviderError({ httpStatus: 402, detail: billing.lastError || '', message: billing.errorCategory === 'voice_billing_restriction' ? 'voice service billing restricted' : '' })
    : null;
  const creditErrorCategory = creditsAvailable
    ? ''
    : (billing.errorCategory || billingClassification?.category || (creditState === 'pending_recheck' ? 'pending_recheck' : (Number(billing.httpStatus) === 402 ? 'insufficient_credits' : 'unknown')));
  const creditBlocker = creditsAvailable
    ? ''
    : (creditState === 'pending_recheck'
      ? 'Billing restoration reported; the next live outbound call will re-verify credits directly with Sarvam.'
      : (Number(billing.httpStatus) === 402
        ? (creditErrorCategory === 'voice_billing_restriction'
          ? 'Sarvam restricted voice calling for billing or subscription reasons (HTTP 402).'
          : 'Sarvam credits or billing activation are required (HTTP 402).')
        : 'Sarvam credit availability has not been verified.'));
  const outboundReady = Boolean(verified && scriptIdentityVerified && creditsAvailable && voiceStatus.outboundReady && connectionId && appVersion !== null);
  const inboundActive = Boolean(verified && scriptIdentityVerified && creditsAvailable && voiceStatus.deploymentStatus === 'active' && voiceStatus.isPhoneMatched);

  const missingRequirements = [];
  if (!orgIdConfigured) missingRequirements.push('SARVAM_ORG_ID');
  if (!workspaceIdConfigured) missingRequirements.push('SARVAM_WORKSPACE_ID');
  if (!apiKeyConfigured) missingRequirements.push(`${apiKeyVar} (Sarvam Voice Agents Workspace X-API-Key)`);
  if (!appId) missingRequirements.push('SARVAM_SAMVAAD_APP_ID');
  if (!deploymentId) missingRequirements.push('SARVAM_SAMVAAD_DEPLOYMENT_ID');
  if (!agentPhoneNumber) missingRequirements.push('Authorized calling number reported by the customer Sarvam deployment');
  if (verified && !connectionId) missingRequirements.push(`Verified Sarvam connection_id for ${agentPhoneNumber}`);
  if (verified && appVersion === null) missingRequirements.push('Verified Sarvam app_version');
  if (!scriptIdentityVerified) missingRequirements.push(scriptIdentityError);
  if (!creditsAvailable) missingRequirements.push(creditBlocker);

  const voiceErrorClassification = !verified && (lastHttpStatus || voiceStatus.lastError)
    ? classifySarvamProviderError({ httpStatus: lastHttpStatus, detail: voiceStatus.lastError || '' })
    : null;
  const sarvamVoiceAuth = !apiKeyConfigured
    ? `Missing ${apiKeyVar}`
    : verified
      ? 'Authenticated'
      : lastHttpStatus === 401 || lastHttpStatus === 403
        ? `Rejected (HTTP ${lastHttpStatus})`
        : lastHttpStatus
          ? `Failed (HTTP ${lastHttpStatus})`
          : 'Unverified';
  const sarvamVoiceAuthLabel = !apiKeyConfigured
    ? `Missing ${apiKeyVar}`
    : verified
      ? 'Authenticated'
      : lastHttpStatus === 401
        ? 'Invalid Credentials (HTTP 401)'
        : lastHttpStatus === 403
          ? 'Missing Permissions (HTTP 403)'
          : lastHttpStatus === 404
            ? 'Org / Workspace / Deployment Not Found (HTTP 404)'
            : lastHttpStatus
              ? `${voiceErrorClassification?.label || 'Failed'} (HTTP ${lastHttpStatus})`
              : 'Unverified';
  const lastErrorCategory = scriptIdentityError
    ? 'script_identity_unverified'
    : (!creditsAvailable && creditBlocker)
      ? creditErrorCategory
      : (voiceErrorClassification?.category || '');

  return {
    provider: 'sarvam_samvaad',
    providerAccountMode: config.providerAccountMode || 'platform_legacy',
    configured: credentialsConfigured,
    orgConfigured: orgIdConfigured,
    workspaceConfigured: workspaceIdConfigured,
    orgId: config.sarvamOrgId || '',
    workspaceId: config.sarvamWorkspaceId || '',
    apiKeyConfigured,
    apiKeyVar,
    sarvamVoiceAuth,
    sarvamVoiceAuthLabel,
    verified,
    telephonyReady: outboundReady,
    outboundReady,
    inboundActive,
    scriptIdentityVerified,
    scriptIdentityCompanyId,
    scriptIdentityVersionId,
    scriptIdentityError,
    publishedCompanyScript: {
      ready: Boolean(companyScript.ready && !scriptAppMismatch),
      published: Boolean(companyScript.published),
      identityVerified: Boolean(companyScript.identityVerified),
      workspaceVerified: Boolean(companyScript.workspaceVerified),
      appId: companyScript.appId || '',
      expectedAppId: companyScript.expectedAppId || appId || '',
      appIdMismatch: scriptAppMismatch,
      greetingAssistantMismatch: companyScript.greetingAssistantMismatch || null,
      agentId: companyScript.agentId || '',
      versionId: companyScript.versionId || '',
      versionNumber: companyScript.versionNumber || null,
      appVersion: companyScript.appVersion || null
    },
    creditsAvailable,
    creditState,
    creditHttpStatus: billing.httpStatus || null,
    creditErrorCategory,
    creditCheckedAt: billing.checkedAt || billing.observedAt || '',
    creditObservedAt: billing.observedAt || '',
    creditSource: billing.source || '',
    creditEvidenceCallId: billing.evidenceCallId || '',
    creditBlocker,
    isPhoneMatched: Boolean(voiceStatus.isPhoneMatched),
    mode: outboundReady ? 'sarvam_voice_agents_ready' : (credentialsConfigured ? 'sarvam_unverified' : 'sarvam_credentials_incomplete'),
    agentPhoneNumber,
    callerId: agentPhoneNumber,
    appId,
    agentName,
    appVersion,
    deploymentId,
    deploymentName,
    deploymentStatus: verified ? (voiceStatus.deploymentStatus || 'unknown') : 'unverified',
    connectionId,
    verifiedAt: voiceStatus.verifiedAt || '',
    checkedAt: voiceStatus.checkedAt || '',
    lastSyncedAt: voiceStatus.lastSyncedAt || '',
    lastHttpStatus,
    lastError: scriptIdentityError || creditBlocker || voiceStatus.lastError || '',
    lastErrorCategory,
    missingRequirements,
    inboundRoutingMode: 'sarvam_vobiz_managed',
    callingHours: {
      start: config.callingHoursStart || '09:30',
      end: config.callingHoursEnd || '19:00',
      timezone: config.callingHoursTimezone || 'Asia/Kolkata'
    },
    ivrProviderNote: `Authorized Sarvam calling number (${agentPhoneNumber || 'not configured'}) used for this customer account.`,
    supportedProviders: [
      { id: 'sarvam_samvaad', label: 'Sarvam Voice Agents' }
    ]
  };
}

export async function testTelephonyConnection(config, settings = {}, store = null) {
  if (typeof store?.resolveProviderConfig === 'function') config = await store.resolveProviderConfig(config);
  const result = await verifySarvamVoiceAgentsSetup({ config, store });
  const latestSettings = store ? await store.getSettings() : settings;
  const status = getTelephonyStatus(config, latestSettings);
  return {
    ok: Boolean(result.ok),
    telephonyReady: status.telephonyReady,
    outboundReady: status.outboundReady,
    inboundActive: status.inboundActive,
    status,
    verification: result,
    message: status.scriptIdentityError || (result.ok
      ? `Verified Sarvam deployment ${result.deploymentId} (app_version=${result.appVersion}, connection_id=${result.connectionId}, number=${status.agentPhoneNumber}).`
      : (result.error || 'Sarvam Voice Agents verification failed.'))
  };
}

export function createOutboundCallAttemptGuard(config, settings = {}) {
  const status = getTelephonyStatus(config, settings);
  if (!status.telephonyReady) {
    const missingText = status.missingRequirements.length
      ? ` Missing: ${status.missingRequirements.join(', ')}.`
      : ' Click "Verify Live Deployment" in Integrations to run an authenticated Sarvam deployment check first.';
    return {
      allowed: false,
      code: status.creditState !== 'available'
        ? 'SARVAM_CREDITS_REQUIRED'
        : (status.scriptIdentityError ? 'LIVE_SCRIPT_IDENTITY_UNVERIFIED' : 'TELEPHONY_NOT_CONNECTED'),
      error: status.lastError
        ? `Sarvam Outbound Calling is Not Ready (${status.lastError}).${missingText}`
        : `Sarvam Outbound Calling is Not Ready.${missingText}`
    };
  }
  return { allowed: true, status };
}
