import { randomUUID } from 'node:crypto';
import { openCredential, sealCredential, openProviderCredentials, sealProviderCredentials } from '../utils/credentialVault.js';

export const LEGACY_CUSTOMER_ACCOUNT_ID = 'acct-legacy-owner';
export const CUSTOMER_ACCOUNT_RECORD_KIND = 'customer_account';
export const CUSTOMER_INTEGRATION_RECORD_KIND = 'customer_account_integration';

export async function providerConfigForStore(store, config = {}) {
  if (typeof store?.resolveProviderConfig !== 'function') return config;
  return store.resolveProviderConfig(config);
}

const nowIso = () => new Date().toISOString();
const accountIdOf = (user) => String(user?.defaultAccountId || user?.accountIds?.[0] || '').trim();

export function isCustomerAccountMember(user, accountId) {
  const id = String(accountId || '').trim();
  if (!id || !user) return false;
  return accountIdOf(user) === id || (Array.isArray(user.accountIds) && user.accountIds.includes(id));
}

export async function addCompanyToCustomerAccount(baseStore, accountId, companyId) {
  if (!accountId || !companyId) return null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const row = await baseStore.getPlatformRecord(CUSTOMER_ACCOUNT_RECORD_KIND, accountId);
    if (!row) throw Object.assign(new Error('Customer account record is missing.'), { code: 'CUSTOMER_ACCOUNT_NOT_FOUND', statusCode: 409 });
    const companyIds = [...new Set([...(row.value.companyIds || []), companyId])];
    if (companyIds.length === (row.value.companyIds || []).length) return row;
    try {
      return await baseStore.savePlatformRecord(CUSTOMER_ACCOUNT_RECORD_KIND, accountId, '', {
        ...row.value, companyIds, updatedAt: nowIso()
      }, row.revision);
    } catch (error) {
      if (error?.code !== 'PLATFORM_RECORD_CONFLICT' || attempt === 3) throw error;
    }
  }
  return null;
}

export async function setCustomerAccountMember(baseStore, accountId, userId, active) {
  if (!accountId || !userId) return null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const row = await baseStore.getPlatformRecord(CUSTOMER_ACCOUNT_RECORD_KIND, accountId);
    if (!row) return null;
    const memberIds = new Set(Array.isArray(row.value.memberIds) ? row.value.memberIds : []);
    if (active) memberIds.add(userId); else memberIds.delete(userId);
    try {
      return await baseStore.savePlatformRecord(CUSTOMER_ACCOUNT_RECORD_KIND, accountId, '', {
        ...row.value, memberIds: [...memberIds], updatedAt: nowIso()
      }, row.revision);
    } catch (error) {
      if (error?.code !== 'PLATFORM_RECORD_CONFLICT' || attempt === 3) throw error;
    }
  }
  return null;
}

export async function ensureCustomerAccountForUser(baseStore, user, { accountId = accountIdOf(user), name = '' } = {}) {
  if (!user?.userId) throw Object.assign(new Error('An active user is required to create a customer account.'), { code: 'ACCOUNT_USER_REQUIRED', statusCode: 400 });
  const resolvedId = String(accountId || `acct-${randomUUID()}`).trim();
  let current = await baseStore.getPlatformRecord(CUSTOMER_ACCOUNT_RECORD_KIND, resolvedId);
  if (!current) {
    const timestamp = nowIso();
    const value = {
      customerAccountId: resolvedId,
      name: String(name || `${user.name || 'Customer'} account`).trim().slice(0, 100),
      status: 'active',
      ownerUserId: user.userId,
      memberIds: [user.userId],
      createdAt: timestamp,
      updatedAt: timestamp
    };
    try {
      current = await baseStore.savePlatformRecord(CUSTOMER_ACCOUNT_RECORD_KIND, resolvedId, '', value, 0);
    } catch (error) {
      if (error?.code !== 'PLATFORM_RECORD_CONFLICT') throw error;
      current = await baseStore.getPlatformRecord(CUSTOMER_ACCOUNT_RECORD_KIND, resolvedId);
    }
  }
  const accountIds = [...new Set([...(Array.isArray(user.accountIds) ? user.accountIds : []), resolvedId])];
  const accountRoles = { ...(user.accountRoles || {}), [resolvedId]: user.accountRoles?.[resolvedId] || (current?.value?.ownerUserId === user.userId ? 'owner' : 'member') };
  if (user.defaultAccountId !== resolvedId || JSON.stringify(accountIds) !== JSON.stringify(user.accountIds || [])
    || JSON.stringify(accountRoles) !== JSON.stringify(user.accountRoles || {})) {
    const updated = await baseStore.updateUser(user.userId, { accountIds, accountRoles, defaultAccountId: user.defaultAccountId || resolvedId });
    user = updated || { ...user, accountIds, accountRoles, defaultAccountId: user.defaultAccountId || resolvedId };
  }
  return { accountId: resolvedId, account: current, user };
}

export function sealCustomerIntegration(value = {}, secret = '') {
  const clean = { ...value };
  const providerFields = sealProviderCredentials({
    sarvamMcpAuth: clean.sarvamMcpAuth || {},
    telephonyConfig: clean.telephonyConfig || {}
  }, secret);
  clean.sarvamMcpAuth = providerFields.sarvamMcpAuth;
  clean.telephonyConfig = providerFields.telephonyConfig;
  if (clean.voiceApiKey) clean.voiceApiKey = sealCredential(clean.voiceApiKey, secret);
  if (clean.modelApiKey) clean.modelApiKey = sealCredential(clean.modelApiKey, secret);
  return clean;
}

export function openCustomerIntegration(value = {}, secret = '') {
  const providerFields = openProviderCredentials({
    sarvamMcpAuth: value.sarvamMcpAuth || {},
    telephonyConfig: value.telephonyConfig || {}
  }, secret);
  return {
    ...value,
    ...providerFields,
    voiceApiKey: value.voiceApiKey ? openCredential(value.voiceApiKey, secret) : '',
    modelApiKey: value.modelApiKey ? openCredential(value.modelApiKey, secret) : ''
  };
}

export function publicCustomerIntegration(value = {}, legacy = false) {
  const auth = value.sarvamMcpAuth || {};
  const voice = value.voiceConfiguration || {};
  const model = value.sarvamModelStatus || {};
  return {
    provider: 'sarvam',
    status: value.status || (legacy ? 'legacy_environment' : (auth.status || 'not_connected')),
    authStatus: auth.status || (legacy ? 'environment_managed' : 'not_connected'),
    authMethod: auth.authMethod || (legacy ? 'environment_managed' : 'none'),
    connectedAt: auth.obtainedAt || value.connectedAt || '',
    expiresAt: auth.expiresAt || '',
    lastVerifiedAt: value.lastVerifiedAt || auth.lastVerifiedAt || '',
    lastError: value.lastError || auth.lastError || '',
    hasRefreshToken: Boolean(auth.refreshToken),
    hasVoiceApiKey: Boolean(value.voiceApiKey),
    hasModelApiKey: Boolean(value.modelApiKey),
    modelApiVerified: Boolean(model.verified),
    modelApiCheckedAt: model.checkedAt || '',
    modelApiLastError: model.lastError || '',
    voiceApiConfigured: Boolean(voice.orgId && voice.workspaceId && voice.deploymentId
      && voice.connectionId && voice.callingNumber && (value.voiceApiKey || legacy)),
    voiceConfiguration: {
      orgId: voice.orgId || '',
      workspaceId: voice.workspaceId || '',
      appId: voice.appId || '',
      deploymentId: voice.deploymentId || '',
      connectionId: voice.connectionId || '',
      callingNumber: voice.callingNumber || '',
      deploymentStatus: voice.deploymentStatus || 'unverified'
    },
    createdAt: value.createdAt || '',
    updatedAt: value.updatedAt || ''
  };
}
