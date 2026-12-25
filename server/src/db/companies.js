import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { createDataStore } from './store.js';
import { Models as DefaultModels } from './models.js';
import { createSeedData } from './seedData.js';
import { mergeProfile, normalizeProfile, preserveArchivedQualificationFields, profileCompleteness, validateProviderConfig } from '../services/companyProfile.js';
import { campaignTemplatesFor, detectIndustryKey, templateFor } from '../services/industryTemplates.js';
import { offeringItems } from '../services/companyProfile.js';
import { activeApproved, addDraftVersion, emptyScriptState, generateScriptBundle, isStale } from '../services/scriptEngine.js';
import { workspacePolicy } from '../services/platformPolicy.js';
import { inspectCompanyAgentIdentity } from '../services/companyAgentIdentity.js';
import { getCurrentPublishedCompanyScript, isCompanyScriptVerifiedInWorkspace } from '../services/publishedCompanyScript.js';
import { normalizePhoneNumber, phonesMatch } from '../utils/phone.js';
import {
  CUSTOMER_INTEGRATION_RECORD_KIND,
  LEGACY_CUSTOMER_ACCOUNT_ID,
  openCustomerIntegration,
  sealCustomerIntegration
} from '../services/customerAccounts.js';

/**
 * Multi-company workspaces.
 *
 * - The default company uses the original store, untouched.
 * - Every extra company gets its own isolated store (own leads, calls, scripts, recordings,
 *   dashboard, DNC records): separate local JSON file and separate MongoDB collections
 *   (prefixed with the company id) on the same Atlas connection.
 * - Users, auth and provider-level settings (Sarvam credentials, publishing token, voice
 *   verification) stay global.
 * - There is ONE Sarvam app and ONE calling number, so only one company's script can be live
 *   on the phone line at a time. `liveCompanyId` tracks which one.
 */

export const DEFAULT_COMPANY_ID = 'company-m2w';
export const LEGACY_ARCHIVE_COMPANY_ID = 'company-m2w-history-archive';
// Neutral fallback only: real names come from the persisted company record (see migration 001).
export const DEFAULT_COMPANY_NAME = 'My Company';
export const DEFAULT_AGENT_NAME = 'Priya';

export function defaultWorkspaceSettings(config, company = {}) {
  const name = String(company.name || DEFAULT_COMPANY_NAME);
  const supportPhone = String(company.profile?.contact?.phone || '');
  return {
    retentionDays: Math.max(1, Number(config?.dataRetentionDays || 90)),
    recordingEnabledByDefault: false,
    requireExplicitRecordingConsent: config?.recordingConsentRequired !== false,
    defaultN8nMode: 'production',
    sarvamVoiceStatus: {},
    sarvamModelStatus: {},
    businessProfile: { businessName: name, projectName: '', city: '', supportPhone },
    callingHours: {
      start: config?.callingHoursStart || '09:30',
      end: config?.callingHoursEnd || '19:00',
      timezone: company.profile?.timezone || config?.callingHoursTimezone || 'Asia/Kolkata',
      workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
      respectDnd: true
    },
    automationPreferences: { saveCallDetails: true, qualifyInterestedLeads: true, notifyTeamOnSiteVisit: true, trackCampaignResults: true },
    notificationPreferences: { alertOnHotLeads: true, alertOnHumanHandoff: true, alertOnSiteVisitPending: true, alertOnIntegrationIssue: true },
    privacyNotice: `${name} stores call transcripts and consent records under its retention policy. Follow the caller's explicit communication preferences.`
  };
}

const als = new AsyncLocalStorage();
export const currentCompanyId = () => als.getStore()?.companyId || DEFAULT_COMPANY_ID;
export const runInCompany = (companyId, fn) => als.run({ companyId }, fn);
/** Identifies the original default workspace for backward-compatible provider and data handling. */
export const isDefaultCompanyContext = () => currentCompanyId() === DEFAULT_COMPANY_ID;

function hasSavedIntegrationSection(kind, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (kind === 'sarvamMcpAuth') {
    return Boolean(value.status || value.accessToken || value.refreshToken || value.authMethod
      || Object.keys(value.oauthClients || {}).length);
  }
  return Object.keys(value).length > 0;
}

// Methods that always go to the base store (users, provider-level settings, connection health).
const GLOBAL_METHODS = new Set([
  'countUsers', 'createUser', 'findUserByEmail', 'findUserById', 'listUsers', 'updateUser', 'removeUser',
  'findCurrentUserById', 'acceptUserInvitation', 'revokePendingWorkspaceInviteUser', 'verifyUserEmail', 'setPasswordResetToken', 'consumePasswordReset',
  'revokeUserSessions', 'getPlatformRecord', 'listPlatformRecords',
  'appendPlatformAudit', 'savePlatformRecord',
  'verifyHealth', 'getMode', 'waitUntilReady', 'isInitialConnectSettled',
  'reconnectMongo', 'connectAndVerifyMongo', 'reconcileAndSyncStores', 'exportMongoSnapshotToLocalBackup',
  'ensureLocalStateLoaded', 'scheduleLocalStateFlush', 'close'
]);

export function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'company';
}

/** Per-company Mongoose models: same schemas, separate collections on the shared connection. */
export function createCompanyModels(companyId, baseModels = DefaultModels) {
  const out = {};
  for (const [key, model] of Object.entries(baseModels)) {
    if (['PlatformAuditLog', 'PlatformRecord'].includes(key)) continue;
    const modelName = `${model.modelName}__${companyId}`;
    out[key] = mongoose.models[modelName]
      || mongoose.model(modelName, model.schema, `${companyId}__${model.collection.name}`);
  }
  return out;
}

/** A blank starting point for a new company with no scripts or CRM history. */
export function createCompanySeed(config, company) {
  const seed = createSeedData(config);
  for (const key of Object.keys(seed)) {
    if (Array.isArray(seed[key])) seed[key] = [];
  }
  if (company.archived) return seed;
  const companyName = company.name;
  const agentName = company.agentName || DEFAULT_AGENT_NAME;
  const agentId = `agent-${company.companyId.replace(/^company-/, '')}`;
  seed.agents = [{
    agentId,
    name: `${companyName} AI Agent`,
    assistantName: agentName,
    business: companyName,
    role: 'AI Voice Assistant',
    languages: ['Hindi', 'English', 'Hinglish'],
    primaryLanguage: 'hi-IN',
    ttsModel: config?.sarvamTtsModel || 'bulbul:v4-flash',
    voice: config?.sarvamTtsSpeaker || 'simran_enhi_customer',
    silenceNudgeMessages: [
      'Ji, kya aap meri aawaz sun pa rahe hain?',
      `Lagta hai call par network break ho raha hai. Main ${companyName} se baad mein connect karungi. Namaste.`
    ],
    inboundGreeting: `Namaste! ${companyName} mein aapka swagat hai. Main ${agentName} bol rahi hoon, bataiye main aapki kaise madad kar sakti hoon?`,
    outboundGreeting: `Namaste {{user_name}} ji, main ${agentName}, ${companyName} se baat kar rahi hoon. Kya abhi do minute baat kar sakte hain?`,
    systemPrompt: [
      `You are ${agentName}, a warm, polite AI voice assistant for ${companyName}.`,
      'Speak naturally in Hindi, English or Hinglish, matching the caller. Keep every turn short and ask one question at a time.',
      'Never invent prices, offers, approvals or facts that are not in the approved script or knowledge base; offer a human callback instead.',
      'If the caller asks you to stop calling, apologise, confirm, and end the call.',
      'Replace this starter prompt by importing or writing this company\'s own script in AI Assistant.'
    ].join('\n'),
    objectives: [],
    knowledgeNotes: '',
    humanTransferConfig: {
      enabled: false,
      executiveName: `${companyName} Senior Executive`,
      executivePhone: '',
      destinationType: 'phone'
    },
    // Keep the company's own pronunciation map present so it never inherits another workspace's values.
    pronunciations: { English: { [companyName]: companyName } },
    active: true,
    isDefault: true
  }];
  return seed;
}

export function createCompanyRegistry({ config, baseStore, storeOptions = {}, dataDir }) {
  const defaultDataDir = fileURLToPath(new URL('../../data', import.meta.url));
  const root = path.join(dataDir || defaultDataDir, 'companies');
  const stores = new Map();      // companyId -> store (extra companies only)
  let companies = [];            // extra companies only
  let liveCompanyId = DEFAULT_COMPANY_ID;
  let scriptOwnerId = DEFAULT_COMPANY_ID; // company whose script currently sits in the shared Sarvam app/draft
  let defaultName = DEFAULT_COMPANY_NAME;
  let defaultAgentName = DEFAULT_AGENT_NAME;
  let loadedAt = 0;
  let loading = null;
  const TTL_MS = 10_000;

  const sharedConnectFn = async () => {
    if ((mongoose.connection?.readyState ?? 0) === 1) return mongoose;
    throw new Error('Shared MongoDB connection is not ready yet.');
  };

  async function openStore(company) {
    const forceLocal = Boolean(storeOptions.forceLocalStore);
    const store = await createDataStore(config, {
      ...storeOptions,
      dataFilePath: path.join(root, company.companyId, 'db.json'),
      createSeed: (cfg) => createCompanySeed(cfg, company),
      tenantOnly: true,
      skipSampleSeed: true,
      ...(forceLocal ? {} : {
        models: createCompanyModels(company.companyId),
        connectFn: sharedConnectFn,
        readyStateFn: () => mongoose.connection?.readyState ?? 0
      })
    });
    return store;
  }

  // Agents created before `assistantName` existed: use the company's voice agent name.
  async function backfillAssistantName(store, company) {
    try {
      for (const agent of await store.listAgents()) {
        const patch = {};
        if (!agent.assistantName && company.agentName) patch.assistantName = company.agentName;
        // Agents made before this fix fell back to the M2W pronunciation dictionary.
        if (agent.pronunciations?.Hindi?.['the company'] || agent.pronunciations?.English?.['the company']) {
          patch.pronunciations = { English: { [company.name]: company.name } };
        }
        if (Object.keys(patch).length) await store.updateAgent(agent.agentId, patch);
      }
    } catch {
      // cosmetic only
    }
  }

  async function load(force = false) {
    if (!force && Date.now() - loadedAt < TTL_MS) return;
    if (loading) return loading;
    loading = (async () => {
      try {
        const settings = await baseStore.getSettings();
        companies = Array.isArray(settings.companies) ? settings.companies.filter((c) => c?.companyId) : [];
        liveCompanyId = settings.liveCompanyId || DEFAULT_COMPANY_ID;
        scriptOwnerId = settings.sarvamScriptOwnerCompanyId || DEFAULT_COMPANY_ID;
        defaultName = settings.defaultCompany?.name || settings.businessProfile?.companyName || settings.businessProfile?.businessName || DEFAULT_COMPANY_NAME;
        defaultAgentName = settings.defaultCompany?.agentName || DEFAULT_AGENT_NAME;
        defaultRecord = {
          accountId: settings.defaultCompany?.accountId || LEGACY_CUSTOMER_ACCOUNT_ID,
          ownerUserId: settings.defaultCompany?.ownerUserId || '',
          identityAliases: Array.isArray(settings.defaultCompany?.identityAliases) ? settings.defaultCompany.identityAliases : [],
          profile: settings.defaultCompany?.profile || {},
          scripts: settings.defaultCompany?.scripts || emptyScriptState(),
          settings: settings.defaultCompany?.settings || null,
          platformStatus: settings.defaultCompany?.platformStatus || 'active'
        };
        for (const company of companies) {
          if (!stores.has(company.companyId)) {
            const opened = await openStore(company);
            stores.set(company.companyId, opened);
            await backfillAssistantName(opened, company);
          }
        }
        loadedAt = Date.now();
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  let defaultRecord = {};          // profile/scripts of the default company (settings.defaultCompany)
  let lock = Promise.resolve();
  const exclusive = (fn) => {
    const run = lock.then(fn, fn);
    lock = run.catch(() => {});
    return run;
  };

  const recordOf = (companyId) => (companyId === DEFAULT_COMPANY_ID
    ? {
      companyId, name: defaultName, agentName: defaultAgentName, accountId: LEGACY_CUSTOMER_ACCOUNT_ID, ...defaultRecord,
      settings: defaultRecord.settings || defaultWorkspaceSettings(config, { name: defaultName, profile: defaultRecord.profile || {} })
    }
    : (() => {
      const found = companies.find((c) => c.companyId === companyId);
      if (!found) return null;
      const record = Object.fromEntries(Object.entries(found).filter(([key]) => key !== 'subscription'));
      return { ...record, accountId: found.accountId || LEGACY_CUSTOMER_ACCOUNT_ID,
        settings: found.settings || defaultWorkspaceSettings(config, found) };
    })());

  const publicCompany = (company) => {
    const rec = recordOf(company.companyId) || company;
    const profile = rec.profile || {};
    const template = templateFor(profile);
    const scripts = rec.scripts || emptyScriptState();
    const approved = activeApproved(scripts);
    const latest = scripts.versions[0] || null;
    return {
      companyId: company.companyId,
      customerAccountId: rec.accountId || LEGACY_CUSTOMER_ACCOUNT_ID,
      name: company.name,
      agentName: company.agentName || DEFAULT_AGENT_NAME,
      isDefault: company.companyId === DEFAULT_COMPANY_ID,
      platformStatus: company.archived ? 'archived' : (rec.platformStatus || 'active'),
      archived: Boolean(company.archived),
      readOnly: Boolean(company.archived || company.readOnly),
      archiveSourceCompanyId: company.archiveSourceCompanyId || '',
      isLive: company.companyId === liveCompanyId,
      createdAt: company.createdAt || '',
      industryKey: profile.industryKey || template.id,
      consultationLabel: template.consultationLabel,
      profile,
      profileCompleteness: profileCompleteness(profile),
      scriptStatus: {
        versions: scripts.versions.length,
        approvedVersionId: approved?.versionId || '',
        approvedNumber: approved?.number || null,
        latestStatus: latest?.status || 'none',
        approvedIsStale: approved ? isStale(approved, rec, profile, profile.objectives || []) : false
      }
    };
  };

  const all = () => [
    { companyId: DEFAULT_COMPANY_ID, name: defaultName, agentName: defaultAgentName },
    ...companies
  ];

  const registry = {
    config,
    DEFAULT_COMPANY_ID,
    refresh: (force = false) => load(force),
    list() {
      return all().map(publicCompany);
    },
    get(companyId) {
      const found = all().find((c) => c.companyId === companyId);
      return found ? publicCompany(found) : null;
    },
    liveCompanyId: () => liveCompanyId,
    scriptOwnerId: () => scriptOwnerId,
    /** Sync lookup used by the store proxy. */
    storeFor(companyId) {
      if (!companyId || companyId === DEFAULT_COMPANY_ID) return baseStore;
      const found = stores.get(companyId);
      if (!found) {
        throw Object.assign(new Error('That company workspace is not available.'), { code: 'COMPANY_NOT_FOUND', statusCode: 404 });
      }
      return found;
    },
    async create({ name, agentName, profile = {}, actor = 'system', onboardingKey = '', creationRequestId = '',
      ownerUserId = '', ownerEmail = '', customerAccountId = config.sarvamCustomerAccountId || LEGACY_CUSTOMER_ACCOUNT_ID, platformStatus = 'active' }) {
      const company = await exclusive(async () => {
        await load(true);
        const prior = (onboardingKey || creationRequestId) && companies.find((item) => (
          (onboardingKey && item.onboardingKey === onboardingKey)
          || (creationRequestId && item.creationRequestId === creationRequestId)
        ));
        if (prior) return prior;
        const cleanName = String(name || '').trim();
        if (!cleanName) throw Object.assign(new Error('Company name is required.'), { code: 'COMPANY_NAME_REQUIRED', statusCode: 400 });
        if (all().some((item) => item.name.toLowerCase() === cleanName.toLowerCase())) {
          throw Object.assign(new Error('A company with this name already exists.'), { code: 'COMPANY_EXISTS', statusCode: 409 });
        }
        const created = {
          companyId: `company-${slugify(cleanName)}-${crypto.randomUUID().slice(0, 8)}`,
          name: cleanName,
          agentName: String(agentName || '').trim() || 'AI Assistant',
          createdAt: new Date().toISOString(),
          profile: normalizeProfile(profile),
          scripts: emptyScriptState(),
          settings: defaultWorkspaceSettings(config, { name: cleanName, profile }),
          platformStatus: onboardingKey ? 'provisioning' : platformStatus,
          accountId: String(customerAccountId || LEGACY_CUSTOMER_ACCOUNT_ID),
          ownerUserId,
          ownerEmail,
          creationRequestId,
          setupComplete: false,
          ...(onboardingKey ? { onboardingKey } : {})
        };
        const opened = await openStore(created);
        try {
          await baseStore.updateSettings({ companies: [...companies, created] });
          companies = [...companies, created];
          stores.set(created.companyId, opened);
          loadedAt = Date.now();
          return created;
        } catch (err) {
          await opened.close();
          throw err;
        }
      });
      if (company.setupComplete) return registry.get(company.companyId);
      // Industry-driven initialisation, then an initial DRAFT only. Creating a company never starts or queues any call.
      await registry.initializeCompany(company.companyId, { actor });
      await registry.regenerateScripts(company.companyId, { actor, reason: 'initial draft' });
      await registry.patchRecord(company.companyId, () => ({ setupComplete: true }));
      return registry.get(company.companyId);
    },
    /** Create a durable, admin-only record store for historical tenant data. */
    async createHistoricalArchive({ companyId = LEGACY_ARCHIVE_COMPANY_ID, sourceCompanyId = DEFAULT_COMPANY_ID, settings: workspaceSettings = null } = {}) {
      await load(true);
      if (companyId === DEFAULT_COMPANY_ID || companyId === sourceCompanyId) {
        throw Object.assign(new Error('The archive requires a separate stable company id.'), { code: 'ARCHIVE_ID_INVALID', statusCode: 400 });
      }
      const existing = companies.find((c) => c.companyId === companyId);
      if (existing) {
        if (!existing.archived || existing.archiveSourceCompanyId !== sourceCompanyId) {
          throw Object.assign(new Error('The reserved archive id is already in use by another company.'), { code: 'ARCHIVE_ID_IN_USE', statusCode: 409 });
        }
        return registry.get(companyId);
      }
      const archive = {
        companyId,
        name: 'Historical Records Archive',
        agentName: 'Archived Voice Agent',
        createdAt: new Date().toISOString(),
        archived: true,
        readOnly: true,
        archiveSourceCompanyId: sourceCompanyId,
        profile: normalizeProfile({
          industry: 'Historical archive',
          industryKey: 'generic',
          description: 'Read-only historical CRM, call, recording, transcript and consent records preserved from the original workspace.'
        }),
        scripts: emptyScriptState(),
        settings: workspaceSettings || defaultWorkspaceSettings(config, { name: 'Historical Records Archive' })
      };
      const opened = await openStore(archive);
      stores.set(companyId, opened);
      companies = [...companies, archive];
      await baseStore.updateSettings({ companies });
      loadedAt = Date.now();
      return registry.get(companyId);
    },
    getRecord(companyId) {
      const rec = recordOf(companyId);
      return rec ? { ...rec, profile: rec.profile || {}, scripts: rec.scripts || emptyScriptState() } : null;
    },
    async getUsage(companyId, now = new Date()) {
      await load(true);
      const company = registry.get(companyId);
      if (!company) throw Object.assign(new Error('Company not found.'), { code: 'COMPANY_NOT_FOUND', statusCode: 404 });
      const workspace = registry.storeFor(companyId);
      const [calls, leads, customers, campaigns, followUps, appointments, users, scriptVersions] = await Promise.all([
        workspace.listCalls(), workspace.listLeads({ includeArchived: true }), workspace.listCustomers(),
        workspace.listCampaigns(), workspace.listFollowUps(), workspace.listAppointments(), baseStore.listUsers(),
        typeof workspace.listScriptVersions === 'function' ? workspace.listScriptVersions().catch(() => []) : Promise.resolve([])
      ]);
      const publishedScriptVersions = scriptVersions.filter((version) => (
        ['committed', 'tested', 'live'].includes(version?.lifecycleStatus)
        && Number.isInteger(Number(version?.sarvamAppVersion))
        && Number(version?.sarvamAppVersion) >= 1
      )).length;
      const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
      const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - 1).toISOString();
      const periodCalls = calls.filter((call) => String(call.startedAt || call.createdAt || '') >= periodStart);
      const secondsThisPeriod = periodCalls.reduce((total, call) => total + Math.max(0, Number(call.durationSeconds) || 0), 0);
      const permittedUsers = users.filter((user) => (
        user.role === 'admin' ||
        (user.companyRoles && Object.prototype.hasOwnProperty.call(user.companyRoles, companyId) && Boolean(user.companyRoles[companyId])) ||
        (Array.isArray(user.companyAccess) ? user.companyAccess.includes(companyId) : companyId === DEFAULT_COMPANY_ID)
      )).length;
      return {
        companyId,
        periodStart,
        periodEnd,
        calls: { total: calls.length, period: periodCalls.length, secondsThisPeriod, minutesThisPeriod: Math.round(secondsThisPeriod / 60) },
        leads: leads.length,
        customers: customers.length,
        campaigns: campaigns.length,
        followUps: followUps.length,
        appointments: appointments.length,
        scriptVersions: scriptVersions.length,
        publishedScriptVersions,
        permittedUsers,
        subscription: company.subscription
          ? { status: company.subscription.status || 'not_configured', plan: company.subscription.plan || '' }
          : { status: 'not_configured', plan: '' }
      };
    },
    /** Serialised read-modify-write of a company's persisted metadata. */
    patchRecord(companyId, mutate) {
      return exclusive(async () => {
        await load(true);
        const current = registry.getRecord(companyId);
        if (!current) throw Object.assign(new Error('Company not found.'), { code: 'COMPANY_NOT_FOUND', statusCode: 404 });
        if (registry.isArchived(companyId)) throw Object.assign(new Error('Historical archive workspaces are read-only.'), { code: 'COMPANY_READ_ONLY', statusCode: 409 });
        const next = { ...current, ...(await mutate(current)) };
        if (companyId === DEFAULT_COMPANY_ID) {
          const existing = (await baseStore.getSettings()).defaultCompany || {};
          await baseStore.updateSettings({
            defaultCompany: {
              ...existing,
              accountId: next.accountId || existing.accountId || LEGACY_CUSTOMER_ACCOUNT_ID,
              identityAliases: next.identityAliases || existing.identityAliases || [],
              name: next.name,
              agentName: next.agentName,
              profile: next.profile,
              scripts: next.scripts,
              settings: next.settings,
              platformStatus: next.platformStatus || existing.platformStatus || 'active'
            }
          });
        } else {
          companies = companies.map((c) => (c.companyId === companyId
            ? { ...c, ...next, ...(c.subscription ? { subscription: c.subscription } : {}), name: next.name, agentName: next.agentName, profile: next.profile, scripts: next.scripts, settings: next.settings, platformStatus: next.platformStatus || c.platformStatus || 'active' }
            : c));
          await baseStore.updateSettings({ companies });
        }
        await load(true);
        return registry.getRecord(companyId);
      });
    },
    /**
     * Idempotent, industry-driven setup for a company: qualification schema, knowledge base from the
     * profile, campaign templates, follow-up workflow and analytics configuration, and the agent's
     * identity. Never creates campaigns, never dials.
     */
    async initializeCompany(companyId, { actor = 'system' } = {}) {
      await load(true);
      if (registry.isArchived(companyId)) throw Object.assign(new Error('Historical archive workspaces are read-only.'), { code: 'COMPANY_READ_ONLY', statusCode: 409 });
      const rec = registry.getRecord(companyId);
      if (!rec) throw Object.assign(new Error('Company not found.'), { code: 'COMPANY_NOT_FOUND', statusCode: 404 });
      const industryKey = rec.profile.industryKey || detectIndustryKey(rec.profile.industry, rec.profile.description);
      const template = templateFor(industryKey);
      await registry.patchRecord(companyId, (cur) => {
        const prevKey = cur.profile.initialized?.industryKey || '';
        const prevFields = cur.profile.qualification?.fields || [];
        const prevTemplateKeys = prevKey ? templateFor(prevKey).qualificationFields.map((f) => f.key).join('|') : '';
        const curKeys = prevFields.map((f) => f.key).join('|');
        const wasAutoTemplate = !prevFields.length || (prevKey && prevKey !== industryKey && curKeys === prevTemplateKeys);
        const proposedQualification = wasAutoTemplate
          ? { fields: template.qualificationFields.map((f) => ({ ...f })) }
          : (cur.profile.qualification || { fields: [] });
        const nextQualification = preserveArchivedQualificationFields(cur.profile.qualification || {}, proposedQualification);
        const industryChanged = Boolean(prevKey && prevKey !== industryKey);
        const prevAppointmentTypes = Array.isArray(cur.profile.appointmentTypes) ? cur.profile.appointmentTypes : [];
        const previousTemplateTypes = prevKey ? (templateFor(prevKey).appointmentTypes || []) : [];
        const autoAppointmentTypes = !prevAppointmentTypes.length
          || (prevKey && prevKey !== industryKey && JSON.stringify(prevAppointmentTypes) === JSON.stringify(previousTemplateTypes));
        const appointmentTypes = autoAppointmentTypes
          ? [...(template.appointmentTypes || templateFor('generic').appointmentTypes)]
          : prevAppointmentTypes;
        const prevFollowUpCategories = Array.isArray(cur.profile.followUpCategories) ? cur.profile.followUpCategories : [];
        const prevTemplateCategories = prevKey ? (templateFor(prevKey).followUpCategories || templateFor('generic').followUpCategories) : [];
        const autoFollowUpCategories = !prevFollowUpCategories.length
          || (prevKey && prevKey !== industryKey && JSON.stringify(prevFollowUpCategories) === JSON.stringify(prevTemplateCategories));
        const followUpCategories = autoFollowUpCategories
          ? [...(template.followUpCategories || templateFor('generic').followUpCategories)]
          : prevFollowUpCategories;
        const prevPipelineStages = Array.isArray(cur.profile.pipelineStages) ? cur.profile.pipelineStages : [];
        const prevTemplateStages = prevKey ? (templateFor(prevKey).pipelineStages || []) : [];
        const autoPipelineStages = !prevPipelineStages.length
          || (prevKey && prevKey !== industryKey && JSON.stringify(prevPipelineStages) === JSON.stringify(prevTemplateStages));
        const pipelineStages = autoPipelineStages
          ? (template.pipelineStages || templateFor('generic').pipelineStages).map((stage) => ({ ...stage }))
          : prevPipelineStages;
        return {
          profile: {
            ...cur.profile,
            industryKey,
            timezone: cur.profile.timezone || config?.callingHoursTimezone || 'Asia/Kolkata',
            qualification: nextQualification,
            appointmentTypes,
            followUpCategories,
            pipelineStages,
            initialized: {
              ...cur.profile.initialized,
              at: cur.profile.initialized?.at || new Date().toISOString(),
              industryKey,
              appointmentTypes,
              followUpCategories,
              pipelineStages,
              campaignTemplates: campaignTemplatesFor(cur.profile),
              followUpWorkflow: (!industryChanged && cur.profile.initialized?.followUpWorkflow) || {
                autoStart: false,
                steps: [
                  { afterHours: 24, action: 'callback_if_requested' },
                  { afterHours: 72, action: `follow_up_${template.consultationLabel.replace(/\s+/g, '_')}_interest` }
                ]
              },
              analytics: {
                metrics: cur.profile.initialized?.analytics?.metrics || ['calls', 'answerRate', 'qualifiedLeads', 'consultationsBooked', 'callbacksRequested', 'avgDuration'],
                qualificationFields: (nextQualification?.fields || template.qualificationFields).map((f) => f.key)
              }
            }
          }
        };
      });
      await registry.syncProfileKnowledge(companyId, actor);
      // Agent identity only (business name / role / assistant name). Script content is applied on approval.
      try {
        const store = registry.storeFor(companyId);
        for (const agent of (await store.listAgents?.()) || []) {
          if (agent.active === false) continue;
          await store.updateAgent(agent.agentId, { business: rec.name, assistantName: rec.agentName, role: `AI voice assistant for ${rec.name}` });
        }
      } catch {
        // identity sync is best-effort
      }
      return registry.get(companyId);
    },
    /** Mirror the company's own approved profile content into its knowledge base (idempotent; removals are quarantined, not deleted). */
    async syncProfileKnowledge(companyId, actor = 'system') {
      const rec = registry.getRecord(companyId);
      const store = registry.storeFor(companyId);
      if (!rec || typeof store.listKnowledge !== 'function') return { created: 0, archived: 0 };
      const p = rec.profile || {};
      const desired = [];
      const add = (category, title, claim) => { if (String(claim || '').trim()) desired.push({ category, title, claim: String(claim).trim() }); };
      add('company_overview', 'About the company', [p.description, p.targetCustomers ? `Typical customers: ${p.targetCustomers}` : ''].filter(Boolean).join(' '));
      for (const o of offeringItems(p, 'confirmed')) add('services', o.name, o.description || `${rec.name} offers ${o.name}.`);
      for (const x of (p.pricing || []).filter((i) => i.approved !== false)) add('pricing', x.item, `${x.item}: ${x.price}`);
      for (const x of (p.faqs || []).filter((i) => i.approved !== false)) add('faq', x.question, x.answer);
      add('contact', 'Verified contact details', [p.contact?.phone && `phone ${p.contact.phone}`, p.contact?.email && `email ${p.contact.email}`, p.website && `website ${p.website}`, p.contact?.hours && `hours ${p.contact.hours}`].filter(Boolean).join(', '));
      const idOf = (d) => `kb-prof-${crypto.createHash('sha1').update(`${companyId}|${d.category}|${d.title}|${d.claim}`).digest('hex').slice(0, 12)}`;
      const existing = (await store.listKnowledge()) || [];
      const have = new Map(existing.filter((k) => String(k.itemId).startsWith('kb-prof-')).map((k) => [k.itemId, k]));
      let created = 0; let archived = 0;
      const wanted = new Set();
      for (const d of desired) {
        const itemId = idOf(d); wanted.add(itemId);
        if (have.has(itemId)) continue;
        await store.createKnowledge({ itemId, project: rec.name, category: d.category, title: d.title, claim: d.claim, verificationStatus: 'verified', allowedToStateOnCall: true, sourceReference: 'company-profile', approvedBy: actor, approvedAt: new Date().toISOString() });
        created += 1;
      }
      for (const [itemId, k] of have) {
        if (!wanted.has(itemId) && k.verificationStatus !== 'quarantined') {
          await store.updateKnowledge(itemId, { verificationStatus: 'quarantined', allowedToStateOnCall: false, quarantineReason: 'Removed or changed in the company profile.' });
          archived += 1;
        }
      }
      return { created, archived };
    },
    /** Apply an approved script version to the company's agent (local runtime config; does NOT publish to the phone provider). */
    async applyScriptToAgent(companyId, versionId) {
      const rec = registry.getRecord(companyId);
      const version = rec?.scripts?.versions.find((v) => v.versionId === versionId);
      if (!version || version.status !== 'approved' || !version.agentFields) return { applied: false };
      const store = registry.storeFor(companyId);
      const agents = ((await store.listAgents?.()) || []).filter((a) => a.active !== false);
      const target = agents.find((a) => a.isDefault) || agents[0];
      if (!target) return { applied: false };
      await store.updateAgent(target.agentId, { ...version.agentFields, business: rec.name, assistantName: rec.agentName });
      return { applied: true, agentId: target.agentId };
    },
    async updateProfile(companyId, patch, { actor = 'user' } = {}) {
      await load(true);
      await registry.patchRecord(companyId, (rec) => {
        const merged = mergeProfile(rec.profile, patch);
        if (patch.qualification?.fields) {
          merged.qualification = preserveArchivedQualificationFields(
            rec.profile?.qualification || {},
            merged.qualification || { fields: [] }
          );
        }
        // When the industry text changes without an explicit industryKey, re-detect it so templates update.
        if (patch.industry !== undefined && patch.industryKey === undefined) {
          merged.industryKey = detectIndustryKey(merged.industry, merged.description);
        }
        return { profile: merged };
      });
      if (patch.industry !== undefined || patch.industryKey !== undefined) {
        await registry.initializeCompany(companyId, { actor }).catch(() => {});
      } else {
        await registry.syncProfileKnowledge(companyId, actor).catch(() => {});
      }
      await registry.regenerateScripts(companyId, { actor, reason: 'company information changed', onlyIfStale: true });
      return registry.get(companyId);
    },
    /**
     * Generate a draft script set from the company's profile + approved knowledge.
     * With onlyIfStale: replace untouched stale drafts, and add a fresh draft when the approved
     * script no longer matches the profile. Approved scripts are never modified automatically.
     */
    async regenerateScripts(companyId, { actor = 'system', reason = 'regenerated', onlyIfStale = false, direction = 'outbound', campaign = null } = {}) {
      await load(true);
      if (registry.isArchived(companyId)) throw Object.assign(new Error('Historical archive workspaces are read-only.'), { code: 'COMPANY_READ_ONLY', statusCode: 409 });
      const rec = registry.getRecord(companyId);
      if (!rec) throw Object.assign(new Error('Company not found.'), { code: 'COMPANY_NOT_FOUND', statusCode: 404 });
      let knowledge = [];
      try { knowledge = await registry.storeFor(companyId).listKnowledge(); } catch { knowledge = []; }
      const bundle = generateScriptBundle({ company: rec, profile: rec.profile, knowledge, campaign, direction });
      const approved = activeApproved(rec.scripts);
      const drafts = rec.scripts.versions.filter((v) => v.status === 'draft');
      const staleDrafts = drafts.filter((v) => v.fingerprint !== bundle.fingerprint);
      if (onlyIfStale) {
        const needsNew = (!drafts.length && !approved) || staleDrafts.length > 0 || (approved && approved.fingerprint !== bundle.fingerprint && !drafts.some((v) => v.fingerprint === bundle.fingerprint));
        if (!needsNew) return { regenerated: false };
      }
      let created = null;
      await registry.patchRecord(companyId, (current) => {
        let state = {
          ...current.scripts,
          versions: current.scripts.versions.map((v) => (
            v.status === 'draft' && !v.editedAt && v.fingerprint !== bundle.fingerprint ? { ...v, status: 'superseded', supersededReason: reason } : v
          ))
        };
        const out = addDraftVersion(state, bundle, { actor, reason, direction, campaignId: campaign?.campaignId || '' });
        created = out.version;
        return { scripts: out.state };
      });
      return { regenerated: true, version: created };
    },
    async update(companyId, { name, agentName }) {
      await load(true);
      if (registry.isArchived(companyId)) throw Object.assign(new Error('Historical archive workspaces are read-only.'), { code: 'COMPANY_READ_ONLY', statusCode: 409 });
      const cleanName = name === undefined ? undefined : String(name).trim();
      const cleanAgent = agentName === undefined ? undefined : String(agentName).trim();
      if (cleanName === '' || cleanAgent === '') {
        throw Object.assign(new Error('Name cannot be empty.'), { code: 'COMPANY_NAME_REQUIRED', statusCode: 400 });
      }
      if (companyId === DEFAULT_COMPANY_ID) {
        const current = (await baseStore.getSettings()).defaultCompany || {};
        await baseStore.updateSettings({
          defaultCompany: { ...current, name: cleanName ?? defaultName, agentName: cleanAgent ?? defaultAgentName }
        });
      } else {
        if (!companies.some((c) => c.companyId === companyId)) {
          throw Object.assign(new Error('Company not found.'), { code: 'COMPANY_NOT_FOUND', statusCode: 404 });
        }
        if (cleanAgent !== undefined) {
          const store = stores.get(companyId);
          for (const agent of (await store?.listAgents?.()) || []) await store.updateAgent(agent.agentId, { assistantName: cleanAgent }).catch(() => {});
        }
        companies = companies.map((c) => (c.companyId === companyId
          ? { ...c, ...(cleanName !== undefined ? { name: cleanName } : {}), ...(cleanAgent !== undefined ? { agentName: cleanAgent } : {}) }
          : c));
        await baseStore.updateSettings({ companies });
      }
      await load(true);
      if (cleanName !== undefined || cleanAgent !== undefined) {
        await registry.regenerateScripts(companyId, { reason: 'company name or agent changed', onlyIfStale: true }).catch(() => {});
      }
      return registry.get(companyId);
    },
    /** `claim: false` = the phone line was re-pointed (REST), the shared Sarvam draft was not touched. */
    async setLive(companyId, { claim = true, scriptVersionId = '' } = {}) {
      if (registry.isArchived(companyId)) throw Object.assign(new Error('Historical archives cannot be placed on the live phone line.'), { code: 'COMPANY_ARCHIVED', statusCode: 409 });
      if (registry.get(companyId)?.platformStatus !== 'active') {
        throw Object.assign(new Error('An inactive company cannot be placed on the phone line.'), { code: 'COMPANY_INACTIVE', statusCode: 409 });
      }
      const nextOwner = claim ? companyId : scriptOwnerId;
      liveCompanyId = companyId;
      scriptOwnerId = nextOwner;
      await baseStore.updateSettings({
        liveCompanyId: companyId,
        sarvamScriptOwnerCompanyId: nextOwner,
        liveScriptIdentityVerified: Boolean(scriptVersionId),
        liveScriptIdentityCompanyId: Boolean(scriptVersionId) ? companyId : '',
        liveScriptIdentityVersionId: String(scriptVersionId || ''),
        liveScriptIdentityVerifiedAt: scriptVersionId ? new Date().toISOString() : ''
      });
    },
    /** A company pushed its script to the shared Sarvam draft: it now owns that remote draft. */
    async claimScript(companyId) {
      if (scriptOwnerId === companyId) return;
      scriptOwnerId = companyId;
      await baseStore.updateSettings({ sarvamScriptOwnerCompanyId: companyId });
    },
    /**
     * Which company owns a provider call? The company that already stored this attempt or
     * interaction; otherwise (a brand-new inbound call) the company whose script is live.
     */
    async resolveOwner({ attemptId = '', interactionId = '', deploymentId = '', appId = '', callingNumber = '', legacyFallback = true } = {}) {
      await load();
      const order = [DEFAULT_COMPANY_ID, ...companies.map((c) => c.companyId)];
      // 1. Existing outbound attempt id wins (preserves outbound company ownership).
      if (attemptId) {
        for (const companyId of order) {
          if (await registry.storeFor(companyId).getCallByAttemptId(attemptId).catch(() => null)) return companyId;
        }
      }
      // 2. Existing interaction id wins (mid-call or historical webhook never re-attributes to new default company).
      if (interactionId) {
        for (const companyId of order) {
          if (await registry.storeFor(companyId).getCallByInteractionId(interactionId).catch(() => null)) return companyId;
        }
        // 2b. Call-start context saved at /api/crm/on-start locks the interaction even before completion webhook arrives.
        const bound = await baseStore.getPlatformRecord?.('inbound_call_context', interactionId).catch(() => null);
        if (bound?.value?.companyId && registry.getRecord(bound.value.companyId) && !registry.isArchived(bound.value.companyId)) {
          return bound.value.companyId;
        }
      }
      // 3. Persistent MongoDB Default Incoming Call Company route (kind: 'inbound_calling_route').
      if (callingNumber || deploymentId || appId) {
        const routeRows = await baseStore.listPlatformRecords('inbound_calling_route').catch(() => []);
        const isUsable = (cid) => {
          const rec = cid ? registry.getRecord(cid) : null;
          return Boolean(rec && !registry.isArchived(cid) && rec.platformStatus !== 'suspended');
        };
        if (callingNumber) {
          const norm = normalizePhoneNumber(callingNumber);
          const byPhone = routeRows.find((r) => (norm ? phonesMatch(r.value?.callingNumber, norm) : false) && isUsable(r.value?.defaultCompanyId));
          if (byPhone) return byPhone.value.defaultCompanyId;
        }
        if (deploymentId) {
          const byDep = routeRows.find((r) => r.value?.deploymentId === deploymentId
            && (!appId || !r.value?.appId || r.value.appId === appId)
            && isUsable(r.value?.defaultCompanyId));
          if (byDep) return byDep.value.defaultCompanyId;
        }
        if (appId) {
          const byApp = routeRows.find((r) => r.value?.appId === appId && isUsable(r.value?.defaultCompanyId));
          if (byApp) return byApp.value.defaultCompanyId;
        }
      }
      // 4. Fallback to integration deployment owner or legacy liveCompanyId.
      if (deploymentId || appId) {
        const integrations = await baseStore.listPlatformRecords(CUSTOMER_INTEGRATION_RECORD_KIND);
        const matches = integrations.filter(({ recordId, value }) => {
          const voice = value?.voiceConfiguration;
          if (!voice || !voice.deploymentOwnerCompanyId) return false;
          if (registry.getRecord(voice.deploymentOwnerCompanyId)?.accountId !== recordId) return false;
          if (registry.isArchived(voice.deploymentOwnerCompanyId)) return false;
          if (deploymentId && appId) return voice.deploymentId === deploymentId && voice.appId === appId;
          if (deploymentId) return voice.deploymentId === deploymentId;
          return voice.appId === appId;
        });
        if (matches.length === 1) return matches[0].value.voiceConfiguration.deploymentOwnerCompanyId;
        if (matches.length > 1) return '';
        if (config.sarvamCustomerAccountId && config.sarvamCustomerAccountId !== LEGACY_CUSTOMER_ACCOUNT_ID) {
          if ((deploymentId && deploymentId === config.samvaadExpectedDeploymentId)
            || (appId && appId === config.samvaadExpectedAppId)) {
            return '';
          }
        }
      }
      return legacyFallback ? liveCompanyId : '';
    },
    companyIds: () => all().map((c) => c.companyId),
    async platformPolicy(companyId, role = '', fresh = false) {
      await load(fresh);
      return workspacePolicy(baseStore, registry.getRecord(companyId), role);
    },
    companyIdsForWork: () => all().filter((c) => !c.archived).map((c) => c.companyId),
    isArchived: (companyId) => Boolean(all().find((c) => c.companyId === companyId)?.archived),
    async close() {
      for (const store of stores.values()) await store.close?.().catch(() => {});
    }
  };
  return registry;
}

/** Store facade: same interface as the data store, routed to the active company's store. */
export function createScopedStore(baseStore, registry) {
  const target = (companyId = currentCompanyId()) => registry.storeFor(companyId);
  const workspaceSettingKeys = new Set([
    'retentionDays', 'recordingEnabledByDefault', 'requireExplicitRecordingConsent', 'defaultN8nMode',
    'businessProfile', 'callingHours', 'automationPreferences', 'notificationPreferences', 'privacyNotice',
  ]);
  const accountIntegrationKeys = new Set(['sarvamMcpAuth', 'telephonyConfig', 'sarvamModelStatus', 'sarvamVoiceStatus', 'sarvamBillingStatus']);
  const credentialKey = registry.config?.providerCredentialsKey || registry.config?.jwtSecret || '';
  const accountIdFor = async (companyId = currentCompanyId()) => {
    await registry.refresh();
    return registry.getRecord(companyId)?.accountId || LEGACY_CUSTOMER_ACCOUNT_ID;
  };
  const readIntegration = async (accountId) => {
    const row = await baseStore.getPlatformRecord(CUSTOMER_INTEGRATION_RECORD_KIND, accountId);
    if (!row?.value) return null;
    return { ...row, value: openCustomerIntegration(row.value, credentialKey) };
  };
  const saveIntegrationPatch = async (accountId, patch = {}) => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const row = await readIntegration(accountId);
      const current = row?.value || {};
      const next = {
        ...current,
        provider: 'sarvam',
        ...(patch.sarvamMcpAuth ? {
          sarvamMcpAuth: {
            ...(current.sarvamMcpAuth || {}),
            ...patch.sarvamMcpAuth,
            oauthClients: { ...(current.sarvamMcpAuth?.oauthClients || {}), ...(patch.sarvamMcpAuth.oauthClients || {}) }
          }
        } : {}),
        ...(patch.telephonyConfig ? { telephonyConfig: { ...(current.telephonyConfig || {}), ...patch.telephonyConfig } } : {}),
        ...(patch.sarvamModelStatus ? { sarvamModelStatus: { ...(current.sarvamModelStatus || {}), ...patch.sarvamModelStatus } } : {}),
        ...(patch.sarvamVoiceStatus ? { sarvamVoiceStatus: { ...(current.sarvamVoiceStatus || {}), ...patch.sarvamVoiceStatus } } : {}),
        ...(patch.sarvamBillingStatus ? { sarvamBillingStatus: { ...(current.sarvamBillingStatus || {}), ...patch.sarvamBillingStatus } } : {}),
        ...(patch.voiceApiKey !== undefined ? { voiceApiKey: patch.voiceApiKey } : {}),
        ...(patch.modelApiKey !== undefined ? { modelApiKey: patch.modelApiKey } : {}),
        ...(patch.voiceConfiguration ? { voiceConfiguration: { ...(current.voiceConfiguration || {}), ...patch.voiceConfiguration } } : {}),
        ...(patch.status ? { status: patch.status } : {}),
        updatedAt: new Date().toISOString()
      };
      if (!row) next.createdAt = next.updatedAt;
      try {
        const saved = await baseStore.savePlatformRecord(
          CUSTOMER_INTEGRATION_RECORD_KIND, accountId, '', sealCustomerIntegration(next, credentialKey), row?.revision || 0
        );
        return { ...saved, value: next };
      } catch (error) {
        if (error?.code !== 'PLATFORM_RECORD_CONFLICT' || attempt === 3) throw error;
      }
    }
    throw Object.assign(new Error('The customer integration changed during this update. Retry the operation.'), { code: 'ACCOUNT_INTEGRATION_CONFLICT', statusCode: 409 });
  };
  const mergeWorkspaceSettings = (current, patch) => {
    const next = { ...current, ...patch };
    for (const key of ['businessProfile', 'callingHours', 'automationPreferences', 'notificationPreferences']) {
      if (patch[key] && typeof patch[key] === 'object' && !Array.isArray(patch[key])) {
        next[key] = { ...(current[key] || {}), ...patch[key] };
      }
    }
    return next;
  };

  const extras = {
    activeCompanyId: () => currentCompanyId(),
    runInCompany,
    platformPolicy: (role = '', fresh = false) => registry.platformPolicy(currentCompanyId(), role, fresh),
    async getSettings() {
      await registry.refresh();
      const global = await baseStore.getSettings();
      const companyId = currentCompanyId();
      const company = registry.getRecord(companyId) || registry.getRecord(DEFAULT_COMPANY_ID);
      const accountId = company?.accountId || LEGACY_CUSTOMER_ACCOUNT_ID;
      const accountIntegration = await readIntegration(accountId);
      const { companies: _companies, defaultCompany: _defaultCompany, legacyArchiveMigrations: _migrations, tenantMaintenance: _maintenance,
        sarvamMcpAuth: globalSarvamMcpAuth, telephonyConfig: globalTelephonyConfig, sarvamModelStatus: globalSarvamModelStatus,
        sarvamVoiceStatus: globalSarvamVoiceStatus, sarvamBillingStatus: globalSarvamBillingStatus, ...safeGlobal } = global;
      const local = company?.settings || defaultWorkspaceSettings(registry.config, company || {});
      const compliance = await baseStore.getPlatformRecord('compliance', companyId).catch(() => null);
      const policy = compliance?.value;
      const retentionDays = policy?.retentionDays || local.retentionDays || global.retentionDays;
      const sharedVoice = accountIntegration?.value?.voiceConfiguration || {};
      const published = await getCurrentPublishedCompanyScript(target(companyId)).catch(() => null);
      const identityContext = {
        companyId: company?.companyId || DEFAULT_COMPANY_ID,
        name: company?.name || DEFAULT_COMPANY_NAME,
        agentName: company?.agentName || DEFAULT_AGENT_NAME,
        identityAliases: company?.identityAliases || company?.profile?.identityAliases || []
      };
      const identityCheck = published
        ? inspectCompanyAgentIdentity({ company: identityContext, agent: published.agent, version: published.version })
        : { ok: false, reasons: ['No verified company script version is selected.'] };
      const companyScriptWorkspaceVerified = Boolean(published
        && isCompanyScriptVerifiedInWorkspace(published.version, {
          sarvamOrgId: sharedVoice.orgId || '',
          sarvamWorkspaceId: sharedVoice.workspaceId || '',
          samvaadExpectedAppId: sharedVoice.appId || ''
        }));
      const companyScriptAppMismatch = Boolean(
        published && sharedVoice.appId && published.version?.sarvamAppId && published.version.sarvamAppId !== sharedVoice.appId
      );
      const companyScriptReady = Boolean(published && identityCheck.ok && companyScriptWorkspaceVerified && !companyScriptAppMismatch);
      return {
        ...safeGlobal,
        ...local,
        sarvamMcpAuth: hasSavedIntegrationSection('sarvamMcpAuth', accountIntegration?.value?.sarvamMcpAuth)
          ? accountIntegration.value.sarvamMcpAuth
          : (accountId === LEGACY_CUSTOMER_ACCOUNT_ID ? globalSarvamMcpAuth : {}),
        telephonyConfig: hasSavedIntegrationSection('telephonyConfig', accountIntegration?.value?.telephonyConfig)
          ? accountIntegration.value.telephonyConfig
          : (accountId === LEGACY_CUSTOMER_ACCOUNT_ID ? globalTelephonyConfig : {}),
        sarvamModelStatus: hasSavedIntegrationSection('sarvamModelStatus', accountIntegration?.value?.sarvamModelStatus)
          ? accountIntegration.value.sarvamModelStatus
          : (accountId === LEGACY_CUSTOMER_ACCOUNT_ID ? globalSarvamModelStatus : {}),
        sarvamVoiceStatus: hasSavedIntegrationSection('sarvamVoiceStatus', accountIntegration?.value?.sarvamVoiceStatus)
          ? accountIntegration.value.sarvamVoiceStatus
          : (accountId === LEGACY_CUSTOMER_ACCOUNT_ID ? globalSarvamVoiceStatus : {}),
        sarvamBillingStatus: hasSavedIntegrationSection('sarvamBillingStatus', accountIntegration?.value?.sarvamBillingStatus)
          ? accountIntegration.value.sarvamBillingStatus
          : (accountId === LEGACY_CUSTOMER_ACCOUNT_ID ? globalSarvamBillingStatus : {}),
        ...(policy ? {
          recordingEnabledByDefault: policy.recordingEnabledByDefault,
          requireExplicitRecordingConsent: true,
          callingHours: { ...local.callingHours, ...policy.callingHours, platformEnforced: true, respectDnd: true }
        } : {}),
        retentionDays,
        companyId: company?.companyId || DEFAULT_COMPANY_ID,
        customerAccountId: accountId,
        liveCompanyId: registry.liveCompanyId(),
        sarvamScriptOwnerCompanyId: registry.scriptOwnerId(),
        publishedCompanyScriptStatus: {
          ready: companyScriptReady,
          published: Boolean(published),
          identityVerified: Boolean(identityCheck.ok),
          workspaceVerified: companyScriptWorkspaceVerified,
          appIdMismatch: companyScriptAppMismatch,
          expectedAppId: sharedVoice.appId || '',
          greetingAssistantMismatch: identityCheck.greetingAssistantMismatch || null,
          agentId: published?.agent?.agentId || '',
          versionId: published?.version?.versionId || '',
          versionNumber: published?.version?.versionNumber || null,
          appId: published?.version?.sarvamAppId || '',
          appVersion: published?.version?.sarvamAppVersion || null,
          identityError: identityCheck.reasons?.join(' ') || ''
        },
        businessProfile: {
          ...(safeGlobal.businessProfile || {}),
          ...(local.businessProfile || {}),
          businessName: company?.name || DEFAULT_COMPANY_NAME,
          supportPhone: company?.profile?.contact?.phone || local.businessProfile?.supportPhone || ''
        }
      };
    },
    async updateSettings(patch = {}) {
      const globalPatch = {};
      const workspacePatch = {};
      const integrationPatch = {};
      for (const [key, value] of Object.entries(patch || {})) {
        if (accountIntegrationKeys.has(key)) integrationPatch[key] = value;
        else if (workspaceSettingKeys.has(key)) workspacePatch[key] = value;
        else globalPatch[key] = value;
      }
      if (Object.keys(globalPatch).length) await baseStore.updateSettings(globalPatch);
      if (Object.keys(integrationPatch).length) {
        const accountId = await accountIdFor();
        if (!accountId) throw Object.assign(new Error('A customer account is required to update provider settings.'), { code: 'CUSTOMER_ACCOUNT_REQUIRED', statusCode: 409 });
        await saveIntegrationPatch(accountId, integrationPatch);
      }
      if (Object.keys(workspacePatch).length) {
        const companyId = currentCompanyId();
        if (registry.isArchived(companyId)) throw Object.assign(new Error('Historical archive workspaces are read-only.'), { code: 'COMPANY_READ_ONLY', statusCode: 409 });
        await registry.patchRecord(companyId, (record) => ({ settings: mergeWorkspaceSettings(record.settings || defaultWorkspaceSettings(registry.config, record), workspacePatch) }));
      }
      return extras.getSettings();
    },
    async currentAccountId() {
      return accountIdFor();
    },
    async getCustomerIntegration(accountIdOverride = '') {
      const accountId = String(accountIdOverride || await accountIdFor()).trim();
      const row = await readIntegration(accountId);
      if (row) {
        if (accountId !== LEGACY_CUSTOMER_ACCOUNT_ID) return { accountId, integration: row.value, revision: row.revision };
        const legacy = await baseStore.getSettings();
        const integration = { ...row.value };
        if (!hasSavedIntegrationSection('sarvamMcpAuth', integration.sarvamMcpAuth)) integration.sarvamMcpAuth = legacy?.sarvamMcpAuth || {};
        if (!hasSavedIntegrationSection('telephonyConfig', integration.telephonyConfig)) integration.telephonyConfig = legacy?.telephonyConfig || {};
        if (!hasSavedIntegrationSection('sarvamModelStatus', integration.sarvamModelStatus)) integration.sarvamModelStatus = legacy?.sarvamModelStatus || {};
        return { accountId, integration, revision: row.revision };
      }
      if (accountId === LEGACY_CUSTOMER_ACCOUNT_ID) {
        const legacy = await baseStore.getSettings();
        return { accountId, integration: {
          provider: 'sarvam', status: legacy?.sarvamMcpAuth?.status || 'legacy_environment',
          sarvamMcpAuth: legacy?.sarvamMcpAuth || {}, telephonyConfig: legacy?.telephonyConfig || {},
          voiceConfiguration: {
            orgId: registry.config.sarvamOrgId || '', workspaceId: registry.config.sarvamWorkspaceId || '',
            appId: registry.config.samvaadExpectedAppId || '', deploymentId: registry.config.samvaadExpectedDeploymentId || '',
            connectionId: registry.config.sarvamConnectionId || '', callingNumber: registry.config.sarvamAgentPhoneNumber || ''
          }, legacyEnvironment: true
        }, revision: 0 };
      }
      return { accountId, integration: null, revision: 0 };
    },
    async saveCustomerIntegration(patch = {}, accountIdOverride = '') {
      const accountId = String(accountIdOverride || await accountIdFor()).trim();
      if (!accountId) throw Object.assign(new Error('A customer account is required to update provider settings.'), { code: 'CUSTOMER_ACCOUNT_REQUIRED', statusCode: 409 });
      return saveIntegrationPatch(accountId, patch);
    },
    async resolveProviderConfig(baseConfig = registry.config, accountIdOverride = '') {
      const activeAccountId = await accountIdFor();
      const accountId = String(accountIdOverride || activeAccountId).trim();
      const company = accountId === activeAccountId ? registry.getRecord(currentCompanyId()) : null;
      if (accountId === LEGACY_CUSTOMER_ACCOUNT_ID) {
        // A separately named target account may use environment-managed credentials, but those
        // credentials must never flow to the legacy owner account (which can contain other tenants).
        if (baseConfig.sarvamCustomerAccountId && baseConfig.sarvamCustomerAccountId !== LEGACY_CUSTOMER_ACCOUNT_ID) {
          return {
            ...baseConfig,
            sarvamApiKey: '',
            samvaadApiKey: '',
            sarvamAnalyticsApiKey: '',
            sarvamVoiceApiKeyFromEnv: false,
            sarvamMcpAccessToken: '',
            sarvamOrgId: '',
            sarvamWorkspaceId: '',
            samvaadExpectedAppId: '',
            samvaadExpectedDeploymentId: '',
            sarvamAppVersion: null,
            sarvamConnectionId: '',
            sarvamAgentPhoneNumber: '',
            telephonyCallerId: '',
            customerAccountId: accountId,
            providerAccountMode: 'customer_account'
          };
        }
        return baseConfig;
      }
      const row = await readIntegration(accountId);
      if (!row && accountId && accountId === baseConfig.sarvamCustomerAccountId) {
        return {
          ...baseConfig,
          customerAccountId: accountId,
          providerAccountMode: 'customer_account'
        };
      }
      const integration = row?.value || {};
      const voice = integration.voiceConfiguration || {};
      return {
        ...baseConfig,
        sarvamApiKey: integration.modelApiKey || '',
        samvaadApiKey: integration.voiceApiKey || '',
        sarvamAnalyticsApiKey: integration.voiceApiKey || '',
        samvaadApiKeyVar: 'account Sarvam API key',
        sarvamVoiceApiKeyFromEnv: false,
        sarvamMcpAccessToken: '',
        sarvamOrgId: voice.orgId || '',
        sarvamWorkspaceId: voice.workspaceId || '',
        samvaadExpectedAppId: company?.profile?.provider?.appId || voice.appId || '',
        samvaadExpectedDeploymentId: company?.profile?.provider?.deploymentId || voice.deploymentId || '',
        sarvamAppVersion: Number.isInteger(Number(company?.profile?.provider?.appVersion))
          ? Number(company.profile.provider.appVersion)
          : (Number.isInteger(Number(voice.appVersion)) ? Number(voice.appVersion) : (baseConfig.sarvamAppVersion ?? null)),
        sarvamConnectionId: company?.profile?.provider?.connectionId || voice.connectionId || '',
        sarvamAgentPhoneNumber: company?.profile?.provider?.callingNumber || voice.callingNumber || '',
        sarvamDeploymentOwnerCompanyId: String(voice.deploymentOwnerCompanyId || ''),
        telephonyCallerId: company?.profile?.provider?.callingNumber || voice.callingNumber || '',
        customerAccountId: accountId,
        providerAccountMode: 'customer_account'
      };
    },
    async companyContext() {
      await registry.refresh();
      const active = registry.get(currentCompanyId()) || registry.get(DEFAULT_COMPANY_ID);
      const live = registry.get(registry.liveCompanyId()) || registry.get(DEFAULT_COMPANY_ID);
      const identityAliases = [...new Set([
        ...(Array.isArray(active.identityAliases) ? active.identityAliases : []),
        ...(Array.isArray(active.profile?.identityAliases) ? active.profile.identityAliases : [])
      ].map((value) => String(value || '').trim()).filter(Boolean))];
      const knownCompanyIdentities = registry.companyIds().map((companyId) => {
        const record = registry.getRecord(companyId);
        return {
          companyId,
          name: record?.name || '',
          identityAliases: [...new Set([
            ...(Array.isArray(record?.identityAliases) ? record.identityAliases : []),
            ...(Array.isArray(record?.profile?.identityAliases) ? record.profile.identityAliases : [])
          ].map((value) => String(value || '').trim()).filter(Boolean))]
        };
      });
      return { companyId: active.companyId, customerAccountId: active.customerAccountId || LEGACY_CUSTOMER_ACCOUNT_ID,
        name: active.name, agentName: active.agentName, identityAliases, knownCompanyIdentities,
        isLive: active.companyId === live.companyId, liveName: live.name, liveCompanyId: live.companyId };
    },
    async markCompanyLive(options) {
      if ((await accountIdFor()) !== LEGACY_CUSTOMER_ACCOUNT_ID) return;
      await registry.setLive(currentCompanyId(), options);
    },
    async claimRemoteScript() {
      if ((await accountIdFor()) !== LEGACY_CUSTOMER_ACCOUNT_ID) return;
      await registry.claimScript(currentCompanyId());
    },
    /** The shared Sarvam draft holds another company's script: never pull it into this company. */
    async assertRemoteScriptOwner() {
      if ((await accountIdFor()) !== LEGACY_CUSTOMER_ACCOUNT_ID) return;
      await registry.refresh();
      const owner = registry.scriptOwnerId();
      const active = currentCompanyId();
      if (owner !== active) {
        const ownerName = registry.get(owner)?.name || 'another company';
        throw Object.assign(
          new Error(`The Sarvam script currently belongs to ${ownerName}. Switch to ${ownerName}, or write this company's script here and publish it.`),
          { code: 'REMOTE_SCRIPT_BELONGS_TO_OTHER_COMPANY', statusCode: 409 }
        );
      }
    },
    /** True when the current company owns this provider call (see registry.resolveOwner). */
    async ownsProviderCall(ids) {
      return (await registry.resolveOwner(ids)) === currentCompanyId();
    },
    /** Runs fn once per company (each in its own context); returns the active company's result. */
    async forEachCompany(fn) {
      await registry.refresh();
      const active = currentCompanyId();
      let activeResult;
      for (const companyId of registry.companyIdsForWork()) {
        try {
          const result = await runInCompany(companyId, fn);
          if (companyId === active) activeResult = result;
        } catch (err) {
          if (companyId === active) throw err;
          console.warn(`[COMPANY SYNC] ${companyId} skipped: ${err?.message || 'unknown error'}`);
        }
      }
      return activeResult;
    },
    registry
  };

  return new Proxy(baseStore, {
    get(base, prop) {
      if (Object.prototype.hasOwnProperty.call(extras, prop)) return extras[prop];
      const value = base[prop];
      if (typeof value !== 'function') return value;
      if (GLOBAL_METHODS.has(prop)) return (...args) => base[prop](...args);
      if (prop === 'ensureBaselineScriptVersion') {
        // A "Sarvam live baseline" snapshot must only be created for the company that is actually live.
        return (...args) => {
          const id = currentCompanyId();
          const store = target(id);
          if (id !== registry.liveCompanyId()) return store.listScriptVersions(args[0]?.agentId);
          return store[prop](...args);
        };
      }
      return (...args) => {
        const store = target();
        return store[prop](...args);
      };
    }
  });
}

/** Run one provider-sync pass per company (no-op wrapper for a plain store). */
export async function runForAllCompanies(store, fn) {
  if (typeof store?.forEachCompany === 'function') return store.forEachCompany(fn);
  return fn();
}
