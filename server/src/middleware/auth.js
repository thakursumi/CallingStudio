import jwt from 'jsonwebtoken';
import { createHash, randomUUID } from 'node:crypto';

import { hasPlatformPermission } from '../services/platformPolicy.js';

export const sessionIsCurrent = (user, payload) => Number(user?.sessionVersion || 0) === Number(payload?.sv || 0);

export function resolvePlatformRole(user, config) {
  if (!user?.userId || user.userId === 'usr-local-dev' || ['suspended', 'invited', 'pending_verification'].includes(user.status)) return '';
  if (user.role === 'admin' && (user.platformRole === 'master_admin'
    || config.masterAdminUserIds?.includes(user.userId))) return 'master_admin';
  return user.platformRole === 'platform_support' ? 'platform_support' : '';
}

export function isProtectedPlatformUser(user, config) {
  return Boolean(user && (user.platformRole || config.masterAdminUserIds?.includes(user.userId)));
}

export function verifyCrmToken(token, config) {
  const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  if (!payload?.sub || payload.aud !== undefined) throw new Error('A CRM session is required.');
  return payload;
}

export function signAuthToken(user, config) {
  return jwt.sign(
    {
      sub: user.userId,
      email: user.email,
      name: user.name,
      role: user.role,
      sv: Number(user.sessionVersion || 0)
    },
    config.jwtSecret,
    { expiresIn: '24h', jwtid: randomUUID() }
  );
}

export const crmSessionFingerprint = (req) => createHash('sha256').update(String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()).digest('hex');

export function signWorkspaceAdminToken({ userId, sessionVersion = 0, companyId, sessionId }, config) {
  return jwt.sign({
    sub: userId,
    sv: Number(sessionVersion || 0),
    cid: companyId,
    sid: sessionId
  }, config.jwtSecret, { expiresIn: '1h', audience: 'workspace-admin', algorithm: 'HS256' });
}

const WORKSPACE_ADMIN_ROLES = new Set(['owner', 'company_admin', 'platform_admin']);
const WORKSPACE_ADMIN_IDLE_MS = 15 * 60_000;

/** Require a live, company-bound admin authorization in addition to the CRM session. */
export function requireWorkspaceAdminSession(config, store) {
  return async (req, res, next) => {
    // Compatibility switch is only read by isolated legacy test fixtures. Production and local runtime always enforce grants.
    if (config.nodeEnv === 'test' && config.bypassWorkspaceAdminForLegacyTests === true) {
      req.workspaceAdminSession = { userId: req.user?.userId || '', companyId: String(req.params?.companyId || req.headers['x-company-id'] || req.companyId || ''), testOnly: true };
      return next();
    }
    const companyId = String(req.companyId || req.params?.companyId || req.headers['x-company-id'] || '').trim();
    const userRecord = req.userRecord;
    const userId = req.user?.userId || userRecord?.userId || '';
    const isPlatformAdmin = resolvePlatformRole(userRecord, config) === 'master_admin';
    const customerAccountId = String(
      req.customerAccountId
      || (typeof store.currentAccountId === 'function' && companyId === req.companyId
        ? await store.currentAccountId().catch(() => '')
        : '')
      || ''
    ).trim();
    const role = companyRoleForUser(
      userRecord,
      userRecord?.role || req.user?.globalRole || req.user?.role,
      companyId,
      customerAccountId,
      isPlatformAdmin
    );
    if (!companyId || !userId || !WORKSPACE_ADMIN_ROLES.has(role)) {
      return res.status(403).json({ error: 'Workspace administrator access is required for this company.', code: 'WORKSPACE_ADMIN_REQUIRED' });
    }

    const rawToken = String(req.headers['x-workspace-admin-token'] || '').trim();
    if (!rawToken) return res.status(423).json({ error: 'Unlock Workspace Admin to continue.', code: 'WORKSPACE_ADMIN_LOCKED' });

    let payload;
    try {
      payload = jwt.verify(rawToken, config.jwtSecret, { audience: 'workspace-admin', algorithms: ['HS256'] });
    } catch {
      return res.status(401).json({ error: 'Workspace Admin authorization expired. Unlock it again.', code: 'WORKSPACE_ADMIN_EXPIRED' });
    }
    if (payload.sub !== userId || payload.cid !== companyId || Number(payload.sv || 0) !== Number(userRecord?.sessionVersion || 0)) {
      return res.status(403).json({ error: 'Workspace Admin authorization does not match this user and company.', code: 'WORKSPACE_ADMIN_SCOPE_MISMATCH' });
    }

    const session = await store.getPlatformRecord('workspace_admin_session', String(payload.sid || '')).catch(() => null);
    const now = Date.now();
    const createdAt = Date.parse(session?.value?.createdAt || '');
    const lastActivityAt = Date.parse(session?.value?.lastActivityAt || '');
    const expiresAt = Date.parse(session?.value?.expiresAt || '');
    const sessionValid = session?.value?.status === 'active'
      && session.value.userId === userId
      && session.value.companyId === companyId
      && session.value.crmSessionFingerprint === crmSessionFingerprint(req)
      && Number(session.value.sessionVersion || 0) === Number(userRecord?.sessionVersion || 0)
      && Number.isFinite(createdAt) && Number.isFinite(lastActivityAt) && Number.isFinite(expiresAt)
      && now < expiresAt && now < createdAt + 60 * 60_000;
    if (!sessionValid) {
      return res.status(401).json({ error: 'Workspace Admin authorization is no longer active. Unlock it again.', code: 'WORKSPACE_ADMIN_EXPIRED' });
    }
    if (now - lastActivityAt >= WORKSPACE_ADMIN_IDLE_MS) {
      await store.savePlatformRecord('workspace_admin_session', session.recordId, companyId,
        { ...session.value, status: 'expired', expiredAt: new Date(now).toISOString() }, session.revision).catch(() => {});
      return res.status(401).json({ error: 'Workspace Admin locked after 15 minutes of inactivity. Unlock it again.', code: 'WORKSPACE_ADMIN_IDLE_TIMEOUT' });
    }

    if (now - lastActivityAt >= 60_000) {
      await store.savePlatformRecord('workspace_admin_session', session.recordId, companyId,
        { ...session.value, lastActivityAt: new Date(now).toISOString() }, session.revision).catch(() => {});
    }
    req.workspaceAdminSession = { sessionId: session.recordId, userId, companyId, expiresAt: session.value.expiresAt };
    return next();
  };
}

export function signMasterAdminToken(user, config) {
  const platformRole = resolvePlatformRole(user, config);
  if (!['master_admin', 'platform_support'].includes(platformRole)) {
    throw new Error('This account has no platform access.');
  }
  return jwt.sign({
    sub: user.userId,
    email: user.email,
    name: user.name,
    platformRole,
    sv: Number(user.sessionVersion || 0)
  }, config.masterAdminJwtSecret || config.jwtSecret, { expiresIn: '2h', audience: 'master-admin' });
}

export function requireMasterAuth(config, store) {
  return async (req, res, next) => {
    const match = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
    if (!match) return res.status(401).json({ error: 'Master Admin sign-in is required.', code: 'MASTER_AUTH_REQUIRED' });
    if (config.isProd && store.getMode().mode !== 'mongodb') {
      return res.status(503).json({ error: 'Platform identity storage is unavailable.', code: 'MASTER_STORAGE_UNAVAILABLE' });
    }
    try {
      const payload = jwt.verify(match[1].trim(), config.masterAdminJwtSecret || config.jwtSecret, { audience: 'master-admin', algorithms: ['HS256'] });
      const userRecord = await store.findCurrentUserById(payload.sub);
      if (!userRecord || !sessionIsCurrent(userRecord, payload)) {
        return res.status(401).json({ error: 'This platform account is unavailable. Sign in again.', code: 'MASTER_ACCOUNT_UNAVAILABLE' });
      }
      const platformRole = resolvePlatformRole(userRecord, config);
      if (!platformRole || payload.platformRole !== platformRole) {
        return res.status(403).json({ error: 'This account is not authorized for Master Admin.', code: 'MASTER_ROLE_REQUIRED' });
      }
      req.masterAdmin = {
        userId: userRecord.userId,
        email: userRecord.email,
        name: userRecord.name,
        role: platformRole,
        userRecord
      };
      return next();
    } catch {
      return res.status(401).json({ error: 'Master Admin session is invalid or expired.', code: 'MASTER_SESSION_INVALID' });
    }
  };
}

export function requireMasterPermission(...permissions) {
  return (req, res, next) => {
    const allowed = permissions.every((permission) => hasPlatformPermission(req.masterAdmin?.role, permission));
    if (!allowed) {
      return res.status(403).json({ error: 'Your platform role does not permit this action.', code: 'MASTER_PERMISSION_FORBIDDEN' });
    }
    return next();
  };
}

export function requireAuth(config, store = null) {
  return async (req, res, next) => {
    const header = req.headers.authorization || '';
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return res.status(401).json({ error: 'Authentication required. Sign in to access the Calling Studio APIs.' });
    }
    try {
      const payload = verifyCrmToken(match[1].trim(), config);
      let userRecord = req.userRecord || null;
      if (store?.findUserById) {
        userRecord = req.userRecord || await (store.findCurrentUserById || store.findUserById)(payload.sub).catch(() => null);
        if (!userRecord && !(config.allowDevAuth && !config.isProd && payload.sub === 'usr-local-dev') && config.nodeEnv !== 'test' && !config.isTest) {
          return res.status(401).json({ error: 'This account is no longer available. Sign in again with an active account.' });
        }
      }
      if (userRecord) req.userRecord = userRecord;
      const globalRole = userRecord?.role || payload.role || 'agent';
      if (['suspended', 'invited', 'pending_verification'].includes(userRecord?.status)) {
        return res.status(401).json({ error: 'This account is inactive. Contact your administrator.', code: 'ACCOUNT_INACTIVE' });
      }
      if (userRecord && !sessionIsCurrent(userRecord, payload)) {
        return res.status(401).json({ error: 'This session was revoked. Sign in again.', code: 'SESSION_REVOKED' });
      }
      const tenantRole = req.companyRole || '';
      const effectiveRole = globalRole === 'admin' ? 'admin'
        : !tenantRole ? globalRole
          : (['owner', 'company_admin', 'manager'].includes(tenantRole) ? 'manager'
            : tenantRole === 'viewer' ? 'viewer' : 'agent');
      req.user = {
        userId: userRecord?.userId || payload.sub,
        email: userRecord?.email || payload.email,
        name: userRecord?.name || payload.name,
        role: effectiveRole,
        globalRole,
        companyRole: tenantRole
      };
      return next();
    } catch {
      return res.status(401).json({ error: 'Session token is invalid or expired.' });
    }
  };
}

export function peekAuthUser(req, config) {
  const match = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  try {
    const payload = verifyCrmToken(match[1].trim(), config);
    return { userId: payload.sub, email: payload.email, role: payload.role || 'agent', sv: payload.sv };
  } catch {
    return null;
  }
}

export const COMPANY_ROLES = Object.freeze(['owner', 'company_admin', 'manager', 'sales_executive', 'viewer']);

/** Resolve a member's role for one stable company id while preserving legacy global roles. */
export function companyRoleForUser(userRecord, globalRole, companyId, customerAccountId = '', isPlatformAdmin = false) {
  if (isPlatformAdmin || userRecord?.platformRole === 'master_admin') return 'platform_admin';
  const accountIds = Array.isArray(userRecord?.accountIds) ? userRecord.accountIds : [];
  if (customerAccountId && accountIds.length > 0) {
    const accountRole = userRecord?.accountRoles?.[customerAccountId] || '';
    if (!accountIds.includes(customerAccountId)) return '';
    if (accountRole === 'owner') return 'owner';
    if (accountRole === 'account_admin') return 'company_admin';
    if (globalRole === 'admin' && userRecord?.platformRole) return 'platform_admin';
  }
  if (globalRole === 'admin') return accountIds.length && customerAccountId ? '' : 'platform_admin';
  const companyRoles = userRecord?.companyRoles;
  if (companyRoles && Object.prototype.hasOwnProperty.call(companyRoles, companyId)) {
    return COMPANY_ROLES.includes(companyRoles[companyId]) ? companyRoles[companyId] : '';
  }
  const access = userRecord?.companyAccess;
  const allowed = Array.isArray(access) ? access.includes(companyId) : companyId === 'company-m2w';
  if (!allowed) return '';
  if (globalRole === 'manager') return 'manager';
  if (globalRole === 'agent') return 'sales_executive';
  return '';
}

/** Companies a user may open. Admins have global access; legacy accounts default to the original workspace. */
export function companyAllowed(userRecord, role, companyId, customerAccountId = '', isPlatformAdmin = false) {
  return companyRoleForUser(userRecord, role, companyId, customerAccountId, isPlatformAdmin) !== '';
}

export function requireRole(...roles) {
  return (req, res, next) => {
    const globalRole = req.userRecord?.role || req.user?.role || 'agent';
    const tenantRole = req.companyRole || '';
    const allowed = (roles.includes('admin') && globalRole === 'admin')
      || (roles.includes('manager') && (tenantRole
        ? ['platform_admin', 'owner', 'company_admin', 'manager'].includes(tenantRole) : globalRole === 'manager'))
      || (roles.includes('agent') && (tenantRole ? tenantRole === 'sales_executive' : globalRole === 'agent'));
    if (!allowed) {
      return res.status(403).json({
        error: 'Only authorised managers or administrators can perform this action.',
        code: 'ROLE_FORBIDDEN'
      });
    }
    return next();
  };
}

export function validateZod(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues?.[0];
      const field = firstIssue?.path?.length ? `${firstIssue.path.join('.')}: ` : '';
      return res.status(400).json({
        error: `${field}${firstIssue?.message || 'Invalid request payload.'}`,
        issues: parsed.error.issues
      });
    }
    req.validated = parsed.data;
    return next();
  };
}

