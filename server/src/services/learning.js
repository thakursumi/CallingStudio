import { chatCompletion } from './sarvam.js';
import { providerConfigForStore } from './customerAccounts.js';

function cleanList(items = [], max = 8) {
  const skip = new Set(['none', 'no', 'n/a', 'na', 'null', 'undefined', '-', 'nil']);
  return [...new Set(
    (Array.isArray(items) ? items : [items])
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter((item) => item && !skip.has(item.toLowerCase()))
      .map((item) => item.slice(0, 240))
  )].slice(0, max);
}

function parseSarvamProposalJson(rawReply) {
  if (typeof rawReply !== 'string' || !rawReply.trim()) return null;
  const cleaned = rawReply.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return parsed;
}

export function buildDeterministicProposal(call, transcriptTurns = [], { business = 'the company' } = {}) {
  const vars = call.finalAgentVariables || call.outputAgentVariables || {};
  const channelInfo = call.channelInfo || {};
  const duration = Number(call.durationSeconds) || 0;
  const endedBy = String(channelInfo.ended_by || channelInfo.endedBy || '');
  const latencyMs = Number(call.avgResponseLatencyMs) || Math.round((Number(channelInfo.avg_agent_response_time_s) || 0) * 1000);

  const objections = cleanList([
    ...(call.objections || []),
    ...(call.analysis?.objections || []),
    vars.customer_objections,
    vars.objections
  ]);

  const rawQuestions = cleanList([
    vars.customer_questions,
    vars.unanswered_questions
  ]);

  const qualityIssues = [];
  const disposition = String(vars.lead_disposition || vars.classification || call.interestClassification || '').toLowerCase();

  if (disposition === 'needs_human' || call.interestClassification === 'NEEDS_HUMAN') {
    qualityIssues.push('Caller requested human / senior advisor escalation during AI handling.');
  }
  if (duration > 0 && duration <= 20 && endedBy.toUpperCase() === 'USER_ENDS') {
    qualityIssues.push(`Early caller drop-off after ${duration}s (USER_ENDS) — tighten opening hook & early clarity.`);
  }
  if (latencyMs > 2500) {
    qualityIssues.push(`Elevated average AI response latency (${latencyMs}ms > 2500ms) may affect conversational flow.`);
  }
  if (rawQuestions.some((q) => /senior|manager|human|agent|transfer|callback/i.test(q))) {
    qualityIssues.push('Customer specifically asked for a senior sales person; clarify verified advisor callback timeline upfront.');
  }
  if (call.analysis?.site_visit_requested && !call.analysis?.preferred_visit_time) { // legacy analysis field names
    qualityIssues.push('Appointment interest detected without capturing a concrete preferred date/time slot.');
  }

  const unansweredQuestions = cleanList(rawQuestions);
  if (!transcriptTurns.length && (!call.transcriptText || call.transcriptText.trim().length < 15)) {
    qualityIssues.push('Minimal or empty speech captured in transcript.');
  }

  const intent = call.analysis?.intent || vars.lead_disposition || call.interestClassification || 'general_enquiry';

  let improvementSummary = `Review call handling for ${business} qualification and next-step clarity.`;
  let suggestedPromptDelta = 'Confirm customer name, budget comfort, and preferred callback/appointment window politely before closing.';
  let suggestedSalesStrategy = `Lead with concise ${business} value framing, confirm next step explicitly, and never guess unverified pricing or commitments.`;

  if (disposition === 'needs_human' || call.interestClassification === 'NEEDS_HUMAN') {
    improvementSummary = 'Caller requested a senior advisor instead of continuing with automated qualification. Capture reason & preferred callback slot smoothly before ending.';
    suggestedPromptDelta = 'When a caller asks for a senior advisor, acknowledge warmly within one sentence, ask their preferred callback time and key question so the senior advisor calls back prepared.';
    suggestedSalesStrategy = 'Fast-track warm human advisor callback while recording exact question & time preference.';
  } else if (duration > 0 && duration <= 20) {
    improvementSummary = `Short ${duration}s call ended by caller before qualification. Open with a direct 1-sentence ${business} introduction and an easy yes/no question.`;
    suggestedPromptDelta = `Keep the first turn under 15 words: greet warmly as the ${business} AI assistant and ask whether they prefer details or a quick callback.`;
    suggestedSalesStrategy = 'Reduce intro length and engage caller immediately in simple conversational Hindi/Hinglish.';
  } else if (call.analysis?.site_visit_requested && !call.analysis?.preferred_visit_time) {
    improvementSummary = 'High-intent caller showed appointment interest, so prompt should gently lock in exact day/time window for team confirmation.';
    suggestedPromptDelta = 'Whenever a caller asks for a meeting or appointment, follow up with: "Kaunse din aur samay aapke liye convenient rahega so hamari team slot confirm kar sake?"';
    suggestedSalesStrategy = 'Always capture day + time preference while stating clearly that the team will confirm the appointment.';
  }

  if (latencyMs > 2500) {
    suggestedPromptDelta += ' Keep sentences crisp (1-2 short clauses) to reduce response wait times.';
  }

  return {
    customerIntent: String(intent).slice(0, 160),
    objections,
    unansweredQuestions,
    qualityIssues,
    improvementSummary,
    suggestedPromptDelta,
    suggestedSalesStrategy
  };
}

export async function generateCallImprovementProposal({ config, store, call, force = false }) {
  config = await providerConfigForStore(store, config);
  const callRecord = typeof call === 'string' ? await store.getCall(call) : call;
  if (!callRecord || (!force && callRecord.isSample)) {
    return null;
  }

  const existing = await store.getPromptProposalByCallId(callRecord.callId);
  if (existing && !force) {
    return existing;
  }

  const [transcriptDoc, knowledge, callAgent] = await Promise.all([
    store.getTranscriptByCallId(callRecord.callId),
    store.listKnowledge(),
    typeof store.getAgent === 'function' ? store.getAgent(callRecord.agentId).catch(() => null) : null
  ]);
  const business = callAgent?.business || callRecord.agentBusiness || activeCompanyName(store) || 'the company';

  const turns = transcriptDoc?.turns || callRecord.transcriptTurns || [];
  const transcriptText = transcriptDoc?.fullText || callRecord.transcriptText || '';
  const deterministic = buildDeterministicProposal(callRecord, turns, { business });

  let llmEnhancement = null;
  let source = 'heuristic_review';

  if (config.sarvamApiKey && transcriptText.trim().length >= 20) {
    try {
      const verifiedFacts = knowledge
        .filter((k) => k.verificationStatus === 'verified')
        .map((k) => `- ${k.title}: ${k.claim}`)
        .join('\n');

      const channelInfo = callRecord.channelInfo || {};
      const reviewMessages = [
        {
          role: 'system',
          content: `You are a QA & Voice AI Script Coach reviewing real ${business} customer calls.
Analyze the call transcript and telemetry to propose prompt/sales-script improvements for human review in v3.
STRICT RULES:
1. NEVER invent or suggest unverified prices, specifications, approvals, discounts, or dates not in Verified Knowledge.
2. Focus ONLY on conversational UX, objection handling, capturing name/budget/appointment time cleanly, handling escalation politely, and reducing response length.
3. Output ONLY valid JSON matching this schema (no markdown, no explanation outside JSON):
{
  "customerIntent": "short phrase",
  "objections": ["string"],
  "unansweredQuestions": ["string"],
  "qualityIssues": ["string"],
  "improvementSummary": "1-2 sentence takeaway",
  "suggestedPromptDelta": "concise instruction snippet to add to v3 prompt draft",
  "suggestedSalesStrategy": "1-2 sentence sales coaching note"
}`
        },
        {
          role: 'user',
          content: `Direction: ${callRecord.direction}
Duration: ${callRecord.durationSeconds}s
Classification: ${callRecord.interestClassification || 'UNKNOWN'}
Ended by: ${channelInfo.ended_by || 'unknown'}
Avg AI Latency Ms: ${callRecord.avgResponseLatencyMs || 0}
Vars: ${JSON.stringify(callRecord.finalAgentVariables || callRecord.outputAgentVariables || {})}
Verified ${business} Knowledge (for context ONLY):
${verifiedFacts || 'None listed'}

Transcript:
${transcriptText.slice(0, 5000)}`
        }
      ];

      const completion = await chatCompletion({
        apiKey: config.sarvamApiKey,
        model: config.sarvamAnalysisModel || config.sarvamChatModel || 'sarvam-105b-conversations',
        messages: reviewMessages,
        temperature: 0.2,
        maxTokens: 550
      });

      const parsed = parseSarvamProposalJson(completion?.reply);
      if (parsed) {
        llmEnhancement = parsed;
        source = 'sarvam_105b_review';
      }
    } catch {
      // Keep heuristic proposal if Sarvam Model API call temporarily errors
    }
  }

  const mergedPayload = {
    callId: callRecord.callId,
    interactionId: callRecord.interactionId || '',
    agentId: callRecord.agentId || callAgent?.agentId || '',
    agentName: callRecord.agentName || callAgent?.name || `${business} AI Agent`,
    targetVersion: 'v3-draft',
    customerIntent: (typeof llmEnhancement?.customerIntent === 'string' && llmEnhancement.customerIntent.trim())
      ? llmEnhancement.customerIntent.trim().slice(0, 160)
      : deterministic.customerIntent,
    objections: cleanList([...deterministic.objections, ...(llmEnhancement?.objections || [])]),
    unansweredQuestions: cleanList([...deterministic.unansweredQuestions, ...(llmEnhancement?.unansweredQuestions || [])]),
    qualityIssues: cleanList([...deterministic.qualityIssues, ...(llmEnhancement?.qualityIssues || [])]),
    improvementSummary: (typeof llmEnhancement?.improvementSummary === 'string' && llmEnhancement.improvementSummary.trim())
      ? llmEnhancement.improvementSummary.trim().slice(0, 600)
      : deterministic.improvementSummary,
    suggestedPromptDelta: (typeof llmEnhancement?.suggestedPromptDelta === 'string' && llmEnhancement.suggestedPromptDelta.trim())
      ? llmEnhancement.suggestedPromptDelta.trim().slice(0, 1200)
      : deterministic.suggestedPromptDelta,
    suggestedSalesStrategy: (typeof llmEnhancement?.suggestedSalesStrategy === 'string' && llmEnhancement.suggestedSalesStrategy.trim())
      ? llmEnhancement.suggestedSalesStrategy.trim().slice(0, 800)
      : deterministic.suggestedSalesStrategy,
    source,
    status: 'pending_review',
    isSample: Boolean(callRecord.isSample)
  };

  if (existing && force) {
    return store.updatePromptProposal(existing.proposalId, mergedPayload);
  }
  return store.createPromptProposal(mergedPayload);
}

export async function reviewImprovementProposal({ store, proposalId, user, input }) {
  const proposal = await store.getPromptProposal(proposalId);
  if (!proposal) {
    const err = new Error('Improvement proposal not found.');
    err.statusCode = 404;
    throw err;
  }

  const statusMap = {
    approved: 'approved_for_next_version',
    approved_for_next_version: 'approved_for_next_version',
    applied_to_local_draft: 'applied_to_local_draft',
    rejected: 'rejected',
    pending_review: 'pending_review'
  };
  let nextStatus = statusMap[input.status] || 'pending_review';
  let appliedToAgentId = proposal.appliedToAgentId || '';
  let draftAgent = null;
  let draftScriptVersion = null;

  const isApproved = nextStatus === 'approved_for_next_version' || nextStatus === 'applied_to_local_draft';

  // Connect approved suggestions directly to version management (`local_draft` AgentScriptVersion) without mutating live agent
  if (isApproved && typeof store.listScriptVersions === 'function') {
    const baseAgent = (await store.getAgent(proposal.agentId)) || (await store.getAgent(undefined));
    if (baseAgent) {
      const marker = `[Proposal ${proposal.proposalId}]`;
      const versions = await store.listScriptVersions(baseAgent.agentId);
      const existingVersionDraft = versions.find((v) => v.lifecycleStatus === 'local_draft');

      const draftBasePrompt = existingVersionDraft?.editedConfig?.systemPrompt || baseAgent.systemPrompt || '';
      const nextDraftPrompt = draftBasePrompt.includes(marker)
        ? draftBasePrompt
        : `${draftBasePrompt}\n\n## Approved QA Improvement (${proposal.proposalId} · Draft Only)\n${marker} ${proposal.suggestedPromptDelta}`.slice(0, 50000);
      const prevNotes = existingVersionDraft?.editedConfig?.knowledgeNotes ?? baseAgent.knowledgeNotes ?? '';
      const nextNotes = prevNotes.includes(marker)
        ? prevNotes
        : `${prevNotes ? `${prevNotes}\n` : ''}${marker} ${proposal.suggestedSalesStrategy}`.slice(0, 30000);

      if (existingVersionDraft) {
        draftScriptVersion = await store.updateScriptVersion(existingVersionDraft.versionId, {
          editedConfig: {
            ...(existingVersionDraft.editedConfig || {}),
            systemPrompt: nextDraftPrompt,
            knowledgeNotes: nextNotes
          },
          linkedProposalIds: [...new Set([...(existingVersionDraft.linkedProposalIds || []), proposal.proposalId])],
          testReport: { passed: false, total: 0, passedCount: 0, runAt: '', mode: '', sarvamEvalSuiteId: '', sarvamEvalRunId: '', results: [] }
        });
      } else {
        draftScriptVersion = await store.createScriptVersion({
          agentId: baseAgent.agentId,
          label: proposal.targetVersion || 'v3-draft',
          sarvamAppVersion: null,
          lifecycleStatus: 'local_draft',
          editedConfig: {
            name: baseAgent.name,
            role: baseAgent.role || '',
            primaryLanguage: baseAgent.primaryLanguage || 'hi-IN',
            ttsModel: baseAgent.ttsModel || 'bulbul:v4-flash',
            voice: baseAgent.voice || 'simran_enhi_customer',
            voicePace: Number(baseAgent.voicePace) || 1.0,
            inboundGreeting: baseAgent.inboundGreeting,
            outboundGreeting: baseAgent.outboundGreeting,
            systemPrompt: nextDraftPrompt,
            objectives: baseAgent.objectives || [],
            knowledgeNotes: nextNotes,
            onStartToolEnabled: true,
            onEndWebhookEnabled: true
          },
          linkedProposalIds: [proposal.proposalId],
          commitNotes: `Created from approved QA suggestion ${proposal.proposalId} (live Sarvam agent unchanged).`,
          createdBy: user?.email || user?.name || 'Admin'
        });
      }
      if (input.createLocalDraftVersion && draftScriptVersion) {
        nextStatus = 'applied_to_local_draft';
      }
    }
  }

  // Optionally create a safe, inactive LOCAL draft Agent (NEVER modifies live Sarvam deployment or verified KB)
  if (
    input.createLocalDraftVersion &&
    (nextStatus === 'approved_for_next_version' || nextStatus === 'applied_to_local_draft')
  ) {
    const baseAgent = (await store.getAgent(proposal.agentId)) || (await store.getAgent(undefined));
    if (baseAgent) {
      const marker = `[Proposal ${proposal.proposalId}]`;
      const existingAgents = await store.listAgents();
      const existingDraft = existingAgents.find((a) => !a.isDefault && !a.active && a.name.includes('Local Draft'));

      if (existingDraft) {
        const nextPrompt = existingDraft.systemPrompt.includes(marker)
          ? existingDraft.systemPrompt
          : `${existingDraft.systemPrompt}\n\n${marker} ${proposal.suggestedPromptDelta}`;
        const nextNotes = existingDraft.knowledgeNotes.includes(marker)
          ? existingDraft.knowledgeNotes
          : `${existingDraft.knowledgeNotes ? `${existingDraft.knowledgeNotes}\n` : ''}${marker} ${proposal.suggestedSalesStrategy}`;
        draftAgent = await store.updateAgent(existingDraft.agentId, {
          systemPrompt: nextPrompt.slice(0, 50000),
          knowledgeNotes: nextNotes.slice(0, 30000)
        });
      } else {
        draftAgent = await store.createAgent({
          name: `${baseAgent.name} (Local Draft v3 - Proposed)`,
          business: baseAgent.business || 'the company',
          role: baseAgent.role || 'AI Voice Assistant',
          languages: baseAgent.languages || ['Hindi', 'English', 'Hinglish'],
          primaryLanguage: baseAgent.primaryLanguage || 'hi-IN',
          ttsModel: baseAgent.ttsModel || 'bulbul:v4-flash',
          voice: baseAgent.voice || 'simran_enhi_customer',
          voicePace: Number(baseAgent.voicePace) || 1.0,
          inboundGreeting: baseAgent.inboundGreeting,
          outboundGreeting: baseAgent.outboundGreeting,
          systemPrompt: `${baseAgent.systemPrompt}\n\n## Human-Approved Local Script Draft (Unpublished to Sarvam)\n${marker} ${proposal.suggestedPromptDelta}`.slice(0, 50000),
          objectives: baseAgent.objectives || [],
          knowledgeNotes: `${baseAgent.knowledgeNotes ? `${baseAgent.knowledgeNotes}\n` : ''}${marker} ${proposal.suggestedSalesStrategy}`.slice(0, 30000),
          maxDurationSeconds: baseAgent.maxDurationSeconds || 420,
          silenceTimeoutSeconds: baseAgent.silenceTimeoutSeconds || 12,
          maxSilencePrompts: baseAgent.maxSilencePrompts || 2,
          transferFallbackBehavior: baseAgent.transferFallbackBehavior || 'schedule_callback',
          fallbackPhone: baseAgent.fallbackPhone || '',
          active: false,
          isDefault: false
        });
      }
      if (draftAgent) {
        appliedToAgentId = draftAgent.agentId;
        nextStatus = 'applied_to_local_draft';
      }
    }
  }

  const updated = await store.updatePromptProposal(proposalId, {
    status: nextStatus,
    reviewedBy: user?.email || user?.name || 'Admin',
    reviewedAt: new Date().toISOString(),
    reviewNotes: input.reviewNotes || '',
    appliedToAgentId
  });

  return { proposal: updated, draftAgent, draftScriptVersion };
}

// ============================================================================
// Grouped, Safety-Checked & Paginated AI Improvement Management
// ============================================================================

function escapeRe(v = '') {
  return String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function activeCompanyName(store) {
  try {
    const id = typeof store?.activeCompanyId === 'function' ? store.activeCompanyId() : null;
    const rec = id && store?.registry?.getRecord ? store.registry.getRecord(id) : null;
    return rec?.name || rec?.profile?.businessName || '';
  } catch {
    return '';
  }
}

// otherCompanyNames: names of every OTHER company workspace; a proposal that mentions one is blocked
// so another company's identity/services never leak into this company's script.
export function assessProposalSafety(text = '', { companyName = 'the company', otherCompanyNames = [] } = {}) {
  const hay = String(text || '');
  const reasons = [];

  for (const other of (Array.isArray(otherCompanyNames) ? otherCompanyNames : [])) {
    const name = String(other || '').trim();
    if (name.length >= 3 && new RegExp(`(?<![\\w])${escapeRe(name)}(?![\\w])`, 'i').test(hay)) {
      reasons.push(`Mentions another company (${name}) inside ${companyName}.`);
    }
  }
  const identityMatches = [
    ...hay.matchAll(/\b(?:introduce\s+(?:the\s+)?(?:assistant|yourself|agent)\s+as|calling\s+from|represent(?:ing)?)\s+([A-Z][A-Za-z0-9&!'.-]*(?:\s+[A-Z][A-Za-z0-9&!'.-]*){0,3})/g)
  ];
  const ownLower = String(companyName || '').trim().toLowerCase();
  for (const m of identityMatches) {
    const claimed = String(m[1] || '').trim();
    const claimedLower = claimed.toLowerCase();
    if (claimed.length >= 3 && ownLower && !ownLower.includes(claimedLower) && !claimedLower.includes(ownLower) && !/^(?:your\s+company|the\s+company|ai\s+assistant|senior\s+executive)$/i.test(claimed)) {
      reasons.push(`Attempts to introduce the assistant as a different company (${claimed}) instead of ${companyName}.`);
      break;
    }
  }
  if (/\b(?:guarantee(?:d)?\s+returns?|guaranteed\s+roi|quote\s+discount|offer\s+\d+%\s*off|make\s+up\s+price|invent\s+price)\b/i.test(hay)) {
    reasons.push('Encourages unverified pricing, discount, or investment return claims.');
  }
  if (/\b(?:before\s+(?:transfer(?:ring)?|offering\s+a\s+senior\s+executive\s+transfer)|then\s+transfer\s+to\s+a\s+human)\b/i.test(hay) &&
      /\b(?:ask(?:\s+for)?|collect|qualif(?:y|ication))\b[^.\n]{0,80}\b(?:budget|visit|appointment|name|question)\b/i.test(hay)) {
    reasons.push('Encourages asking qualification questions before honoring an explicit human transfer request.');
  }
  if (/\b(?:keep\s+calling|call\s+again\s+even\s+if|ignore\s+do\s+not\s+call|push\s+even\s+if\s+not\s+interested)\b/i.test(hay)) {
    reasons.push('Encourages contacting unwilling or Do-Not-Call customers.');
  }

  return {
    safe: reasons.length === 0,
    reasons
  };
}

function classifyProposalTheme(p) {
  const combined = [
    p.improvementSummary,
    p.suggestedPromptDelta,
    p.customerIntent,
    ...(p.qualityIssues || []),
    ...(p.objections || []),
    ...(p.unansweredQuestions || [])
  ].join(' ').toLowerCase();

  if (/pr\s*sparkz|geetakshi|misidentified\s+the\s+company/i.test(combined)) {
    return {
      themeKey: 'identity_company_alignment',
      category: 'Assistant Identity',
      title: 'Keep assistant identity and company introduction consistent',
      priority: 'High'
    };
  }
  if (/transfer|senior\s+executive|senior\s+advisor|human\s+representative|manager/i.test(combined)) {
    return {
      themeKey: 'human_transfer_handling',
      category: 'Human Transfer',
      title: 'Handle senior executive transfer requests smoothly without extra loops',
      priority: 'High'
    };
  }
  if (/site\s+visit|appointment|meeting|demo|preferred\s+visit|weekend|sunday|saturday|slot/i.test(combined)) {
    return {
      themeKey: 'site_visit_scheduling', // legacy theme key kept so stored groups still match
      category: 'Appointment Booking',
      title: 'Capture preferred day and time clearly for appointment requests',
      priority: 'High'
    };
  }
  if (/callback|busy|no\s+time|call\s+later|tomorrow|not\s+available/i.test(combined)) {
    return {
      themeKey: 'callback_timing',
      category: 'Closing & Follow-up',
      title: 'Confirm exact callback time politely when caller is busy',
      priority: 'Medium'
    };
  }
  if (/drop-off|short\s+\d+s|early\s+caller|hang-?up|opening|greeting|first\s+turn/i.test(combined)) {
    return {
      themeKey: 'opening_hook_clarity',
      category: 'Call Opening',
      title: 'Keep opening greeting brief and direct to prevent early hang-ups',
      priority: 'High'
    };
  }
  if (/not\s+interested|wrong\s+number|refus|do\s+not\s+call|opt.?out/i.test(combined)) {
    return {
      themeKey: 'polite_exit_refusal',
      category: 'Call Etiquette',
      title: 'End calls respectfully when caller is not interested or wrong number',
      priority: 'Medium'
    };
  }
  if (/budget|location|requirement|qualification|discovery/i.test(combined)) {
    return {
      themeKey: 'qualification_discovery',
      category: 'Qualification & Discovery',
      title: 'Ask one clear qualification question at a time (budget, requirement, timeline)',
      priority: 'Medium'
    };
  }
  if (/latency|long\s+response|too\s+long|concise|shorter/i.test(combined)) {
    return {
      themeKey: 'concise_responses',
      category: 'Speaking Style',
      title: 'Keep spoken responses short (1-2 conversational sentences)',
      priority: 'Medium'
    };
  }
  if (/objection|hesitat|price|rate|discount/i.test(combined)) {
    return {
      themeKey: 'objection_handling',
      category: 'Objection Handling',
      title: 'Respond calmly to pricing and hesitation without guessing facts',
      priority: 'Medium'
    };
  }
  return {
    themeKey: 'general_conversation_flow',
    category: 'Conversation Flow',
    title: 'Clarify next step before closing customer conversations',
    priority: 'Low'
  };
}

function normalizeProposalBucketStatus(rawStatus) {
  const s = String(rawStatus || '').toLowerCase();
  if (s === 'applied_to_local_draft' || s === 'approved' || s === 'approved_for_next_version') return 'applied';
  if (s === 'rejected') return 'ignored';
  return 'pending';
}

export function groupAndPaginateProposals(proposals = [], options = {}) {
  const statusFilter = String(options.status || 'pending').toLowerCase(); // pending | applied | ignored | all
  const q = String(options.q || '').trim().toLowerCase();
  const page = Math.max(1, Number(options.page || 1) || 1);
  const limit = Math.max(1, Math.min(50, Number(options.limit || 10) || 10));
  const companyCtx = {
    companyName: options.companyName || 'the company',
    otherCompanyNames: options.otherCompanyNames || []
  };

  const groupsMap = new Map();
  for (const p of proposals) {
    const bucketStatus = normalizeProposalBucketStatus(p.status);
    const theme = classifyProposalTheme(p);
    const safety = assessProposalSafety(
      [p.improvementSummary, p.suggestedPromptDelta, p.suggestedSalesStrategy].join('\n'),
      companyCtx
    );
    const groupKey = `${bucketStatus}::${theme.themeKey}${safety.safe ? '' : '::flagged'}`;
    const existing = groupsMap.get(groupKey);
    const ts = p.createdAt || p.updatedAt || '';
    if (!existing) {
      groupsMap.set(groupKey, {
        groupId: groupKey,
        themeKey: theme.themeKey,
        title: safety.safe ? theme.title : `${theme.title} (Review Safety Notice)`,
        category: theme.category,
        priority: theme.priority,
        status: bucketStatus,
        safetyBlocked: !safety.safe,
        safetyReasons: safety.reasons,
        supportingCallsCount: 1,
        proposalIds: [p.proposalId],
        callIds: p.callId ? [p.callId] : [],
        latestDate: ts,
        whatWentWrong: p.improvementSummary || p.qualityIssues?.[0] || '',
        suggestedImprovement: p.suggestedPromptDelta || '',
        whyItHelps: p.suggestedSalesStrategy || '',
        qualityIssues: [...(p.qualityIssues || [])].slice(0, 4),
        sampleProposals: [{
          proposalId: p.proposalId,
          callId: p.callId || '',
          createdAt: ts,
          improvementSummary: p.improvementSummary || '',
          suggestedPromptDelta: p.suggestedPromptDelta || ''
        }]
      });
    } else {
      existing.supportingCallsCount += 1;
      existing.proposalIds.push(p.proposalId);
      if (p.callId && !existing.callIds.includes(p.callId)) {
        existing.callIds.push(p.callId);
      }
      if (ts && (!existing.latestDate || new Date(ts) > new Date(existing.latestDate))) {
        existing.latestDate = ts;
        if (p.improvementSummary) existing.whatWentWrong = p.improvementSummary;
        if (p.suggestedPromptDelta && safety.safe) existing.suggestedImprovement = p.suggestedPromptDelta;
      }
      if (existing.sampleProposals.length < 8) {
        existing.sampleProposals.push({
          proposalId: p.proposalId,
          callId: p.callId || '',
          createdAt: ts,
          improvementSummary: p.improvementSummary || '',
          suggestedPromptDelta: p.suggestedPromptDelta || ''
        });
      }
    }
  }

  const allGroups = [...groupsMap.values()].sort((a, b) => {
    const prio = { High: 3, Medium: 2, Low: 1 };
    if (b.supportingCallsCount !== a.supportingCallsCount) return b.supportingCallsCount - a.supportingCallsCount;
    if ((prio[b.priority] || 0) !== (prio[a.priority] || 0)) return (prio[b.priority] || 0) - (prio[a.priority] || 0);
    return new Date(b.latestDate || 0) - new Date(a.latestDate || 0);
  });

  const counts = {
    all: allGroups.length,
    pending: allGroups.filter((g) => g.status === 'pending').length,
    applied: allGroups.filter((g) => g.status === 'applied').length,
    ignored: allGroups.filter((g) => g.status === 'ignored').length,
    totalRawPending: proposals.filter((p) => normalizeProposalBucketStatus(p.status) === 'pending').length
  };

  let filtered = statusFilter === 'all' ? allGroups : allGroups.filter((g) => g.status === statusFilter);
  if (q) {
    filtered = filtered.filter((g) =>
      [g.title, g.category, g.whatWentWrong, g.suggestedImprovement].join(' ').toLowerCase().includes(q)
    );
  }

  const total = filtered.length;
  const start = (page - 1) * limit;
  const items = filtered.slice(start, start + limit);

  return {
    items,
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    counts
  };
}

function normalizeInstructionForDedupe(text = '') {
  return String(text || '')
    .toLowerCase()
    .replace(/\[proposal\s+[^\]]+\]/gi, '')
    .replace(/[^a-z0-9\u0900-\u097f]+/g, ' ')
    .trim();
}

export async function applyProposalGroupToDraft({ store, proposalIds = [], editedSuggestion = '', agentId = '', scriptId = '', user = null, reviewNotes = '', companyName = 'the company', otherCompanyNames = [] }) {
  const loaded = [];
  for (const id of proposalIds) {
    const doc = await store.getPromptProposal(id);
    if (doc) loaded.push(doc);
  }
  if (!loaded.length) {
    const err = new Error('No matching improvement suggestions were found.');
    err.statusCode = 404;
    throw err;
  }

  const suggestionText = String(editedSuggestion || loaded[0].suggestedPromptDelta || '').trim();
  if (suggestionText.length < 8) {
    const err = new Error('Suggestion text is too short to apply to the draft script.');
    err.statusCode = 400;
    throw err;
  }

  const safety = assessProposalSafety(suggestionText, { companyName, otherCompanyNames });
  if (!safety.safe) {
    const err = new Error(`Blocked unsafe suggestion: ${safety.reasons.join(' ')}`);
    err.statusCode = 400;
    err.code = 'UNSAFE_SUGGESTION';
    throw err;
  }

  const baseAgent = (await store.getAgent(agentId || loaded[0].agentId)) || (await store.getAgent(undefined));
  if (!baseAgent) {
    const err = new Error('AI assistant configuration not found.');
    err.statusCode = 404;
    throw err;
  }

  const versions = await store.listScriptVersions(baseAgent.agentId);
  const existingDraft = versions.find((v) => v.lifecycleStatus === 'local_draft' || v.lifecycleStatus === 'synced_draft');
  const currentPrompt = String(existingDraft?.editedConfig?.systemPrompt || baseAgent.systemPrompt || '');
  const currentCommon = String(existingDraft?.editedConfig?.commonInstructions || currentPrompt);

  // Deduplication check: never repeatedly append the exact same instruction
  const normSuggestion = normalizeInstructionForDedupe(suggestionText);
  const alreadyPresent = currentPrompt
    .split(/\r?\n/)
    .some((line) => {
      const nl = normalizeInstructionForDedupe(line);
      return nl.length >= 20 && (nl === normSuggestion || nl.includes(normSuggestion) || normSuggestion.includes(nl));
    });

  const beforeSnippet = currentCommon;
  const additionBlock = `\n- ${suggestionText}`;
  const nextPrompt = alreadyPresent
    ? currentPrompt
    : `${currentPrompt.trimEnd()}\n\n## Approved Conversation Improvement (Draft)\n- ${suggestionText}`.slice(0, 50000);
  const nextCommon = alreadyPresent
    ? currentCommon
    : `${currentCommon.trimEnd()}${additionBlock}`.slice(0, 40000);

  let draftVersion = existingDraft || null;
  if (existingDraft) {
    draftVersion = await store.updateScriptVersion(existingDraft.versionId, {
      editedConfig: {
        ...(existingDraft.editedConfig || {}),
        commonInstructions: nextCommon,
        systemPrompt: nextPrompt
      },
      lifecycleStatus: 'local_draft',
      linkedProposalIds: [...new Set([...(existingDraft.linkedProposalIds || []), ...loaded.map((x) => x.proposalId)])],
      testReport: { passed: false, total: 0, passedCount: 0, runAt: '', mode: '', sarvamEvalSuiteId: '', sarvamEvalRunId: '', results: [] }
    });
  } else {
    draftVersion = await store.createScriptVersion({
      agentId: baseAgent.agentId,
      label: `v${versions.reduce((m, v) => Math.max(m, Number(v.versionNumber) || 0), 2) + 1}-draft`,
      sarvamAppVersion: null,
      lifecycleStatus: 'local_draft',
      editedConfig: {
        name: baseAgent.name,
        assistantName: baseAgent.assistantName || '',
        business: baseAgent.business || companyName,
        primaryLanguage: baseAgent.primaryLanguage || 'hi-IN',
        ttsModel: baseAgent.ttsModel || 'bulbul:v4-flash',
        voice: baseAgent.voice || 'simran_enhi_customer',
        voicePace: Number(baseAgent.voicePace) || 1.03,
        inboundGreeting: baseAgent.inboundGreeting,
        outboundGreeting: baseAgent.outboundGreeting,
        commonInstructions: nextCommon,
        systemPrompt: nextPrompt,
        knowledgeNotes: baseAgent.knowledgeNotes || ''
      },
      linkedProposalIds: loaded.map((x) => x.proposalId),
      commitNotes: 'Applied reviewed AI improvement suggestion to draft (live calls unchanged).',
      createdBy: user?.email || user?.name || 'Admin'
    });
  }

  // Also sync active CallScript draft if present
  if (typeof store.listCallScripts === 'function') {
    const scripts = await store.listCallScripts(baseAgent.agentId);
    const targetScript = (scriptId && scripts.find((s) => s.scriptId === scriptId)) || scripts.find((s) => s.isDefault) || scripts[0];
    if (targetScript && !alreadyPresent) {
      await store.updateCallScript(targetScript.scriptId, {
        commonInstructions: nextCommon,
        systemPrompt: nextPrompt,
        linkedVersionId: draftVersion?.versionId || targetScript.linkedVersionId,
        updatedBy: user?.email || user?.name || 'Admin',
        bumpDraftVersion: true
      });
    }
  }

  const ts = new Date().toISOString();
  for (const item of loaded) {
    await store.updatePromptProposal(item.proposalId, {
      status: 'applied_to_local_draft',
      reviewedBy: user?.email || user?.name || 'Admin',
      reviewedAt: ts,
      reviewNotes: reviewNotes || (alreadyPresent ? 'Already covered in draft script.' : 'Applied to draft script.')
    });
  }

  return {
    ok: true,
    appliedCount: loaded.length,
    alreadyPresent,
    draftVersion,
    beforeSnippet,
    afterSnippet: nextCommon
  };
}

export async function ignoreProposalGroup({ store, proposalIds = [], user = null, reviewNotes = '' }) {
  const ts = new Date().toISOString();
  let updatedCount = 0;
  for (const id of proposalIds) {
    const existing = await store.getPromptProposal(id);
    if (!existing) continue;
    await store.updatePromptProposal(id, {
      status: 'rejected',
      reviewedBy: user?.email || user?.name || 'Admin',
      reviewedAt: ts,
      reviewNotes: reviewNotes || 'Ignored during review.'
    });
    updatedCount += 1;
  }
  return { ok: true, ignoredCount: updatedCount };
}

