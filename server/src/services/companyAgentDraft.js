import { saveLocalDraftVersion } from './scriptLifecycle.js';
import { generateScriptBundle } from './scriptEngine.js';

const RETIRED_BRAND_RE = /\b(?:m2w(?:\s+realty)?|bambora(?:\s+farms?|\s+farmhouse)?|farmhouse\s+(?:plots?|selling|investment)|plot\s+(?:selling|investment|booking)|site\s+visit\s+(?:booking|sales))\b/i;

function verifiedKnowledgeNotes(items = [], companyName = '') {
  const isLegitimateM2w = /\bm2w\b/i.test(String(companyName || ''));
  return items.filter((item) => item?.verificationStatus === 'verified'
    && item.allowedToStateOnCall === true
    && item.claim
    && (isLegitimateM2w || !RETIRED_BRAND_RE.test(JSON.stringify(item))))
    .map((item) => `- ${item.title ? `${item.title}: ` : ''}${item.claim}`)
    .join('\n');
}

/** Create the next local AgentScriptVersion from the current company profile and approved KB. */
export async function saveCompanyAgentDraft({ registry, config, companyId, actor = 'Company profile', reason = 'Company information changed' }) {
  await registry.refresh(true);
  const company = registry.getRecord(companyId);
  if (!company || registry.isArchived(companyId)) {
    throw Object.assign(new Error('This company workspace is unavailable for script updates.'), { statusCode: 404, code: 'COMPANY_NOT_FOUND' });
  }
  const store = registry.storeFor(companyId);
  const agents = await store.listAgents();
  const agent = agents.find((item) => item.isDefault && item.active !== false)
    || agents.find((item) => item.active !== false);
  if (!agent) throw Object.assign(new Error('Create an active AI agent before generating a company script draft.'), { statusCode: 409, code: 'ACTIVE_AGENT_REQUIRED' });
  const knowledge = await store.listKnowledge();
  const bundle = generateScriptBundle({ company, profile: company.profile, knowledge });
  const knowledgeNotes = verifiedKnowledgeNotes(knowledge, company.name);
  const versions = await store.listScriptVersions(agent.agentId);
  const existing = versions.find((version) => ['local_draft', 'synced_draft'].includes(version.lifecycleStatus)
    && version.editedConfig?.business === company.name
    && version.editedConfig?.assistantName === company.agentName
    && version.editedConfig?.systemPrompt === bundle.systemPrompt
    && version.editedConfig?.knowledgeNotes === knowledgeNotes);
  if (existing) return { version: existing, reused: true };

  const preferredLanguage = company.profile?.preferredLanguage || company.profile?.voice?.language;
  const language = preferredLanguage === 'hi-IN' ? 'hi-IN' : preferredLanguage === 'en-IN' ? 'en-IN' : 'en-hi';
  const version = await saveLocalDraftVersion({
    store,
    config,
    agentId: agent.agentId,
    createdBy: typeof actor === 'string' ? actor : (actor?.email || actor?.name || 'Company profile'),
    actor: typeof actor === 'object' ? actor : { name: actor, role: 'admin' },
    input: {
      label: `${company.name} profile draft`,
      commitNotes: `${reason}. Generated locally from company-approved information; provider publication is a separate explicit step.`,
      editedConfig: {
        name: agent.name,
        assistantName: company.agentName || 'AI Assistant',
        business: company.name,
        role: `AI voice assistant for ${company.name}`,
        primaryLanguage: language,
        ttsModel: agent.ttsModel || config.sarvamTtsModel || 'bulbul:v4-flash',
        voice: agent.voice || config.sarvamTtsSpeaker || 'simran_enhi_customer',
        voicePace: Number(agent.voicePace) || 1.03,
        inboundGreeting: bundle.agentFields.inboundGreeting,
        outboundGreeting: bundle.agentFields.outboundGreeting,
        systemPrompt: bundle.systemPrompt,
        promptMode: 'exact_sarvam',
        objectives: bundle.agentFields.objectives,
        knowledgeNotes
      }
    }
  });
  return { version, reused: false };
}
