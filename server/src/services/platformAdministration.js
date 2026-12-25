import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { companyRoleForUser, resolvePlatformRole } from '../middleware/auth.js';
import { platformError } from './platformPolicy.js';
import { writePlatformAudit } from './platformAudit.js';

export const timestamp = () => new Date().toISOString();
export const invitationDigest = (token) => createHash('sha256').update(token).digest('hex');
export const monthNow = () => timestamp().slice(0, 7);

export function publicPlatformUser(user, config) {
  const access = Array.isArray(user.companyAccess) ? user.companyAccess : ['company-m2w'];
  return {
    userId: user.userId, name: user.name, email: user.email, role: user.role,
    platformRole: resolvePlatformRole(user, config), companyAccess: user.role === 'admin' ? [] : access,
    companyRoles: user.companyRoles || {}, status: user.status || 'active',
    createdAt: user.createdAt || '', lastLoginAt: user.lastLoginAt || ''
  };
}

export function workspaceMember(user, companyId) {
  return user.role !== 'admin' && companyRoleForUser(user, user.role, companyId) !== '';
}

export function workspaceOrError(registry, companyId) {
  const company = registry.get(companyId);
  if (!company) throw platformError('That workspace does not exist.', 404, 'COMPANY_NOT_FOUND');
  return company;
}

export function workspaceEditable(registry, companyId) {
  const company = workspaceOrError(registry, companyId);
  if (company.archived || company.platformStatus === 'archived') {
    throw platformError('Archived workspaces are read-only.', 409, 'COMPANY_READ_ONLY');
  }
  return company;
}

export async function platformMutation({ baseStore, config, req, action, companyId = '', resource = '', changes = null }, execute) {
  if (config.isProd && baseStore.getMode().mode !== 'mongodb') {
    throw platformError('Platform writes require the primary database.', 503, 'PLATFORM_STORAGE_UNAVAILABLE');
  }
  const info = { action, companyId, resource, changes, requestId: req.platformRequestId };
  await writePlatformAudit(baseStore, config, req.masterAdmin, { ...info, result: 'requested' });
  let result;
  try {
    result = await execute();
  } catch (error) {
    await writePlatformAudit(baseStore, config, req.masterAdmin, {
      ...info, result: 'failed', changes: { code: error?.code || 'OPERATION_FAILED' }
    }).catch(() => {});
    throw error;
  }
  await writePlatformAudit(baseStore, config, req.masterAdmin, {
    ...info, companyId: companyId || result?.company?.companyId || '', result: 'success'
  });
  return result;
}

export function createInvitation() {
  const token = randomBytes(32).toString('hex');
  const expiry = new Date(Date.now() + 48 * 60 * 60_000).toISOString();
  return {
    token, expiresAt: expiry,
    fields: { invitationHash: invitationDigest(token), invitationExpiresAt: expiry }
  };
}

export async function invitePlatformUser(baseStore, { name, email, companyId, role, platformRole = '' }) {
  const invitation = createInvitation();
  const user = await baseStore.createUser({
    userId: `usr-${randomUUID()}`, name, email, role: 'agent', platformRole,
    status: 'invited', passwordHash: 'invited', ...invitation.fields,
    companyAccess: companyId ? [companyId] : [],
    companyRoles: companyId ? { [companyId]: role } : {}
  });
  return { user, invitation: { token: invitation.token, expiresAt: invitation.expiresAt } };
}

export async function ensureOwnerPreserved(baseStore, target, companyId) {
  if (target.status === 'suspended' || companyRoleForUser(target, target.role, companyId) !== 'owner') return;
  const users = await baseStore.listUsers();
  const replacement = users.some((user) => user.userId !== target.userId && user.status !== 'suspended'
    && companyRoleForUser(user, user.role, companyId) === 'owner');
  if (!replacement) throw platformError('Assign another company owner first.', 409, 'LAST_COMPANY_OWNER');
}

export async function setWorkspaceMember(baseStore, user, companyId, nextRole) {
  if (user.role === 'admin') throw platformError('Platform administrator access is managed at platform level.', 409, 'PLATFORM_USER_PROTECTED');
  const companyAccess = new Set(Array.isArray(user.companyAccess) ? user.companyAccess : ['company-m2w']);
  const companyRoles = { ...user.companyRoles };
  if (nextRole) {
    companyAccess.add(companyId);
    companyRoles[companyId] = nextRole;
  } else {
    companyAccess.delete(companyId);
    delete companyRoles[companyId];
  }
  if (nextRole !== 'owner') await ensureOwnerPreserved(baseStore, user, companyId);
  return baseStore.revokeUserSessions(user.userId, { companyAccess: [...companyAccess], companyRoles });
}

export function publicVersion(row) {
  if (!row) return null;
  return {
    versionId: row.versionId, versionNumber: row.versionNumber, revision: row.revision,
    status: row.lifecycleStatus, label: row.label, createdAt: row.createdAt, liveAt: row.liveAt || '',
    sarvamAppVersion: row.sarvamAppVersion ?? null,
    hasPassingTest: row.testReport?.passed === true || row.testReport?.status === 'passed'
  };
}

export async function saveVersionedRecord(baseStore, kind, recordId, input, actor) {
  const { expectedRevision, ...fields } = input;
  const prior = await baseStore.getPlatformRecord(kind, recordId);
  const { history: ignored, ...previous } = prior?.value || {};
  const history = prior ? [...(prior.value.history || []), {
    revision: prior.revision, savedAt: prior.updatedAt, ...previous
  }] : [];
  return baseStore.savePlatformRecord(kind, recordId, '', {
    ...fields, history, savedBy: actor.userId
  }, expectedRevision);
}

export const INDUSTRY_SCRIPT_TEMPLATES = [
  ['software', 'Software', 'Understand the workflow, existing stack and timeline. Offer a discovery call with an engineer.'],
  ['marketing', 'Marketing', 'Ask about audience, channels and growth objectives. Do not promise impressions, sales or returns.'],
  ['healthcare', 'Healthcare Administration', 'Help with scheduling and approved office information. Direct medical questions to staff.'],
  ['education', 'Education', 'Clarify program interest and availability. Use only approved admissions and fee information.'],
  ['ecommerce', 'E-commerce', 'Ask for an order reference when necessary. Use the published return and delivery policy.'],
  ['retail', 'Retail', 'Ask what product the caller needs. Verify stock and pricing with approved information.'],
  ['hospitality', 'Hospitality', 'Ask for dates and party size. Confirm availability through an authorized booking channel.'],
  ['real-estate', 'Real Estate', 'Ask about property criteria and timelines. Offer a consultation using verified listings.'],
  ['recruitment', 'Recruitment', 'Confirm interest and scheduling availability. Leave hiring decisions to staff.'],
  ['support', 'Customer Support', 'Ask for the issue and its impact. Escalate unresolved cases and confirm the next step.'],
  ['other', 'Other industries', 'Identify the reason for the call and offer the next step supported by the workspace.']
].map(([recordId, industry, instructions]) => ({
  recordId, revision: 0, value: {
    name: `${industry} conversation`, industry, status: 'active', history: [],
    content: `Introduction\nIntroduce the assistant and the company. Ask whether the caller can talk.\n\nDiscovery\n${instructions}\n\nClose\nConfirm a next step. Record opt-outs immediately and end the call when requested.`
  }
}));

export const CONVERSATION_POLICY_TEMPLATES = [
  { recordId: 'consent', revision: 0,
    value: { name: 'Consent and opt-out', industry: 'All industries', status: 'active', history: [],
      content: 'Identify the company. Respect call and recording consent independently. Record opt-out requests and end outreach immediately.' } },
  { recordId: 'approved-facts', revision: 0,
    value: { name: 'Approved business information', industry: 'All industries', status: 'active', history: [],
      content: 'Use only company-approved prices, coverage and policies. Offer a human follow-up when information cannot be verified.' } },
  { recordId: 'escalation', revision: 0,
    value: { name: 'Escalation and confidentiality', industry: 'All industries', status: 'active', history: [],
      content: 'Collect the minimum information needed to help. Never ask for passwords or verification codes. Transfer or schedule a callback when a request exceeds your role.' } }
];
