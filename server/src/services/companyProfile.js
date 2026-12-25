import { z } from 'zod';

/**
 * Company profile: everything that makes a company independent (identity, offering, contact,
 * voice, provider routing). Provider secrets are NEVER stored here: `provider.apiKeyEnvVar`
 * only names the environment variable that holds the key.
 */
const text = (max) => z.string().trim().max(max).optional();
const optionalUrl = z.string().trim().max(300).refine(
  (v) => !v || /^https?:\/\/[^\s]+$/i.test(v),
  'Must start with http:// or https://'
).optional();
const optionalPhone = z.string().trim().max(24).refine(
  (v) => !v || /^\+?[0-9][0-9\s-]{6,20}$/.test(v),
  'Enter a valid phone number'
).optional();
const optionalTimezone = z.string().trim().max(80).refine((value) => {
  if (!value) return true;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}, 'Enter a valid IANA timezone such as Asia/Kolkata').optional();

const serviceItem = z.union([
  z.string().trim().min(1).max(160),
  z.object({
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(600).optional(),
    // 'proposed' services are stored and editable but are NEVER advertised to customers until confirmed.
    status: z.enum(['confirmed', 'proposed']).optional()
  }).strict()
]);
const qualificationField = z.object({
  key: z.string().trim().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/),
  label: z.string().trim().min(1).max(80),
  type: z.enum(['text', 'long_text', 'select', 'multi_select', 'number', 'currency', 'boolean', 'date']).optional(),
  question: z.string().trim().max(300).optional(),
  options: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
  required: z.boolean().optional()
}).strict();
const pipelineStage = z.object({
  id: z.string().trim().regex(/^[a-z][a-z0-9_]{1,59}$/),
  label: z.string().trim().min(1).max(80)
}).strict();

export const companyProfileSchema = z.object({
  industryKey: text(40),
  targetCustomers: text(600),
  tone: text(160),
  preferredLanguage: z.enum(['hi-IN', 'en-IN', 'hinglish']).optional(),
  callToAction: text(240),
  openingExample: text(600),
  faqs: z.array(z.object({
    question: z.string().trim().min(1).max(300),
    answer: z.string().trim().min(1).max(1000),
    approved: z.boolean().optional()
  }).strict()).max(60).optional(),
  pricing: z.array(z.object({
    item: z.string().trim().min(1).max(160),
    price: z.string().trim().min(1).max(160),
    approved: z.boolean().optional()
  }).strict()).max(60).optional(),
  qualification: z.object({
    fields: z.array(qualificationField).max(20),
    archivedFields: z.array(qualificationField.extend({ archivedAt: z.string().trim().max(40).optional() }).strict()).max(100).optional()
  }).strict().optional(),
  initialized: z.object({ at: text(40), industryKey: text(40), campaignTemplates: z.array(z.any()).optional(), pipelineStages: z.array(pipelineStage).optional(), followUpWorkflow: z.any().optional(), analytics: z.any().optional() }).partial().optional(),
  logoUrl: optionalUrl,
  description: text(1500),
  industry: text(120),
  country: text(80),
  timezone: optionalTimezone,
  products: z.array(serviceItem).max(60).optional(),
  services: z.array(serviceItem).max(60).optional(),
  appointmentTypes: z.array(z.string().trim().min(1).max(100)).max(40).optional(),
  followUpCategories: z.array(z.string().trim().min(1).max(100)).max(40).optional(),
  pipelineStages: z.array(pipelineStage).min(2).max(30).refine((stages) => new Set(stages.map((stage) => stage.id)).size === stages.length, 'Pipeline stage IDs must be unique').optional(),
  website: optionalUrl,
  contact: z.object({
    phone: optionalPhone,
    email: z.string().trim().max(160).refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Enter a valid email').optional(),
    address: text(300),
    hours: text(160),
    verificationStatus: z.enum(['unverified', 'owner_confirmed']).optional()
  }).partial().optional(),
  voice: z.object({
    language: z.enum(['hi-IN', 'en-IN', 'hinglish']).optional(),
    speaker: text(80),
    ttsModel: text(60),
    pace: z.number().min(0.5).max(2).optional()
  }).partial().optional(),
  recordingDisclosure: text(300),
  provider: z.object({
    callingNumber: optionalPhone,
    orgId: text(120),
    workspaceId: text(120),
    appId: text(120),
    deploymentId: text(120),
    connectionId: text(120),
    apiKeyEnvVar: z.string().trim().max(80).refine((v) => !v || /^[A-Z][A-Z0-9_]*$/.test(v), 'Use an environment variable NAME such as ACME_SARVAM_KEY, never the key itself').optional()
  }).partial().optional(),
  objectives: z.array(z.string().trim().min(1).max(240)).max(20).optional()
}).strict();

const REQUIRED_FOR_SCRIPTS = [
  ['description', 'Business description'],
  ['industry', 'Industry'],
  ['offering', 'At least one product or service']
];

export function toServiceObject(item) {
  if (typeof item === 'string') return { name: item.trim(), status: 'proposed' };
  return { name: String(item.name).trim(), ...(item.description ? { description: item.description } : {}), status: item.status || 'proposed' };
}

/** Offerings of a profile as objects. `status` filters ('confirmed' = safe to advertise). */
export function offeringItems(profile = {}, status = null) {
  const all = [...(profile.products || []), ...(profile.services || [])].map(toServiceObject);
  return status ? all.filter((o) => o.status === status) : all;
}

export function normalizeProfile(raw = {}) {
  const parsed = companyProfileSchema.parse(raw);
  for (const key of ['products', 'services']) {
    if (parsed[key]) parsed[key] = parsed[key].map(toServiceObject);
  }
  const clean = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (value === undefined) continue;
    clean[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined))
      : value;
  }
  return clean;
}

export function mergeProfile(current = {}, patch = {}) {
  const next = { ...current };
  for (const [key, value] of Object.entries(normalizeProfile(patch))) {
    next[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? { ...(current[key] || {}), ...value }
      : value;
  }
  return next;
}

/** Keep removed field definitions so existing qualification answers remain readable. */
export function preserveArchivedQualificationFields(previous = {}, next = {}, archivedAt = new Date().toISOString()) {
  const currentFields = Array.isArray(next.fields) ? next.fields : [];
  const activeKeys = new Set(currentFields.map((field) => field.key));
  const previousFields = Array.isArray(previous.fields) ? previous.fields : [];
  const existingArchived = Array.isArray(previous.archivedFields) ? previous.archivedFields : [];
  const archived = new Map();
  for (const field of existingArchived) {
    if (field?.key && !activeKeys.has(field.key)) archived.set(field.key, field);
  }
  for (const field of previousFields) {
    if (field?.key && !activeKeys.has(field.key)) archived.set(field.key, { ...field, archivedAt });
  }
  return { ...next, fields: currentFields, archivedFields: [...archived.values()] };
}

export function profileCompleteness(profile = {}) {
  const missing = [];
  for (const [key, label] of REQUIRED_FOR_SCRIPTS) {
    if (key === 'offering') {
      if (!offeringItems(profile, 'confirmed').length) missing.push('At least one confirmed service');
    } else if (!String(profile[key] || '').trim()) {
      missing.push(label);
    }
  }
  if (!profile.contact?.phone && !profile.contact?.email && !profile.website) missing.push('At least one verified contact method (phone, email or website)');
  return { complete: missing.length === 0, missing };
}

/** Stable fingerprint of the profile fields that scripts depend on (used to flag stale drafts). */
export function profileFingerprint(company = {}, profile = {}, objectives = []) {
  const stable = JSON.stringify({
    name: company.name,
    agentName: company.agentName,
    profile: { ...profile, provider: undefined, logoUrl: undefined },
    objectives
  });
  let hash = 5381;
  for (let i = 0; i < stable.length; i += 1) hash = ((hash << 5) + hash + stable.charCodeAt(i)) | 0;
  return `fp-${(hash >>> 0).toString(16)}`;
}

/** Provider readiness for a company: reports the exact blocker instead of pretending calls work. */
export function validateProviderConfig(profile = {}, env = process.env, { sharedLineConfigured = false, isLive = false } = {}) {
  const provider = profile.provider || {};
  const blockers = [];
  if (provider.apiKeyEnvVar) {
    if (!String(env[provider.apiKeyEnvVar] || '').trim()) blockers.push(`Environment variable ${provider.apiKeyEnvVar} is not set on the server.`);
    for (const field of ['orgId', 'workspaceId', 'appId', 'deploymentId', 'connectionId', 'callingNumber']) {
      if (!provider[field]) blockers.push(`Provider field "${field}" is missing for this company's dedicated line.`);
    }
    const configured = blockers.length === 0;
    blockers.push('Dedicated per-company provider routing is not enabled in the active voice adapter.');
    return { mode: 'dedicated', configured, ready: false, blockers };
  }
  if (!sharedLineConfigured) blockers.push('The shared Sarvam voice line is not configured (SAMVAAD_API_KEY, SARVAM_ORG_ID, SARVAM_WORKSPACE_ID).');
  if (!isLive) blockers.push('This company does not own the shared phone line right now. Publish its script, or give it a dedicated provider configuration.');
  return { mode: 'shared', ready: blockers.length === 0, blockers };
}

export function redactProfile(profile = {}) {
  return { ...profile, provider: profile.provider ? { ...profile.provider } : undefined };
}
