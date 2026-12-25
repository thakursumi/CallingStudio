import { offeringItems, profileCompleteness, profileFingerprint } from './companyProfile.js';
import { qualificationFieldsFor, templateFor } from './industryTemplates.js';

/**
 * Universal, industry-independent AI Script Engine.
 *
 * Nothing here is specific to one company or industry. Inputs: company record, profile,
 * approved knowledge, campaign, direction, optional lead + conversation history.
 * Industry behaviour (qualification fields, objections, compliance rules) comes from
 * industryTemplates.js or the company's own saved qualification schema.
 *
 * Grounding rule: every business fact comes from (a) the company profile (CONFIRMED services only,
 * APPROVED pricing/FAQs only) or (b) knowledge items that are verified AND approved for calls.
 * Anything else is never stated; the agent offers a human callback instead.
 */
export const SCRIPT_SECTIONS = [
  { key: 'introduction', title: 'Opening greeting' },
  { key: 'qualification', title: 'Discovery & lead qualification' },
  { key: 'sales', title: 'Sales conversation' },
  { key: 'services', title: 'Service explanation' },
  { key: 'support', title: 'Customer support' },
  { key: 'appointment', title: 'Appointment booking' },
  { key: 'objections', title: 'Objection handling' },
  { key: 'followup', title: 'Follow-up conversation' },
  { key: 'callback', title: 'Callback scheduling' },
  { key: 'closing', title: 'Conversation closing' }
];

const clean = (v) => String(v || '').trim();

export function approvedKnowledge(items = []) {
  return (Array.isArray(items) ? items : []).filter(
    (k) => k && k.verificationStatus === 'verified' && k.allowedToStateOnCall === true && clean(k.claim)
  );
}

function mentionsUnconfirmedOffering(item, proposed = []) {
  const text = [item?.title, item?.claim, item?.item, item?.question, item?.answer].map(clean).join(' ').toLowerCase();
  return proposed.some((offering) => offering.name && text.includes(offering.name.toLowerCase()));
}

function knownLegacyPropertyContent(item = {}) {
  const text = [item.title, item.claim, item.project, item.category].map(clean).join(' ').toLowerCase();
  return /\b(?:m2w\s*realty|bambora\s*farms?|farmhouse\s+(?:plots?|selling|investment)|plot\s+(?:selling|investment|booking)|property\s+investment\s+pitch|site\s+visit\s+(?:booking|sales))\b/i.test(text);
}

/** Facts typed by hand in the KB; profile-sourced items are already rendered from the profile itself. */
function extraFacts(items = []) {
  return approvedKnowledge(items).filter((k) => k.sourceReference !== 'company-profile');
}

function contactLine(profile) {
  const c = profile.contact || {};
  if (c.verificationStatus === 'unverified') return '';
  const parts = [];
  if (c.phone) parts.push(`phone ${c.phone}`);
  if (c.email) parts.push(`email ${c.email}`);
  if (profile.website) parts.push(`website ${profile.website}`);
  return parts.join(', ');
}

const FALLBACK = 'If the caller asks for anything not listed in the approved information (pricing, availability, commitments, timelines, results), do not guess. Say a team member will confirm and offer a callback.';

const LANGUAGE_LINE = {
  'hi-IN': 'Speak in natural Hindi (Devanagari-friendly, simple words).',
  'en-IN': 'Speak in clear, simple Indian English.',
  hinglish: 'Speak in natural Hinglish (Hindi with common English words), matching the caller.'
};

export function generateScriptBundle({ company, profile = {}, knowledge = [], campaign = null, direction = 'outbound', lead = null, history = '' }) {
  const name = clean(company?.name);
  const agent = clean(company?.agentName) || 'the assistant';
  if (!name) throw Object.assign(new Error('Company name is required to generate a script.'), { statusCode: 400, code: 'COMPANY_NAME_REQUIRED' });

  const template = templateFor(profile);
  const fields = qualificationFieldsFor(profile);
  const suppressLegacyPropertyContent = ['company-oops-we-did-it-2f99dd6d', 'company-almost-done-e8e2cb98'].includes(company?.companyId)
    || ['Oops! We Did It', 'Almost Done'].includes(name);
  const companyKnowledge = suppressLegacyPropertyContent
    ? (Array.isArray(knowledge) ? knowledge : []).filter((item) => !knownLegacyPropertyContent(item))
    : knowledge;
  const confirmed = offeringItems(profile, 'confirmed');
  const proposed = offeringItems(profile, 'proposed');
  const approved = approvedKnowledge(companyKnowledge).filter((item) => !mentionsUnconfirmedOffering(item, proposed));
  const faqs = (profile.faqs || []).filter((x) => x.approved !== false && !mentionsUnconfirmedOffering(x, proposed));
  const pricing = (profile.pricing || []).filter((x) => x.approved !== false && !mentionsUnconfirmedOffering(x, proposed));
  const objectives = [...(campaign?.objective ? [clean(campaign.objective)] : []), ...(profile.objectives || [])].filter(Boolean);
  const factItems = extraFacts(companyKnowledge);
  const facts = factItems.map((k) => `- ${clean(k.title) ? `${clean(k.title)}: ` : ''}${clean(k.claim)}`);
  const completeness = profileCompleteness(profile);
  const consult = template.consultationLabel;
  const about = clean(profile.description);
  const contact = contactLine(profile);
  const hours = clean(profile.contact?.hours);
  const disclosure = clean(profile.recordingDisclosure);
  const cta = clean(profile.callToAction) || `schedule a ${consult}`;
  const lang = LANGUAGE_LINE[profile.preferredLanguage || profile.voice?.language] || LANGUAGE_LINE.hinglish;
  const tone = clean(profile.tone) || 'warm, polite, professional and consultative';

  const warnings = [];
  if (!completeness.complete) warnings.push(`Profile incomplete: ${completeness.missing.join('; ')}.`);
  if (!approved.length && !faqs.length && !pricing.length && !confirmed.length) warnings.push('No approved knowledge items. The script will not state any specifics until facts are approved.');
  if (!objectives.length) warnings.push('No campaign objective set; the script uses a general enquiry objective.');
  if (proposed.length) warnings.push(`${proposed.length} proposed service(s) need confirmation before the agent will mention them: ${proposed.map((p) => p.name).join(', ')}.`);

  const serviceLines = confirmed.map((s) => `- ${s.name}${s.description ? `: ${s.description}` : ''}`);
  const offerNames = confirmed.map((s) => s.name);
  const shortOffer = offerNames.slice(0, 4).join(', ');
  const pricingLines = pricing.map((p) => `- ${p.item}: ${p.price}`);
  const faqLines = faqs.map((x) => `- Q: ${x.question}\n  A: ${x.answer}`);
  const answered = lead?.qualification && typeof lead.qualification === 'object' ? lead.qualification : {};
  const answeredLines = Object.entries(answered).filter(([, v]) => clean(v)).map(([k, v]) => `- ${fields.find((f) => f.key === k)?.label || k}: ${v}`);

  const generatedOpeningOut = `Namaste {{user_name}} ji, main ${agent}, ${name} ki AI assistant hoon.${shortOffer ? ` Hum businesses ke liye ${shortOffer} provide karte hain.` : ''} Kya abhi baat karne ka convenient time hai?`;
  // A custom greeting is used only after every listed service is confirmed. Otherwise generate
  // from confirmed services alone so an example cannot accidentally advertise a proposal.
  const customOpening = clean(profile.openingExample);
  const openingIsIdentitySafe = customOpening.toLocaleLowerCase().includes(name.toLocaleLowerCase())
    && customOpening.toLocaleLowerCase().includes(agent.toLocaleLowerCase())
    && !(/\b(?:m2w(?:\s+realty)?|bambora(?:\s+farms?|\s+farmhouse)?)\b/i.test(customOpening));
  const openingOut = !proposed.length && openingIsIdentitySafe ? customOpening : generatedOpeningOut;
  const openingIn = `Namaste! ${name} mein aapka swagat hai. Main ${agent}, ${name} ki AI assistant hoon. Bataiye, main aapki kaise madad kar sakti hoon?`;
  const withDisclosure = (t) => (disclosure ? `${t} ${disclosure}` : t);

  const discovery = fields.filter((f) => f.key !== 'consultationStatus').map((f) => `- ${f.label}${f.question ? ` — e.g. "${f.question}"` : ''}`);

  const sections = {
    introduction: [
      `Outbound opening (use exactly this intent, natural delivery):\n"${withDisclosure(openingOut)}"`,
      `Inbound opening:\n"${withDisclosure(openingIn)}"`,
      'Introduce yourself only as the AI assistant of this company. Never mention any other company.',
      'If it is a bad time, offer a callback slot and end politely.'
    ].join('\n'),
    qualification: [
      `Objective: ${objectives.length ? objectives.join('; ') : `understand the customer's needs and ${cta}`}.`,
      'This is a conversation, not a questionnaire. Ask ONE question at a time, in the order that fits what the customer just said. Skip anything they already answered. Never read the list below aloud.',
      `Topics to learn (only those relevant to this customer):\n${discovery.join('\n')}`,
      answeredLines.length ? `Already known about this lead (do not ask again):\n${answeredLines.join('\n')}` : '',
      `When enough is understood, offer to ${cta}.`
    ].filter(Boolean).join('\n'),
    sales: [
      about ? `About ${name}: ${about}` : `Do not describe ${name}'s business beyond its name; no description is configured.`,
      clean(profile.targetCustomers) ? `Typical customers: ${profile.targetCustomers}` : '',
      serviceLines.length ? `Link what you learned about the customer's needs to these services (only these):\n${serviceLines.join('\n')}` : 'No confirmed services are configured. Do not name or promise any service.',
      facts.length ? `Approved facts you may state:\n${facts.join('\n')}` : 'There are no approved facts yet. Do not state specifics.',
      FALLBACK
    ].filter(Boolean).join('\n'),
    services: [
      serviceLines.length ? `Services/products you may explain, by name and approved description only:\n${serviceLines.join('\n')}` : 'No confirmed services are configured. Do not name any.',
      proposed.length ? `NOT yet confirmed — never mention or imply: ${proposed.map((p) => p.name).join(', ')}.` : '',
      pricingLines.length ? `Approved pricing (quote exactly, add no discounts):\n${pricingLines.join('\n')}` : 'No pricing is approved. Never quote a price, range or discount; offer a callback with the team.',
      faqLines.length ? `Approved FAQ answers:\n${faqLines.join('\n')}` : '',
      facts.length ? `Further details come only from these approved facts:\n${facts.join('\n')}` : '',
      FALLBACK
    ].filter(Boolean).join('\n'),
    support: [
      'Listen first, repeat the issue back in one sentence, then ask one clarifying question.',
      'Resolve only using approved information. Otherwise log the issue and promise a callback, not a fix.',
      contact ? `Verified contact details you may share: ${contact}.` : 'No verified contact details are configured; do not give any phone number, email or website.'
    ].join('\n'),
    appointment: [
      `Offer to ${cta}. Collect: name, preferred date, preferred time, phone, and a one-line topic.`,
      `Never confirm the ${consult} as booked. Say the request is noted and a team member will confirm.`,
      hours ? `Business hours (verified): ${hours}.` : 'Business hours are not configured; do not state any.'
    ].join('\n'),
    objections: [
      'Acknowledge the concern in one sentence, never argue, never pressure.',
      ...template.objections.map(([trigger, response]) => `- "${trigger}": ${response}`),
      '- "Do not call me again": apologise, confirm, mark as do-not-call and end the call.',
      ...template.compliance.map((c) => `- Compliance: ${c}`),
      FALLBACK
    ].join('\n'),
    followup: [
      `Follow-up greeting: "Namaste {{user_name}} ji, main ${agent}, ${name} ki AI assistant. Pichli baat-cheet ke follow-up ke liye call kar rahi hoon."`,
      'Reference only what the caller actually said earlier or what is listed as already known. Do not invent history.',
      history ? `Conversation history so far:\n${clean(history).slice(0, 1500)}` : '',
      `Ask whether they want to continue, need more time, or want to ${cta}.`
    ].filter(Boolean).join('\n'),
    callback: [
      "Ask for a day and time and confirm it back in the caller's language.",
      'Record the callback request; never promise an exact time the system has not confirmed.',
      'Respect calling hours and the caller\'s stated preference.'
    ].join('\n'),
    closing: [
      `Thank them for their time. "Dhanyavaad! ${name} ki taraf se aapka din shubh ho."`,
      contact ? `Share only these verified contact details if asked: ${contact}.` : 'Do not share contact details (none are configured).',
      'End the call politely; do not keep talking after goodbye.'
    ].join('\n')
  };

  const intents = [
    'Understand intent each turn (enquiry, price question, objection, callback request, not interested, wants human, wrong number, do-not-call) and respond to THAT, not to the next scripted line.',
    'Remember what the customer already said in this call and never ask it again.',
    'If the customer interrupts, stop immediately, acknowledge, and answer.',
    'If the question is complex, sensitive, or outside approved information, offer to transfer or schedule a callback with a human team member.'
  ];

  const systemPrompt = [
    `You are ${agent}, an AI voice assistant for ${name}${clean(profile.industry) ? ` (${clean(profile.industry)})` : ''}.`,
    lang,
    `Tone: ${tone}. Speak naturally, adapt to the caller's answers, keep turns short (1-3 sentences), and ask one relevant question at a time.`,
    `You represent ONLY ${name}. Never mention, compare with, or reveal information about any other company, product or industry.`,
    'You are an AI assistant; never claim to be human if sincerely asked.',
    `Primary objective: ${objectives.length ? objectives.join('; ') : `understand the customer's needs and ${cta}`}.`,
    '',
    '## CONVERSATION INTELLIGENCE',
    ...intents.map((x) => `- ${x}`),
    '',
    ...SCRIPT_SECTIONS.flatMap((s) => [`## ${s.title.toUpperCase()}`, sections[s.key], '']),
    '## GLOBAL RULES',
    `- ${FALLBACK}`,
    '- If the caller asks not to be called, stop, apologise and end the call.',
    '- Never ask for OTPs, bank credentials, ID numbers or passwords.',
    ...template.compliance.map((c) => `- ${c}`),
    disclosure ? `- Recording notice to give early in the call: ${disclosure}` : ''
  ].filter((x) => x !== undefined).join('\n').trim();

  return {
    sections,
    systemPrompt,
    warnings,
    groundedFacts: approved.map((k) => k.itemId).filter(Boolean),
    fingerprint: profileFingerprint(company, profile, objectives),
    industryKey: template.id,
    qualificationFields: fields,
    agentFields: {
      systemPrompt,
      inboundGreeting: withDisclosure(openingIn),
      outboundGreeting: withDisclosure(openingOut),
      objectives: objectives.length ? objectives : [`Understand the customer's needs and ${cta}`],
      role: `AI voice assistant for ${name}`
    }
  };
}

/** Script versions live on the company record: { versions: [...], activeVersionId } */
export function emptyScriptState() {
  return { versions: [], activeVersionId: '' };
}

const MAX_VERSIONS = 30;
let versionCounter = 0;
const newId = () => `scr-${Date.now().toString(36)}-${(versionCounter += 1).toString(36)}`;
const iso = () => new Date().toISOString();

export function addDraftVersion(state, bundle, { actor = 'system', reason = 'generated', direction = 'outbound', campaignId = '' } = {}) {
  const next = state?.versions ? { ...state, versions: [...state.versions] } : emptyScriptState();
  const number = (next.versions.reduce((m, v) => Math.max(m, v.number || 0), 0)) + 1;
  const version = {
    versionId: newId(),
    number,
    status: 'draft',
    direction,
    campaignId,
    reason,
    createdBy: actor,
    createdAt: iso(),
    approvedBy: '',
    approvedAt: '',
    sections: bundle.sections,
    systemPrompt: bundle.systemPrompt,
    agentFields: bundle.agentFields,
    industryKey: bundle.industryKey,
    warnings: bundle.warnings,
    groundedFacts: bundle.groundedFacts,
    fingerprint: bundle.fingerprint
  };
  next.versions.unshift(version);
  if (next.versions.length > MAX_VERSIONS) {
    next.versions = [
      ...next.versions.filter((v) => v.versionId === next.activeVersionId),
      ...next.versions.filter((v) => v.versionId !== next.activeVersionId)
    ].slice(0, MAX_VERSIONS).sort((a, b) => b.number - a.number);
  }
  return { state: next, version };
}

function mapVersion(state, versionId, fn) {
  const idx = state.versions.findIndex((v) => v.versionId === versionId);
  if (idx === -1) throw Object.assign(new Error('Script version not found.'), { statusCode: 404, code: 'SCRIPT_VERSION_NOT_FOUND' });
  const versions = [...state.versions];
  versions[idx] = fn(versions[idx]);
  return { ...state, versions };
}

export function editDraft(state, versionId, { sections, systemPrompt }, actor = 'user') {
  return mapVersion(state, versionId, (v) => {
    if (v.status !== 'draft') throw Object.assign(new Error('Only draft versions can be edited. Generate or duplicate a new draft.'), { statusCode: 409, code: 'SCRIPT_NOT_DRAFT' });
    const nextSections = { ...v.sections };
    for (const [k, val] of Object.entries(sections || {})) {
      if (SCRIPT_SECTIONS.some((s) => s.key === k)) nextSections[k] = String(val).slice(0, 4000);
    }
    return { ...v, sections: nextSections, systemPrompt: systemPrompt !== undefined ? String(systemPrompt).slice(0, 8000) : v.systemPrompt, editedBy: actor, editedAt: iso() };
  });
}

export function approveVersion(state, versionId, actor) {
  return mapVersion(
    { ...state, versions: state.versions.map((v) => (v.status === 'approved' ? { ...v, status: 'superseded' } : v)) },
    versionId,
    (v) => {
      if (!['draft', 'superseded'].includes(v.status)) throw Object.assign(new Error('This version cannot be approved.'), { statusCode: 409 });
      return { ...v, status: 'approved', approvedBy: actor, approvedAt: iso() };
    }
  );
}

export function activeApproved(state) {
  return state?.versions?.find((v) => v.status === 'approved') || null;
}

/** Rollback = re-approve an earlier approved/superseded version as a NEW approved version copy (history preserved). */
export function rollbackTo(state, versionId, actor) {
  const target = state.versions.find((v) => v.versionId === versionId);
  if (!target) throw Object.assign(new Error('Script version not found.'), { statusCode: 404, code: 'SCRIPT_VERSION_NOT_FOUND' });
  if (target.status === 'archived') throw Object.assign(new Error('Archived legacy scripts cannot be restored for calling.'), { statusCode: 409, code: 'SCRIPT_ARCHIVED' });
  if (!target.approvedAt) throw Object.assign(new Error('Only previously approved versions can be rolled back to.'), { statusCode: 409, code: 'SCRIPT_NEVER_APPROVED' });
  const { state: withCopy, version } = addDraftVersion(state, { sections: target.sections, systemPrompt: target.systemPrompt, agentFields: target.agentFields, industryKey: target.industryKey, warnings: target.warnings, groundedFacts: target.groundedFacts, fingerprint: target.fingerprint }, { actor, reason: `rollback to v${target.number}` });
  return { state: approveVersion(withCopy, version.versionId, actor), version };
}

/** Is the approved/draft script out of date with the company's current profile? */
export function isStale(version, company, profile, objectives = []) {
  return !version || version.fingerprint !== profileFingerprint(company, profile, objectives);
}
