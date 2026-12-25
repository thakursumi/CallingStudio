import { activeApproved, isStale } from './scriptEngine.js';
import { profileCompleteness, validateProviderConfig } from './companyProfile.js';
import { getCurrentPublishedCompanyScript } from './publishedCompanyScript.js';

/**
 * Resolve everything a call may use, on the server, for ONE company, before any dial.
 * The caller never supplies a company: it comes from the authenticated request context
 * (or, for provider webhooks, from the company that owns the stored call).
 */
export async function resolveCallContext({ store, config, campaign = null }) {
  if (typeof store.companyContext !== 'function' || !store.registry) return null; // plain single-company store
  if (typeof store.resolveProviderConfig === 'function') config = await store.resolveProviderConfig(config);
  const ctx = await store.companyContext();
  const registry = store.registry;
  const rec = registry.getRecord(ctx.companyId);
  const profile = rec?.profile || {};
  if (!rec) {
    throw Object.assign(new Error('Selected company workspace is unavailable.'), { statusCode: 409, code: 'COMPANY_NOT_FOUND' });
  }
  const legacyDefaultBeforeMigration = rec.companyId === 'company-m2w'
    && !profile.initialized?.legacyArchivedAt
    && !profile.description
    && !profile.industry
    && !(profile.services || []).length
    && !(profile.products || []).length;
  const accountProvider = config.providerAccountMode === 'customer_account';
  const approved = accountProvider ? null : activeApproved(rec.scripts);
  let publishedCompanyScript = null;
  if (!accountProvider && !legacyDefaultBeforeMigration) {
    const completeness = profileCompleteness(profile);
    if (!completeness.complete) {
      throw Object.assign(new Error(`Cannot call for ${ctx.name}: ${completeness.missing.join('; ')}.`), { statusCode: 409, code: 'COMPANY_PROFILE_INCOMPLETE' });
    }
    if (!approved) {
      throw Object.assign(new Error(`Cannot call for ${ctx.name}: approve a company-specific script first.`), { statusCode: 409, code: 'COMPANY_SCRIPT_NOT_APPROVED' });
    }
    if (isStale(approved, rec, profile, profile.objectives || [])) {
      throw Object.assign(new Error(`Cannot call for ${ctx.name}: the approved script is out of date. Review and approve the current draft first.`), { statusCode: 409, code: 'COMPANY_SCRIPT_STALE' });
    }
  }
  if (accountProvider) {
    publishedCompanyScript = await getCurrentPublishedCompanyScript(store);
    if (!publishedCompanyScript) {
      throw Object.assign(new Error(`Cannot call for ${ctx.name}: publish a verified CRM agent version first.`), { statusCode: 409, code: 'COMPANY_SCRIPT_NOT_PUBLISHED' });
    }
  }
  const agents = (await store.listAgents?.()) || [];
  const agent = publishedCompanyScript?.agent
    || agents.find((item) => item.active !== false && item.isDefault)
    || agents.find((item) => item.active !== false);
  if (!agent || !agent.agentId) {
    throw Object.assign(new Error(`Cannot call for ${ctx.name}: no active AI agent is configured in this workspace.`), { statusCode: 409, code: 'COMPANY_AGENT_UNAVAILABLE' });
  }
  const sharedLineConfigured = Boolean((config.samvaadApiKey || config.sarvamAnalyticsApiKey) && config.sarvamOrgId && config.sarvamWorkspaceId);
  const accountProviderBlockers = [];
  if (accountProvider) {
    if (!(config.samvaadApiKey || config.sarvamAnalyticsApiKey)) accountProviderBlockers.push('Connect this customer account’s Sarvam Voice Agents API key.');
    if (!config.sarvamOrgId || !config.sarvamWorkspaceId || !config.samvaadExpectedDeploymentId) accountProviderBlockers.push('Configure the account organisation, workspace, and deployment IDs.');
    if (!config.sarvamConnectionId) accountProviderBlockers.push('Select a verified connection for the authorized calling number.');
    if (!config.sarvamAgentPhoneNumber) accountProviderBlockers.push('Select an authorized calling number reported by the account deployment.');
  }
  const provider = accountProvider
    ? { mode: 'customer_account', ready: accountProviderBlockers.length === 0, blockers: accountProviderBlockers }
    : validateProviderConfig(profile, process.env, { sharedLineConfigured, isLive: ctx.isLive });

  if (provider.mode === 'dedicated') {
    const err = new Error(
      provider.ready
        ? `${ctx.name} has a dedicated provider configuration, but dedicated per-company dialing is not enabled in this build. Calls run on the shared line only.`
        : `${ctx.name} provider configuration is incomplete: ${provider.blockers.join(' ')}`
    );
    err.statusCode = 409;
    err.code = 'COMPANY_PROVIDER_NOT_ROUTABLE';
    throw err;
  }
  if (!provider.ready) {
    const err = new Error(`Cannot call for ${ctx.name}: ${provider.blockers.join(' ')}`);
    err.statusCode = 409;
    err.code = 'COMPANY_PROVIDER_NOT_READY';
    throw err;
  }

  return {
    companyId: ctx.companyId,
    customerAccountId: ctx.customerAccountId || '',
    companyName: ctx.name,
    agentName: ctx.agentName,
    agentId: agent.agentId,
    voice: profile.voice || {},
    language: profile.preferredLanguage || profile.voice?.language || 'hinglish',
    authorizedPhoneNumber: profile.provider?.callingNumber || config.sarvamAgentPhoneNumber || config.telephonyCallerId || '',
    customer: null,
    knowledgeItemIds: (await store.listKnowledge?.() || [])
      .filter((item) => item.verificationStatus === 'verified' && item.allowedToStateOnCall === true)
      .map((item) => item.itemId),
    recordingDisclosure: profile.recordingDisclosure || '',
    campaignObjective: campaign?.objective || publishedCompanyScript?.version?.editedConfig?.objectives?.[0] || approved?.agentFields?.objectives?.[0] || '',
    approvedScriptVersionId: publishedCompanyScript?.version?.versionId || approved?.versionId || '',
    approvedScriptNumber: publishedCompanyScript?.version?.versionNumber || approved?.number || null,
    publishedScriptAppVersion: publishedCompanyScript?.version?.sarvamAppVersion || null,
    publishedScriptAppId: publishedCompanyScript?.version?.sarvamAppId || '',
    publishedScriptScope: publishedCompanyScript?.version?.lastPublishResult?.scope || '',
    providerMode: provider.mode
  };
}
