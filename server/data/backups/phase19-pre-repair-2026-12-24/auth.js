import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto, { randomUUID } from 'node:crypto';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { crmSessionFingerprint, companyAllowed, companyRoleForUser, isProtectedPlatformUser, requireAuth, requireRole, requireWorkspaceAdminSession, resolvePlatformRole, signAuthToken, signWorkspaceAdminToken, validateZod } from '../middleware/auth.js';
import { acceptWorkspaceInviteSchema, accountEmailSchema, accountTokenSchema, createUserSchema, defaultWorkspaceSchema, loginAuthSchema, passwordResetSchema, registerAuthSchema, setupAuthSchema, updateUserSchema, workspaceAdminUnlockSchema } from '../validation/schemas.js';
import { DEFAULT_COMPANY_ID } from '../db/companies.js';
import { accountActionUrl, createAccountToken, deliverAccountEmail, digestAccountToken } from '../services/accountEmail.js';
import { getPlatformSettings, PLATFORM_DEFAULTS } from '../services/platformPolicy.js';
import { writePlatformAudit } from '../services/platformAudit.js';
import { ensureCustomerAccountForUser } from '../services/customerAccounts.js';
import { setCustomerAccountMember } from '../services/customerAccounts.js';

function timingSafeMatch(a = '', b = '') {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (!bufA.length || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createAuthRouter({ config, store, registry }) {
  const router = Router();
  const authRateLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts. Please wait a few minutes and try again.', code: 'AUTH_RATE_LIMITED' }
  });
  const workspaceAdminUnlockLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 5,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `workspace-admin:${req.user?.userId || ipKeyGenerator(req.ip)}`,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many failed Workspace Admin unlock attempts. Wait 15 minutes before trying again.', code: 'WORKSPACE_ADMIN_RATE_LIMITED' }
  });

  router.use((req, res, next) => {
    if (req.path === '/status' || !config.isProd || config.isTest || store.getMode().mode === 'mongodb') return next();
    return res.status(503).json({ error: 'Account storage is unavailable. Retry when the primary database is healthy.', code: 'IDENTITY_STORAGE_UNAVAILABLE' });
  });

  router.get('/status', async (_req, res) => {
    const primaryDatabaseReady = !config.isProd || store.getMode().mode === 'mongodb';
    const identityReady = primaryDatabaseReady || Boolean(config.isTest);
    const [userCount, platform] = await Promise.all([
      identityReady ? store.countUsers() : Promise.resolve(null),
      primaryDatabaseReady ? getPlatformSettings(store) : Promise.resolve(PLATFORM_DEFAULTS)
    ]);
    const emailReady = !config.isProd || Boolean(config.authEmailWebhookUrl && config.authEmailWebhookToken && config.publicAppUrl);
    res.json({
      hasUsers: userCount === null ? null : userCount > 0,
      allowDevAuth: Boolean(config.allowDevAuth),
      allowPublicSetup: !config.disablePublicSetup,
      registrationAvailable: !platform.inviteOnly && emailReady && identityReady,
      passwordRecoveryAvailable: emailReady && identityReady,
      identityStoreAvailable: identityReady,
      invitationOnly: platform.inviteOnly === true,
      setupRequiresToken: Boolean(config.isProd && config.adminSetupToken),
      mode: config.nodeEnv
    });
  });

  router.post('/register', authRateLimiter, validateZod(registerAuthSchema), async (req, res) => {
    const settings = await getPlatformSettings(store);
    const emailReady = !config.isProd || Boolean(config.authEmailWebhookUrl && config.authEmailWebhookToken && config.publicAppUrl);
    if (settings.inviteOnly) return res.status(403).json({ error: 'New accounts are invitation only. Ask your workspace administrator for an invite.', code: 'INVITE_ONLY' });
    if (!emailReady) return res.status(503).json({ error: 'Account verification email is not configured. Contact the platform administrator.', code: 'ACCOUNT_EMAIL_UNAVAILABLE' });
    const { name, email, password } = req.validated;
    const normalizedEmail = email.toLowerCase();
    const existingUser = await store.findUserByEmail(normalizedEmail);
    if (existingUser) {
      if (existingUser.status === 'pending_verification' && existingUser.defaultAccountId) {
        await ensureCustomerAccountForUser(store, existingUser, { accountId: existingUser.defaultAccountId });
      }
      return res.status(202).json({ ok: true, message: 'If this address can register, a verification email will be sent.' });
    }
    const token = createAccountToken();
    const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
    const passwordHash = await bcrypt.hash(password, 12);
    const userId = `usr-${randomUUID()}`;
    const accountId = `acct-${randomUUID()}`;
    let created;
    try {
      created = await store.createUser({
        userId, name, email: normalizedEmail, role: 'agent', status: 'pending_verification',
        emailVerifiedAt: '', verificationHash: token.hash, verificationExpiresAt: expiresAt,
        companyAccess: [], companyRoles: {}, accountIds: [accountId], defaultAccountId: accountId,
        accountRoles: { [accountId]: 'owner' }, passwordHash
      });
      await ensureCustomerAccountForUser(store, created, { accountId, name: `${name}'s account` });
    } catch (error) {
      if (error?.code === 'USER_EXISTS' || error?.code === 11000) return res.status(202).json({ ok: true, message: 'If this address can register, a verification email will be sent.' });
      throw error;
    }
    const verificationUrl = accountActionUrl(config, '/verify-email', token.token);
    const delivery = await deliverAccountEmail(config, { type: 'verify_email', email: normalizedEmail, name, url: verificationUrl, expiresAt });
    return res.status(202).json({ ok: true, verificationPending: true, message: 'Check your inbox to verify your account.', ...(delivery.developmentUrl ? { verificationUrl: delivery.developmentUrl } : {}) });
  });

  router.post('/verify-email', authRateLimiter, validateZod(accountTokenSchema), async (req, res) => {
    let user = await store.verifyUserEmail(digestAccountToken(req.validated.token));
    if (!user) return res.status(410).json({ error: 'This verification link has expired or was already used.', code: 'VERIFICATION_UNAVAILABLE' });
    if (user.defaultAccountId) {
      const ensured = await ensureCustomerAccountForUser(store, user, { accountId: user.defaultAccountId });
      user = ensured.user;
    }
    const token = signAuthToken(user, config);
    return res.json({ token, user: {
      userId: user.userId, name: user.name, email: user.email, role: user.role,
      accountIds: user.accountIds || [], defaultAccountId: user.defaultAccountId || '', platformAccess: false
    } });
  });

  router.post('/resend-verification', authRateLimiter, validateZod(accountEmailSchema), async (req, res) => {
    const user = await store.findUserByEmail(req.validated.email);
    if (user?.status === 'pending_verification') {
      const token = createAccountToken();
      const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
      await store.updateUser(user.userId, { verificationHash: token.hash, verificationExpiresAt: expiresAt });
      const verificationUrl = accountActionUrl(config, '/verify-email', token.token);
      const delivery = await deliverAccountEmail(config, { type: 'verify_email', email: user.email, name: user.name, url: verificationUrl, expiresAt });
      return res.status(202).json({ ok: true, message: 'If verification is still needed, a new link has been sent.', ...(delivery.developmentUrl ? { verificationUrl: delivery.developmentUrl } : {}) });
    }
    return res.status(202).json({ ok: true, message: 'If verification is still needed, a new link has been sent.' });
  });

  router.post('/forgot-password', authRateLimiter, validateZod(accountEmailSchema), async (req, res) => {
    const user = await store.findUserByEmail(req.validated.email);
    let resetUrl = '';
    if (user?.status === 'active') {
      try {
        const token = createAccountToken();
        const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
        await store.setPasswordResetToken(user.userId, token.hash, expiresAt);
        const actionUrl = accountActionUrl(config, '/reset-password', token.token);
        const delivery = await deliverAccountEmail(config, { type: 'password_reset', email: user.email, name: user.name, url: actionUrl, expiresAt });
        resetUrl = delivery.developmentUrl || '';
      } catch {
        // Keep the response identical for unknown and known accounts.
      }
    }
    return res.status(202).json({ ok: true, message: 'If the account exists, a password reset link has been sent.', ...(resetUrl ? { resetUrl } : {}) });
  });

  router.post('/reset-password', authRateLimiter, validateZod(passwordResetSchema), async (req, res) => {
    const passwordHash = await bcrypt.hash(req.validated.password, 12);
    const user = await store.consumePasswordReset(digestAccountToken(req.validated.token), passwordHash);
    if (!user) return res.status(410).json({ error: 'This password reset link has expired or was already used.', code: 'PASSWORD_RESET_UNAVAILABLE' });
    return res.json({ ok: true, message: 'Password updated. Sign in again with your new password.' });
  });

  router.post('/workspace-admin/unlock', requireAuth(config, store), workspaceAdminUnlockLimiter,
    validateZod(workspaceAdminUnlockSchema), async (req, res) => {
      const user = req.userRecord;
      const { companyId, password } = req.validated;
      if (!user || user.status !== 'active') {
        return res.status(403).json({ error: 'An active account is required to unlock Workspace Admin.', code: 'ACCOUNT_NOT_ACTIVE' });
      }
      await registry.refresh(true);
      const company = registry.get(companyId);
      const companyRecord = registry.getRecord(companyId);
      const accountId = String(companyRecord?.accountId || company?.customerAccountId || '').trim();
      const isPlatformAdmin = resolvePlatformRole(user, config) === 'master_admin';
      const role = companyRoleForUser(user, user.role, companyId, accountId, isPlatformAdmin);
      if (!company || !companyAllowed(user, user.role, companyId, accountId, isPlatformAdmin)) {
        return res.status(404).json({ error: 'Workspace not found.', code: 'COMPANY_NOT_FOUND' });
      }
      if (company.platformStatus !== 'active') {
        return res.status(409).json({ error: 'Workspace Admin is available after the workspace is active.', code: 'COMPANY_NOT_ACTIVE' });
      }
      if (!['owner', 'company_admin', 'platform_admin'].includes(role)) {
        return res.status(403).json({ error: 'Only a workspace owner or company administrator can unlock this area.', code: 'WORKSPACE_ADMIN_REQUIRED' });
      }
      if (!user.passwordHash || user.passwordHash === 'invited') {
        return res.status(409).json({
          error: 'This account has no local password for reauthentication. Sign in through its identity provider before using Workspace Admin.',
          code: 'WORKSPACE_REAUTH_UNAVAILABLE'
        });
      }
      const validPassword = await bcrypt.compare(password, user.passwordHash).catch(() => false);
      if (!validPassword) {
        return res.status(401).json({ error: 'The account password is incorrect.', code: 'WORKSPACE_ADMIN_PASSWORD_INVALID' });
      }

      const now = new Date();
      const sessionId = randomUUID();
      const expiresAt = new Date(now.getTime() + 60 * 60_000).toISOString();
      await store.savePlatformRecord('workspace_admin_session', sessionId, companyId, {
        userId: user.userId,
        companyId,
        sessionVersion: Number(user.sessionVersion || 0),
        crmSessionFingerprint: crmSessionFingerprint(req),
        status: 'active',
        createdAt: now.toISOString(),
        lastActivityAt: now.toISOString(),
        expiresAt
      });
      const workspaceAdminToken = signWorkspaceAdminToken({
        userId: user.userId, sessionVersion: user.sessionVersion, companyId, sessionId
      }, config);
      await writePlatformAudit(store, config, req.user, {
        action: 'workspace_admin.unlocked', companyId, resource: sessionId,
        changes: { role, expiresAt }
      });
      return res.json({ ok: true, workspaceAdminToken, companyId, expiresAt, idleTimeoutMinutes: 15 });
    });

  router.post('/workspace-admin/lock', requireAuth(config, store), async (req, res) => {
    const sessions = await store.listPlatformRecords('workspace_admin_session', { limit: 1000 });
    const owned = sessions.filter((row) => row.value?.userId === req.user.userId && row.value?.crmSessionFingerprint === crmSessionFingerprint(req) && row.value?.status === 'active');
    const now = new Date().toISOString();
    for (const row of owned) {
      await store.savePlatformRecord('workspace_admin_session', row.recordId, row.companyId,
        { ...row.value, status: 'revoked', revokedAt: now, revokedReason: 'manual_lock_or_logout' }, row.revision);
    }
    return res.json({ ok: true, locked: true, revokedSessions: owned.length });
  });

  router.post('/workspace-admin/heartbeat', requireAuth(config, store),
    (req, _res, next) => { req.companyId = String(req.body?.companyId || ''); next(); },
    requireWorkspaceAdminSession(config, store), async (req, res) => {
      return res.json({ ok: true, companyId: req.workspaceAdminSession.companyId, idleTimeoutMinutes: 15 });
    });

  router.post('/accept-workspace-invite', authRateLimiter, requireAuth(config, store), validateZod(acceptWorkspaceInviteSchema), async (req, res) => {
    const invitationId = digestAccountToken(req.validated.token);
    const invitation = await store.getPlatformRecord('workspace_invite', invitationId);
    if (!invitation || invitation.value.status !== 'pending' || invitation.value.expiresAt <= new Date().toISOString()) {
      return res.status(410).json({ error: 'This workspace invitation has expired or was already used.', code: 'INVITATION_UNAVAILABLE' });
    }
    if (String(req.user.email || '').toLowerCase() !== String(invitation.value.email || '').toLowerCase()) {
      return res.status(403).json({ error: 'Sign in with the email address that received this invitation.', code: 'INVITATION_EMAIL_MISMATCH' });
    }
    await registry.refresh(true);
    const company = registry.get(invitation.companyId);
    if (!company || company.platformStatus !== 'active' || company.archived) {
      return res.status(409).json({ error: 'This workspace is not active yet.', code: 'COMPANY_NOT_ACTIVE' });
    }
    if (req.userRecord.role === 'admin' || resolvePlatformRole(req.userRecord, config)) {
      return res.status(403).json({ error: 'Platform accounts cannot accept company team invitations.', code: 'PLATFORM_ACCOUNT_RESTRICTED' });
    }
    if (companyRoleForUser(req.userRecord, req.userRecord.role, company.companyId)) {
      return res.status(409).json({ error: 'This account already belongs to the workspace.', code: 'MEMBER_ALREADY_EXISTS' });
    }
    const current = Array.isArray(req.userRecord.companyAccess) ? req.userRecord.companyAccess : [DEFAULT_COMPANY_ID];
    const companyRoles = { ...(req.userRecord.companyRoles || {}), [company.companyId]: invitation.value.role };
    const customerAccountId = company.customerAccountId || '';
    const accountIds = [...new Set([...(req.userRecord.accountIds || []), ...(customerAccountId ? [customerAccountId] : [])])];
    const accountRoles = { ...(req.userRecord.accountRoles || {}) };
    if (customerAccountId && !accountRoles[customerAccountId]) accountRoles[customerAccountId] = 'member';
    await store.updateUser(req.user.userId, {
      companyAccess: [...new Set([...current, company.companyId])], companyRoles,
      accountIds, accountRoles, ...(req.userRecord.defaultAccountId || !customerAccountId ? {} : { defaultAccountId: customerAccountId }),
      ...(req.userRecord.defaultCompanyId ? {} : { defaultCompanyId: company.companyId })
    });
    if (customerAccountId) await setCustomerAccountMember(store, customerAccountId, req.user.userId, true);
    await store.savePlatformRecord('workspace_invite', invitation.recordId, company.companyId,
      { ...invitation.value, status: 'accepted', acceptedAt: new Date().toISOString(), acceptedBy: req.user.userId }, invitation.revision);
    await writePlatformAudit(store, config, { ...req.user, role: invitation.value.role }, {
      action: 'users.company_invitation_accepted', companyId: company.companyId, resource: invitation.recordId
    });
    return res.json({ ok: true, company: { companyId: company.companyId, name: company.name }, role: invitation.value.role });
  });

  router.post('/setup', authRateLimiter, validateZod(setupAuthSchema), async (req, res) => {
    if (config.disablePublicSetup) {
      return res.status(403).json({
        error: 'Public initial admin registration is disabled in this environment. Sign in with your provisioned administrator account.',
        code: 'PUBLIC_SETUP_DISABLED'
      });
    }
    if (config.isProd && config.adminSetupToken) {
      const providedToken = String(req.headers['x-admin-setup-token'] || req.validated.setupToken || '').trim();
      if (!timingSafeMatch(providedToken, config.adminSetupToken)) {
        return res.status(403).json({
          error: 'Valid administrator setup token is required to initialize the production account.',
          code: 'SETUP_TOKEN_REQUIRED'
        });
      }
    }
    const existingCount = await store.countUsers();
    if (existingCount > 0) {
      return res.status(409).json({ error: 'Initial admin account already exists. Please sign in.' });
    }
    const { name, email, password } = req.validated;
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await store.createUser({
      userId: `usr-${randomUUID().slice(0, 8)}`,
      name,
      email: email.toLowerCase(),
      role: 'admin',
      passwordHash
    });
    const token = signAuthToken(user, config);
    return res.status(201).json({
      token,
      user: { userId: user.userId, name: user.name, email: user.email, role: user.role, platformAccess: Boolean(resolvePlatformRole(user, config)) }
    });
  });

  router.post('/login', authRateLimiter, validateZod(loginAuthSchema), async (req, res) => {
    const { email, password } = req.validated;
    const user = await store.findUserByEmail(email);
    if (!user || ['suspended', 'invited'].includes(user.status)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    if (user.status === 'pending_verification') return res.status(403).json({ error: 'Verify your email address before signing in.', code: 'EMAIL_UNVERIFIED' });
    await store.updateUser(user.userId, { lastLoginAt: new Date().toISOString() });
    const token = signAuthToken(user, config);
    return res.json({
      token,
      user: { userId: user.userId, name: user.name, email: user.email, role: user.role, platformAccess: Boolean(resolvePlatformRole(user, config)) }
    });
  });

  router.post('/dev-session', authRateLimiter, async (_req, res) => {
    if (!config.allowDevAuth || config.isProd) {
      return res.status(403).json({ error: 'Local dev shortcut is disabled outside development mode.' });
    }
    const devUser = {
      userId: 'usr-local-dev',
      name: 'Local Admin',
      email: 'local-dev@studio.invalid',
      role: 'admin'
    };
    const token = signAuthToken(devUser, config);
    return res.json({ token, user: devUser, devMode: true });
  });

  router.get('/me', requireAuth(config, store), (req, res) => {
    res.json({ user: { ...req.user, accountIds: req.userRecord?.accountIds || [], defaultAccountId: req.userRecord?.defaultAccountId || '',
      accountRole: req.userRecord?.accountRoles?.[req.userRecord?.defaultAccountId] || '',
      platformAccess: Boolean(resolvePlatformRole(req.userRecord, config)) } });
  });

  router.patch('/me/default-workspace', requireAuth(config, store), validateZod(defaultWorkspaceSchema), async (req, res) => {
    const { companyId } = req.validated;
    const company = registry?.get(companyId);
    const role = req.userRecord?.role || req.user?.role || 'agent';
    if (!company || company.archived || company.platformStatus !== 'active'
      || !companyAllowed(req.userRecord, role, companyId, company.customerAccountId,
        resolvePlatformRole(req.userRecord, config) === 'master_admin')) {
      return res.status(404).json({ error: 'That active workspace is not available to this account.', code: 'COMPANY_NOT_FOUND' });
    }
    const updated = await store.updateUser(req.user.userId, { defaultCompanyId: companyId });
    return res.json({ defaultCompanyId: updated?.defaultCompanyId || companyId });
  });

  // Team Management (Technical Administrator only)
  const sanitizeUser = (u) => ({
    userId: u.userId,
    name: u.name,
    email: u.email,
    role: u.role,
    companyAccess: Array.isArray(u.companyAccess) ? u.companyAccess : [DEFAULT_COMPANY_ID],
    companyRoles: u.companyRoles && typeof u.companyRoles === 'object' ? u.companyRoles : {},
    createdAt: u.createdAt || '',
    updatedAt: u.updatedAt || ''
  });

  router.get('/users', requireAuth(config, store), requireRole('admin'), async (_req, res) => {
    const users = await store.listUsers();
    res.json({ users: users.map(sanitizeUser) });
  });

  router.post('/users', requireAuth(config, store), requireRole('admin'), validateZod(createUserSchema), async (req, res) => {
    const { name, email, password, role } = req.validated;
    const existing = await store.findUserByEmail(email);
    if (existing) {
      return res.status(409).json({ error: 'A team member with this email already exists.' });
    }
    const passwordHash = await bcrypt.hash(password, 10);
    const created = await store.createUser({
      userId: `usr-${randomUUID().slice(0, 8)}`,
      name,
      email: email.toLowerCase(),
      role,
      companyAccess: role === 'admin' ? [] : [DEFAULT_COMPANY_ID],
      passwordHash
    });
    return res.status(201).json({ user: sanitizeUser(created) });
  });

  router.patch('/users/:userId', requireAuth(config, store), requireRole('admin'), validateZod(updateUserSchema), async (req, res) => {
    const target = await store.findCurrentUserById(req.params.userId);
    if (!target) return res.status(404).json({ error: 'Team member not found.' });
    if (isProtectedPlatformUser(target, config) && (req.validated.role !== undefined || req.validated.password)) {
      return res.status(403).json({ error: 'Use the platform account controls for this user.', code: 'PLATFORM_USER_PROTECTED' });
    }
    const patch = {};
    if (req.validated.name !== undefined) patch.name = req.validated.name;
    if (req.validated.role !== undefined) patch.role = req.validated.role;
    if (req.validated.password) {
      patch.passwordHash = await bcrypt.hash(req.validated.password, 10);
    }
    const updated = patch.role !== undefined || patch.passwordHash
      ? await store.revokeUserSessions(req.params.userId, patch)
      : await store.updateUser(req.params.userId, patch);
    if (!updated) return res.status(404).json({ error: 'Team member not found.' });
    return res.json({ user: sanitizeUser(updated) });
  });

  return router;
}

