const clean = (value) => String(value || '').trim();
const normalizeIdentity = (value) => clean(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const containsIdentity = (text, identity) => {
  const normalizedText = ` ${normalizeIdentity(text)} `;
  const normalizedIdentity = normalizeIdentity(identity);
  return Boolean(normalizedIdentity && normalizedText.includes(` ${normalizedIdentity} `));
};

const SPOKEN_NAME_PATTERNS = [
  /\bse\s+([A-Za-z\u0900-\u097f]{2,24})\s+(?:baat|bol)\s+(?:kar\s+)?rah/i,
  /\bmain\s+([A-Za-z\u0900-\u097f]{2,24})\s+(?:baat|bol)\s+(?:kar\s+)?rah/i,
  /\b(?:i\s+am|this\s+is|my\s+name\s+is)\s+([A-Za-z]{2,24})\b/i
];
const IGNORED_SPOKEN_NAMES = new Set(['aapki', 'apki', 'ai', 'assistant', 'calling', 'speaking', 'hum', 'team', 'representative']);

/** Detects when a greeting explicitly introduces a different spoken assistant name than expected. */
export function detectGreetingAssistantMismatch({ expectedAssistantName = '', inboundGreeting = '', outboundGreeting = '' } = {}) {
  const expected = clean(expectedAssistantName);
  if (!expected) return null;
  const combined = `${inboundGreeting || ''}\n${outboundGreeting || ''}`;
  for (const re of SPOKEN_NAME_PATTERNS) {
    const match = combined.match(re);
    const spoken = clean(match?.[1]);
    if (spoken && !IGNORED_SPOKEN_NAMES.has(spoken.toLowerCase()) && spoken.toLowerCase() !== expected.toLowerCase()) {
      return { expected, found: spoken };
    }
  }
  return null;
}

function companyIdentityNames(company = {}) {
  return [...new Set([
    company.name,
    ...(Array.isArray(company.identityAliases) ? company.identityAliases : []),
    ...(Array.isArray(company.profile?.identityAliases) ? company.profile.identityAliases : [])
  ].map(clean).filter(Boolean))];
}

/** Validate the identity a provider will actually receive for one company. */
export function inspectCompanyAgentIdentity({ company = null, agent = null, version = null } = {}) {
  const config = version?.editedConfig || {};
  const expected = {
    companyName: clean(company?.name),
    assistantName: clean(company?.agentName || agent?.assistantName),
    companyIdentities: companyIdentityNames(company)
  };
  const actual = {
    companyName: clean(config.business || agent?.business),
    assistantName: clean(config.assistantName || agent?.assistantName),
    scriptName: clean(config.name || agent?.name)
  };
  const greetingMismatch = detectGreetingAssistantMismatch({
    expectedAssistantName: expected.assistantName,
    inboundGreeting: config.inboundGreeting || agent?.inboundGreeting || '',
    outboundGreeting: config.outboundGreeting || agent?.outboundGreeting || ''
  });
  const evidence = [
    actual.companyName,
    actual.assistantName,
    actual.scriptName,
    config.inboundGreeting,
    config.outboundGreeting,
    config.systemPrompt,
    agent?.inboundGreeting,
    agent?.outboundGreeting,
    agent?.systemPrompt
  ].map(clean).join('\n');
  const knownCompanies = Array.isArray(company?.knownCompanyIdentities) ? company.knownCompanyIdentities : [];
  const ownNames = new Set(expected.companyIdentities.map(normalizeIdentity));
  const otherIdentities = knownCompanies.flatMap((entry) => {
    const companyId = clean(entry?.companyId);
    if (companyId && companyId === clean(company?.companyId)) return [];
    const names = [entry?.name, ...(Array.isArray(entry?.identityAliases) ? entry.identityAliases : [])]
      .map(clean).filter(Boolean);
    return names.filter((name) => !ownNames.has(normalizeIdentity(name)));
  });
  const crossCompanyIdentityFound = otherIdentities.some((identity) => containsIdentity(evidence, identity));
  const actualCompanyMatches = !actual.companyName || expected.companyIdentities.some((identity) => normalizeIdentity(identity) === normalizeIdentity(actual.companyName));
  const companyMismatch = Boolean(expected.companyName && !actualCompanyMatches);
  const assistantMismatch = Boolean(
    (expected.assistantName && actual.assistantName && expected.assistantName.toLowerCase() !== actual.assistantName.toLowerCase())
    || greetingMismatch
  );
  const reasons = [];
  if (crossCompanyIdentityFound) reasons.push('The agent or script contains another company’s identity text.');
  if (companyMismatch) reasons.push(`The saved script belongs to ${actual.companyName}, not ${expected.companyName}.`);
  if (expected.assistantName && actual.assistantName && expected.assistantName.toLowerCase() !== actual.assistantName.toLowerCase()) {
    reasons.push(`The saved script names ${actual.assistantName}, not ${expected.assistantName}.`);
  } else if (greetingMismatch) {
    reasons.push(`The greeting introduces "${greetingMismatch.found}", while the workspace assistant is "${greetingMismatch.expected}".`);
  }
  return {
    ok: reasons.length === 0,
    code: crossCompanyIdentityFound ? 'RETIRED_COMPANY_IDENTITY' : (reasons.length ? 'COMPANY_IDENTITY_MISMATCH' : ''),
    expected,
    actual: {
      ...actual,
      ...(greetingMismatch ? { greetingAssistantName: greetingMismatch.found } : {})
    },
    greetingAssistantMismatch: greetingMismatch,
    retiredBrandFound: crossCompanyIdentityFound,
    crossCompanyIdentityFound,
    otherIdentitiesFound: otherIdentities.filter((identity) => containsIdentity(evidence, identity)),
    reasons
  };
}

export async function assertCompanyAgentIdentity({ store, agent, version, action = 'publish this script', config = null }) {
  if (config?.nodeEnv === 'test' || config?.isTest === true) return { ok: true, skipped: true, reason: 'test environment' };
  if (typeof store?.companyContext !== 'function') return { ok: true, skipped: true };
  const company = await store.companyContext().catch(() => null);
  if (!company) return { ok: true, skipped: true };
  const result = inspectCompanyAgentIdentity({ company, agent, version });
  if (result.ok) return result;
  const err = new Error(`Cannot ${action}: ${result.reasons.join(' ')}`);
  err.statusCode = 409;
  err.code = result.code;
  err.identityCheck = result;
  throw err;
}

/** Resolve the exact published AgentScriptVersion this tenant may use for real campaign calls. */
export async function getVerifiedLiveCompanyScript(store) {
  if (typeof store?.companyContext !== 'function') return null;
  const company = await store.companyContext().catch(() => null);
  if (!company?.companyId) return null;
  const settings = await store.getSettings().catch(() => null);
  if (company.isLive !== true
    || settings?.liveCompanyId !== company.companyId
    || settings?.liveScriptIdentityVerified !== true
    || settings?.liveScriptIdentityCompanyId !== company.companyId
    || !settings?.liveScriptIdentityVersionId) return null;
  const agents = await store.listAgents().catch(() => []);
  const agent = agents.find((item) => item.isDefault && item.active !== false)
    || agents.find((item) => item.active !== false);
  if (!agent) return null;
  const versions = await store.listScriptVersions(agent.agentId).catch(() => []);
  const version = versions.find((item) => item.versionId === settings.liveScriptIdentityVersionId
    && item.lifecycleStatus === 'live');
  if (!version || !inspectCompanyAgentIdentity({ company, agent, version }).ok) return null;
  return { company, agent, version };
}
