import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });

const trim = (value) => (typeof value === 'string' ? value.trim() : '');

export function normalizeOriginUrl(value = '') {
  return trim(value).replace(/\/+$/, '');
}

export function parseAllowedOrigins(rawOrigin = '', isProd = false) {
  const parsed = String(rawOrigin || '')
    .split(',')
    .map((entry) => normalizeOriginUrl(entry))
    .filter(Boolean);
  if (parsed.length === 0 && !isProd) {
    return ['http://localhost:5173'];
  }
  return [...new Set(parsed)];
}

export function isLoopbackUrl(value = '') {
  const clean = trim(value);
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    return ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname) || parsed.hostname.endsWith('.local');
  } catch {
    return false;
  }
}

const runtimeDevJwtSecret = crypto.randomBytes(32).toString('hex');

export function loadConfig() {
  const nodeEnv = trim(process.env.NODE_ENV) || 'development';
  const isProd = nodeEnv === 'production';
  const jwtSecret = trim(process.env.JWT_SECRET);
  const configuredCredentialKey = trim(process.env.PROVIDER_CREDENTIALS_KEY);
  const clientOriginRaw = trim(process.env.CLIENT_ORIGIN) || (isProd ? '' : 'http://localhost:5173');
  const clientOrigins = parseAllowedOrigins(clientOriginRaw, isProd);

  const configuredSarvamPhone = trim(process.env.SAMVAAD_PHONE_NUMBER);
  const config = {
    nodeEnv,
    isProd,
    host: trim(process.env.HOST) || (isProd ? '0.0.0.0' : '127.0.0.1'),
    port: Number(process.env.PORT || 4000),
    clientOrigin: clientOriginRaw,
    publicAppUrl: trim(process.env.PUBLIC_APP_URL) || clientOrigins[0] || '',
    clientOrigins,
    sarvamApiKey: trim(process.env.SARVAM_API_KEY),
    sarvamCustomerAccountId: trim(process.env.SARVAM_CUSTOMER_ACCOUNT_ID),
    sarvamChatModel: trim(process.env.SARVAM_CHAT_MODEL) || 'sarvam-105b-conversations',
    sarvamAnalysisModel: trim(process.env.SARVAM_ANALYSIS_MODEL) || 'sarvam-105b-conversations',
    sarvamSttModel: trim(process.env.SARVAM_STT_MODEL) || 'saaras:v4',
    sarvamTtsModel: trim(process.env.SARVAM_TTS_MODEL) || 'bulbul:v4-flash',
    sarvamTtsSpeaker: trim(process.env.SARVAM_TTS_SPEAKER) || 'simran_enhi_customer',
    mongodbUri: trim(process.env.MONGODB_URI),
    redisUrl: trim(process.env.REDIS_URL),
    jwtSecret: jwtSecret || (isProd ? '' : runtimeDevJwtSecret),
    jwtSecretFromEnv: Boolean(jwtSecret),
    masterAdminJwtSecret: trim(process.env.MASTER_ADMIN_JWT_SECRET),
    masterAdminJwtSecretFromEnv: Boolean(trim(process.env.MASTER_ADMIN_JWT_SECRET)),
    masterAdminUserIds: trim(process.env.MASTER_ADMIN_USER_IDS).split(',').map((id) => id.trim()).filter(Boolean),
    platformAuditKey: trim(process.env.PLATFORM_AUDIT_KEY),
    providerCredentialsKey: configuredCredentialKey || jwtSecret || (!isProd ? runtimeDevJwtSecret : ''),
    providerCredentialsKeyFromEnv: Boolean(configuredCredentialKey),
    allowLegacyJwtCredentialKey: trim(process.env.ALLOW_LEGACY_JWT_CREDENTIAL_KEY) === 'true',
    allowSharedAdminJwtSecret: trim(process.env.ALLOW_SHARED_ADMIN_JWT_SECRET) === 'true',
    enableLocalMongoMirror: trim(process.env.ENABLE_LOCAL_MONGO_MIRROR) === ''
      ? !isProd
      : trim(process.env.ENABLE_LOCAL_MONGO_MIRROR) === 'true',
    sarvamOAuthRefreshThresholdMinutes: Math.max(1, Number(process.env.SARVAM_OAUTH_REFRESH_THRESHOLD_MINUTES || 120)),
    recordingStorageDriver: trim(process.env.RECORDING_STORAGE_DRIVER) || 'local',
    mongoMaxPoolSize: Math.min(100, Math.max(2, Number(process.env.MONGO_MAX_POOL_SIZE || 12))),
    mongoServerSelectionTimeoutMs: Math.min(60_000, Math.max(3_000, Number(process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS || 10_000))),
    mongoConnectTimeoutMs: Math.min(60_000, Math.max(3_000, Number(process.env.MONGO_CONNECT_TIMEOUT_MS || 10_000))),
    mongoSocketTimeoutMs: Math.min(120_000, Math.max(8_000, Number(process.env.MONGO_SOCKET_TIMEOUT_MS || 30_000))),
    mongoHeartbeatFrequencyMs: Math.min(60_000, Math.max(5_000, Number(process.env.MONGO_HEARTBEAT_FREQUENCY_MS || 10_000))),
    allowDevAuth: !isProd && trim(process.env.ALLOW_DEV_AUTH) !== 'false',
    n8nEnabled: trim(process.env.N8N_ENABLED) === ''
      ? Boolean(trim(process.env.N8N_WEBHOOK_URL))
      : trim(process.env.N8N_ENABLED) === 'true',
    n8nWebhookUrl: trim(process.env.N8N_WEBHOOK_URL),
    n8nWebhookTestUrl: trim(process.env.N8N_WEBHOOK_TEST_URL),
    n8nFollowupWebhookUrl: trim(process.env.N8N_FOLLOWUP_WEBHOOK_URL),
    n8nSiteVisitWebhookUrl: trim(process.env.N8N_SITE_VISIT_WEBHOOK_URL),
    n8nCampaignWebhookUrl: trim(process.env.N8N_CAMPAIGN_WEBHOOK_URL),
    n8nWebhookSecret: trim(process.env.N8N_WEBHOOK_SECRET),
    n8nApiUrl: trim(process.env.N8N_API_URL),
    n8nApiKey: trim(process.env.N8N_API_KEY),
    telephonyProvider: 'sarvam_samvaad',
    telephonyCallerId: configuredSarvamPhone,
    sarvamAgentPhoneNumber: configuredSarvamPhone,
    dataRetentionDays: Math.max(1, Number(process.env.DATA_RETENTION_DAYS || 90)),
    recordingConsentRequired: trim(process.env.RECORDING_CONSENT_REQUIRED) !== 'false',
    initialAdminName: trim(process.env.INITIAL_ADMIN_NAME) || 'Workspace Admin',
    initialAdminEmail: trim(process.env.INITIAL_ADMIN_EMAIL),
    initialAdminPassword: trim(process.env.INITIAL_ADMIN_PASSWORD),
    adminSetupToken: trim(process.env.ADMIN_SETUP_TOKEN),
    disablePublicSetup: trim(process.env.DISABLE_PUBLIC_SETUP) === 'true',
    authEmailWebhookUrl: trim(process.env.AUTH_EMAIL_WEBHOOK_URL),
    authEmailWebhookToken: trim(process.env.AUTH_EMAIL_WEBHOOK_TOKEN),
    samvaadExpectedAppId: trim(process.env.SARVAM_SAMVAAD_APP_ID),
    samvaadExpectedDeploymentId: trim(process.env.SARVAM_SAMVAAD_DEPLOYMENT_ID),
    sarvamAppVersion: (() => {
      const v = trim(process.env.SARVAM_SAMVAAD_APP_VERSION);
      return v ? Number(v) : null;
    })(),
    sarvamConnectionId: trim(process.env.SARVAM_CONNECTION_ID),
    samvaadAutoSyncEnabled: trim(process.env.SAMVAAD_AUTO_SYNC_ENABLED) !== 'false',
    samvaadSyncIntervalSeconds: Math.max(30, Number(process.env.SAMVAAD_SYNC_INTERVAL_SECONDS || 60)),
    samvaadWebhookSecret: trim(process.env.SAMVAAD_WEBHOOK_SECRET),
    sarvamOutboundWebhookId: trim(process.env.SARVAM_OUTBOUND_WEBHOOK_ID),
    crmLookupToken: trim(process.env.CRM_LOOKUP_TOKEN),
    sarvamOrgId: trim(process.env.SARVAM_ORG_ID),
    sarvamWorkspaceId: trim(process.env.SARVAM_WORKSPACE_ID),
    samvaadApiKey: trim(process.env.SAMVAAD_API_KEY),
    sarvamAnalyticsApiKey: trim(process.env.SAMVAAD_API_KEY),
    sarvamMcpUrl: trim(process.env.SARVAM_MCP_URL) || 'https://mcp.sarvam.ai/voice-agents',
    sarvamMcpAccessToken: trim(process.env.SARVAM_MCP_ACCESS_TOKEN),
    samvaadApiKeyVar: 'SAMVAAD_API_KEY',
    sarvamVoiceApiKeyFromEnv: Boolean(trim(process.env.SAMVAAD_API_KEY)),
    publicWebhookBaseUrl: trim(process.env.PUBLIC_WEBHOOK_BASE_URL).replace(/\/+$/, ''),
    callingHoursStart: trim(process.env.CALLING_HOURS_START) || '09:30',
    callingHoursEnd: trim(process.env.CALLING_HOURS_END) || '19:00',
    callingHoursTimezone: trim(process.env.CALLING_HOURS_TIMEZONE) || 'Asia/Kolkata',
    // Strict mode: manual dials to numbers with no stored permission evidence are blocked (CONSENT_REQUIRED).
    // Default (false): unknown consent is allowed for authenticated operators; explicit DNC/revoked is always blocked.
    outboundRequireDocumentedConsent: trim(process.env.OUTBOUND_REQUIRE_DOCUMENTED_CONSENT) === 'true',
    samvaadReplayWindowSeconds: Math.max(30, Number(process.env.SAMVAAD_REPLAY_WINDOW_SECONDS || 300)),
    recordingsDir: trim(process.env.RECORDINGS_DIR) || fileURLToPath(new URL('../../data/recordings', import.meta.url)),
    skipSampleSeed: trim(process.env.SKIP_SAMPLE_SEED) === 'true' || isProd
  };

  return config;
}

export function validateEnvironment(config) {
  const warnings = [];
  const errors = [];

  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    errors.push('PORT must be a valid TCP port (1-65535).');
  }
  if (!config.sarvamApiKey) {
    warnings.push('SARVAM_API_KEY is not set in server/.env. Live Sarvam Chat, STT, and TTS calls will fail cleanly until configured.');
  }
  if (!config.jwtSecret) {
    errors.push('JWT_SECRET is required in production mode.');
  } else if (!config.jwtSecretFromEnv) {
    warnings.push('JWT_SECRET is not set in server/.env; using ephemeral per-boot dev secret.');
  }
  if (!config.providerCredentialsKeyFromEnv && !config.jwtSecretFromEnv) {
    warnings.push('PROVIDER_CREDENTIALS_KEY or a stable JWT_SECRET is recommended; provider tokens encrypted with the development key cannot be read after restart.');
  }
  if (!config.mongodbUri) {
    if (config.isProd) {
      errors.push('MONGODB_URI is required in production mode for persistent multi-company storage.');
    } else {
      warnings.push('MONGODB_URI is not set; using local JSON store fallback (server/data/m2w-local-db.json) for development.');
    }
  }
  if (!config.redisUrl) {
    warnings.push('REDIS_URL is not set; using in-process campaign queue fallback for development.');
  }
  if (config.isProd) {
    if (!config.clientOrigins || config.clientOrigins.length === 0) {
      errors.push('CLIENT_ORIGIN is required in production mode (comma-separated HTTPS frontend origins).');
    } else {
      const insecureOrigins = config.clientOrigins.filter((origin) => {
        try {
          const parsed = new URL(origin);
          return parsed.protocol !== 'https:' || isLoopbackUrl(origin);
        } catch {
          return true;
        }
      });
      if (insecureOrigins.length > 0) {
        errors.push(`CLIENT_ORIGIN must contain valid non-loopback HTTPS origins in production (${insecureOrigins.join(', ')}).`);
      }
    }
    if (!config.providerCredentialsKeyFromEnv) {
      if (config.allowLegacyJwtCredentialKey && config.jwtSecretFromEnv) {
        warnings.push('PROVIDER_CREDENTIALS_KEY is not separate from JWT_SECRET (allowed via ALLOW_LEGACY_JWT_CREDENTIAL_KEY=true). Plan key separation before rotating JWT_SECRET.');
      } else {
        errors.push('PROVIDER_CREDENTIALS_KEY must be set separately from JWT_SECRET in production mode (or temporarily set ALLOW_LEGACY_JWT_CREDENTIAL_KEY=true if existing credentials were encrypted with JWT_SECRET).');
      }
    } else if (config.jwtSecretFromEnv && config.providerCredentialsKey === config.jwtSecret) {
      errors.push('PROVIDER_CREDENTIALS_KEY must differ from JWT_SECRET in production mode.');
    }
    if (!config.masterAdminJwtSecretFromEnv) {
      if (config.allowSharedAdminJwtSecret && config.jwtSecretFromEnv) {
        warnings.push('MASTER_ADMIN_JWT_SECRET shares JWT_SECRET (allowed via ALLOW_SHARED_ADMIN_JWT_SECRET=true). Configure a dedicated secret.');
      } else {
        errors.push('MASTER_ADMIN_JWT_SECRET must be set separately from JWT_SECRET in production mode (or set ALLOW_SHARED_ADMIN_JWT_SECRET=true temporarily).');
      }
    } else if (config.jwtSecretFromEnv && config.masterAdminJwtSecret === config.jwtSecret) {
      errors.push('MASTER_ADMIN_JWT_SECRET must differ from JWT_SECRET in production mode.');
    }
    if (!config.publicWebhookBaseUrl) {
      errors.push('PUBLIC_WEBHOOK_BASE_URL is required in production mode (HTTPS backend origin for OAuth callbacks and webhooks).');
    } else {
      try {
        const parsedWebhookBase = new URL(config.publicWebhookBaseUrl);
        if (parsedWebhookBase.protocol !== 'https:' || isLoopbackUrl(config.publicWebhookBaseUrl)) {
          errors.push('PUBLIC_WEBHOOK_BASE_URL must be a valid non-loopback HTTPS URL in production mode.');
        }
      } catch {
        errors.push('PUBLIC_WEBHOOK_BASE_URL is not a valid URL.');
      }
    }
  }
  if (config.initialAdminEmail && (!config.initialAdminPassword || config.initialAdminPassword.length < 8)) {
    warnings.push('INITIAL_ADMIN_EMAIL is set but INITIAL_ADMIN_PASSWORD is missing or shorter than 8 characters; automatic admin seeding skipped.');
  }
  if (config.isProd && config.n8nWebhookUrl && !config.n8nWebhookSecret) {
    warnings.push('N8N_WEBHOOK_SECRET is empty while N8N_WEBHOOK_URL is configured.');
  }
  const loopbackWebhooks = [
    ['N8N_WEBHOOK_URL', config.n8nWebhookUrl],
    ['N8N_FOLLOWUP_WEBHOOK_URL', config.n8nFollowupWebhookUrl],
    ['N8N_SITE_VISIT_WEBHOOK_URL', config.n8nSiteVisitWebhookUrl],
    ['N8N_CAMPAIGN_WEBHOOK_URL', config.n8nCampaignWebhookUrl]
  ].filter(([, url]) => isLoopbackUrl(url));
  if (config.isProd && loopbackWebhooks.length > 0) {
    warnings.push(
      `Loopback n8n webhook URL(s) detected in production (${loopbackWebhooks.map(([k]) => k).join(', ')}). Replace 127.0.0.1/localhost URLs with your n8n Cloud HTTPS webhook URLs.`
    );
  }
  if (!config.samvaadWebhookSecret) {
    warnings.push('SAMVAAD_WEBHOOK_SECRET is unset; POST /api/webhooks/samvaad rejects unauthenticated webhooks until configured.');
  }
  if (!config.crmLookupToken) {
    warnings.push('CRM_LOOKUP_TOKEN is unset; /api/crm/on-start rejects external Sarvam tool lookups until configured.');
  }
  if (!config.sarvamAgentPhoneNumber) {
    warnings.push('No Sarvam agent phone number is configured; telephony remains unavailable until a number is verified from the authorized account.');
  }
  if (!config.sarvamOrgId || !config.sarvamWorkspaceId || !(config.samvaadApiKey || config.sarvamAnalyticsApiKey)) {
    warnings.push('Sarvam Voice Agents Workspace credentials (SARVAM_ORG_ID, SARVAM_WORKSPACE_ID, SAMVAAD_API_KEY) are incomplete; Instant Outbound & live deployment verification stay Not Ready until verified.');
  }

  return { valid: errors.length === 0, errors, warnings };
}
