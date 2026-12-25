import { z } from 'zod';
import { COMPANY_ROLES } from '../middleware/auth.js';
import { FEATURES } from '../services/platformPolicy.js';

export const string = (max = 160) => z.string().trim().max(max);
export const required = (max = 160) => string(max).min(1);
export const id = required(140).regex(/^[a-zA-Z0-9][a-zA-Z0-9:_.-]*$/);
export const email = string(254).email().transform((value) => value.toLowerCase());
export const currency = string(3).regex(/^[A-Z]{3}$/);
export const confirmation = { confirm: z.literal(true), reason: string(500).min(8) };
export const confirmed = z.object(confirmation).strict();
export const compareVersion = z.number().int().nonnegative();
export const workspaceRole = z.enum(COMPANY_ROLES);
export const phoneNumber = z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'Use an international number in E.164 format.');
export const timezone = string(80).refine((value) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, 'Use a valid IANA timezone.');
export const logoUrl = string(300).refine((value) => !value || /^https:\/\/[^\s]+$/i.test(value), 'Use an HTTPS image URL.');
export const featureFlags = z.object(Object.fromEntries(Object.keys(FEATURES).map((key) => [key, z.boolean().optional()]))).strict();

export const login = z.object({ email, password: z.string().min(1).max(200) }).strict();
export const acceptInvite = z.object({
  token: z.string().regex(/^[0-9a-f]{64}$/),
  password: z.string().min(12).max(72).refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'Use a password under 73 bytes.')
}).strict();

const companyProfile = z.object({
  industry: required(120),
  description: required(1500),
  timezone,
  logoUrl: logoUrl.optional(),
  services: z.array(z.object({ name: required(), status: z.enum(['proposed', 'confirmed']) }).strict()).max(60),
  objectives: z.array(required(240)).max(20),
  preferredLanguage: z.enum(['hi-IN', 'en-IN', 'hinglish'])
}).strict();

export const onboard = z.object({
  requestId: z.string().uuid(),
  name: required(100),
  owner: z.object({ name: required(100), email }).strict(),
  profile: companyProfile,
  agentName: required(100),
  numberId: phoneNumber.optional(),
  confirm: z.literal(true)
}).strict();

export const editCompany = z.object({ name: required(100), agentName: required(100), profile: companyProfile.partial() }).strict();
export const companyStatus = z.object({ status: z.enum(['active', 'pending_approval', 'suspended', 'archived']), ...confirmation }).strict();
export const assignCompany = z.object({ companyId: id, role: workspaceRole.nullable(), ...confirmation }).strict();
export const userInvite = z.object({
  name: required(100), email, companyId: id.optional(), role: workspaceRole.optional(),
  platformRole: z.enum(['', 'platform_support']).default(''), ...confirmation
}).strict().refine((value) => Boolean(value.platformRole || value.companyId), 'Select a workspace or Platform Support.')
  .refine((value) => Boolean(value.companyId) === Boolean(value.role), 'Select both a workspace and company role.');
export const editUser = z.object({ name: required(100) }).strict();
export const userAction = z.object({ action: z.enum(['suspend', 'reactivate', 'revoke_sessions', 'reissue_invite']), ...confirmation }).strict();
export const platformRoleChange = z.object({ role: z.enum(['', 'platform_support']), ...confirmation }).strict();

export const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const templateInput = z.object({
  name: required(120), industry: required(120), content: required(12_000),
  status: z.enum(['active', 'archived']), expectedRevision: compareVersion
}).strict();
export const numberInput = z.object({
  number: phoneNumber, label: required(100), provider: required(60),
  companyId: id.or(z.literal('')),
  direction: z.enum(['inbound', 'outbound', 'both']),
  status: z.enum(['registered', 'disabled']),
  expectedRevision: compareVersion, ...confirmation
}).strict();

export const ticketInput = z.object({
  companyId: id, subject: required(160), category: z.enum(['technical', 'billing', 'configuration', 'general']),
  priority: z.enum(['low', 'normal', 'high', 'urgent']), message: required(4000)
}).strict();
export const ticketUpdate = z.object({
  action: z.enum(['reply', 'note', 'assign', 'escalate', 'resolve', 'reopen']),
  text: required(4000).optional(), assigneeId: id.or(z.literal('')).optional(), expectedRevision: compareVersion
}).strict();
export const announcementInput = z.object({
  title: required(140), message: required(4000),
  type: z.enum(['maintenance', 'feature', 'service', 'platform']),
  status: z.enum(['draft', 'published', 'archived']),
  companyIds: z.array(id).max(100), roles: z.array(workspaceRole).max(5),
  expectedRevision: compareVersion, confirm: z.boolean().optional()
}).strict();
export const supportInput = z.object({ companyId: id, reason: string(500).min(12) }).strict();
export const featuresInput = z.object({ flags: featureFlags, expectedRevision: compareVersion, ...confirmation }).strict();
export const platformSettingsInput = z.object({
  name: required(80), logoUrl, currency, timezone,
  selfServiceEnabled: z.boolean(), inviteOnly: z.boolean(),
  maxCompaniesPerAccount: z.number().int().min(1).max(100),
  maintenanceMode: z.boolean(), maintenanceMessage: string(500),
  notificationTemplates: z.object({ welcome: required(400) }).strict(),
  security: z.object({ supportAccessEnabled: z.boolean() }).strict(),
  expectedRevision: compareVersion, confirm: z.boolean().optional(), reason: string(500).optional()
}).strict();
export const complianceInput = z.object({
  retentionDays: z.number().int().min(1).max(3650),
  recordingEnabledByDefault: z.boolean(), exportsAllowed: z.boolean(),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  workingDays: z.array(z.enum(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])).min(1).max(7),
  timezone, ...confirmation
}).strict().refine((window) => window.start < window.end && new Set(window.workingDays).size === window.workingDays.length,
  'Set a same-day calling window and unique working days.');
