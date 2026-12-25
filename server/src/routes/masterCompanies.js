import { createHash } from 'node:crypto';
import { companyRoleForUser, isProtectedPlatformUser, resolvePlatformRole } from '../middleware/auth.js';
import { saveCompanyAgentDraft } from '../services/companyAgentDraft.js';
import { getCompanyTelephonyContext } from '../services/telephony.js';
import { withSharedLineLease } from '../services/sharedLineLease.js';
import { FEATURES, getPlatformSettings, hasPlatformPermission, platformError } from '../services/platformPolicy.js';
import { INDUSTRY_TEMPLATES } from '../services/industryTemplates.js';
import { createInvitation, ensureOwnerPreserved, invitePlatformUser, publicPlatformUser,
  publicVersion, setWorkspaceMember, timestamp, workspaceEditable, workspaceMember, workspaceOrError } from '../services/platformAdministration.js';
import { loadWorkspaceMetrics, platformCompanySummary } from '../services/platformOverview.js';
import * as schema from '../validation/masterAdmin.js';

export function mountMasterCompanyRoutes({ config, baseStore, store, registry, route, change, auditRead, loadOverview }) {
  let membershipWrite = Promise.resolve();
  const serialize = (fn) => {
    const task = membershipWrite.then(fn);
    membershipWrite = task.catch(() => {});
    return task;
  };
  const actor = (req) => req.masterAdmin;
  const maySeeTeam = (req) => hasPlatformPermission(actor(req).role, 'users.view');
  const currentUser = async (id) => {
    const user = await baseStore.findCurrentUserById(id);
    if (!user) throw platformError('This account does not exist.', 404, 'USER_NOT_FOUND');
    return user;
  };
  const protect = (req, user) => {
    if (user.userId === actor(req).userId || resolvePlatformRole(user, config) === 'master_admin'
      || (isProtectedPlatformUser(user, config) && user.platformRole !== 'platform_support')) {
      throw platformError('This platform owner account is protected.', 409, 'PLATFORM_USER_PROTECTED');
    }
  };
  const lifecycleCampaigns = async (companyId) => {
    const workspace = registry.storeFor(companyId);
    const running = (await workspace.listCampaigns()).filter((campaign) => ['scheduled', 'running'].includes(campaign.status));
    await Promise.all(running.map((campaign) => workspace.updateCampaign(campaign.campaignId, { status: 'paused' })));
    return running.length;
  };

  route('get', '/companies', 'companies.view', null, async (req) => {
    const { summary } = await loadOverview();
    const companies = summary.companyDirectory.map((row) => maySeeTeam(req) ? row : { ...row, owner: '', ownerStatus: '' });
    return { companies };
  });
  route('get', '/onboarding/options', 'companies.create', null, async () => {
    const [numbers, settings] = await Promise.all([
      baseStore.listPlatformRecords('number'), getPlatformSettings(baseStore)
    ]);
    return {
      numbers: numbers.filter((row) => !row.companyId && row.value.status === 'registered').map(({ recordId, value }) => ({
        id: recordId, number: value.number, provider: value.provider
      })),
      industries: Object.values(INDUSTRY_TEMPLATES).map((industry) => industry.label),
      welcomeTemplate: settings.notificationTemplates?.welcome || '',
      timezone: settings.timezone
    };
  });
  route('post', '/companies', 'companies.create', schema.onboard, async (req) => {
    const input = req.validated;
    return change(req, { action: 'companies.initialized', resource: input.requestId }, () => serialize(async () => {
      await registry.refresh(true);
      const payloadDigest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      const operation = await baseStore.getPlatformRecord('onboarding', input.requestId);
      if (operation && (operation.value.digest !== payloadDigest || operation.value.actorId !== actor(req).userId)) {
        throw platformError('This onboarding request has different inputs. Start a new request.', 409, 'ONBOARDING_CONFLICT');
      }
      if (operation?.value.status === 'complete') {
        return { company: workspaceOrError(registry, operation.companyId), reused: true };
      }
      const number = input.numberId ? await baseStore.getPlatformRecord('number', input.numberId) : null;
      if (input.numberId && (number?.value?.status !== 'registered'
        || (number.companyId && registry.getRecord(number.companyId)?.onboardingKey !== input.requestId))) {
        throw platformError('That number is unavailable in inventory.', 409, 'NUMBER_ALREADY_ASSIGNED');
      }
      let owner = await baseStore.findUserByEmail(input.owner.email);
      if (owner && (owner.status === 'suspended' || owner.role === 'admin' || owner.platformRole)) {
        throw platformError('Select an active company account for the owner.', 409, 'OWNER_UNAVAILABLE');
      }
      const started = operation || await baseStore.savePlatformRecord('onboarding', input.requestId, '',
        { status: 'provisioning', actorId: actor(req).userId, digest: payloadDigest });
      const company = await registry.create({
        name: input.name, agentName: input.agentName, profile: input.profile,
        actor: actor(req).email, onboardingKey: input.requestId
      });
      const companyId = company.companyId;
      await saveCompanyAgentDraft({ registry, config, companyId, actor: actor(req), reason: 'Master Admin onboarding' });
      let invitation = null;
      if (!owner) {
        const invited = await invitePlatformUser(baseStore, { ...input.owner, companyId, role: 'owner' });
        owner = invited.user;
        invitation = invited.invitation;
      } else if (companyRoleForUser(owner, owner.role, companyId) !== 'owner') {
        await setWorkspaceMember(baseStore, owner, companyId, 'owner');
      }
      await registry.patchRecord(companyId, () => ({ ownerUserId: owner.userId, ownerEmail: owner.email }));
      if (number && !number.companyId) {
        const history = [...(number.value.history || []), { companyId, at: timestamp(), actorId: actor(req).userId, action: 'assigned during onboarding' }];
        await baseStore.savePlatformRecord('number', number.recordId, companyId, { ...number.value, history }, number.revision);
      }
      if (owner.status === 'invited' && !invitation) {
        const session = createInvitation();
        await baseStore.updateUser(owner.userId, session.fields);
        invitation = { token: session.token, expiresAt: session.expiresAt };
      }
      const platformSettings = await getPlatformSettings(baseStore);
      const acceptedOwner = await baseStore.findCurrentUserById(owner.userId);
      const waiting = platformSettings.onboardingPolicy === 'owner_invite' && acceptedOwner.status === 'invited';
      const existingWelcome = await baseStore.getPlatformRecord('company_welcome', companyId);
      if (!existingWelcome) await baseStore.savePlatformRecord('company_welcome', companyId, companyId, {
        userId: owner.userId, message: platformSettings.notificationTemplates.welcome, at: timestamp()
      });
      await registry.patchRecord(companyId, () => ({ platformStatus: waiting ? 'awaiting_owner' : 'active' }));
      await baseStore.savePlatformRecord('onboarding', input.requestId, companyId,
        { ...started.value, status: 'complete' }, started.revision);
      return { created: true, company: registry.get(companyId), invitation };
    }));
  });
  route('get', '/companies/:companyId', 'companies.view', null, async (req) => {
    await registry.refresh();
    const company = workspaceOrError(registry, req.params.companyId);
    const companyId = company.companyId;
    const [data, users] = await Promise.all([loadWorkspaceMetrics(registry, company), baseStore.listUsers()]);
    const summary = platformCompanySummary(company, users, data.agents, data.calls, data.campaigns);
    const profile = company.profile || {};
    const output = {
      ...summary,
      profile: {
        industry: profile.industry || '', description: profile.description || '', timezone: profile.timezone || 'Asia/Kolkata',
        logoUrl: profile.logoUrl || '', services: profile.services || [], objectives: profile.objectives || [],
        preferredLanguage: profile.preferredLanguage || 'hinglish'
      },
      agentName: company.agentName,
      readiness: company.profileCompleteness,
      provider: { type: 'Sarvam', sharedLineOwner: company.isLive, dedicatedConfigured: Boolean(profile.provider?.callingNumber) },
      agents: data.agents.map((agent) => ({ agentId: agent.agentId, name: agent.name, language: agent.primaryLanguage,
        active: agent.active !== false, voice: agent.voice })),
      campaigns: data.campaigns.map((row) => ({ campaignId: row.campaignId, name: row.name, status: row.status,
        agent: row.agentName || '', isArchived: row.isArchived, completed: row.stats?.completed ?? 0 }))
    };
    if (maySeeTeam(req)) {
      await auditRead(req, { action: 'companies.detail_viewed', resource: companyId, companyId });
      output.team = users.filter((user) => workspaceMember(user, companyId)).map((user) => ({
        ...publicPlatformUser(user, config), role: companyRoleForUser(user, user.role, companyId), companyAccess: [companyId],
        companyRoles: undefined
      }));
      output.features = (await registry.platformPolicy(companyId)).features;
    } else {
      delete output.owner;
      delete output.ownerStatus;
    }
    return { company: output };
  });
  route('patch', '/companies/:companyId', 'companies.edit', schema.editCompany, async (req) => {
    const { companyId } = req.params;
    await registry.refresh();
    workspaceEditable(registry, companyId);
    return change(req, { action: 'companies.profile_updated', companyId, resource: companyId,
      changes: { fields: Object.keys(req.validated.profile), name: req.validated.name } }, async () => {
      const { name, agentName, profile } = req.validated;
      if (registry.list().some((company) => company.companyId !== companyId && company.name.toLowerCase() === name.toLowerCase())) {
        throw platformError('A company with this name already exists.', 409, 'COMPANY_EXISTS');
      }
      await registry.update(companyId, { name, agentName });
      await registry.updateProfile(companyId, profile, { actor: actor(req).email });
      await saveCompanyAgentDraft({ registry, config, companyId, actor: actor(req), reason: 'Master Admin profile update' });
      return { ok: true };
    });
  });
  route('post', '/companies/:companyId/status', 'companies.archive', schema.companyStatus, async (req) => {
    const { companyId } = req.params;
    const { status, reason } = req.validated;
    return change(req, { companyId, action: `companies.${status}`, resource: companyId, changes: { status, reason } },
      () => withSharedLineLease(baseStore, async () => {
      await registry.refresh(true);
      const company = workspaceOrError(registry, companyId);
      if (company.archived || company.platformStatus === 'provisioning'
        || (company.platformStatus === 'awaiting_owner' && status === 'active')) {
        throw platformError('This workspace status cannot be changed here.', 409, 'COMPANY_STATUS_PROTECTED');
      }
      const { status: telephony } = await getCompanyTelephonyContext(config, store, companyId);
      if (status !== 'active' && company.isLive && telephony.verified && telephony.isPhoneMatched && telephony.deploymentStatus === 'active') {
        throw platformError('Move the shared live line or disable its provider deployment before suspending this workspace.', 409, 'LIVE_ROUTING_ASSIGNED');
      }
      if (status !== 'active') {
        await registry.patchRecord(companyId, () => ({ platformStatus: status }));
        return { company: registry.get(companyId), pausedCampaigns: await lifecycleCampaigns(companyId) };
      }
      const pausedCampaigns = company.platformStatus === 'active' ? 0 : await lifecycleCampaigns(companyId);
      await registry.patchRecord(companyId, () => ({ platformStatus: 'active' }));
      return { company: registry.get(companyId), pausedCampaigns };
      }));
  });

  route('get', '/users', 'users.view', null, async (req) => {
    await auditRead(req, { action: 'users.directory_viewed', resource: 'directory' });
    return { users: (await baseStore.listUsers()).map((user) => publicPlatformUser(user, config)) };
  });
  route('post', '/users/invite', 'users.create', schema.userInvite, (req) => {
    const { companyId, role, platformRole, reason, name, email } = req.validated;
    return change(req, { action: 'users.invited', companyId, changes: { role, platformRole, reason } }, async () => {
      await registry.refresh();
      if (companyId) {
        workspaceEditable(registry, companyId);
      }
      if (await baseStore.findUserByEmail(email)) throw platformError('This account already exists. Assign access from its user record.', 409, 'USER_EXISTS');
      const invited = await invitePlatformUser(baseStore, { companyId, role, platformRole, name, email });
      return { created: true, user: publicPlatformUser(invited.user, config), invitation: invited.invitation };
    });
  });
  route('patch', '/users/:userId', 'users.edit', schema.editUser, (req) => change(req, {
    action: 'users.updated', resource: req.params.userId, changes: { field: 'name' }
  }, async () => {
    const target = await currentUser(req.params.userId);
    protect(req, target);
    const user = await baseStore.updateUser(target.userId, req.validated);
    return { user: publicPlatformUser(user, config) };
  }));
  route('put', '/users/:userId/company', 'roles.edit', schema.assignCompany, (req) => {
    const { companyId, role, reason } = req.validated;
    return change(req, { action: 'roles.company_updated', companyId, resource: req.params.userId,
      changes: { role, reason } }, () => serialize(async () => {
      await registry.refresh();
      workspaceEditable(registry, companyId);
      const target = await currentUser(req.params.userId);
      protect(req, target);
      const user = await setWorkspaceMember(baseStore, target, companyId, role);
      return { user: publicPlatformUser(user, config) };
    }));
  });
  route('put', '/users/:userId/platform-role', 'roles.edit', schema.platformRoleChange, (req) => change(req, {
    action: 'roles.platform_updated', resource: req.params.userId, changes: { role: req.validated.role, reason: req.validated.reason }
  }, async () => {
    const target = await currentUser(req.params.userId);
    protect(req, target);
    if (target.role === 'admin') throw platformError('Legacy platform administrators cannot be assigned the support role.', 409, 'PLATFORM_USER_PROTECTED');
    const user = await baseStore.revokeUserSessions(target.userId, { platformRole: req.validated.role });
    return { user: publicPlatformUser(user, config) };
  }));
  route('post', '/users/:userId/status', 'users.execute', schema.userAction, (req) => change(req, {
    action: `users.${req.validated.action}`, resource: req.params.userId, changes: { reason: req.validated.reason }
  }, () => serialize(async () => {
    const target = await currentUser(req.params.userId);
    protect(req, target);
    const { action } = req.validated;
    if (action === 'reissue_invite') {
      if (target.status !== 'invited') throw platformError('Only pending accounts have invitations.', 409, 'INVITATION_UNAVAILABLE');
      const session = createInvitation();
      await baseStore.updateUser(target.userId, session.fields);
      return { invitation: { token: session.token, expiresAt: session.expiresAt } };
    }
    if (target.status === 'invited' && action !== 'revoke_sessions') {
      throw platformError('The user must accept the invitation first.', 409, 'INVITATION_PENDING');
    }
    const next = action === 'suspend' ? 'suspended' : action === 'reactivate' ? 'active' : null;
    if (next === 'suspended') {
      for (const companyId of Object.keys(target.companyRoles || {})) await ensureOwnerPreserved(baseStore, target, companyId);
    }
    const user = await baseStore.revokeUserSessions(target.userId, next ? { status: next } : {});
    return { user: publicPlatformUser(user, config) };
  })));

  route('get', '/companies/:companyId/features', 'features.view', null, async (req) => {
    await registry.refresh();
    const company = workspaceOrError(registry, req.params.companyId);
    const saved = await baseStore.getPlatformRecord('features', `company:${company.companyId}`);
    return { features: FEATURES, flags: saved?.value || {}, revision: saved?.revision || 0,
      effective: (await registry.platformPolicy(company.companyId)).features };
  });
  route('get', '/companies/:companyId/agents/:agentId/versions', 'agents.view', null, async (req) => {
    await registry.refresh();
    const { companyId, agentId } = req.params;
    workspaceOrError(registry, companyId);
    const workspace = registry.storeFor(companyId);
    if (!(await workspace.listAgents()).some((agent) => agent.agentId === agentId)) throw platformError('This agent does not exist.', 404, 'AGENT_NOT_FOUND');
    const versions = await workspace.listScriptVersions(agentId);
    if (!hasPlatformPermission(actor(req).role, 'agents.approve')) return { versions: versions.map(publicVersion) };
    const approvals = await baseStore.listPlatformRecords('script_review', { companyId, limit: 100 });
    const byId = new Map(approvals.map((row) => [row.recordId, row.value]));
    return { versions: versions.map((version) => {
      const review = byId.get(`${companyId}:${agentId}:${version.versionId}`);
      return { ...publicVersion(version), reviewedAt: review?.scriptRevision === Number(version.revision || 1) ? review.at : '' };
    }) };
  });
}
