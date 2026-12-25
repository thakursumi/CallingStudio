const VERIFIED_PUBLICATION_STATUSES = new Set(['live_verified', 'outbound_verified']);

export function isVerifiedPublishedCompanyVersion(version = {}) {
  if (!version) return false;
  const appVersion = Number(version.sarvamAppVersion);
  const result = version.lastPublishResult || {};
  return version.lifecycleStatus === 'live'
    && Number.isInteger(appVersion)
    && appVersion > 0
    && Boolean(version.sarvamAppId)
    && result.verified === true
    && VERIFIED_PUBLICATION_STATUSES.has(String(result.status || ''));
}

export function isCompanyScriptVerifiedInWorkspace(version = {}, config = {}) {
  if (config?.isTest === true || config?.nodeEnv === 'test') return true;
  const verification = version?.sarvamWorkspaceVerification || {};
  const expectedAppId = String(config?.samvaadExpectedAppId || '').trim();
  const scriptAppId = String(version?.sarvamAppId || '').trim();
  return verification.verified === true
    && Boolean(scriptAppId)
    && verification.appId === scriptAppId
    && (!expectedAppId || scriptAppId === expectedAppId)
    && Number(verification.appVersion) === Number(version?.sarvamAppVersion)
    && Boolean(config?.sarvamOrgId && verification.orgId === config.sarvamOrgId)
    && Boolean(config?.sarvamWorkspaceId && verification.workspaceId === config.sarvamWorkspaceId);
}

export async function getCurrentPublishedCompanyScript(store, { agentId = '' } = {}) {
  const agents = typeof store?.listAgents === 'function' ? await store.listAgents() : [];
  const explicit = agentId
    ? agents.find((item) => item.agentId === agentId) || await store?.getAgent?.(agentId)
    : null;
  const candidates = explicit
    ? [explicit]
    : agents.filter((item) => item.active !== false)
      .sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)));
  if (!candidates.length || typeof store?.listScriptVersions !== 'function') return null;

  for (const agent of candidates) {
    if (!agent?.agentId) continue;
    const versions = await store.listScriptVersions(agent.agentId);
    const version = (Array.isArray(versions) ? versions : [])
      .filter(isVerifiedPublishedCompanyVersion)
      .sort((a, b) => (Number(b.versionNumber) || 0) - (Number(a.versionNumber) || 0)
        || String(b.lastPublishResult?.timestamp || b.updatedAt || '').localeCompare(String(a.lastPublishResult?.timestamp || a.updatedAt || '')))[0] || null;
    if (version) return { agent, version };
  }
  return null;
}
