import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { withSharedLineLease } from '../services/sharedLineLease.js';
import { z } from 'zod';
import { COMPANY_ROLES, companyRoleForUser, requireAuth, requireRole, requireWorkspaceAdminSession, validateZod, companyAllowed, resolvePlatformRole } from '../middleware/auth.js';
import { DEFAULT_COMPANY_ID, runInCompany } from '../db/companies.js';
import { rollbackDeploymentVersion } from '../services/scriptLifecycle.js';
import { validateProviderConfig } from '../services/companyProfile.js';
import { INDUSTRY_TEMPLATES } from '../services/industryTemplates.js';
import { SCRIPT_SECTIONS } from '../services/scriptEngine.js';
import { inspectCompanyAgentIdentity, getVerifiedLiveCompanyScript } from '../services/companyAgentIdentity.js';
import { saveCompanyAgentDraft } from '../services/companyAgentDraft.js';
import { getCurrentPublishedCompanyScript } from '../services/publishedCompanyScript.js';
import { createInvitation, invitationDigest, workspaceMember } from '../services/platformAdministration.js';
import { getPlatformSettings, platformError } from '../services/platformPolicy.js';
import { writePlatformAudit } from '../services/platformAudit.js';
import { accountActionUrl, createAccountToken, deliverAccountEmail } from '../services/accountEmail.js';
import { getTelephonyStatus } from '../services/telephony.js';
import { chatCompletion } from '../services/sarvam.js';
import { generateScriptBundle } from '../services/scriptEngine.js';
import { addCompanyToCustomerAccount, LEGACY_CUSTOMER_ACCOUNT_ID, setCustomerAccountMember } from '../services/customerAccounts.js';
import { companyOnboardingDraftSchema, previewCompanyAssistantSchema } from '../validation/schemas.js';

const createCompanySchema = z.object({
  name: z.string().trim().min(1).max(80),
  agentName: z.string().trim().max(40).optional().default(''),
  profile: z.record(z.string(), z.any()).optional().default({}),
  grantAccessToEmails: z.array(z.string().trim().email()).max(50).optional().default([]),
  requestId: z.string().uuid().optional()
});
const companyInviteSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120),
  role: z.enum(COMPANY_ROLES).refine((role) => role !== 'owner', 'Transfer ownership after the invited member has joined.')
});
const archiveCompanySchema = z.object({ confirm: z.literal(true) });
const updateCompanySchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  agentName: z.string().trim().min(1).max(40).optional()
});
const accessSchema = z.object({
  email: z.string().trim().email(),
  grant: z.boolean().optional(),
  role: z.enum(COMPANY_ROLES).nullable().optional()
}).refine((data) => data.role !== undefined || data.grant !== undefined, {
  message: 'Choose a company role or specify whether access should be granted.'
});
const scriptEditSchema = z.object({
  sections: z.record(z.string(), z.string()).optional(),
  systemPrompt: z.string().max(8000).optional()
});
const generateSchema = z.object({
  direction: z.enum(['inbound', 'outbound']).optional().default('outbound'),
  campaign: z.object({ campaignId: z.string().max(120).optional(), objective: z.string().max(400).optional() }).optional()
});
const activateCompanySchema = z.object({ confirm: z.literal(true) });
const detachCallsSchema = z.object({
  confirm: z.literal(true),
  callIds: z.array(z.string().trim().min(1).max(120)).min(1).max(100)
});
const companyProfileUpdateSchema = z.record(z.string().max(80), z.any()).refine(
  (obj) => obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).length <= 60,
  'Profile payload must be an object with at most 60 top-level fields.'
);
function stripUnsafeProfileKeys(value, depth = 0) {
  if (depth > 8 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => stripUnsafeProfileKeys(item, depth + 1));
  const clean = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    clean[k] = stripUnsafeProfileKeys(v, depth + 1);
  }
  return clean;
}
const BACKUP_DIR = fileURLToPath(new URL('../../data/backups', import.meta.url));

export function createCompaniesRouter({ config, store, registry }) {
  const router = Router();
  const auth = requireAuth(config, store);
  const adminOnly = requireRole('admin');
  const workspaceAdminOnly = requireWorkspaceAdminSession(config, store);

  const actorName = (req) => req.user?.email || req.user?.name || 'admin';
  const platformAdmin = (req) => req.userRecord?.role === 'admin' || req.user?.role === 'admin';
  const companyAdminOnly = (req, res, next) => {
    if (platformAdmin(req) || ['owner', 'company_admin'].includes(req.companyRole)) return next();
    return res.status(403).json({ error: 'A company owner or company administrator must perform this action.', code: 'ROLE_FORBIDDEN' });
  };
  const companyManagerOrAdmin = (req, res, next) => {
    if (platformAdmin(req) || ['owner', 'company_admin', 'manager'].includes(req.companyRole)) return next();
    return res.status(403).json({ error: 'A company manager or administrator must perform this action.', code: 'ROLE_FORBIDDEN' });
  };
  const fail = (res, err, code) => res.status(err?.statusCode || (err?.name === 'ZodError' ? 400 : 500)).json({
    error: err?.name === 'ZodError' ? (err.issues?.[0] ? `${err.issues[0].path.join('.')}: ${err.issues[0].message}` : 'Invalid company details.') : (err?.message || 'Request failed.'),
    code: err?.code || code
  });
  // A company is addressed by its persistent id; a non-admin must have it in their access list.
  const canOpen = (req, companyId) => {
    const customerAccountId = registry.getRecord(companyId)?.accountId || LEGACY_CUSTOMER_ACCOUNT_ID;
    return companyAllowed(req.userRecord, req.user?.role, companyId, customerAccountId,
      resolvePlatformRole(req.userRecord, config) === 'master_admin');
  };

  const onboardingProfileFields = new Set([
    'industryKey', 'industry', 'description', 'targetCustomers', 'logoUrl', 'country', 'timezone',
    'services', 'objectives', 'faqs', 'pricing', 'preferredLanguage', 'tone', 'callToAction',
    'recordingDisclosure', 'voice', 'website', 'contact'
  ]);

  router.get('/onboarding-draft', auth, async (req, res) => {
    if (!req.userRecord || req.userRecord.status !== 'active' || resolvePlatformRole(req.userRecord, config)) {
      return res.status(403).json({ error: 'An active customer account is required.', code: 'ACCOUNT_NOT_ACTIVE' });
    }
    const saved = await store.getPlatformRecord('workspace_onboarding', req.user.userId);
    if (!saved || saved.value.status !== 'in_progress' || saved.value.userId !== req.user.userId) {
      return res.json({ status: 'empty', draft: null });
    }
    return res.json({ status: 'in_progress', step: saved.value.step, updatedAt: saved.updatedAt,
      draft: { ...saved.value.draft, requestId: saved.value.requestId } });
  });

  router.put('/onboarding-draft', auth, validateZod(companyOnboardingDraftSchema), async (req, res) => {
    if (!req.userRecord || req.userRecord.status !== 'active' || resolvePlatformRole(req.userRecord, config)) {
      return res.status(403).json({ error: 'An active customer account is required.', code: 'ACCOUNT_NOT_ACTIVE' });
    }
    const input = req.validated;
    const source = input.profile || {};
    const text = (value, max = 2000) => typeof value === 'string' ? value.trim().slice(0, max) : '';
    const profile = Object.fromEntries(Object.entries(source).filter(([key]) => onboardingProfileFields.has(key)));
    for (const key of ['industryKey', 'industry', 'description', 'targetCustomers', 'logoUrl', 'country', 'timezone',
      'preferredLanguage', 'tone', 'callToAction', 'recordingDisclosure', 'website']) {
      if (key in profile) profile[key] = text(profile[key], key === 'description' || key === 'targetCustomers' ? 1200 : 500);
    }
    for (const key of ['services', 'objectives', 'faqs', 'pricing']) {
      if (!Array.isArray(profile[key])) { delete profile[key]; continue; }
      profile[key] = profile[key].slice(0, 100).map((item) => {
        if (typeof item === 'string') return text(item, 500);
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        if (key === 'services') return { name: text(item.name, 120), status: text(item.status, 40) };
        if (key === 'objectives') return text(item.value || item.name, 500);
        if (key === 'faqs') return { question: text(item.question, 500), answer: text(item.answer, 1200), approved: item.approved !== false };
        return { item: text(item.item, 120), price: text(item.price, 120), approved: item.approved !== false };
      }).filter((item) => item && (typeof item !== 'string' || item));
    }
    if (profile.voice && typeof profile.voice === 'object' && !Array.isArray(profile.voice)) {
      profile.voice = { language: text(profile.voice.language, 80), speaker: text(profile.voice.speaker, 120) };
    } else delete profile.voice;
    if (profile.contact && typeof profile.contact === 'object' && !Array.isArray(profile.contact)) {
      profile.contact = {
        phone: text(profile.contact.phone, 80), email: text(profile.contact.email, 180),
        hours: text(profile.contact.hours, 300), address: text(profile.contact.address, 500),
        verificationStatus: profile.contact.verificationStatus === 'owner_confirmed' ? 'owner_confirmed' : 'unverified'
      };
    } else delete profile.contact;
    const draft = { name: input.name, agentName: input.agentName, profile };
    let saved = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const previous = await store.getPlatformRecord('workspace_onboarding', req.user.userId);
      if (previous?.value?.status === 'completed' && previous.value.requestId === input.requestId) {
        return res.status(409).json({ error: 'This workspace setup is already complete.', code: 'ONBOARDING_ALREADY_COMPLETED' });
      }
      try {
        saved = await store.savePlatformRecord('workspace_onboarding', req.user.userId, '', {
          userId: req.user.userId, status: 'in_progress', step: input.step, requestId: input.requestId, draft
        }, previous?.revision || 0);
        break;
      } catch (err) {
        if (err?.code !== 'PLATFORM_RECORD_CONFLICT' || attempt === 2) throw err;
      }
    }
    return res.json({ ok: true, status: saved.value.status, step: saved.value.step, updatedAt: saved.updatedAt });
  });

  router.get('/industries', auth, (_req, res) => {
    const industries = Object.values(INDUSTRY_TEMPLATES).map((t) => ({
      id: t.id,
      label: t.label,
      consultationLabel: t.consultationLabel,
      appointmentTypes: t.appointmentTypes || [],
      followUpCategories: t.followUpCategories || [],
      pipelineStages: t.pipelineStages || [],
      qualificationFields: t.qualificationFields,
      campaignTemplates: t.campaignTemplates
    }));
    res.json({ industries });
  });

  router.post('/preview-assistant', auth, validateZod(previewCompanyAssistantSchema), async (req, res) => {
    const accountId = req.userRecord?.defaultAccountId || req.userRecord?.accountIds?.[0] || LEGACY_CUSTOMER_ACCOUNT_ID;
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config, accountId) : config;
    if (!providerConfig.sarvamApiKey) return res.status(503).json({ error: 'The AI text model is not configured for this customer account.', code: 'MODEL_UNCONFIGURED' });
    try {
      const { name, agentName, profile, message } = req.validated;
      const draft = generateScriptBundle({ company: { name, agentName }, profile, knowledge: [] });
      const result = await chatCompletion({
        apiKey: providerConfig.sarvamApiKey, model: providerConfig.sarvamChatModel,
        messages: [{ role: 'system', content: `${draft.systemPrompt}\n\nThis is a private setup test. Do not place a phone call or claim that a live call was made.` }, { role: 'user', content: message }],
        maxTokens: 300, timeoutMs: 15_000
      });
      return res.json({ reply: result.reply, model: result.model, warnings: draft.warnings, liveCallStarted: false });
    } catch (err) {
      return res.status(err?.statusCode || 502).json({ error: err?.message || 'The assistant test failed.', code: err?.code || 'ASSISTANT_TEST_FAILED' });
    }
  });

  router.get('/onboarding-options', auth, async (req, res) => {
    await registry.refresh(true);
    const [settings, globalSettings] = await Promise.all([
      getPlatformSettings(store), store.getSettings()
    ]);
    const owned = registry.list().filter((company) => !company.archived && (
      company.ownerUserId === req.user?.userId
      || companyRoleForUser(req.userRecord, req.user?.globalRole || req.user?.role, company.companyId) === 'owner'
    ));
    const accountId = req.userRecord?.defaultAccountId || req.userRecord?.accountIds?.[0] || LEGACY_CUSTOMER_ACCOUNT_ID;
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config, accountId) : config;
    const telephony = getTelephonyStatus(providerConfig, globalSettings);
    res.json({
      policy: {
        selfServiceEnabled: settings.selfServiceEnabled !== false,
        inviteOnly: settings.inviteOnly === true,
        maxCompaniesPerAccount: Number(settings.maxCompaniesPerAccount) || 5,
        currentCompanyCount: owned.length
      },
      provider: {
        configured: Boolean(telephony.verified), outboundReady: Boolean(telephony.outboundReady),
        inboundReady: Boolean(telephony.inboundActive),
        customerAccountOwned: providerConfig.providerAccountMode === 'customer_account',
        sharedLine: providerConfig.providerAccountMode !== 'customer_account',
        dedicatedRoutingAvailable: providerConfig.providerAccountMode === 'customer_account',
        status: telephony.verified ? (telephony.outboundReady ? 'verified' : 'configured_not_ready') : 'not_configured',
        reason: telephony.lastError || (providerConfig.providerAccountMode === 'customer_account'
          ? 'Connect this customer account’s Sarvam deployment and verify its authorized calling number. Workspace creation and switching never change provider routing.'
          : 'Configure and verify the Sarvam calling route before live calls. Workspace creation never changes provider routing.')
      }
    });
  });

  router.get('/', auth, async (req, res) => {
    await registry.refresh();
    const companies = registry.list().filter((c) => (
      (c.platformStatus === 'active' || (c.platformStatus === 'pending_approval' && canOpen(req, c.companyId))
        || (c.archived && req.user?.role === 'admin')) && canOpen(req, c.companyId)
    )).map((c) => {
      const accessRole = companyRoleForUser(req.userRecord, req.user?.role, c.companyId, c.customerAccountId,
        resolvePlatformRole(req.userRecord, config) === 'master_admin');
      return {
        ...c,
        accessRole,
        setupStatus: c.platformStatus === 'pending_approval' ? 'pending_approval'
          : c.profileCompleteness?.ready ? 'ready' : 'setup_needed',
        ...(req.user?.role === 'admin' ? {} : { profile: { ...c.profile, provider: undefined } })
      };
    });
    const defaultCompanyId = req.userRecord?.defaultCompanyId || '';
    const active = companies.find((c) => c.companyId === req.companyId && c.platformStatus === 'active')
      || companies.find((c) => c.companyId === defaultCompanyId && c.platformStatus === 'active')
      || companies.find((c) => c.isDefault && c.platformStatus === 'active')
      || companies.find((c) => c.platformStatus === 'active');
    res.json({
      companies,
      activeCompanyId: active?.companyId,
      active,
      defaultCompanyId,
      liveCompanyId: registry.liveCompanyId()
    });
  });

  router.post('/', auth, validateZod(createCompanySchema), async (req, res) => {
    try {
      const { grantAccessToEmails, requestId, ...input } = req.validated;
      const isGlobalAdmin = req.userRecord?.role === 'admin' || (!req.userRecord && req.user?.role === 'admin');
      const platformRole = resolvePlatformRole(req.userRecord, config);
      if (!isGlobalAdmin && platformRole) {
        return res.status(403).json({ error: 'Platform accounts cannot create customer workspaces from this account.', code: 'PLATFORM_ACCOUNT_RESTRICTED' });
      }
      await registry.refresh(true);
      const platformSettings = await getPlatformSettings(store);
      let existingRequest = null;
      if (!isGlobalAdmin) {
        if (!platformSettings.selfServiceEnabled) throw platformError('Self-service workspace creation is currently disabled.', 403, 'SELF_SERVICE_DISABLED');
        if (!req.userRecord || req.userRecord.status !== 'active') throw platformError('An active verified account is required.', 403, 'ACCOUNT_NOT_ACTIVE');
        const owned = registry.companyIds().map((companyId) => registry.getRecord(companyId)).filter((company) => company && !company.archived && (
          company.ownerUserId === req.user.userId || companyRoleForUser(req.userRecord, req.userRecord.role, company.companyId) === 'owner'
        ));
        existingRequest = requestId && owned.find((company) => company.creationRequestId === requestId);
        if (!existingRequest && owned.length >= (Number(platformSettings.maxCompaniesPerAccount) || 5)) {
          throw platformError(`Your account can create up to ${platformSettings.maxCompaniesPerAccount} companies.`, 409, 'COMPANY_LIMIT_REACHED');
        }
      }
      let company = await registry.create({
        ...input,
        actor: actorName(req),
        customerAccountId: req.userRecord?.defaultAccountId || req.userRecord?.accountIds?.[0] || config.sarvamCustomerAccountId || LEGACY_CUSTOMER_ACCOUNT_ID,
        ...(isGlobalAdmin ? {} : {
          creationRequestId: requestId || randomUUID(),
          ownerUserId: req.user.userId,
          ownerEmail: req.user.email,
          platformStatus: 'active'
        })
      });
      if (!isGlobalAdmin) {
        const customerAccountId = req.userRecord?.defaultAccountId || req.userRecord?.accountIds?.[0] || '';
        if (customerAccountId) await addCompanyToCustomerAccount(store, customerAccountId, company.companyId);
        const current = Array.isArray(req.userRecord.companyAccess) ? req.userRecord.companyAccess : [DEFAULT_COMPANY_ID];
        const roles = { ...(req.userRecord.companyRoles || {}), [company.companyId]: 'owner' };
        await store.updateUser(req.user.userId, {
          companyAccess: [...new Set([...current, company.companyId])], companyRoles: roles,
          accountIds: [...new Set([...(req.userRecord.accountIds || []), ...(customerAccountId ? [customerAccountId] : [])])],
          ...(customerAccountId ? { defaultAccountId: req.userRecord.defaultAccountId || customerAccountId,
            accountRoles: { ...(req.userRecord.accountRoles || {}), [customerAccountId]: req.userRecord.accountRoles?.[customerAccountId] || 'owner' } } : {}),
          ...(req.userRecord.defaultCompanyId || company.platformStatus !== 'active' ? {} : { defaultCompanyId: company.companyId })
        });
      } else {
        const sharedAccountId = req.userRecord?.defaultAccountId || req.userRecord?.accountIds?.[0] || config.sarvamCustomerAccountId || '';
        if (sharedAccountId) await addCompanyToCustomerAccount(store, sharedAccountId, company.companyId).catch(() => {});
      }
      await saveCompanyAgentDraft({ registry, config, companyId: company.companyId, actor: req.user, reason: 'Initial workspace setup' });
      if (!isGlobalAdmin) {
        company = registry.get(company.companyId) || company;
        const creationRequestId = registry.getRecord(company.companyId)?.creationRequestId || requestId;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const onboardingRecord = await store.getPlatformRecord('workspace_onboarding', req.user.userId);
          if (!onboardingRecord || onboardingRecord.value?.status !== 'in_progress'
            || onboardingRecord.value.requestId !== creationRequestId) break;
          try {
            await store.savePlatformRecord('workspace_onboarding', req.user.userId, '', {
              ...onboardingRecord.value,
              status: 'completed',
              completedCompanyId: company.companyId,
              completedAt: new Date().toISOString()
            }, onboardingRecord.revision);
            break;
          } catch (err) {
            if (err?.code !== 'PLATFORM_RECORD_CONFLICT' || attempt === 2) throw err;
          }
        }
        await writePlatformAudit(store, config, req.user, {
          action: existingRequest ? 'companies.self_service_creation_recovered' : 'companies.self_service_created',
          companyId: company.companyId, resource: company.companyId,
          changes: { name: company.name, industry: company.profile?.industry || '', status: company.platformStatus, requestId }
        });
      } else {
        for (const email of grantAccessToEmails) {
          const user = (await store.listUsers()).find((u) => u.email === email.toLowerCase());
          if (user && user.role !== 'admin') {
            const current = Array.isArray(user.companyAccess) ? user.companyAccess : [DEFAULT_COMPANY_ID];
            await store.updateUser(user.userId, { companyAccess: [...new Set([...current, company.companyId])] });
          }
        }
      }
      await store.logActivity?.({ type: 'company_created', title: `Company created: ${company.name}`, detail: `Initial script draft generated. No calls were started.`, entityId: company.companyId }).catch(() => {});
      res.status(existingRequest ? 200 : 201).json({ company, ...(existingRequest ? { reused: true } : {}) });
    } catch (err) {
      fail(res, err, 'COMPANY_CREATE_FAILED');
    }
  });

  router.patch('/:companyId', auth, workspaceAdminOnly, companyManagerOrAdmin, validateZod(updateCompanySchema), async (req, res) => {
    try {
      const company = await registry.update(req.params.companyId, req.validated);
      await saveCompanyAgentDraft({ registry, config, companyId: company.companyId, actor: req.user, reason: 'Company identity changed' });
      res.json({ company });
    } catch (err) {
      fail(res, err, 'COMPANY_UPDATE_FAILED');
    }
  });

  router.get('/:companyId/profile', auth, async (req, res) => {
    await registry.refresh();
    const company = registry.get(req.params.companyId);
    if (!company || !canOpen(req, company.companyId)) return res.status(404).json({ error: 'Company not found.', code: 'COMPANY_NOT_FOUND' });
    const profile = req.user?.role === 'admin' ? company.profile : { ...company.profile, provider: undefined };
    res.json({ company: { ...company, accessRole: req.companyRole || '', profile } });
  });

  router.put('/:companyId/profile', auth, workspaceAdminOnly, companyManagerOrAdmin, validateZod(companyProfileUpdateSchema), async (req, res) => {
    try {
      const safeBody = stripUnsafeProfileKeys(req.validated || {});
      const company = await registry.updateProfile(req.params.companyId, safeBody, { actor: actorName(req) });
      await saveCompanyAgentDraft({ registry, config, companyId: company.companyId, actor: req.user, reason: 'Company profile changed' });
      await store.logActivity?.({ type: 'company_profile_updated', title: `Company profile updated: ${company.name}`, detail: `Fields: ${Object.keys(safeBody).join(', ')}`, entityId: company.companyId }).catch(() => {});
      res.json({ company });
    } catch (err) {
      fail(res, err, 'COMPANY_PROFILE_FAILED');
    }
  });

  router.post('/:companyId/archive', auth, workspaceAdminOnly, validateZod(archiveCompanySchema), async (req, res) => {
    await registry.refresh(true);
    const company = registry.get(req.params.companyId);
    const owner = req.companyRole === 'owner' || platformAdmin(req);
    if (!company || !canOpen(req, company.companyId) || !owner) return res.status(404).json({ error: 'Company not found or you cannot archive it.', code: 'COMPANY_NOT_FOUND' });
    if (company.isDefault) return res.status(409).json({ error: 'The original company workspace cannot be archived from the customer console.', code: 'COMPANY_ARCHIVE_PROTECTED' });
    if (company.platformStatus === 'archived') return res.json({ ok: true, alreadyArchived: true });
    if (company.isLive) return res.status(409).json({ error: 'Move the verified shared phone route before archiving this workspace.', code: 'LIVE_ROUTING_ASSIGNED' });
    const workspace = registry.storeFor(company.companyId);
    const campaigns = await workspace.listCampaigns();
    if (campaigns.some((campaign) => ['running', 'scheduled'].includes(campaign.status) && !campaign.isArchived)) {
      return res.status(409).json({ error: 'Stop or complete scheduled and running campaigns before archiving this workspace.', code: 'ACTIVE_CAMPAIGNS_PRESENT' });
    }
    const calls = await workspace.listPlatformCallMetrics({ limit: 50 });
    if (calls.some((call) => !call.endedAt && ['active', 'connected', 'initiated', 'ringing'].includes(call.status))) {
      return res.status(409).json({ error: 'Wait for active calls to finish before archiving this workspace.', code: 'ACTIVE_CALLS_PRESENT' });
    }
    await registry.patchRecord(company.companyId, () => ({ platformStatus: 'archived', archivedAt: new Date().toISOString() }));
    if (req.userRecord?.defaultCompanyId === company.companyId) {
      const next = registry.list().find((row) => row.companyId !== company.companyId && row.platformStatus === 'active'
        && companyAllowed(req.userRecord, req.userRecord.role, row.companyId));
      await store.updateUser(req.user.userId, { defaultCompanyId: next?.companyId || '' });
    }
    await writePlatformAudit(store, config, req.user, { action: 'companies.archived_by_owner', companyId: company.companyId, resource: company.companyId });
    return res.json({ ok: true, status: 'archived' });
  });

  /** Exact provider readiness for this company (no fake "ready"). */
  router.get('/:companyId/readiness', auth, workspaceAdminOnly, companyAdminOnly, async (req, res) => {
    await registry.refresh();
    const company = registry.get(req.params.companyId);
    if (!company) return res.status(404).json({ error: 'Company not found.', code: 'COMPANY_NOT_FOUND' });
    const providerConfig = typeof store.resolveProviderConfig === 'function' ? await store.resolveProviderConfig(config) : config;
    const [settings, db] = await Promise.all([
      store.getSettings(), typeof store.verifyHealth === 'function' ? store.verifyHealth() : Promise.resolve(store.getMode?.() || {})
    ]);
    const telephony = getTelephonyStatus(providerConfig, settings);
    const accountProvider = providerConfig.providerAccountMode === 'customer_account';
    const published = accountProvider ? (await getCurrentPublishedCompanyScript(store))?.version : null;
    const databaseReady = providerConfig.isTest === true || providerConfig.nodeEnv === 'test'
      || (db.mode === 'mongodb' && db.verified === true && db.pingOk === true);
    const accountProviderReady = Boolean(providerConfig.samvaadApiKey && providerConfig.sarvamOrgId
      && providerConfig.sarvamWorkspaceId && providerConfig.samvaadExpectedDeploymentId
      && providerConfig.sarvamConnectionId && providerConfig.sarvamAgentPhoneNumber);
    const blockers = [
      ...telephony.missingRequirements,
      ...(!databaseReady ? ['Verified MongoDB storage is unavailable; live calling is blocked until call records can be persisted.'] : []),
      ...(company.platformStatus !== 'active' ? ['This company workspace is not active.'] : [])
    ];
    res.json({
      companyId: company.companyId,
      profile: company.profileCompleteness,
      provider: accountProvider
        ? {
            mode: 'customer_account', configured: accountProviderReady,
            ready: Boolean(accountProviderReady && telephony.outboundReady && databaseReady && company.platformStatus === 'active'),
            numberConfigured: Boolean(providerConfig.sarvamAgentPhoneNumber),
            verified: telephony.verified,
            blockers: [...new Set(blockers)]
          }
        : validateProviderConfig(company.profile, process.env, {
            sharedLineConfigured: Boolean(providerConfig.samvaadApiKey && providerConfig.sarvamOrgId && providerConfig.sarvamWorkspaceId),
            isLive: company.isLive
          }),
      approvedScript: accountProvider
        ? (published ? { number: published.sarvamAppVersion, stale: false, scope: published.lastPublishResult?.scope } : null)
        : (company.scriptStatus.approvedVersionId ? { number: company.scriptStatus.approvedNumber, stale: company.scriptStatus.approvedIsStale } : null)
    });
  });

  router.get('/:companyId/usage', auth, async (req, res) => {
    await registry.refresh();
    if (!registry.get(req.params.companyId) || !canOpen(req, req.params.companyId)) {
      return res.status(404).json({ error: 'Company not found.', code: 'COMPANY_NOT_FOUND' });
    }
    try {
      res.json({ usage: await registry.getUsage(req.params.companyId) });
    } catch (err) {
      fail(res, err, 'COMPANY_USAGE_FAILED');
    }
  });

  router.get('/:companyId/activity', auth, async (req, res) => {
    const company = registry.get(req.params.companyId);
    if (!company || !canOpen(req, company.companyId)) return res.status(404).json({ error: 'Company not found.', code: 'COMPANY_NOT_FOUND' });
    if (company.platformStatus !== 'active') return res.json({ activity: [] });
    const activity = await store.listActivities(8);
    res.json({ activity: activity.filter((row) => !row.isSample).map((row) => ({
      type: row.type || 'workspace', title: row.title || 'Workspace updated', createdAt: row.createdAt || row.at || '', entityId: row.entityId || ''
    })).slice(0, 5) });
  });

  router.get('/:companyId/access', auth, workspaceAdminOnly, companyAdminOnly, async (req, res) => {
    await registry.refresh();
    if (!registry.get(req.params.companyId)) return res.status(404).json({ error: 'Company not found.', code: 'COMPANY_NOT_FOUND' });
    const users = (await store.listUsers()).filter((user) => platformAdmin(req)
      || (user.role !== 'admin' && companyRoleForUser(user, user.role, req.params.companyId)));
    res.json({ members: users.map((user) => ({
      userId: user.userId,
      name: user.name,
      email: user.email,
      globalRole: user.role,
      role: companyRoleForUser(user, user.role, req.params.companyId) || null,
      platformAdmin: user.role === 'admin',
      status: user.status || 'active',
      createdAt: user.createdAt || ''
    })) });
  });

  router.get('/:companyId/invitations', auth, workspaceAdminOnly, companyAdminOnly, async (req, res) => {
    await registry.refresh();
    if (!registry.get(req.params.companyId) || !canOpen(req, req.params.companyId)) return res.status(404).json({ error: 'Company not found.', code: 'COMPANY_NOT_FOUND' });
    const invitations = await store.listPlatformRecords('workspace_invite', { companyId: req.params.companyId, limit: 200 });
    res.json({ invitations: invitations.map((row) => ({
      invitationId: row.recordId, email: row.value.email, name: row.value.name, role: row.value.role,
      status: row.value.status, expiresAt: row.value.expiresAt, createdAt: row.createdAt || row.updatedAt
    })) });
  });

  router.post('/:companyId/invitations', auth, workspaceAdminOnly, companyAdminOnly, validateZod(companyInviteSchema), async (req, res) => {
    const companyId = req.params.companyId;
    try {
      await registry.refresh(true);
      const company = registry.get(companyId);
      if (!company || !canOpen(req, companyId)) return res.status(404).json({ error: 'Company not found.', code: 'COMPANY_NOT_FOUND' });
      if (company.platformStatus !== 'active') throw platformError('Members can be invited after the workspace is approved and active.', 409, 'COMPANY_NOT_ACTIVE');
      const email = req.validated.email.toLowerCase();
      const priorUser = await store.findUserByEmail(email);
      if (priorUser && (priorUser.role === 'admin' || resolvePlatformRole(priorUser, config))) {
        throw platformError('Platform accounts cannot be assigned as company team members.', 409, 'PLATFORM_ACCOUNT_RESTRICTED');
      }
      if (priorUser && companyRoleForUser(priorUser, priorUser.role, companyId, registry.getRecord(companyId)?.accountId || '')) {
        throw platformError('This account already belongs to this workspace.', 409, 'MEMBER_ALREADY_EXISTS');
      }
      if (priorUser && priorUser.status !== 'active') throw platformError('This email already has a pending or inactive account. Resolve that account first.', 409, 'ACCOUNT_NOT_ACTIVE');
      const invitations = await store.listPlatformRecords('workspace_invite', { companyId, limit: 200 });
      if (invitations.some((row) => row.value.status === 'pending' && row.value.expiresAt > new Date().toISOString()
        && String(row.value.email || '').toLowerCase() === email)) {
        throw platformError('A valid invitation is already pending for this email.', 409, 'INVITATION_ALREADY_PENDING');
      }
      const members = (await store.listUsers()).filter((user) => ['active', 'invited'].includes(user.status || 'active') && workspaceMember(user, companyId));
      const memberIds = new Set(members.map((user) => user.userId));
      const existingPending = invitations.filter((row) => row.value.status === 'pending'
        && row.value.expiresAt > new Date().toISOString() && !memberIds.has(row.value.userId)).length;
      const expiry = new Date(Date.now() + 48 * 60 * 60_000).toISOString();
      let rawToken;
      let invitedUser = priorUser;
      let invitationHash;
      if (!priorUser) {
        const created = createInvitation();
        rawToken = created.token;
        invitationHash = created.fields.invitationHash;
        const customerAccountId = registry.getRecord(companyId)?.accountId || LEGACY_CUSTOMER_ACCOUNT_ID;
        invitedUser = await store.createUser({
          userId: `usr-${randomUUID()}`, name: req.validated.name, email, role: 'agent', status: 'invited',
          passwordHash: 'invited', invitationHash, invitationExpiresAt: created.expiresAt,
          companyAccess: [companyId], companyRoles: { [companyId]: req.validated.role },
          accountIds: [customerAccountId], defaultAccountId: customerAccountId,
          accountRoles: { [customerAccountId]: 'member' }
        });
        await setCustomerAccountMember(store, customerAccountId, invitedUser.userId, true);
      } else {
        const issued = createAccountToken();
        rawToken = issued.token;
        invitationHash = issued.hash;
      }
      const recordId = invitationHash;
      const saved = await store.savePlatformRecord('workspace_invite', recordId, companyId, {
        name: req.validated.name, email, role: req.validated.role, userId: invitedUser?.userId || '',
        status: 'pending', expiresAt: expiry, createdBy: req.user.userId
      });
      const actionPath = priorUser ? '/accept-workspace-invite' : '/accept-invite';
      const actionUrl = accountActionUrl(config, actionPath, rawToken);
      const delivery = await deliverAccountEmail(config, {
        type: 'workspace_invite', email, name: req.validated.name, url: actionUrl, expiresAt: expiry
      });
      await writePlatformAudit(store, config, req.user, {
        action: 'users.company_invited', companyId, resource: recordId,
        changes: { email, role: req.validated.role, existingAccount: Boolean(priorUser) }
      });
      return res.status(201).json({ invitation: {
        invitationId: saved.recordId, email, name: req.validated.name, role: req.validated.role,
        status: 'pending', expiresAt: expiry, ...(delivery.developmentUrl ? { invitationUrl: delivery.developmentUrl } : {})
      } });
    } catch (err) { return fail(res, err, 'COMPANY_INVITE_FAILED'); }
  });

  router.delete('/:companyId/invitations/:invitationId', auth, workspaceAdminOnly, companyAdminOnly, async (req, res) => {
    try {
      const company = registry.get(req.params.companyId);
      if (!company || !canOpen(req, company.companyId)) return res.status(404).json({ error: 'Invitation not found.', code: 'INVITATION_NOT_FOUND' });
      const row = await store.getPlatformRecord('workspace_invite', req.params.invitationId);
      if (!row || row.companyId !== company.companyId || row.value.status !== 'pending') {
        return res.status(404).json({ error: 'Pending invitation not found.', code: 'INVITATION_NOT_FOUND' });
      }
      if (row.value.userId) {
        await store.revokePendingWorkspaceInviteUser(row.value.userId, row.recordId, company.companyId);
      }
      await store.savePlatformRecord('workspace_invite', row.recordId, row.companyId,
        { ...row.value, status: 'revoked', revokedAt: new Date().toISOString(), revokedBy: req.user.userId }, row.revision);
      await writePlatformAudit(store, config, req.user, {
        action: 'users.company_invitation_revoked', companyId: company.companyId, resource: row.recordId
      });
      return res.json({ ok: true });
    } catch (err) { return fail(res, err, 'COMPANY_INVITE_REVOKE_FAILED'); }
  });

  router.put('/:companyId/access', auth, workspaceAdminOnly, companyAdminOnly, validateZod(accessSchema), async (req, res) => {
    try {
      await registry.refresh();
      const targetCompany = registry.getRecord(req.params.companyId);
      if (!targetCompany) return res.status(404).json({ error: 'Company not found.', code: 'COMPANY_NOT_FOUND' });
      const targetAccountId = targetCompany.accountId || LEGACY_CUSTOMER_ACCOUNT_ID;
      const targetRoleFor = (candidate) => companyRoleForUser(candidate, candidate?.role, req.params.companyId, targetAccountId,
        resolvePlatformRole(candidate, config) === 'master_admin');
      const user = (await store.listUsers()).find((u) => u.email === req.validated.email.toLowerCase());
      if (!user || (!platformAdmin(req) && (user.role === 'admin'
        || !targetRoleFor(user)))) {
        return res.status(404).json({ error: 'Member not found in this workspace.', code: 'USER_NOT_FOUND' });
      }
      if (user.role === 'admin') return res.status(409).json({ error: 'Platform administrators already have global access and cannot receive a company role.', code: 'PLATFORM_ADMIN_GLOBAL_ACCESS' });
      const companyId = req.params.companyId;
      const nextRole = req.validated.role !== undefined
        ? req.validated.role
        : (req.validated.grant ? (targetRoleFor(user) || (user.role === 'manager' ? 'manager' : 'sales_executive')) : null);
      if (nextRole && user.status && user.status !== 'active') {
        return res.status(409).json({ error: 'Only active accounts can be assigned workspace access.', code: 'ACCOUNT_NOT_ACTIVE' });
      }
      if (!platformAdmin(req) && req.companyRole !== 'owner' && (nextRole === 'owner'
        || targetRoleFor(user) === 'owner')) {
        return res.status(403).json({ error: 'Only a company owner can change owner access.', code: 'OWNER_ROLE_REQUIRED' });
      }
      const access = new Set(Array.isArray(user.companyAccess) ? user.companyAccess : [DEFAULT_COMPANY_ID]);
      const companyRoles = { ...(user.companyRoles || {}) };
      const accountIds = new Set(Array.isArray(user.accountIds) ? user.accountIds : []);
      const accountRoles = { ...(user.accountRoles || {}) };
      if (nextRole) {
        access.add(companyId);
        companyRoles[companyId] = nextRole;
        accountIds.add(targetAccountId);
        accountRoles[targetAccountId] ||= 'member';
      } else {
        access.delete(companyId);
        delete companyRoles[companyId];
        const otherCompanyMembership = registry.companyIds().some((id) => id !== companyId
          && registry.getRecord(id)?.accountId === targetAccountId && access.has(id));
        if (!otherCompanyMembership && accountRoles[targetAccountId] !== 'owner' && accountRoles[targetAccountId] !== 'account_admin') {
          accountIds.delete(targetAccountId);
          delete accountRoles[targetAccountId];
          if (user.defaultAccountId === targetAccountId) user.defaultAccountId = [...accountIds][0] || '';
        }
      }
      if (targetRoleFor(user) === 'owner' && nextRole !== 'owner') {
        const remainingOwners = (await store.listUsers()).filter((candidate) => (
          candidate.userId !== user.userId && candidate.role !== 'admin' && candidate.status !== 'suspended'
          && companyRoleForUser(candidate, candidate.role, companyId, targetAccountId) === 'owner'
        ));
        if (remainingOwners.length === 0) {
          return res.status(409).json({ error: 'Assign another company owner before removing the last owner.', code: 'LAST_COMPANY_OWNER' });
        }
      }
      const updated = await store.updateUser(user.userId, { companyAccess: [...access], companyRoles,
        accountIds: [...accountIds], accountRoles, defaultAccountId: user.defaultAccountId || [...accountIds][0] || '' });
      await setCustomerAccountMember(store, targetAccountId, user.userId, Boolean(nextRole || accountIds.has(targetAccountId)));
      await store.logActivity?.({ type: 'company_access_changed', title: `Company role ${nextRole ? 'updated' : 'revoked'}: ${user.email}`, detail: `${companyId} → ${nextRole || 'no access'}`, entityId: companyId }).catch(() => {});
      res.json({ ok: true, email: user.email, role: nextRole, companyAccess: updated?.companyAccess || [...access], companyRoles: updated?.companyRoles || companyRoles });
    } catch (err) {
      fail(res, err, 'COMPANY_ACCESS_FAILED');
    }
  });

  // ---- AI Script Engine -------------------------------------------------------------
  router.get('/:companyId/scripts', auth, workspaceAdminOnly, async (req, res) => {
    await registry.refresh();
    if (!canOpen(req, req.params.companyId)) return res.status(404).json({ error: 'Company not found.', code: 'COMPANY_NOT_FOUND' });
    const company = registry.get(req.params.companyId);
    const tenantStore = registry.storeFor(req.params.companyId);
    const agents = await tenantStore.listAgents();
    const agent = agents.find((item) => item.isDefault && item.active !== false) || agents.find((item) => item.active !== false);
    if (!company || !agent) return res.status(404).json({ error: 'Company agent not found.', code: 'AGENT_NOT_FOUND' });
    const versions = await tenantStore.listScriptVersions(agent.agentId);
    const providerConfig = await store.resolveProviderConfig(config);
    const current = providerConfig.providerAccountMode === 'customer_account'
      ? await getCurrentPublishedCompanyScript(tenantStore, { agentId: agent.agentId })
      : (req.params.companyId === registry.liveCompanyId() && req.companyId === req.params.companyId
        ? await getVerifiedLiveCompanyScript(store)
        : null);
    res.json({
      sections: SCRIPT_SECTIONS,
      versions: versions.map((version) => ({
        versionId: version.versionId,
        number: version.versionNumber,
        status: ['local_draft', 'synced_draft'].includes(version.lifecycleStatus) ? 'draft' : version.lifecycleStatus === 'live' ? 'approved' : version.lifecycleStatus,
        reason: version.commitNotes || version.label,
        createdAt: version.createdAt,
        approvedAt: version.lifecycleStatus === 'live' ? (version.liveAt || version.updatedAt || '') : '',
        warnings: version.qualityWarnings || [],
        sections: version.extractedSections || {},
        systemPrompt: version.editedConfig?.systemPrompt || ''
      })),
      approved: current?.version?.versionId || ''
    });
  });

  router.post('/:companyId/scripts/generate', auth, workspaceAdminOnly, companyManagerOrAdmin, validateZod(generateSchema), async (req, res) => {
    try {
      const out = await registry.regenerateScripts(req.params.companyId, {
        actor: actorName(req), reason: 'manual generate', direction: req.validated.direction, campaign: req.validated.campaign || null
      });
      const canonical = await saveCompanyAgentDraft({ registry, config, companyId: req.params.companyId, actor: req.user, reason: 'Manual script generation' });
      res.status(201).json({ ...out, canonicalVersion: canonical.version, reused: canonical.reused });
    } catch (err) { fail(res, err, 'SCRIPT_GENERATE_FAILED'); }
  });

  router.patch('/:companyId/scripts/:versionId', auth, workspaceAdminOnly, companyAdminOnly, validateZod(scriptEditSchema), async (req, res) => {
    return res.status(410).json({ error: 'Company script records are read-only history. Edit the company agent draft in AI Agent Studio.', code: 'CENTRAL_SCRIPT_STUDIO_REQUIRED' });
  });

  router.post('/:companyId/scripts/:versionId/approve', auth, workspaceAdminOnly, companyAdminOnly, async (req, res) => {
    return res.status(410).json({ error: 'Company script records are read-only history. Test, approve, and publish the central agent version in AI Agent Studio.', code: 'CENTRAL_SCRIPT_STUDIO_REQUIRED' });
  });

  router.post('/:companyId/scripts/:versionId/rollback', auth, workspaceAdminOnly, companyAdminOnly, async (req, res) => {
    return res.status(410).json({ error: 'Company script records are read-only history. Roll back a central agent version in AI Agent Studio.', code: 'CENTRAL_SCRIPT_STUDIO_REQUIRED' });
  });

  /**
   * Put a company's already-published script back on the phone line (re-points the Sarvam
   * deployment to that company's last live app version). Does not publish or change any script.
   */
  router.post('/:companyId/activate', auth, workspaceAdminOnly, adminOnly, validateZod(activateCompanySchema), async (req, res) => {
    try {
      await registry.refresh();
      const company = registry.get(req.params.companyId);
      if (!company) return res.status(404).json({ error: 'Company not found.', code: 'COMPANY_NOT_FOUND' });
      if (company.isLive) return res.json({ ok: true, alreadyLive: true, company });

      const result = await withSharedLineLease(store, () => runInCompany(company.companyId, async () => {
        if ((await store.resolveProviderConfig(config)).providerAccountMode === 'customer_account') {
          throw platformError('Publish this company’s script in AI Assistant to activate it for calling.', 409, 'CUSTOMER_ACCOUNT_PUBLICATION_REQUIRED');
        }
        const agent = await store.getAgent();
        const versions = agent ? await store.listScriptVersions(agent.agentId) : [];
        const published = versions.filter((v) => Number(v.sarvamAppVersion) >= 1
          && ['live', 'committed', 'tested'].includes(v.lifecycleStatus)
          && inspectCompanyAgentIdentity({ company, agent, version: v }).ok);
        const target = published.find((v) => v.lifecycleStatus === 'live') || published[0];
        if (!agent || !target) {
          throw Object.assign(
            new Error(`${company.name} has no published script whose company and assistant identity match this workspace. Open AI Assistant, review the latest draft, and publish it before switching the phone line.`),
            { statusCode: 409, code: 'NO_SAFE_PUBLISHED_SCRIPT' }
          );
        }
        const rolled = await rollbackDeploymentVersion({
          store,
          config,
          agentId: agent.agentId,
          targetVersionId: target.versionId,
          targetAppVersion: Number(target.sarvamAppVersion),
          confirmRollback: true,
          reason: `Switched the phone line to ${company.name}`,
          approvedBy: req.user?.email || req.user?.name || 'Admin',
          actor: req.user
        });
        await store.markCompanyLive({ claim: false, scriptVersionId: target.versionId });
        return { rolled, appVersion: Number(target.sarvamAppVersion) };
      }));
      res.json({ ok: true, company: registry.get(company.companyId), appVersion: result.appVersion, deploymentUpdated: result.rolled.deploymentUpdated });
    } catch (err) {
      res.status(err?.statusCode || 502).json({
        ok: false,
        error: err?.message || 'Could not switch the phone line.',
        code: err?.code || 'COMPANY_ACTIVATE_FAILED'
      });
    }
  });

  /**
   * Take calls that were filed under the wrong company out of that company (after saving a full
   * backup). The next provider sync re-imports them under the company that owns them.
   */
  router.post('/:companyId/detach-calls', auth, workspaceAdminOnly, adminOnly, validateZod(detachCallsSchema), async (req, res) => {
    try {
      await registry.refresh();
      const company = registry.get(req.params.companyId);
      if (!company) return res.status(404).json({ error: 'Company not found.', code: 'COMPANY_NOT_FOUND' });
      const result = await runInCompany(company.companyId, async () => {
        const bundles = [];
        for (const callId of req.validated.callIds) {
          const bundle = await store.getCallBundle(callId);
          if (bundle) bundles.push(bundle);
        }
        if (!bundles.length) return { detached: [], backupFile: '' };
        await fs.mkdir(BACKUP_DIR, { recursive: true, mode: 0o700 });
        await fs.chmod(BACKUP_DIR, 0o700).catch(() => {});
        const backupFile = path.join(BACKUP_DIR, `detached-calls-${company.companyId}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
        await fs.writeFile(backupFile, JSON.stringify({ company: company.companyId, detachedAt: new Date().toISOString(), bundles }, null, 2), { encoding: 'utf8', mode: 0o600 });
        await fs.chmod(backupFile, 0o600).catch(() => {});
        const detached = [];
        for (const bundle of bundles) {
          await store.removeCallBundle(bundle.call.callId);
          detached.push(bundle.call.callId);
        }
        return { detached, backupFile };
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(err?.statusCode || 500).json({ ok: false, error: err?.message || 'Could not detach the calls.', code: err?.code || 'DETACH_CALLS_FAILED' });
    }
  });

  return router;
}
