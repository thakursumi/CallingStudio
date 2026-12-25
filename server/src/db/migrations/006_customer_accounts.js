import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { sealCustomerIntegration } from '../../services/customerAccounts.js';
import { sealProviderCredentials } from '../../utils/credentialVault.js';
import { parseMongoTargetSummary } from '../mongoHealth.js';
import { LEGACY_CUSTOMER_ACCOUNT_ID, CUSTOMER_ACCOUNT_RECORD_KIND, CUSTOMER_INTEGRATION_RECORD_KIND } from '../../services/customerAccounts.js';

const EXPECTED_COMPANY_IDS = Object.freeze(['company-m2w', 'company-pr-sparkz-4aw2']);
const EXPECTED_COMPANY_NAMES = Object.freeze({
  'company-m2w': 'Oops! We Did It',
  'company-pr-sparkz-4aw2': 'Almost Done'
});
const MIGRATION_ID = '006_customer_accounts';
const MIGRATION_KIND = 'migration';
const nowIso = () => new Date().toISOString();

function configuredOwner(user, config = {}) {
  return user?.role === 'admin' && user.status !== 'suspended'
    && user.platformRole !== 'platform_support'
    && !config.masterAdminUserIds?.includes(user.userId);
}

function companyRows(settings) {
  return [
    { companyId: 'company-m2w', name: settings.defaultCompany?.name || '', ...(settings.defaultCompany || {}) },
    ...(Array.isArray(settings.companies) ? settings.companies : [])
  ].filter((company) => company.companyId);
}

function distinctNonEmpty(values) {
  return [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))];
}

async function countCompanyData(registry, companyIds) {
  const keys = ['customers', 'leads', 'calls', 'transcripts', 'recordings', 'campaigns', 'followUps', 'appointments'];
  const result = {};
  for (const companyId of companyIds) {
    const tenant = registry.storeFor(companyId);
    const rows = {};
    for (const key of keys) {
      const method = key === 'followUps' ? 'listFollowUps' : `list${key[0].toUpperCase()}${key.slice(1)}`;
      rows[key] = typeof tenant[method] === 'function' ? (await tenant[method]()).length : null;
    }
    result[companyId] = rows;
  }
  return result;
}

function ownerCandidates(users, companies, config = {}) {
  const directlyReferenced = companies.map((company) => company.ownerUserId).filter(Boolean);
  const roleReferenced = users.filter((user) => companies.some((company) => user.companyRoles?.[company.companyId] === 'owner'))
    .map((user) => user.userId);
  const explicit = distinctNonEmpty([...directlyReferenced, ...roleReferenced]);
  if (explicit.length) return users.filter((user) => explicit.includes(user.userId));
  return users.filter((user) => configuredOwner(user, config));
}

export async function planCustomerAccountsMigration({ baseStore, registry, config = {} } = {}) {
  await registry?.refresh?.(true);
  const settings = await baseStore.getSettings();
  const users = await baseStore.listUsers();
  const companies = companyRows(settings);
  const companyIds = companies.map((company) => company.companyId);
  const missingIds = EXPECTED_COMPANY_IDS.filter((id) => !companyIds.includes(id));
  const conflicts = [];
  if (missingIds.length) conflicts.push(`Expected existing stable company IDs are missing: ${missingIds.join(', ')}.`);

  const targetCompanies = companies.filter((company) => EXPECTED_COMPANY_IDS.includes(company.companyId));
  for (const company of targetCompanies) {
    const expectedName = EXPECTED_COMPANY_NAMES[company.companyId];
    if (company.name !== expectedName) {
      conflicts.push(`Company mapping mismatch: ${company.companyId} is ${company.name || '(unnamed)'}, expected ${expectedName}. No account mapping was changed.`);
    }
  }
  const accountIds = distinctNonEmpty(targetCompanies.map((company) => company.accountId));
  if (accountIds.some((id) => id !== LEGACY_CUSTOMER_ACCOUNT_ID)) {
    conflicts.push(`Existing companies reference a different customer account (${accountIds.filter((id) => id !== LEGACY_CUSTOMER_ACCOUNT_ID).join(', ')}); no account merge was attempted.`);
  }
  const accountRow = await baseStore.getPlatformRecord(CUSTOMER_ACCOUNT_RECORD_KIND, LEGACY_CUSTOMER_ACCOUNT_ID);
  const candidates = ownerCandidates(users, targetCompanies, config);
  const ownerUserId = accountRow?.value?.ownerUserId || (candidates.length === 1 ? candidates[0].userId : '');
  if (!ownerUserId) conflicts.push(candidates.length > 1
    ? `Several existing users could own the legacy customer account (${candidates.length} candidates). Set ownerUserId explicitly before applying.`
    : 'No unambiguous active owner could be identified for the legacy customer account. Set ownerUserId explicitly before applying.');
  const owner = users.find((user) => user.userId === ownerUserId) || null;
  if (accountRow?.value?.ownerUserId && owner && owner.role !== 'admin' && !owner.accountRoles?.[LEGACY_CUSTOMER_ACCOUNT_ID]) {
    conflicts.push('The existing customer account owner mapping does not match a current account owner membership.');
  }

  const providerRefs = companies.map((company) => company.profile?.provider || {});
  for (const [label, field] of [['organisation', 'orgId'], ['workspace', 'workspaceId'], ['provider account', 'providerAccountId']]) {
    const values = distinctNonEmpty(providerRefs.map((provider) => provider[field]));
    if (values.length > 1) conflicts.push(`Companies have conflicting Sarvam ${label} references; no credentials were merged.`);
  }

  const integrationRow = await baseStore.getPlatformRecord(CUSTOMER_INTEGRATION_RECORD_KIND, LEGACY_CUSTOMER_ACCOUNT_ID);
  const globalAuth = settings.sarvamMcpAuth || {};
  const globalVoiceSettings = settings.sarvamVoiceStatus || {};
  const existingIntegration = Boolean(integrationRow?.value);
  const integrationStatus = existingIntegration
    ? (integrationRow.value.status || 'existing_account_connection')
    : (globalAuth.status === 'connected' || config.samvaadApiKey || config.sarvamAnalyticsApiKey ? 'legacy_connection_to_copy' : 'not_configured');
  const dataCountsBefore = registry ? await countCompanyData(registry, companyIds.filter((id) => EXPECTED_COMPANY_IDS.includes(id))) : null;
  const marker = await baseStore.getPlatformRecord(MIGRATION_KIND, MIGRATION_ID);
  return {
    migrationId: MIGRATION_ID,
    dryRun: true,
    alreadyApplied: Boolean(marker?.value?.appliedAt),
    safeToApply: conflicts.length === 0,
    conflicts,
    owner: owner ? { userId: owner.userId, role: owner.role, status: owner.status || 'active' } : null,
    account: {
      customerAccountId: LEGACY_CUSTOMER_ACCOUNT_ID,
      companyIds: EXPECTED_COMPANY_IDS,
      companyNames: EXPECTED_COMPANY_NAMES,
      status: accountRow?.value?.status || 'will_create'
    },
    integration: {
      status: integrationStatus,
      sharedMcpAuthPresent: Boolean(globalAuth.accessToken || globalAuth.refreshToken),
      voiceEnvironmentConfigured: Boolean(config.samvaadApiKey || config.sarvamAnalyticsApiKey),
      lastVoiceVerificationAt: globalVoiceSettings.verifiedAt || globalVoiceSettings.checkedAt || '',
      companyProviderConflict: conflicts.some((item) => item.includes('conflicting Sarvam'))
    },
    companyIds,
    dataCountsBefore,
    existingIntegration
  };
}

async function requireVerifiedMongo(baseStore) {
  const snapshot = baseStore.getMode?.() || {};
  if (snapshot.mode !== 'mongodb' || snapshot.verified === false) {
    throw Object.assign(new Error('Customer-account migration is blocked: the primary MongoDB database is not verified. No local fallback was used.'), {
      code: 'MONGODB_UNAVAILABLE', statusCode: 503
    });
  }
  const health = await baseStore.verifyHealth?.();
  if (!health || health.mode !== 'mongodb' || health.verified === false || health.pingOk === false || health.writeReadVerified === false) {
    throw Object.assign(new Error(`Customer-account migration is blocked: MongoDB health verification did not pass (${health?.summary || 'no verified primary database'}).`), {
      code: 'MONGODB_UNAVAILABLE', statusCode: 503
    });
  }
  return health;
}

async function writeBackup({ baseStore, config, settings, owner, existingAccount, existingIntegration, backupPath }) {
  const payload = {
    migrationId: MIGRATION_ID,
    createdAt: nowIso(),
    settings: sealProviderCredentials(settings, config?.providerCredentialsKey || config?.jwtSecret || ''),
    owner,
    existingAccount,
    existingIntegration
  };
  await fs.mkdir(path.dirname(backupPath), { recursive: true });
  await fs.writeFile(backupPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  await fs.chmod(backupPath, 0o600).catch(() => {});
  if (typeof baseStore.exportMongoSnapshotToLocalBackup === 'function') {
    await baseStore.exportMongoSnapshotToLocalBackup().catch(() => ({ synced: false }));
  }
  return backupPath;
}

async function putPlatformRecord(baseStore, kind, recordId, value) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const current = await baseStore.getPlatformRecord(kind, recordId);
    try {
      return await baseStore.savePlatformRecord(kind, recordId, '', value, current?.revision || 0);
    } catch (error) {
      if (error?.code !== 'PLATFORM_RECORD_CONFLICT' || attempt === 3) throw error;
    }
  }
  return null;
}

export async function runCustomerAccountsMigration({
  baseStore, registry, config = {}, dryRun = true,
  backupPath = fileURLToPath(new URL('../../../data/backups', import.meta.url))
} = {}) {
  const plan = await planCustomerAccountsMigration({ baseStore, registry, config });
  if (dryRun) return plan;
  if (!plan.safeToApply) {
    throw Object.assign(new Error(`Customer-account migration has conflicts: ${plan.conflicts.join(' ')}`), { code: 'CUSTOMER_ACCOUNT_MIGRATION_CONFLICT', statusCode: 409, plan });
  }
  await requireVerifiedMongo(baseStore);
  const settings = await baseStore.getSettings();
  const users = await baseStore.listUsers();
  const owner = users.find((user) => user.userId === plan.owner.userId);
  if (!owner) throw Object.assign(new Error('The planned account owner disappeared before migration.'), { code: 'CUSTOMER_ACCOUNT_OWNER_CHANGED', statusCode: 409 });
  const existingAccount = await baseStore.getPlatformRecord(CUSTOMER_ACCOUNT_RECORD_KIND, LEGACY_CUSTOMER_ACCOUNT_ID);
  const existingIntegration = await baseStore.getPlatformRecord(CUSTOMER_INTEGRATION_RECORD_KIND, LEGACY_CUSTOMER_ACCOUNT_ID);
  const outputPath = path.join(backupPath, `customer-accounts-006-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.json`);
  await writeBackup({ baseStore, config, settings, owner, existingAccount, existingIntegration, backupPath: outputPath });

  const timestamp = nowIso();
  const currentCompanies = Array.isArray(settings.companies) ? settings.companies : [];
  const companies = currentCompanies.map((company) => EXPECTED_COMPANY_IDS.includes(company.companyId)
    ? { ...company, accountId: LEGACY_CUSTOMER_ACCOUNT_ID, ownerUserId: company.ownerUserId || owner.userId }
    : company);
  const liveCompanyId = settings.liveCompanyId || 'company-m2w';
  const defaultCompany = {
    ...(settings.defaultCompany || {}),
    accountId: LEGACY_CUSTOMER_ACCOUNT_ID,
    ownerUserId: settings.defaultCompany?.ownerUserId || owner.userId
  };
  if (liveCompanyId === 'company-m2w') {
    defaultCompany.settings = { ...(defaultCompany.settings || {}), sarvamVoiceStatus: settings.sarvamVoiceStatus || {} };
  } else {
    const live = companies.find((company) => company.companyId === liveCompanyId);
    if (live && EXPECTED_COMPANY_IDS.includes(liveCompanyId)) {
      live.settings = { ...(live.settings || {}), sarvamVoiceStatus: settings.sarvamVoiceStatus || {} };
    }
  }

  const updatedUser = await baseStore.updateUser(owner.userId, {
    accountIds: [...new Set([...(owner.accountIds || []), LEGACY_CUSTOMER_ACCOUNT_ID])],
    defaultAccountId: owner.defaultAccountId || LEGACY_CUSTOMER_ACCOUNT_ID,
    accountRoles: { ...(owner.accountRoles || {}), [LEGACY_CUSTOMER_ACCOUNT_ID]: 'owner' }
  });
  if (!updatedUser) throw Object.assign(new Error('Could not assign the existing owner to the legacy customer account.'), { code: 'CUSTOMER_ACCOUNT_OWNER_WRITE_FAILED', statusCode: 503 });

  await putPlatformRecord(baseStore, CUSTOMER_ACCOUNT_RECORD_KIND, LEGACY_CUSTOMER_ACCOUNT_ID, {
    customerAccountId: LEGACY_CUSTOMER_ACCOUNT_ID,
    name: settings.defaultCompany?.name || settings.businessProfile?.companyName || 'Existing owner account',
    status: 'active',
    ownerUserId: owner.userId,
    memberIds: [...new Set([...(existingAccount?.value?.memberIds || []), owner.userId])],
    companyIds: [...new Set([...(existingAccount?.value?.companyIds || []), ...EXPECTED_COMPANY_IDS])],
    migratedFrom: 'pre-account company registry',
    createdAt: existingAccount?.value?.createdAt || timestamp,
    updatedAt: timestamp
  });

  const voiceConfiguration = {
    orgId: config.sarvamOrgId || '',
    workspaceId: config.sarvamWorkspaceId || '',
    appId: config.samvaadExpectedAppId || '',
    deploymentId: config.samvaadExpectedDeploymentId || '',
    connectionId: config.sarvamConnectionId || '',
    callingNumber: config.sarvamAgentPhoneNumber || '',
    deploymentStatus: settings.sarvamVoiceStatus?.deploymentStatus || 'unverified'
  };
  const integration = {
    ...(existingIntegration?.value || {}),
    provider: 'sarvam',
    status: existingIntegration?.value?.status || (settings.sarvamMcpAuth?.status === 'connected' ? 'legacy_environment' : 'not_configured'),
    credentialSource: 'legacy_owner_environment_and_platform_settings',
    sarvamMcpAuth: settings.sarvamMcpAuth || {},
    telephonyConfig: settings.telephonyConfig || {},
    voiceConfiguration: { ...(existingIntegration?.value?.voiceConfiguration || {}), ...voiceConfiguration },
    lastVerifiedAt: settings.sarvamVoiceStatus?.verifiedAt || settings.sarvamVoiceStatus?.checkedAt || '',
    createdAt: existingIntegration?.value?.createdAt || timestamp,
    updatedAt: timestamp
  };
  await putPlatformRecord(baseStore, CUSTOMER_INTEGRATION_RECORD_KIND, LEGACY_CUSTOMER_ACCOUNT_ID,
    sealCustomerIntegration(integration, config.providerCredentialsKey || config.jwtSecret || ''));
  await baseStore.updateSettings({ companies, defaultCompany });

  const dataCountsAfter = registry ? await countCompanyData(registry, EXPECTED_COMPANY_IDS) : null;
  if (JSON.stringify(dataCountsAfter) !== JSON.stringify(plan.dataCountsBefore)) {
    throw Object.assign(new Error('Migration count validation failed. Company CRM record counts changed; inspect the migration backup before continuing.'), {
      code: 'CUSTOMER_ACCOUNT_COUNT_MISMATCH', statusCode: 500, dataCountsBefore: plan.dataCountsBefore, dataCountsAfter
    });
  }

  const finishedAt = nowIso();
  await putPlatformRecord(baseStore, MIGRATION_KIND, MIGRATION_ID, {
    migrationId: MIGRATION_ID,
    appliedAt: finishedAt,
    backupPath: outputPath,
    ownerUserId: owner.userId,
    companyIds: EXPECTED_COMPANY_IDS,
    countsBefore: plan.dataCountsBefore,
    countsAfter: dataCountsAfter,
    reversible: true
  });
  return { ...plan, dryRun: false, alreadyApplied: false, appliedAt: finishedAt, backupPath: outputPath, dataCountsAfter };
}

function localMirrorPath(config) {
  const target = String(config.mongodbUri || '').trim();
  if (!target) return fileURLToPath(new URL('../../../data/m2w-local-db.json', import.meta.url));
  const safe = (value) => String(value || 'default').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const summary = parseMongoTargetSummary(target);
  return fileURLToPath(new URL(`../../../data/m2w-local-db--${safe(summary.host)}--${safe(summary.databaseName || 'default')}.json`, import.meta.url));
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const args = new Set(process.argv.slice(2));
  const apply = args.has('--apply');
  if (apply && !args.has('--confirm-mongo')) {
    console.error('Refusing apply. Pass both --apply and --confirm-mongo after reviewing the dry-run plan.');
    process.exitCode = 2;
  } else {
    const [{ loadConfig }, { createDataStore }, { createCompanyRegistry }] = await Promise.all([
      import('../../config/env.js'), import('../store.js'), import('../companies.js')
    ]);
    const config = loadConfig();
    const localOnly = !apply;
    const baseStore = await createDataStore(config, {
      deferInitialConnect: false,
      skipSampleSeed: true,
      ...(localOnly ? { forceLocalStore: true, dataFilePath: localMirrorPath(config) } : {})
    });
    const registry = createCompanyRegistry({
      config, baseStore,
      ...(localOnly ? { storeOptions: { forceLocalStore: true, skipSampleSeed: true } } : {})
    });
    try {
      if (apply && baseStore.getMode().mode !== 'mongodb') {
        throw Object.assign(new Error('MongoDB is unavailable or unverified. The account migration did not run.'), { code: 'MONGODB_UNAVAILABLE' });
      }
      const result = await runCustomerAccountsMigration({ baseStore, registry, config, dryRun: !apply });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Customer-account migration failed [${error.code || 'MIGRATION_FAILED'}]: ${error.message}`);
      if (error.plan) console.error(JSON.stringify(error.plan, null, 2));
      process.exitCode = 1;
    } finally {
      await registry.close();
      await baseStore.close();
    }
  }
}
