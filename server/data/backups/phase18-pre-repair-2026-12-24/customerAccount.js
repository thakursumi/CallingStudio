import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireWorkspaceAdminSession, resolvePlatformRole } from '../middleware/auth.js';
import { LEGACY_CUSTOMER_ACCOUNT_ID, publicCustomerIntegration } from '../services/customerAccounts.js';
import { writePlatformAudit } from '../services/platformAudit.js';
import { phonesMatch } from '../utils/phone.js';
import { verifySarvamVoiceAgentsSetup } from '../services/samvaad.js';
import { testSarvamConnectivity } from '../services/sarvam.js';

const connectionSchema = z.object({
  apiKey: z.string().trim().min(8).max(500),
  modelApiKey: z.string().trim().min(8).max(500).optional(),
  orgId: z.string().trim().min(1).max(160),
  workspaceId: z.string().trim().min(1).max(160),
  deploymentId: z.string().trim().min(1).max(160),
  callingNumber: z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'Enter the authorized calling number in E.164 format, such as +14155552671.'),
  confirmSharedImpact: z.literal(true)
}).strict();

const serverInitializationSchema = z.object({
  confirmSharedImpact: z.literal(true)
}).strict();

async function inspectDeployment({ apiKey, orgId, workspaceId, deploymentId }) {
  const url = `https://apps.sarvam.ai/api/app-authoring/v1/orgs/${encodeURIComponent(orgId)}/workspaces/${encodeURIComponent(workspaceId)}/deployments/${encodeURIComponent(deploymentId)}`;
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { 'X-API-Key': apiKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(12_000)
    });
  } catch (error) {
    throw Object.assign(new Error('Sarvam could not be reached to verify this account connection. Retry when the provider is available.'), {
      code: 'SARVAM_UNAVAILABLE', statusCode: 503, cause: error
    });
  }
  if (response.status === 401 || response.status === 403) {
    throw Object.assign(new Error('Sarvam rejected the API key or the key cannot access this workspace.'), { code: 'SARVAM_CREDENTIALS_REJECTED', statusCode: 401 });
  }
  if (response.status === 404) {
    throw Object.assign(new Error('Sarvam could not find this deployment in the supplied organisation and workspace.'), { code: 'SARVAM_DEPLOYMENT_NOT_FOUND', statusCode: 404 });
  }
  if (!response.ok) {
    throw Object.assign(new Error(`Sarvam deployment verification failed with HTTP ${response.status}.`), { code: 'SARVAM_VERIFICATION_FAILED', statusCode: 502 });
  }
  const deployment = await response.json().catch(() => null);
  if (!deployment || String(deployment.deployment_id || '') !== deploymentId) {
    throw Object.assign(new Error('Sarvam returned an unexpected deployment record.'), { code: 'SARVAM_DEPLOYMENT_INVALID', statusCode: 502 });
  }
  const connectionConfigs = Array.isArray(deployment.connection_configs) ? deployment.connection_configs : [];
  const connections = connectionConfigs.map((item) => ({
    connectionId: String(item?.connection_id || ''),
    phoneNumbers: [...new Set((Array.isArray(item?.phone_numbers) ? item.phone_numbers : []).map((phone) => String(phone || '').trim()).filter(Boolean))]
  })).filter((item) => item.connectionId);
  return {
    appId: String(deployment.app_id || ''),
    appVersion: Number.isFinite(Number(deployment.app_version)) ? Number(deployment.app_version) : null,
    deploymentId,
    deploymentName: String(deployment.name || ''),
    deploymentStatus: String(deployment.status || 'unknown'),
    connections,
    checkedAt: new Date().toISOString()
  };
}

export function createCustomerAccountRouter({ config, store, baseStore, registry }) {
  const router = Router();
  const auth = requireAuth(config, store);
  const adminReauth = requireWorkspaceAdminSession(config, store);
  const getAccountId = async (req) => {
    const identity = req.userRecord;
    const saved = String(identity?.defaultAccountId || identity?.accountIds?.[0] || '').trim();
    if (saved) return saved;
    if (resolvePlatformRole(identity, config) || identity?.role === 'admin') return LEGACY_CUSTOMER_ACCOUNT_ID;
    return '';
  };
  const accountAllowed = async (req, accountId) => {
    if (resolvePlatformRole(req.userRecord, config)) return true;
    return Boolean(accountId && ((req.userRecord?.accountIds || []).includes(accountId)
      || (accountId === LEGACY_CUSTOMER_ACCOUNT_ID && req.userRecord?.role === 'admin'
        && !(req.userRecord?.accountIds || []).length)));
  };
  const accountManager = async (req, res, next) => {
    const accountId = await getAccountId(req);
    if (!accountId || !(await accountAllowed(req, accountId))) {
      return res.status(403).json({ error: 'Customer account access is required.', code: 'CUSTOMER_ACCOUNT_FORBIDDEN' });
    }
    const role = req.userRecord?.accountRoles?.[accountId]
      || (accountId === LEGACY_CUSTOMER_ACCOUNT_ID && req.userRecord?.role === 'admin' ? 'owner' : '');
    if (!resolvePlatformRole(req.userRecord, config) && !['owner', 'account_admin'].includes(role)) {
      return res.status(403).json({ error: 'A customer account owner or administrator is required.', code: 'ACCOUNT_ADMIN_REQUIRED' });
    }
    req.customerAccountId = accountId;
    return next();
  };

  router.get('/', auth, async (req, res) => {
    const accountId = await getAccountId(req);
    if (!accountId || !(await accountAllowed(req, accountId))) {
      return res.status(403).json({ error: 'Customer account access is required.', code: 'CUSTOMER_ACCOUNT_FORBIDDEN' });
    }
    const account = await baseStore.getPlatformRecord('customer_account', accountId);
    const companies = registry.list().filter((company) => company.customerAccountId === accountId
      && (!req.userRecord?.companyAccess || req.userRecord.companyAccess.includes(company.companyId)
        || resolvePlatformRole(req.userRecord, config)));
    const integration = await store.getCustomerIntegration(accountId);
    return res.json({
      account: {
        customerAccountId: accountId,
        name: account?.value?.name || 'Customer account',
        status: account?.value?.status || 'active',
        role: req.userRecord?.accountRoles?.[accountId] || (resolvePlatformRole(req.userRecord, config) ? 'platform_admin' : 'member'),
        companyIds: companies.map((company) => company.companyId)
      },
      sarvam: publicCustomerIntegration(integration?.integration || {}, accountId === LEGACY_CUSTOMER_ACCOUNT_ID)
    });
  });

  router.get('/integrations/sarvam', auth, accountManager, async (req, res) => {
    const { integration } = await store.getCustomerIntegration(req.customerAccountId);
    const matchesServerAccount = req.customerAccountId === config.sarvamCustomerAccountId;
    const serverConfiguration = {
      available: Boolean(matchesServerAccount && config.samvaadApiKey && config.sarvamOrgId && config.sarvamWorkspaceId
        && config.samvaadExpectedAppId && config.samvaadExpectedDeploymentId && config.sarvamConnectionId
        && (config.sarvamAgentPhoneNumber || config.telephonyCallerId)),
      matchesCustomerAccount: Boolean(matchesServerAccount),
      hasVoiceApiKey: Boolean(matchesServerAccount && config.samvaadApiKey),
      hasModelApiKey: Boolean(matchesServerAccount && config.sarvamApiKey),
      orgId: matchesServerAccount ? config.sarvamOrgId : '',
      workspaceId: matchesServerAccount ? config.sarvamWorkspaceId : '',
      appId: matchesServerAccount ? config.samvaadExpectedAppId : '',
      appVersion: matchesServerAccount ? config.sarvamAppVersion : null,
      deploymentId: matchesServerAccount ? config.samvaadExpectedDeploymentId : '',
      connectionId: matchesServerAccount ? config.sarvamConnectionId : '',
      callingNumber: matchesServerAccount ? (config.sarvamAgentPhoneNumber || config.telephonyCallerId) : ''
    };
    return res.json({
      integration: publicCustomerIntegration(integration || {}, req.customerAccountId === LEGACY_CUSTOMER_ACCOUNT_ID),
      serverConfiguration
    });
  });

  // One-time initialization for a standalone installation whose server environment is
  // explicitly scoped to this account. The administrator still reauthenticates, confirms
  // the account-wide impact, and the normal encrypted account store remains the source of truth.
  router.post('/integrations/sarvam/initialize-from-server', auth, accountManager, adminReauth, async (req, res) => {
    const confirmation = serverInitializationSchema.safeParse(req.body);
    if (!confirmation.success) {
      return res.status(400).json({ error: 'Confirm the account-wide credential scope to initialize this connection.', code: 'SHARED_IMPACT_CONFIRMATION_REQUIRED' });
    }
    if (req.customerAccountId !== config.sarvamCustomerAccountId) {
      return res.status(409).json({ error: 'Server credentials are scoped to a different customer account.', code: 'SERVER_ACCOUNT_SCOPE_MISMATCH' });
    }
    if (!config.providerCredentialsKeyFromEnv && !config.jwtSecretFromEnv) {
      return res.status(503).json({ error: 'Set PROVIDER_CREDENTIALS_KEY or a stable JWT_SECRET before saving encrypted account credentials.', code: 'STABLE_CREDENTIAL_KEY_REQUIRED' });
    }

    const account = await baseStore.getPlatformRecord('customer_account', req.customerAccountId);
    if (!account?.value || account.value.status !== 'active' || !account.value.ownerUserId
      || !Array.isArray(account.value.memberIds) || !account.value.memberIds.includes(account.value.ownerUserId)) {
      return res.status(409).json({ error: 'The target customer account does not have an active recorded owner.', code: 'ACCOUNT_OWNERSHIP_UNVERIFIED' });
    }
    const currentRole = req.userRecord?.accountRoles?.[req.customerAccountId] || '';
    const platformAdmin = Boolean(resolvePlatformRole(req.userRecord, config));
    if (!platformAdmin && req.userRecord?.userId !== account.value.ownerUserId && currentRole !== 'account_admin') {
      return res.status(403).json({ error: 'Only this customer account owner or an account administrator can initialize shared credentials.', code: 'ACCOUNT_OWNER_REQUIRED' });
    }
    const selectedCompany = registry.get(req.companyId);
    if (!selectedCompany || selectedCompany.customerAccountId !== req.customerAccountId) {
      return res.status(403).json({ error: 'The selected company does not belong to the target customer account.', code: 'COMPANY_ACCOUNT_MISMATCH' });
    }

    const { integration: existing } = await store.getCustomerIntegration(req.customerAccountId);
    if (existing?.voiceApiKey || existing?.modelApiKey) {
      return res.status(409).json({ error: 'This account already has saved credentials. Refresh the connection status before replacing anything.', code: 'ACCOUNT_CREDENTIALS_ALREADY_SAVED' });
    }
    const envFields = {
      apiKey: config.samvaadApiKey,
      ...(config.sarvamApiKey ? { modelApiKey: config.sarvamApiKey } : {}),
      orgId: config.sarvamOrgId,
      workspaceId: config.sarvamWorkspaceId,
      deploymentId: config.samvaadExpectedDeploymentId,
      callingNumber: config.sarvamAgentPhoneNumber || config.telephonyCallerId,
      confirmSharedImpact: true
    };
    const parsed = connectionSchema.safeParse(envFields);
    if (!parsed.success) {
      return res.status(503).json({ error: 'The scoped server configuration is incomplete. No account credentials were changed.', code: 'SERVER_SARVAM_CONFIGURATION_INCOMPLETE' });
    }
    if (!config.samvaadExpectedAppId || !config.sarvamConnectionId || !Number.isInteger(Number(config.sarvamAppVersion))) {
      return res.status(503).json({ error: 'The scoped server configuration is missing the verified agent, version, or connection mapping.', code: 'SERVER_SARVAM_MAPPING_INCOMPLETE' });
    }
    if (!config.sarvamCustomerAccountId || req.customerAccountId !== config.sarvamCustomerAccountId) {
      return res.status(409).json({ error: 'Server configuration is not explicitly scoped to this customer account.', code: 'SERVER_ACCOUNT_SCOPE_MISMATCH' });
    }

    const verified = await inspectDeployment(parsed.data);
    if (verified.appId !== config.samvaadExpectedAppId) {
      return res.status(409).json({ error: 'Sarvam returned a different agent than the server configuration expects.', code: 'SARVAM_APP_MISMATCH' });
    }
    if (verified.appVersion !== Number(config.sarvamAppVersion)) {
      return res.status(409).json({ error: 'Sarvam returned a different published version than the server configuration expects.', code: 'SARVAM_VERSION_MISMATCH' });
    }
    if (verified.deploymentStatus !== 'active') {
      return res.status(409).json({ error: 'The Sarvam deployment is not active; account credentials were not initialized.', code: 'SARVAM_DEPLOYMENT_INACTIVE' });
    }
    const connection = verified.connections.find((item) => item.connectionId === config.sarvamConnectionId
      && item.phoneNumbers.some((phone) => phonesMatch(phone, parsed.data.callingNumber)));
    if (!connection) {
      return res.status(422).json({ error: 'Sarvam did not report the configured connection and purchased number together on this deployment.', code: 'SARVAM_CONNECTION_NUMBER_MISMATCH' });
    }

    const timestamp = verified.checkedAt;
    await store.saveCustomerIntegration({
      provider: 'sarvam',
      status: 'verified',
      voiceApiKey: parsed.data.apiKey,
      ...(parsed.data.modelApiKey ? { modelApiKey: parsed.data.modelApiKey } : {}),
      voiceConfiguration: {
        orgId: parsed.data.orgId,
        workspaceId: parsed.data.workspaceId,
        deploymentId: verified.deploymentId,
        deploymentName: verified.deploymentName,
        appId: verified.appId,
        appVersion: verified.appVersion,
        connectionId: connection.connectionId,
        callingNumber: parsed.data.callingNumber,
        deploymentOwnerCompanyId: selectedCompany.companyId,
        deploymentStatus: verified.deploymentStatus,
        phoneNumbers: connection.phoneNumbers || []
      },
      lastVerifiedAt: timestamp,
      lastError: ''
    }, req.customerAccountId);

    const providerConfig = await store.resolveProviderConfig(config, req.customerAccountId);
    const voiceVerification = await verifySarvamVoiceAgentsSetup({ config: providerConfig, store });
    let modelVerification = { configured: false, ok: false, error: 'No Model API key is configured for this customer account.' };
    if (providerConfig.sarvamApiKey) {
      const modelResult = await testSarvamConnectivity(providerConfig);
      modelVerification = {
        configured: true,
        ok: Boolean(modelResult.ok),
        model: modelResult.model || providerConfig.sarvamChatModel,
        latencyMs: Number.isFinite(modelResult.latencyMs) ? modelResult.latencyMs : null,
        error: modelResult.ok ? '' : (modelResult.error || 'Sarvam Model API verification failed.')
      };
      await store.saveCustomerIntegration({
        sarvamModelStatus: {
          verified: modelVerification.ok,
          checkedAt: new Date().toISOString(),
          lastError: modelVerification.error
        }
      }, req.customerAccountId);
    }

    await writePlatformAudit(store, config, req.user, {
      action: 'account.sarvam_integration_initialized_from_server',
      companyId: req.companyId,
      resource: req.customerAccountId,
      changes: {
        provider: 'sarvam',
        deploymentId: verified.deploymentId,
        deploymentStatus: verified.deploymentStatus,
        voiceVerified: Boolean(voiceVerification.ok && voiceVerification.outboundReady),
        modelVerified: Boolean(modelVerification.ok)
      }
    });
    const { integration } = await store.getCustomerIntegration(req.customerAccountId);
    return res.json({
      ok: Boolean(voiceVerification.ok && voiceVerification.outboundReady),
      integration: publicCustomerIntegration(integration || {}, false),
      voiceVerification: {
        verified: Boolean(voiceVerification.verified),
        connected: Boolean(voiceVerification.connected),
        outboundReady: Boolean(voiceVerification.outboundReady),
        deploymentStatus: voiceVerification.deploymentStatus || 'unverified',
        phoneMatched: Boolean(voiceVerification.isPhoneMatched),
        appVersion: voiceVerification.appVersion ?? null,
        error: voiceVerification.error || ''
      },
      modelVerification
    });
  });

  router.put('/integrations/sarvam', auth, accountManager, adminReauth, async (req, res) => {
    const parsed = connectionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues?.[0]?.message || 'Invalid Sarvam connection details.', code: 'INVALID_ACCOUNT_INTEGRATION' });
    }
    if (!config.providerCredentialsKeyFromEnv && !config.jwtSecretFromEnv) {
      return res.status(503).json({
        error: 'Set PROVIDER_CREDENTIALS_KEY or a stable JWT_SECRET before saving account credentials. The current development key changes after restart.',
        code: 'STABLE_CREDENTIAL_KEY_REQUIRED'
      });
    }
    const verified = await inspectDeployment(parsed.data);
    const callingNumber = parsed.data.callingNumber;
    const connection = verified.connections.find((item) => item.phoneNumbers.some((phone) => phonesMatch(phone, callingNumber)));
    if (!connection) {
      throw Object.assign(new Error('Sarvam did not report this number on the selected deployment. Choose a number authorized under this Sarvam account and deployment.'), {
        code: 'SARVAM_CALLING_NUMBER_NOT_AUTHORIZED', statusCode: 422
      });
    }
    const { integration: previousIntegration } = await store.getCustomerIntegration(req.customerAccountId);
    await store.saveCustomerIntegration({
      provider: 'sarvam',
      status: 'verified',
      voiceApiKey: parsed.data.apiKey,
      ...(parsed.data.modelApiKey ? { modelApiKey: parsed.data.modelApiKey } : {}),
      voiceConfiguration: {
        orgId: parsed.data.orgId,
        workspaceId: parsed.data.workspaceId,
        deploymentId: verified.deploymentId,
        deploymentName: verified.deploymentName,
        appId: verified.appId,
        appVersion: verified.appVersion,
        connectionId: connection.connectionId,
        callingNumber,
        deploymentOwnerCompanyId: previousIntegration?.voiceConfiguration?.deploymentOwnerCompanyId || req.companyId,
        deploymentStatus: verified.deploymentStatus,
        phoneNumbers: connection.phoneNumbers || []
      },
      lastVerifiedAt: verified.checkedAt,
      lastError: ''
    }, req.customerAccountId);
    await writePlatformAudit(store, config, req.user, {
      action: 'account.sarvam_integration_verified',
      companyId: req.companyId,
      resource: req.customerAccountId,
      changes: { provider: 'sarvam', deploymentId: verified.deploymentId, deploymentStatus: verified.deploymentStatus }
    });
    const { integration } = await store.getCustomerIntegration(req.customerAccountId);
    return res.json({ ok: true, integration: publicCustomerIntegration(integration || {}, false) });
  });

  return router;
}
