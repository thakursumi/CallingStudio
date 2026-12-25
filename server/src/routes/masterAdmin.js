import { randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { rateLimit } from 'express-rate-limit';
import { companyRoleForUser, requireMasterAuth, requireMasterPermission,
  resolvePlatformRole, signAuthToken, signMasterAdminToken, validateZod } from '../middleware/auth.js';
import { getPlatformSettings, PLATFORM_PERMISSIONS, hasPlatformPermission, platformError } from '../services/platformPolicy.js';
import { inspectAuditPage, writePlatformAudit } from '../services/platformAudit.js';
import { invitationDigest, platformMutation, publicPlatformUser, timestamp } from '../services/platformAdministration.js';
import { getPlatformHealth, loadWorkspaceMetrics, mapWithConcurrency, summarizePlatform } from '../services/platformOverview.js';
import * as schema from '../validation/masterAdmin.js';
import { mountMasterCompanyRoutes } from './masterCompanies.js';
import { mountMasterOperations } from './masterOperations.js';
import { mountMasterBusinessRoutes } from './masterBusiness.js';

const invalidCredentials = () => platformError('Invalid credentials or this account has no platform access.', 401, 'MASTER_LOGIN_FAILED');
const dummyHash = bcrypt.hashSync(randomBytes(18).toString('hex'), 10);

export function createMasterAdminRouter({ config, baseStore, store, registry, queueManager }) {
  const router = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60_000, limit: 12, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { code: 'MASTER_RATE_LIMITED', error: 'Too many sign-in attempts. Try again in a few minutes.' }
  });
  const permissionsFor = (role) => Object.entries(PLATFORM_PERMISSIONS)
    .flatMap(([resource, actions]) => actions.map((action) => `${resource}.${action}`))
    .filter((permission) => hasPlatformPermission(role, permission));
  const describeSession = (actor) => ({
    userId: actor.userId, name: actor.name, email: actor.email, role: actor.role, permissions: permissionsFor(actor.role)
  });
  router.use((req, res, next) => {
    req.platformRequestId = randomUUID();
    res.set('Cache-Control', 'no-store');
    res.set('X-Request-Id', req.platformRequestId);
    next();
  });
  const requirePrimary = () => {
    if (config.isProd && baseStore.getMode().mode !== 'mongodb') {
      throw platformError('Platform identity storage is unavailable.', 503, 'MASTER_STORAGE_UNAVAILABLE');
    }
  };

  router.post('/auth/login', limiter, validateZod(schema.login), async (req, res) => {
    requirePrimary();
    const account = await baseStore.findUserByEmail(req.validated.email);
    const role = resolvePlatformRole(account, config);
    const match = await bcrypt.compare(req.validated.password, role ? account.passwordHash : dummyHash);
    if (!match || !role) throw invalidCredentials();
    await baseStore.updateUser(account.userId, { lastLoginAt: timestamp() });
    const user = describeSession({ ...account, role });
    await writePlatformAudit(baseStore, config, user, { action: 'master.sign_in', resource: account.userId, requestId: req.platformRequestId });
    res.json({ token: signMasterAdminToken(account, config), user });
  });
  router.post('/auth/accept-invite', limiter, validateZod(schema.acceptInvite), async (req, res) => {
    requirePrimary();
    const passwordHash = await bcrypt.hash(req.validated.password, 12);
    const account = await baseStore.acceptUserInvitation(invitationDigest(req.validated.token), passwordHash);
    if (!account) throw platformError('This invitation has expired or was already used.', 410, 'INVITATION_UNAVAILABLE');
    await writePlatformAudit(baseStore, config, account, { action: 'users.invitation_accepted', resource: account.userId, requestId: req.platformRequestId });
    const workspaceInvite = await baseStore.getPlatformRecord('workspace_invite', invitationDigest(req.validated.token));
    if (workspaceInvite?.value?.status === 'pending' && workspaceInvite.value.userId === account.userId) {
      await baseStore.savePlatformRecord('workspace_invite', workspaceInvite.recordId, workspaceInvite.companyId, {
        ...workspaceInvite.value, status: 'accepted', acceptedAt: timestamp(), acceptedBy: account.userId
      }, workspaceInvite.revision);
    }
    await registry.refresh(true);
    for (const companyId of account.companyAccess || []) {
      if (companyRoleForUser(account, account.role, companyId) !== 'owner'
        || registry.get(companyId)?.platformStatus !== 'awaiting_owner') continue;
      await registry.patchRecord(companyId, (record) => ({
        platformStatus: record.platformStatus === 'awaiting_owner' ? 'active' : record.platformStatus
      }));
      await writePlatformAudit(baseStore, config, account, {
        action: 'companies.owner_activated', companyId, resource: companyId, requestId: req.platformRequestId
      });
    }
    if (!account.defaultCompanyId) {
      const firstActiveCompanyId = (account.companyAccess || []).find((companyId) => registry.get(companyId)?.platformStatus === 'active');
      if (firstActiveCompanyId) await baseStore.updateUser(account.userId, { defaultCompanyId: firstActiveCompanyId });
    }
    if (resolvePlatformRole(account, config)) {
      return res.json({ destination: '/master-admin' });
    }
    return res.json({ destination: '/', token: signAuthToken(account, config) });
  });

  // No CRM token, company header or development shortcut can reach this boundary.
  router.use(requireMasterAuth(config, baseStore));
  router.get('/auth/me', async (req, res) => {
    const settings = await getPlatformSettings(baseStore);
    res.json({ user: describeSession(req.masterAdmin), platform: { name: settings.name, logoUrl: settings.logoUrl } });
  });

  let overviewCache = null;
  let overviewLoad = null;
  let overviewGeneration = 0;
  const invalidate = () => { overviewCache = null; overviewGeneration += 1; };
  const loadOverview = async () => {
    if (overviewCache && Date.now() - overviewCache.at < 15_000) return overviewCache.data;
    if (overviewLoad) return overviewLoad;
    const generation = overviewGeneration;
    overviewLoad = (async () => {
      await registry.refresh(true);
      const [users, workspaces] = await Promise.all([
        baseStore.listUsers(), mapWithConcurrency(registry.list(), (company) => loadWorkspaceMetrics(registry, company))
      ]);
      const data = { users, workspaces, summary: summarizePlatform(workspaces, users) };
      if (generation === overviewGeneration) overviewCache = { data, at: Date.now() };
      return data;
    })().finally(() => { overviewLoad = null; });
    return overviewLoad;
  };

  const route = (method, path, permission, validation, run) => {
    const middleware = [requireMasterPermission(permission)];
    if (validation) middleware.push(validateZod(validation));
    router[method](path, ...middleware, async (req, res) => {
      const payload = await run(req);
      res.status(method === 'post' && payload?.created ? 201 : 200).json(payload);
    });
  };
  const change = (req, details, execute) => platformMutation({ baseStore, config, req, ...details }, async () => {
    try {
      return await execute();
    } finally {
      invalidate();
    }
  });
  const auditRead = (req, details) => writePlatformAudit(baseStore, config, req.masterAdmin, { requestId: req.platformRequestId, ...details });

  async function health(probe = false) {
    const settings = await getPlatformSettings(baseStore);
    return getPlatformHealth({ config, baseStore, store, companyId: registry.liveCompanyId() || registry.scriptOwnerId(), queueManager, settings, probe });
  }
  async function sampleHealth(services) {
    for (const service of services.filter((row) => !['frontend', 'api', 'auth'].includes(row.id))) {
      const prior = await baseStore.getPlatformRecord('health_state', service.id);
      if (prior?.value?.state === service.state) continue;
      const observedAt = timestamp();
      const value = { service: service.name, state: service.state, detail: service.detail, observedAt };
      try {
        await baseStore.savePlatformRecord('health_state', service.id, '', value, prior?.revision || 0);
        await baseStore.savePlatformRecord('incident', randomUUID(), '', { ...value, previousState: prior?.value?.state || '' });
      } catch (err) {
        if (err.code !== 'PLATFORM_RECORD_CONFLICT') throw err;
      }
    }
  }

  route('get', '/overview', 'overview.view', null, async (req) => {
    const includeActors = hasPlatformPermission(req.masterAdmin.role, 'users.view');
    const [{ workspaces, summary }, services, recent] = await Promise.all([
      loadOverview(), health(), baseStore.listPlatformAudit({ limit: 10 })
    ]);
    const priority = { outage: 0, degraded: 1, maintenance: 2 };
    const actions = services.filter((row) => Object.hasOwn(priority, row.state))
      .sort((a, b) => priority[a.state] - priority[b.state]);
    return {
      metrics: summary.metrics, daily: summary.daily, providerUsage: summary.providerUsage,
      agentPerformance: summary.agentPerformance,
      actions,
      recent: recent.filter((entry) => entry.result === 'success').map((entry) => ({
        action: entry.action, timestamp: entry.timestamp, ...(includeActors ? { actor: entry.actorEmail } : {})
      }))
    };
  });
  route('get', '/analytics/export', 'analytics.export', null, async (req) => {
    const { summary } = await loadOverview();
    await auditRead(req, { action: 'analytics.exported', resource: 'platform_usage' });
    return { exportedAt: timestamp(), metrics: summary.metrics, daily: summary.daily, providerUsage: summary.providerUsage };
  });
  route('get', '/system', 'system.view', null, async () => {
    const services = await health();
    return { services, incidents: await baseStore.listPlatformRecords('incident', { limit: 100 }) };
  });
  route('post', '/system/check', 'settings.edit', null, async (req) => change(req, { action: 'system.checked' }, async () => {
    const services = await health(true);
    await sampleHealth(services);
    return { services, incidents: await baseStore.listPlatformRecords('incident', { limit: 100 }) };
  }));
  route('get', '/providers', 'providers.view', null, async () => ({
    providers: (await health()).filter((service) => !['frontend', 'api', 'auth', 'queue'].includes(service.id))
  }));
  route('get', '/search', 'overview.view', null, async (req) => {
    const query = String(req.query.q || '').trim().toLowerCase().slice(0, 120);
    if (query.length < 2) return { results: [] };
    const { summary, users, workspaces } = await loadOverview();
    const matches = (...values) => values.some((value) => String(value || '').toLowerCase().includes(query));
    const results = summary.companyDirectory.filter((company) => matches(company.name, company.industry, company.companyId))
      .map((company) => ({ type: 'Company', title: company.name, to: `companies/${company.companyId}` }));
    if (hasPlatformPermission(req.masterAdmin.role, 'users.view')) {
      results.push(...users.filter((user) => matches(user.name, user.email)).map((user) => ({
        type: 'User', title: user.name, to: `users?q=${encodeURIComponent(user.email)}`
      })));
      await auditRead(req, { action: 'users.search', resource: 'directory' });
    }
    for (const { company, agents } of workspaces) {
      results.push(...agents.filter((agent) => matches(agent.name, agent.assistantName))
        .map((agent) => ({ type: 'Agent', title: agent.name, to: `agents?company=${encodeURIComponent(company.companyId)}` })));
    }
    return { results: results.slice(0, 20) };
  });
  route('get', '/roles', 'roles.view', null, async () => ({
    platform: Object.fromEntries(['master_admin', 'platform_support'].map((role) => [role, permissionsFor(role)])),
    tenant: {
      owner: ['view', 'create', 'edit', 'archive', 'export', 'execute', 'manage_team'],
      company_admin: ['view', 'create', 'edit', 'archive', 'export', 'execute', 'manage_team'],
      manager: ['view', 'create', 'edit', 'archive', 'export', 'execute'],
      sales_executive: ['view', 'create', 'edit', 'execute'],
      viewer: ['view']
    }
  }));
  route('get', '/audit', 'audit.view', null, async (req) => {
    const companyId = String(req.query.companyId || '').slice(0, 140);
    const before = Number(req.query.before) || 0;
    await auditRead(req, { action: 'audit.viewed', companyId, resource: 'platform_audit' });
    const entries = await baseStore.listPlatformAudit({ companyId, before, limit: 100 });
    return { entries, integrityVerified: inspectAuditPage(config, entries, !companyId), next: entries.length === 100 ? entries.at(-1).sequence : null };
  });
  route('get', '/notifications', 'overview.view', null, async (req) => {
    const [services, readState] = await Promise.all([health(), baseStore.getPlatformRecord('notification_reads', req.masterAdmin.userId)]);
    const readIds = new Set(readState?.value?.ids || []);
    const entries = services.filter((service) => ['outage', 'degraded', 'maintenance'].includes(service.state)).map((service) => {
      const id = `${service.id}:${service.state}`;
      return { id, title: service.name, detail: service.detail, state: service.state, read: readIds.has(id), to: 'system' };
    });
    return { entries, unreadCount: entries.filter((entry) => !entry.read).length, revision: readState?.revision || 0 };
  });
  route('patch', '/notifications/read', 'overview.view', null, async (req) => {
    if (!Array.isArray(req.body?.ids) || !Number.isInteger(req.body?.revision) || req.body.ids.length > 30
      || req.body.ids.some((id) => typeof id !== 'string' || !/^[a-z_]+:[a-z_]+$/.test(id))) throw platformError('Choose valid notifications.');
    const current = await baseStore.getPlatformRecord('notification_reads', req.masterAdmin.userId);
    const ids = [...new Set([...(current?.value?.ids || []), ...req.body.ids])].slice(-100);
    await baseStore.savePlatformRecord('notification_reads', req.masterAdmin.userId, '', { ids }, req.body.revision);
    return { ok: true };
  });

  const context = { config, baseStore, store, registry, queueManager, route, change, auditRead, loadOverview, health };
  mountMasterCompanyRoutes(context);
  mountMasterOperations(context);
  mountMasterBusinessRoutes(context);

  router.use((_req, res) => res.status(404).json({ code: 'MASTER_ROUTE_NOT_FOUND', error: 'This platform page is unavailable.' }));
  router.use((error, req, res, _next) => {
    const status = Number(error.statusCode) || (error.code === 11000 ? 409 : 500);
    if (status >= 500) console.error(`[MASTER ADMIN] ${req.platformRequestId} ${error.code || error.name}`);
    res.status(status).json({ code: typeof error.code === 'string' ? error.code : 'MASTER_REQUEST_FAILED',
      error: error.statusCode && status < 500 ? error.message : status === 409 ? 'This record already exists.' : 'The platform operation could not be completed.',
      requestId: req.platformRequestId });
  });
  return router;
}
