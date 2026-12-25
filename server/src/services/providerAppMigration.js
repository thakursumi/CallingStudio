import { getCurrentPublishedCompanyScript, isCompanyScriptVerifiedInWorkspace } from './publishedCompanyScript.js';
import { inspectCompanyAgentIdentity } from './companyAgentIdentity.js';
import { LEGACY_CUSTOMER_ACCOUNT_ID } from './customerAccounts.js';

/**
 * Computes an honest display label from a script version's actual lifecycle and provider state,
 * never relying on historical creation labels like "v7-draft" or "v47-draft".
 */
export function formatScriptDisplayStatus(version = null, { sharedAppId = '', sharedOrgId = '', sharedWorkspaceId = '' } = {}) {
  if (!version) return 'Not Published';
  const lifecycle = String(version.lifecycleStatus || '').toLowerCase();
  const appVer = Number(version.sarvamAppVersion);
  const hasAppVer = Number.isInteger(appVer) && appVer > 0;
  const appId = String(version.sarvamAppId || '').trim();
  const isLegacyApp = Boolean(sharedAppId && appId && appId !== sharedAppId);
  const wsVerified = isCompanyScriptVerifiedInWorkspace(version, {
    sarvamOrgId: sharedOrgId,
    sarvamWorkspaceId: sharedWorkspaceId,
    samvaadExpectedAppId: sharedAppId
  });

  if (lifecycle === 'live' && hasAppVer) {
    if (isLegacyApp) return `Legacy Published (app v${appVer} — republish required)`;
    if (sharedOrgId && sharedWorkspaceId && !wsVerified) return `Published (app v${appVer} — verification required)`;
    return `Published Live (app v${appVer})`;
  }
  if (lifecycle === 'tested' && hasAppVer) {
    return isLegacyApp ? `Tested Legacy (app v${appVer} — republish required)` : `Tested (app v${appVer})`;
  }
  if (lifecycle === 'committed' && hasAppVer) {
    return isLegacyApp ? `Committed Legacy (app v${appVer} — republish required)` : `Committed (app v${appVer})`;
  }
  if (lifecycle === 'synced_draft') return `Synced Draft (CRM v${version.versionNumber ?? '?'})`;
  if (lifecycle === 'archived') return hasAppVer ? `Archived (app v${appVer})` : `Archived (CRM v${version.versionNumber ?? '?'})`;
  return `Local Draft (CRM v${version.versionNumber ?? '?'})`;
}

/**
 * Dynamically audits every active company against the currently connected shared Sarvam
 * organisation, workspace, and application. Zero hardcoded company names or IDs.
 * Preserves historical script references and never marks legacy versions verified on a new app.
 */
export async function auditCompaniesAgainstSharedApp({ registry, config = {}, sharedApp = {} } = {}) {
  if (!registry) return { ok: false, companies: [], error: 'Company registry is unavailable.' };
  await registry.refresh?.();

  const sharedOrgId = String(sharedApp.orgId || config.sarvamOrgId || '').trim();
  const sharedWorkspaceId = String(sharedApp.workspaceId || config.sarvamWorkspaceId || '').trim();
  const sharedAppId = String(sharedApp.appId || config.samvaadExpectedAppId || '').trim();
  const sharedDeploymentId = String(sharedApp.deploymentId || config.samvaadExpectedDeploymentId || '').trim();
  const sharedAccountId = String(sharedApp.accountId || config.sarvamCustomerAccountId || LEGACY_CUSTOMER_ACCOUNT_ID).trim();

  const companies = registry.list().filter((c) => !c.archived && c.platformStatus !== 'suspended');
  const results = [];

  for (const company of companies) {
    const rec = registry.getRecord(company.companyId) || company;
    const tenant = registry.storeFor(company.companyId);
    const agents = typeof tenant.listAgents === 'function' ? await tenant.listAgents().catch(() => []) : [];
    const primaryAgent = agents.find((a) => a.isDefault && a.active !== false) || agents.find((a) => a.active !== false) || null;
    const published = await getCurrentPublishedCompanyScript(tenant).catch(() => null);
    const allVersions = primaryAgent && typeof tenant.listScriptVersions === 'function'
      ? await tenant.listScriptVersions(primaryAgent.agentId).catch(() => [])
      : [];
    const legacyVersions = allVersions
      .filter((v) => v && v.sarvamAppId && sharedAppId && v.sarvamAppId !== sharedAppId && ['live', 'tested', 'committed'].includes(String(v.lifecycleStatus || '')))
      .map((v) => ({
        versionId: v.versionId,
        versionNumber: v.versionNumber,
        lifecycleStatus: v.lifecycleStatus,
        sarvamAppId: v.sarvamAppId,
        sarvamAppVersion: v.sarvamAppVersion ?? null,
        displayStatus: formatScriptDisplayStatus(v, { sharedAppId, sharedOrgId, sharedWorkspaceId })
      }));

    const blockers = [];
    const identityCheck = published
      ? inspectCompanyAgentIdentity({
          company: {
            companyId: rec.companyId,
            name: rec.name,
            agentName: rec.agentName,
            identityAliases: rec.identityAliases || rec.profile?.identityAliases || []
          },
          agent: published.agent,
          version: published.version
        })
      : null;

    if (!published) {
      blockers.push({
        code: 'PUBLICATION_REQUIRED',
        message: `${rec.name} has no published script version for the connected Sarvam app (${sharedAppId || 'unconfigured'}).`
      });
    } else {
      if (!identityCheck.ok) {
        blockers.push({
          code: 'ASSISTANT_IDENTITY_MISMATCH',
          message: identityCheck.reasons.join(' ')
        });
      }
      if (sharedAppId && published.version.sarvamAppId && published.version.sarvamAppId !== sharedAppId) {
        blockers.push({
          code: 'SCRIPT_APP_MISMATCH',
          message: `${rec.name}'s published script belongs to Sarvam app ${published.version.sarvamAppId} (v${published.version.sarvamAppVersion ?? '?'}), not the connected shared app ${sharedAppId}. Republication required.`
        });
      }
      const wsVerified = isCompanyScriptVerifiedInWorkspace(published.version, {
        sarvamOrgId: sharedOrgId,
        sarvamWorkspaceId: sharedWorkspaceId,
        samvaadExpectedAppId: sharedAppId
      });
      if (!wsVerified) {
        blockers.push({
          code: 'PROVIDER_VERIFICATION_REQUIRED',
          message: `Published version ${published.version.versionId} has not been verified in the connected Sarvam workspace (${sharedAppId}).`
        });
      }
    }

    const migrationStatus = blockers.length === 0
      ? 'compatible'
      : blockers.some((b) => b.code === 'SCRIPT_APP_MISMATCH')
        ? 'requires_republication'
        : blockers.some((b) => b.code === 'ASSISTANT_IDENTITY_MISMATCH')
          ? 'identity_mismatch'
          : blockers.some((b) => b.code === 'PROVIDER_VERIFICATION_REQUIRED')
            ? 'verification_required'
            : 'publication_required';

    results.push({
      companyId: rec.companyId,
      name: rec.name,
      accountId: rec.accountId || LEGACY_CUSTOMER_ACCOUNT_ID,
      sharesActiveAccount: (rec.accountId || LEGACY_CUSTOMER_ACCOUNT_ID) === sharedAccountId,
      primaryAgentId: primaryAgent?.agentId || '',
      intendedAssistantName: rec.agentName || primaryAgent?.assistantName || '',
      publishedVersionId: published?.version?.versionId || '',
      publishedAppId: published?.version?.sarvamAppId || '',
      publishedAppVersion: published?.version?.sarvamAppVersion ?? null,
      displayStatus: formatScriptDisplayStatus(published?.version || null, { sharedAppId, sharedOrgId, sharedWorkspaceId }),
      legacyVersionCount: legacyVersions.length,
      legacyVersions,
      migrationStatus,
      blockers,
      recommendedAction: migrationStatus === 'compatible'
        ? 'Ready — no migration needed.'
        : 'Resolve any assistant/greeting identity mismatch in a new draft, preserve the shared remote draft, upload & commit a new version on the connected Sarvam app, verify readback, and publish with scope=instant_outbound.'
    });
  }

  return {
    ok: true,
    sharedAccount: {
      accountId: sharedAccountId,
      orgId: sharedOrgId,
      workspaceId: sharedWorkspaceId,
      appId: sharedAppId,
      deploymentId: sharedDeploymentId
    },
    compatibleCount: results.filter((r) => r.migrationStatus === 'compatible').length,
    requiresActionCount: results.filter((r) => r.migrationStatus !== 'compatible').length,
    companies: results
  };
}
