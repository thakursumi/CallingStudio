export const PLATFORM_PERMISSIONS = Object.freeze({
  overview: ['view'],
  companies: ['view', 'create', 'edit', 'archive'],
  users: ['view', 'create', 'edit', 'execute'],
  roles: ['view', 'edit'],
  agents: ['view', 'execute', 'approve', 'publish'],
  templates: ['view', 'create', 'edit', 'archive'],
  knowledge: ['view', 'create', 'edit', 'archive'],
  numbers: ['view', 'create', 'edit', 'execute'],
  calls: ['view'],
  queues: ['view', 'execute'],
  providers: ['view'],
  usage: ['view', 'edit'],
  analytics: ['view', 'export'],
  system: ['view'],
  tickets: ['view', 'create', 'edit'],
  announcements: ['view', 'create', 'edit', 'archive', 'publish'],
  compliance: ['view', 'edit'],
  audit: ['view'],
  backups: ['view', 'execute'],
  features: ['view', 'edit'],
  support: ['execute'],
  settings: ['view', 'edit']
});

const SUPPORT = new Set([
  'overview.view', 'companies.view', 'roles.view', 'agents.view', 'calls.view',
  'queues.view', 'providers.view', 'system.view', 'tickets.view', 'tickets.create',
  'tickets.edit', 'compliance.view', 'support.execute'
]);

export function hasPlatformPermission(role, permission) {
  const [resource, action, extra] = permission.split('.');
  if (extra || !Object.hasOwn(PLATFORM_PERMISSIONS, resource)
    || !PLATFORM_PERMISSIONS[resource].includes(action)) return false;
  return role === 'master_admin' || (role === 'platform_support' && SUPPORT.has(permission));
}

export const FEATURES = Object.freeze({
  aiCalling: 'AI calling',
  campaigns: 'Campaigns',
  crmPipeline: 'CRM pipeline',
  advancedAnalytics: 'Advanced analytics',
  recording: 'Recording access',
  multipleAgents: 'Multiple agents',
  multipleNumbers: 'Multiple number assignments',
  apiAccess: 'Data exports'
});

export const PLATFORM_DEFAULTS = Object.freeze({
  name: 'Calling Studio',
  logoUrl: '',
  currency: 'INR',
  timezone: 'Asia/Kolkata',
  onboardingPolicy: 'owner_invite',
  selfServiceEnabled: true,
  inviteOnly: false,
  maxCompaniesPerAccount: 5,
  maintenanceMode: false,
  maintenanceMessage: '',
  notificationTemplates: { welcome: 'Your workspace is ready.' },
  security: { supportAccessEnabled: true },
  featureDefaults: {}
});

export const platformError = (message, statusCode = 400, code = 'PLATFORM_REQUEST_FAILED') => (
  Object.assign(new Error(message), { statusCode, code })
);

export async function getPlatformSettings(baseStore) {
  const saved = await baseStore.getPlatformRecord('settings', 'platform');
  return { ...PLATFORM_DEFAULTS, ...saved?.value };
}

export async function workspacePolicy(baseStore, company, role = '') {
  const [settings, globalFlags, companyFlags, roleFlags, compliance] = await Promise.all([
    getPlatformSettings(baseStore),
    baseStore.getPlatformRecord('features', 'platform'),
    baseStore.getPlatformRecord('features', `company:${company?.companyId || ''}`),
    role ? baseStore.getPlatformRecord('features', `role:${role}`) : null,
    baseStore.getPlatformRecord('compliance', company?.companyId || '')
  ]);
  const rules = [
    settings.featureDefaults, globalFlags?.value,
    companyFlags?.value, roleFlags?.value,
    compliance?.value?.exportsAllowed === false ? { apiAccess: false } : null
  ];
  const features = Object.fromEntries(Object.keys(FEATURES).map((key) => [key, rules.every((rule) => rule?.[key] !== false)]));
  return { features, maintenance: settings.maintenanceMode === true,
    maintenanceMessage: settings.maintenanceMessage || '', status: company?.platformStatus || 'active' };
}

export function assertWorkspaceOperation(policy, ...features) {
  if (policy.maintenance) throw platformError(policy.maintenanceMessage || 'The platform is in maintenance mode.', 503, 'PLATFORM_MAINTENANCE');
  if (policy.status !== 'active') throw platformError('This company workspace is inactive.', 403, 'COMPANY_INACTIVE');
  for (const key of features) {
    if (policy.features[key] === false) {
      throw platformError(`${FEATURES[key]} is disabled for this workspace or role.`, 403, 'PLATFORM_FEATURE_DISABLED');
    }
  }
}

// These controls stay in force in workers and ordinary CRM entry points.
export function crmRequestFeatures(method, path) {
  const required = [];
  if (/^\/campaigns(?:\/|$)/.test(path)) required.push('campaigns');
  if (/^\/(?:leads|customers|followups|appointments)(?:\/|$)/.test(path)) required.push('crmPipeline');
  if (/^\/(?:analytics|reports)(?:\/|$)/.test(path)) required.push('advancedAnalytics');
  if (/^\/recordings(?:\/|$)/.test(path)) required.push('recording');
  if (/\/export(?:\.|\/|$)/.test(path)) required.push('apiAccess');
  if (method === 'POST' && /^\/agents\/?$/.test(path)) required.push('multipleAgents');
  if (method === 'POST' && (/^\/telephony\/outbound\/?$/.test(path)
    || /^\/campaigns\/[^/]+\/(?:launch|start|resume|schedule)$/.test(path)
    || /^\/companies\/[^/]+\/activate$/.test(path)
    || /^\/agents\/[^/]+\/versions\/(?:[^/]+\/deploy|rollback)$/.test(path))) required.push('aiCalling');
  return required;
}

