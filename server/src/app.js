import http from 'node:http';
import { randomUUID } from 'node:crypto';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { companyAllowed, companyRoleForUser, peekAuthUser, requireAuth, requireRole, resolvePlatformRole, sessionIsCurrent, validateZod } from './middleware/auth.js';
import { testChatSchema } from './validation/schemas.js';
import { createAuthRouter } from './routes/auth.js';
import { createAgentsRouter } from './routes/agents.js';
import { createLeadsRouter } from './routes/leads.js';
import { createCallsRouter } from './routes/calls.js';
import { createAppointmentsRouter } from './routes/appointments.js';
import { createFollowUpsRouter } from './routes/followups.js';
import { createCampaignsRouter } from './routes/campaigns.js';
import { createIntegrationsRouter } from './routes/integrations.js';
import { createSamvaadRouter } from './routes/samvaad.js';
import { createLearningRouter } from './routes/learning.js';
import { createTransfersRouter } from './routes/transfers.js';
import { attachVoiceWebSocketServer } from './services/voiceOrchestrator.js';
import { getTelephonyStatus } from './services/telephony.js';
import { createCompanyRegistry, createScopedStore, runInCompany, DEFAULT_COMPANY_ID } from './db/companies.js';
import { createCompaniesRouter } from './routes/companies.js';
import { createMasterAdminRouter } from './routes/masterAdmin.js';
import { createWorkspaceSupportRouter } from './routes/workspaceSupport.js';
import { createCustomerAccountRouter } from './routes/customerAccount.js';
import { createInboundRoutingRouter } from './routes/inboundRouting.js';
import { createBrandingRouter } from './routes/branding.js';
import { assertWorkspaceOperation, crmRequestFeatures } from './services/platformPolicy.js';
import { writePlatformAudit } from './services/platformAudit.js';

const crmAuditAction = (method, path) => {
  if (method === 'GET' && /^\/recordings\/[^/]+\/audio$/.test(path)) return 'crm.recording_accessed';
  if (method === 'GET' && /\/export(?:\.|\/|$)/.test(path)) return 'crm.export_accessed';
  if (method === 'PUT' && /^\/companies\/[^/]+\/access$/.test(path)) return 'roles.company_updated';
  if (method === 'POST' && /^\/agents\/[^/]+\/versions\/(?:[^/]+\/deploy|rollback)$/.test(path)) return 'agents.live_script_changed';
  if (method === 'POST' && /^\/companies\/[^/]+\/activate$/.test(path)) return 'numbers.shared_reassigned';
  return '';
};

export function createApp({ config, store: baseStore, queueManager, companyStoreOptions = {}, companyDataDir }) {
  // Company workspaces: the default company uses `baseStore` unchanged; others get isolated stores.
  const companyRegistry = createCompanyRegistry({ config, baseStore, storeOptions: companyStoreOptions, dataDir: companyDataDir });
  const store = createScopedStore(baseStore, companyRegistry);
  let tenantMaintenanceSnapshot = {};
  let tenantMaintenanceReadAt = 0;
  const getTenantMaintenance = async () => {
    if (Date.now() - tenantMaintenanceReadAt > 1000) {
      tenantMaintenanceSnapshot = (await baseStore.getSettings().catch(() => ({})))?.tenantMaintenance || {};
      tenantMaintenanceReadAt = Date.now();
    }
    return tenantMaintenanceSnapshot;
  };
  const app = express();
  // Development can still sit behind a local tunnel/reverse proxy (for example,
  // cloudflared). Trust forwarded client headers only when the immediate peer is
  // loopback; production keeps its single-proxy deployment setting.
  app.set('trust proxy', config.isProd ? 1 : 'loopback');

  const allowedOrigins = new Set(
    (Array.isArray(config.clientOrigins) && config.clientOrigins.length > 0
      ? config.clientOrigins
      : String(config.clientOrigin || '').split(','))
      .map((s) => String(s || '').trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );
  if (!config.isProd) {
    allowedOrigins.add('http://localhost:5173');
    allowedOrigins.add('http://127.0.0.1:5173');
  }

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const incoming = String(req.headers['x-request-id'] || '').trim().replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 64);
    req.requestId = incoming || randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    next();
  });
  app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' }
  }));
  app.use(cors({
    origin: (origin, callback) => {
      const normalized = origin ? String(origin).trim().replace(/\/+$/, '') : '';
      if (!normalized || allowedOrigins.has(normalized)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Admin-Setup-Token',
      'X-M2W-Signature',
      'X-M2W-Event',
      'X-M2W-Timestamp',
      'X-Workspace-Admin-Token',
      'X-Requested-With',
      'X-Request-Id',
      'X-Company-Id'
    ]
  }));
  const smallJson = express.json({
    limit: '512kb',
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    }
  });
  const importJson = express.json({
    limit: '8mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    }
  });
  app.use((req, res, next) => {
    if (
      req.path.endsWith('/scripts/import') ||
      req.path === '/api/leads/parse-sheet' ||
      req.path === '/api/leads/import'
    ) {
      return importJson(req, res, next);
    }
    return smallJson(req, res, next);
  });

  app.get('/', (_req, res) => {
    const snap = store.getMode();
    res.json({
      ok: true,
      status: 'live',
      service: 'AI Calling Studio Backend API',
      mode: config.isProd ? 'production' : 'local-development',
      uptimeSeconds: Math.round(process.uptime()),
      dbMode: snap.mode,
      dbVerified: Boolean(snap.mode === 'mongodb' && snap.verified !== false),
      frontendUrl: config.publicAppUrl || (!config.isProd ? 'http://localhost:5173' : ''),
      endpoints: {
        health: '/api/health',
        ready: '/ready',
        integrationsStatus: '/api/integrations/status',
        n8nWorkflows: '/api/n8n/workflows'
      }
    });
  });

  app.get('/health', (_req, res) => {
    const snap = store.getMode();
    res.json({
      ok: true,
      status: 'ok',
      service: 'ai-calling-studio',
      mode: config.isProd ? 'production' : 'local-development',
      uptimeSeconds: Math.round(process.uptime()),
      dbMode: snap.mode,
      dbVerified: Boolean(snap.mode === 'mongodb' && snap.verified !== false),
      dbInitializing: typeof store.isInitialConnectSettled === 'function' ? !store.isInitialConnectSettled() : false
    });
  });

  const handleReadiness = async (_req, res) => {
    if (typeof store.waitUntilReady === 'function') {
      await Promise.race([
        store.waitUntilReady().catch(() => null),
        new Promise((resolve) => setTimeout(resolve, config.isProd ? 5500 : 3000))
      ]);
    }
    const db = store.verifyHealth ? await store.verifyHealth() : store.getMode();
    const dbVerified = Boolean(db.mode === 'mongodb' && db.verified !== false);
    const dbPingOk = Boolean(db.mode === 'mongodb' && db.pingOk !== false);
    const ready = config.mongodbUri
      ? (dbVerified && dbPingOk)
      : !config.isProd;
    res.status(ready ? 200 : 503).json({
      ok: ready,
      ready,
      databaseStatus: dbVerified && dbPingOk ? 'operational' : (config.mongodbUri ? 'unavailable' : 'configuration_required'),
      mode: config.isProd ? 'production' : 'local-development',
      dbMode: db.mode,
      dbVerified,
      dbPingOk,
      storageFallbackActive: Boolean(config.mongodbUri) && db.mode !== 'mongodb',
      dbErrorCategory: db.errorCategory || (db.mode === 'mongodb' ? 'connected' : 'unavailable')
    });
  };
  app.get('/ready', handleReadiness);
  app.get('/api/ready', handleReadiness);

  app.get('/api/health', async (req, res) => {
    const [settings, pendingEvents, failedEvents] = await Promise.all([
      store.getSettings(),
      store.listCallEvents ? store.listCallEvents({ status: 'retry_pending' }).catch(() => []) : Promise.resolve([]),
      store.listCallEvents ? store.listCallEvents({ status: 'failed' }).catch(() => []) : Promise.resolve([])
    ]);
    const providerConfig = typeof store.resolveProviderConfig === 'function'
      ? await store.resolveProviderConfig(config)
      : config;
    const db = store.verifyHealth ? await store.verifyHealth() : store.getMode();
    const queue = queueManager.getStatus();
    const telephony = getTelephonyStatus(providerConfig, settings);
    const databaseReady = Boolean(
      (config.isTest || config.nodeEnv === 'test') ||
      (db.mode === 'mongodb' && db.verified !== false && db.pingOk !== false)
    );
    const liveCallingReady = databaseReady && Boolean(telephony.telephonyReady);
    const lastProviderReconciliationAt =
      settings?.sarvamVoiceStatus?.lastProviderReconciliationAt ||
      settings?.sarvamVoiceStatus?.lastSyncedAt ||
      settings?.sarvamVoiceStatus?.lastAttemptsSyncedAt ||
      '';
    const analyticsConfigured = Boolean(
      (providerConfig.samvaadApiKey || providerConfig.sarvamAnalyticsApiKey) && providerConfig.sarvamOrgId && providerConfig.sarvamWorkspaceId
    );
    const reconciliationAgeMs = lastProviderReconciliationAt
      ? Math.max(0, Date.now() - new Date(lastProviderReconciliationAt).getTime())
      : Number.POSITIVE_INFINITY;
    const mongoExpectedButOffline = Boolean(config.mongodbUri && (db.mode !== 'mongodb' || db.verified === false));
    const localMigrationNeedsReview = Boolean(db.migration?.migrationNeeded);
    const syncError = settings?.sarvamVoiceStatus?.lastSyncError || '';

    const HISTORICAL_CALL_FAILURE_TYPES = new Set([
      'outbound_initiate_failed',
      'outbound_call_failed',
      'call_failed'
    ]);
    const syncFailedEvents = failedEvents.filter((ev) => !HISTORICAL_CALL_FAILURE_TYPES.has(String(ev?.eventType || '')));
    const historicalCallFailures = failedEvents.filter((ev) => HISTORICAL_CALL_FAILURE_TYPES.has(String(ev?.eventType || '')));

    let dataSyncStatus = 'up_to_date';
    let dataSyncStatusLabel = 'Up to Date';
    if (mongoExpectedButOffline || localMigrationNeedsReview || syncFailedEvents.length > 0 || Boolean(syncError)) {
      dataSyncStatus = 'needs_attention';
      dataSyncStatusLabel = 'Needs Attention';
    } else if (pendingEvents.length > 0) {
      dataSyncStatus = 'updating';
      dataSyncStatusLabel = 'Updating';
    } else if (analyticsConfigured && reconciliationAgeMs > 15 * 60_000) {
      dataSyncStatus = 'delayed';
      dataSyncStatusLabel = 'Delayed';
    }

    const authenticatedCaller = Boolean(peekAuthUser(req, config));
    res.json({
      ok: true,
      mode: config.isProd ? 'production' : 'local-development',
      sarvamConfigured: Boolean(providerConfig.sarvamApiKey),
      n8nEnabled: Boolean(config.n8nEnabled !== false && config.n8nWebhookUrl),
      n8nConfigured: Boolean(config.n8nEnabled !== false && config.n8nWebhookUrl),
      n8nMode: config.n8nEnabled === false ? 'native_backend' : (config.n8nWebhookUrl ? 'n8n_webhook' : 'native_backend'),
      dbMode: db.mode,
      dbVerified: Boolean(db.mode === 'mongodb' && db.verified !== false),
      dbPingOk: Boolean(db.mode === 'mongodb' && db.pingOk !== false),
      dbWriteReadVerified: Boolean(db.mode === 'mongodb' && db.writeReadVerified),
      dbInitializing: typeof store.isInitialConnectSettled === 'function' ? !store.isInitialConnectSettled() : false,
      mongodbConfigured: Boolean(config.mongodbUri),
      databaseStatus: db.mode === 'mongodb' && db.verified !== false && db.pingOk !== false
        ? 'operational'
        : (config.mongodbUri ? 'unavailable' : 'configuration_required'),
      dbErrorCategory: db.errorCategory || (db.mode === 'mongodb' ? 'connected' : 'unavailable'),
      dbReason: databaseReady ? '' : 'MongoDB storage is unavailable; CRM data cannot be verified.',
      dataSyncStatus,
      dataSyncStatusLabel,
      dataMigrationStatus: db.migration?.status || 'not_audited',
      lastProviderReconciliationAt,
      pendingEventsCount: pendingEvents.length,
      failedEventsCount: failedEvents.length,
      syncFailedEventsCount: syncFailedEvents.length,
      historicalCallFailuresCount: historicalCallFailures.length,
      ...(authenticatedCaller ? {
        sarvamAccountScope: providerConfig.customerAccountId || '',
        dbLatencyMs: db.lastPingLatencyMs ?? null,
        queueMode: queue.mode,
        sarvamNumber: telephony.agentPhoneNumber
      } : {}),
      providerVerified: Boolean(telephony.verified),
      databaseReady,
      inboundActive: databaseReady && Boolean(telephony.inboundActive),
      outboundReady: databaseReady && Boolean(telephony.outboundReady),
      telephonyReady: liveCallingReady,
      liveCallingReady,
      telephonyBlocker: !databaseReady
        ? 'Verified MongoDB storage is unavailable; live calling is blocked until call records can be persisted.'
        : (liveCallingReady ? '' : (telephony.lastError || telephony.missingRequirements?.[0] || 'Sarvam outbound calling is not verified.'))
    });
  });

  const databaseAdminAuth = requireAuth(config, baseStore);
  const databaseAdminRole = requireRole('admin');
  const databaseAdminLimiter = rateLimit({
    windowMs: 60_000,
    limit: 12,
    standardHeaders: 'draft-8',
    legacyHeaders: false
  });
  app.get('/api/admin/database/diagnostics', databaseAdminLimiter, databaseAdminAuth, databaseAdminRole, (_req, res) => {
    const db = baseStore.getMode();
    res.json({
      status: db.mode === 'mongodb' && db.verified && db.pingOk ? 'operational' : 'unavailable',
      mode: db.mode,
      verified: Boolean(db.verified),
      pingOk: Boolean(db.pingOk),
      writeReadVerified: Boolean(db.writeReadVerified),
      targetHost: db.targetHost || '',
      databaseName: db.databaseName || '',
      errorCategory: db.errorCategory || '',
      summary: db.summary || '',
      actionHint: db.actionHint || '',
      lastAttemptAt: db.lastAttemptAt || '',
      lastVerifiedAt: db.lastVerifiedAt || '',
      pingLatencyMs: db.lastPingLatencyMs ?? null,
      reconnectAttempts: db.reconnectAttempts || 0,
      autoReconnectActive: Boolean(db.autoReconnectActive),
      pendingCloudSyncCount: Number(db.pendingCloudSyncCount || 0),
      migration: db.migration || null
    });
  });

  app.post('/api/admin/database/reconnect', databaseAdminLimiter, databaseAdminAuth, databaseAdminRole, async (_req, res) => {
    const result = await baseStore.reconnectMongo({ force: true });
    const db = baseStore.getMode();
    res.status(result.ok ? 200 : 503).json({
      ok: Boolean(result.ok),
      databaseStatus: result.ok ? 'operational' : 'unavailable',
      errorCategory: result.ok ? 'connected' : (db.errorCategory || 'unavailable'),
      summary: result.ok ? 'MongoDB ping and read/write readiness checks passed.' : (db.summary || 'MongoDB remains unavailable.'),
      actionHint: result.ok ? '' : (db.actionHint || ''),
      lastVerifiedAt: db.lastVerifiedAt || '',
      pendingCloudSyncCount: Number(db.pendingCloudSyncCount || 0),
      migration: db.migration || null
    });
  });

  app.use('/api', async (req, _res, next) => {
    if (req.path !== '/health' && typeof store.waitUntilReady === 'function' && !store.isInitialConnectSettled?.()) {
      await Promise.race([
        store.waitUntilReady().catch(() => null),
        new Promise((resolve) => setTimeout(resolve, config.isProd ? 5500 : 3000))
      ]);
    }
    next();
  });

  // When MongoDB is configured, never serve or mutate a stale local mirror through
  // customer APIs. Health and the protected database reconnect/diagnostic routes
  // are registered above so an administrator can see and recover the outage.
  app.use('/api', (req, res, next) => {
    if (!config.mongodbUri || config.isTest || config.nodeEnv === 'test') return next();
    const db = baseStore.getMode();
    if (db.mode === 'mongodb' && db.verified !== false && db.pingOk !== false) return next();
    return res.status(503).json({
      error: 'Verified MongoDB storage is unavailable; customer data requests are paused.',
      code: 'MONGODB_REQUIRED',
      databaseStatus: 'unavailable',
      retryable: true
    });
  });

  app.use('/api/master-admin', createMasterAdminRouter({ config, baseStore, store, registry: companyRegistry, queueManager }));

  // Resolve which company this request works in (X-Company-Id header; provider webhooks by call owner).
  app.use('/api', async (req, res, next) => {
    try {
      if (req.path === '/health' || req.path.startsWith('/auth/') || req.path === '/auth') return next();
      await companyRegistry.refresh().catch(() => {});
      let companyId = DEFAULT_COMPANY_ID;
      let requestRole = '';
      const companyPathMatch = ['/companies/industries', '/companies/onboarding-options', '/companies/onboarding-draft', '/companies/preview-assistant'].includes(req.path)
        ? null : String(req.path || '').match(/^\/companies\/([^/]+)(?:\/|$)/);
      const pathCompanyId = companyPathMatch?.[1] || '';
      if (req.path === '/crm/on-start' || req.path === '/webhooks/samvaad') {
        const body = req.method === 'GET' ? req.query : (req.body || {});
        const onStart = req.path === '/crm/on-start';
        companyId = await companyRegistry.resolveOwner({
          attemptId: String(body.attempt_id || body.attemptId || ''),
          interactionId: String(body.interaction_id || body.interactionId || ''),
          deploymentId: String(body.deployment_id || body.deploymentId || ''),
          appId: String(body.app_id || body.appId || ''),
          callingNumber: String(body.agent_phone_number || body.bot_contact_identifier || body.to_number || body.channel_info?.agent_phone_number || ''),
          legacyFallback: !onStart || !config.sarvamCustomerAccountId
        });
        // Authenticate in the route before disclosing any routing result.
        req.unresolvedSarvamCompany = !companyId;
        companyId ||= DEFAULT_COMPANY_ID;
      } else {
        if (pathCompanyId) {
          if (!companyRegistry.get(pathCompanyId)) {
            return res.status(404).json({ error: 'That company workspace no longer exists.', code: 'COMPANY_NOT_FOUND' });
          }
          companyId = pathCompanyId;
        }
        const requested = String(req.headers['x-company-id'] || '').trim();
        if (requested && !pathCompanyId) {
          if (companyRegistry.get(requested)) companyId = requested;
          else if (!req.path.startsWith('/companies')) {
            return res.status(400).json({ error: 'That company workspace no longer exists. Pick a company again.', code: 'COMPANY_NOT_FOUND' });
          }
        }
      }
      const peeked = (req.path === '/crm/on-start' || req.path === '/webhooks/samvaad') ? null : peekAuthUser(req, config);
      if (peeked) {
        const accountEndpoint = req.path === '/account' || req.path.startsWith('/account/');
        // Server-side company authorization: the X-Company-Id header alone never grants access.
        const userRecord = await baseStore.findCurrentUserById(peeked.userId).catch(() => null);
        const localDevIdentity = !config.isProd && config.allowDevAuth && peeked.userId === 'usr-local-dev';
        if (!userRecord && !localDevIdentity && config.nodeEnv !== 'test' && !config.isTest) {
          return res.status(401).json({ error: 'This account is no longer available. Sign in again with an active account.' });
        }
        if (userRecord && (['suspended', 'invited', 'pending_verification'].includes(userRecord.status) || !sessionIsCurrent(userRecord, peeked))) {
          return res.status(401).json({ error: 'This account or session is inactive. Sign in again.', code: 'SESSION_REVOKED' });
        }
        req.userRecord = userRecord;
        const effectiveRole = userRecord?.role || peeked.role;
        requestRole = effectiveRole;
        if (companyRegistry.isArchived(companyId) && effectiveRole !== 'admin') {
          return res.status(403).json({ error: 'Historical archives are available to administrators only.', code: 'COMPANY_FORBIDDEN' });
        }
        const explicitCompany = Boolean(pathCompanyId || String(req.headers['x-company-id'] || '').trim());
        if (!explicitCompany && userRecord?.defaultCompanyId) companyId = userRecord.defaultCompanyId;
        const companyRecord = companyRegistry.getRecord(companyId);
        const isPlatformAdmin = resolvePlatformRole(userRecord, config) === 'master_admin';
        const accountIds = Array.isArray(userRecord?.accountIds) ? userRecord.accountIds : [];
        if (accountEndpoint && accountIds.length) {
          const accountCompany = companyRegistry.list().find((item) => item.customerAccountId === (userRecord.defaultAccountId || accountIds[0])
            && companyAllowed(userRecord, effectiveRole, item.companyId, item.customerAccountId, isPlatformAdmin));
          if (accountCompany) companyId = accountCompany.companyId;
        }
        const permitted = accountEndpoint || companyAllowed(userRecord, effectiveRole, companyId,
          companyRegistry.getRecord(companyId)?.accountId || '', isPlatformAdmin);
        if (!permitted || (!explicitCompany && companyRegistry.get(companyId)?.platformStatus !== 'active')) {
          if (explicitCompany) {
            return res.status(403).json({ error: 'You do not have access to this company.', code: 'COMPANY_FORBIDDEN' });
          }
          const fallback = companyRegistry.list().find((company) => (
            company.platformStatus === 'active' && companyAllowed(userRecord, effectiveRole, company.companyId,
              companyRegistry.getRecord(company.companyId)?.accountId || '', isPlatformAdmin)
          ));
          if (!fallback) {
            if (accountEndpoint || ['/companies', '/companies/industries', '/companies/onboarding-options', '/companies/onboarding-draft', '/companies/preview-assistant'].includes(req.path)) return runInCompany(companyId, () => next());
            return res.status(403).json({ error: 'You do not have access to this company.', code: 'COMPANY_FORBIDDEN' });
          }
          companyId = fallback.companyId;
        }
      }
      req.companyId = companyId;
      const activeCompanyRecord = companyRegistry.getRecord(companyId);
      const isPlatformAdmin = resolvePlatformRole(req.userRecord, config) === 'master_admin';
      req.customerAccountId = String(activeCompanyRecord?.accountId || '').trim();
      req.companyRole = req.userRecord || requestRole
        ? companyRoleForUser(req.userRecord, req.userRecord?.role || requestRole, companyId, req.customerAccountId, isPlatformAdmin)
        : '';
      const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(String(req.method || '').toUpperCase());
      if (pathCompanyId && companyRegistry.isArchived(pathCompanyId) && requestRole && requestRole !== 'admin') {
        return res.status(403).json({ error: 'Historical archives are available to administrators only.', code: 'COMPANY_FORBIDDEN' });
      }
      if (isWrite && req.companyRole === 'viewer' && req.path !== '/notifications/read') {
        return res.status(403).json({ error: 'Viewer access is read-only for this company.', code: 'ROLE_FORBIDDEN' });
      }
      const adminDiagnostics = requestRole === 'admin' && req.method === 'GET' && req.path === '/integrations/status';
      if (peeked && !adminDiagnostics && !['/companies', '/companies/industries', '/companies/onboarding-options', '/companies/onboarding-draft', '/companies/preview-assistant'].includes(req.path)) {
        const policy = await companyRegistry.platformPolicy(companyId, req.companyRole);
        assertWorkspaceOperation(policy, ...crmRequestFeatures(req.method, req.path));
      }
      const auditedAction = peeked && crmAuditAction(req.method, req.path);
      if (auditedAction) {
        const requestId = randomUUID();
        res.set('X-Request-Id', requestId);
        const auditActor = { ...peeked, role: req.companyRole || requestRole };
        const event = { companyId, action: auditedAction, requestId, resource: req.path.slice(0, 280) };
        await writePlatformAudit(baseStore, config, auditActor, { ...event, result: 'requested' });
        res.once('finish', () => {
          writePlatformAudit(baseStore, config, auditActor, { ...event, result: res.statusCode < 400 ? 'success' : 'failed' })
            .catch(() => console.error(`[PLATFORM AUDIT] Could not record result for ${requestId}`));
        });
      }
      const tenantMaintenance = await getTenantMaintenance();
      const maintenanceCompanyId = pathCompanyId || companyId;
      if (tenantMaintenance[maintenanceCompanyId]) {
        return res.status(503).json({ error: 'This company workspace is undergoing a protected data migration. Retry after it completes.', code: 'COMPANY_MAINTENANCE' });
      }
      if (isWrite && (companyRegistry.isArchived(companyId) || (pathCompanyId && companyRegistry.isArchived(pathCompanyId)))) {
        return res.status(409).json({ error: 'Historical archive workspaces are read-only.', code: 'COMPANY_READ_ONLY' });
      }
      return runInCompany(companyId, () => next());
    } catch (err) {
      return next(err);
    }
  });

  // Campaign auto-dialing is per company: each company's running campaigns are scanned inside its own
  // context and only dial while that company owns the phone line (see queue.js live-company gate).

  const agentLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false });
  const agentsModule = createAgentsRouter({ config, store });

  app.use('/api/branding', createBrandingRouter({ config, baseStore, store }));
  app.use('/api/auth', createAuthRouter({ config, store, registry: companyRegistry }));
  app.use('/api/account', createCustomerAccountRouter({ config, baseStore, store, registry: companyRegistry }));
  app.use('/api/support', createWorkspaceSupportRouter({ config, store, baseStore, registry: companyRegistry }));
  app.use('/api/companies', createCompaniesRouter({ config, store, registry: companyRegistry }));
  app.use('/api/inbound-routing', createInboundRoutingRouter({ config, baseStore, store, registry: companyRegistry }));
  app.use('/api/agents', agentsModule.router);
  app.use('/api/knowledge', (req, res, next) => {
    req.url = `/knowledge/items${req.url === '/' ? '' : req.url}`;
    return agentsModule.router(req, res, next);
  });
  // Preserve starter /api/agent/chat endpoint with auth + Zod validation
  app.post('/api/agent/chat', requireAuth(config, store), agentLimiter, validateZod(testChatSchema), agentsModule.handleAgentTextChat);

  app.use('/api/leads', createLeadsRouter({ config, store }));
  app.use('/api/calls', createCallsRouter({ config, store }));
  app.use('/api/transfers', createTransfersRouter({ config, store }));
  app.use('/api/appointments', createAppointmentsRouter({ config, store, registry: companyRegistry }));
  app.use('/api/followups', createFollowUpsRouter({ config, store }));
  app.use('/api/campaigns', createCampaignsRouter({ config, store, queueManager, registry: companyRegistry }));
  app.use('/api', createIntegrationsRouter({ config, store, queueManager }));
  app.use('/api', createSamvaadRouter({ config, store }));
  app.use('/api', createLearningRouter({ config, store }));

  app.use((err, req, res, _next) => {
    const statusCode = Number(err?.statusCode || err?.status) || 500;
    const rawMsg = String(err?.message || 'Internal server error.');
    const sanitized = rawMsg
      .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, 'mongodb://[redacted]')
      .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[redacted]');
    const isOperational = statusCode >= 400 && statusCode < 500;
    console.error(JSON.stringify({
      level: 'error',
      event: 'api_error',
      requestId: req?.requestId || '',
      method: req?.method || '',
      path: req?.path || '',
      statusCode,
      code: err?.code || '',
      message: sanitized.slice(0, 300)
    }));
    const clientMessage = (!config.isProd || isOperational) ? sanitized : 'An unexpected server error occurred.';
    res.status(statusCode).json({
      error: clientMessage,
      requestId: req?.requestId || '',
      ...(err?.code ? { code: err.code } : {})
    });
  });

  const httpServer = http.createServer(app);
  httpServer.on('close', () => { companyRegistry.close().catch(() => {}); });
  attachVoiceWebSocketServer({ httpServer, config, store });

  return { app, httpServer, companyRegistry, scopedStore: store };
}

