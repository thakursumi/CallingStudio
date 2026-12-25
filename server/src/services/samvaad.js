import crypto, { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { maskPhoneNumber, normalizePhoneNumber, outboundRecordPhone, phonesMatch } from '../utils/phone.js';
import { optOutFields, storedCallRestriction } from '../utils/contactPermission.js';
import { normalizeUtcIsoTimestamp, parseUtcEpochMs } from '../utils/dateResolution.js';
import { analyzeTranscriptWithSarvam } from './sarvam.js';
import { dispatchN8nWebhook } from './n8n.js';
import { assessOutboundEligibility, outboundError, recordOutboundConsent } from './outboundEligibility.js';
import { generateCallImprovementProposal } from './learning.js';
import { TRANSFER_STATUS_LABELS, assessCallTransferFromPayload } from './callTransfer.js';
import { generateAndPersistCallSummary } from './callSummary.js';
import {
  buildFollowUpOutboundContext,
  canonicalPhoneKey,
  createOrUpdateFollowUpFromTransfer,
  enrichFollowUpTask,
  reconcileFollowUpAfterCall
} from './followUpService.js';
import { currentCompanyId, runForAllCompanies, runInCompany } from '../db/companies.js';
import { isActiveCallStatus, normalizeCallStatus, TERMINAL_CALL_STATUSES } from './callLifecycle.js';
import { executeNativePostCallWorkflows } from './nativeWorkflows.js';
import { resolveCallContext } from './callContext.js';
import { getCompanyQualification, normalizeQualification } from './qualification.js';
import { assertCompanyAgentIdentity, getVerifiedLiveCompanyScript } from './companyAgentIdentity.js';
import { assertWorkspaceOperation } from './platformPolicy.js';
import { providerConfigForStore } from './customerAccounts.js';
import { getCurrentPublishedCompanyScript, isCompanyScriptVerifiedInWorkspace, isVerifiedPublishedCompanyVersion } from './publishedCompanyScript.js';
import { getTelephonyStatus } from './telephony.js';
import { classifySarvamProviderError } from '../utils/sarvamErrors.js';

const SARVAM_APP_AUTHORING_BASE = 'https://apps.sarvam.ai/api/app-authoring/v1';
const SARVAM_OUTBOUNDS_BASE = 'https://apps.sarvam.ai/api/outbounds/v1';
const SARVAM_ANALYTICS_BASE = 'https://apps.sarvam.ai/api/analytics/v1';

// In-memory replay nonce guard scoped per process within SAMVAAD_REPLAY_WINDOW_SECONDS
const seenWebhookNonces = new Map();

export function authorizedSarvamPhone(config = {}) {
  return String(config.sarvamAgentPhoneNumber || config.telephonyCallerId || config.samvaadPhoneNumber || '').trim();
}

function pruneReplayNonces(windowMs) {
  const now = Date.now();
  if (seenWebhookNonces.size < 200) return;
  for (const [key, exp] of seenWebhookNonces.entries()) {
    if (exp <= now) seenWebhookNonces.delete(key);
  }
}

export function constantTimeMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided.trim(), 'utf8');
  const b = Buffer.from(expected.trim(), 'utf8');
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyHmacSignature(rawBody, providedSignature, secret) {
  if (typeof providedSignature !== 'string' || !providedSignature.trim() || !secret) return false;
  const hexDigest = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const candidate = providedSignature.trim().toLowerCase();
  return (
    constantTimeMatch(candidate, `sha256=${hexDigest}`) ||
    constantTimeMatch(candidate, hexDigest)
  );
}

export function verifySarvamWebhookSignature(rawBody, timestamp, providedSignature, secret) {
  if (typeof providedSignature !== 'string' || !providedSignature.trim() || !timestamp || !secret) return false;
  const hexDigest = crypto.createHmac('sha256', secret)
    .update(`${String(timestamp)}.`)
    .update(rawBody)
    .digest('hex');
  const candidate = providedSignature.trim().toLowerCase();
  return constantTimeMatch(candidate, `sha256=${hexDigest}`) || constantTimeMatch(candidate, hexDigest);
}

/**
 * Authenticates inbound Samvaad webhooks exclusively via server headers / HMAC secret.
 * Never trusts client-supplied body fields to authenticate requests.
 */
export function authenticateSamvaadWebhook(req, config) {
  const secret = config.samvaadWebhookSecret;
  if (!secret) {
    return {
      ok: false,
      statusCode: 503,
      error: 'SAMVAAD_WEBHOOK_SECRET is not configured on the server.'
    };
  }

  const authHeader = String(req.headers.authorization || '').trim();
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  const headerToken = String(
    req.headers['x-samvaad-secret'] ||
    req.headers['x-webhook-secret'] ||
    req.headers['x-api-key'] ||
    bearerToken ||
    ''
  ).trim();

  const sigHeader = String(req.headers['sarvam-signature'] || req.headers['x-samvaad-signature'] || req.headers['x-webhook-signature'] || '').trim();
  const tsHeader = String(req.headers['sarvam-timestamp'] || req.headers['x-samvaad-timestamp'] || req.headers['x-webhook-timestamp'] || '').trim();
  const rawBody = req.rawBody ?? JSON.stringify(req.body || {});

  let authMatched = false;
  if (headerToken && constantTimeMatch(headerToken, secret)) {
    authMatched = true;
  } else if (
    sigHeader && tsHeader && req.headers['sarvam-signature'] &&
    verifySarvamWebhookSignature(rawBody, tsHeader, sigHeader, secret)
  ) {
    authMatched = true;
  } else if (sigHeader && verifyHmacSignature(rawBody, sigHeader, secret)) {
    authMatched = true;
  }

  if (!authMatched) {
    return {
      ok: false,
      statusCode: 401,
      error: 'Unauthorized Samvaad webhook request.'
    };
  }

  // Optional timestamp & nonce replay check when signed/timestamped headers are sent
  const windowMs = (config.samvaadReplayWindowSeconds || 300) * 1000;
  if (tsHeader) {
    const parsedMs = /^\d+$/.test(tsHeader)
      ? (tsHeader.length <= 10 ? Number(tsHeader) * 1000 : Number(tsHeader))
      : Date.parse(tsHeader);
    if (!Number.isFinite(parsedMs)) {
      return { ok: false, statusCode: 401, error: 'Invalid webhook replay timestamp header.' };
    }
    const ageMs = Date.now() - parsedMs;
    if (ageMs > windowMs || ageMs < -60_000) {
      return { ok: false, statusCode: 401, error: 'Stale or expired Samvaad webhook timestamp.' };
    }
  }

  const nonceHeader = String(req.headers['x-samvaad-nonce'] || req.headers['x-webhook-nonce'] || '').trim();
  if (nonceHeader) {
    pruneReplayNonces(windowMs);
    if (seenWebhookNonces.has(nonceHeader)) {
      return { ok: false, statusCode: 409, error: 'Replayed Samvaad webhook nonce.' };
    }
    seenWebhookNonces.set(nonceHeader, Date.now() + windowMs);
  }

  return { ok: true };
}

export function validateSamvaadIdentity(payload, config) {
  if (payload.app_id && config.samvaadExpectedAppId && payload.app_id !== config.samvaadExpectedAppId) {
    return {
      ok: false,
      statusCode: 403,
      error: `Unexpected app_id (${payload.app_id}). Expected configured Sarvam Samvaad App ID.`
    };
  }
  if (payload.deployment_id && config.samvaadExpectedDeploymentId && payload.deployment_id !== config.samvaadExpectedDeploymentId) {
    return {
      ok: false,
      statusCode: 403,
      error: `Unexpected deployment_id (${payload.deployment_id}). Expected configured Sarvam Samvaad Deployment ID.`
    };
  }
  const agentPhone = String(
    payload.agent_phone_number ||
    payload.channel_info?.agent_phone_number ||
    payload.channel_info?.from_number ||
    ''
  ).trim();
  const expectedPhone = authorizedSarvamPhone(config);
  if (agentPhone && (!expectedPhone || !phonesMatch(agentPhone, expectedPhone))) {
    return {
      ok: false,
      statusCode: 403,
      error: expectedPhone
        ? `Unexpected agent_phone_number (${agentPhone}). Only the number authorized for this customer account is accepted.`
        : 'This customer account has no verified Sarvam calling number configured.'
    };
  }
  return { ok: true };
}

export function authenticateCrmLookup(req, config) {
  const expected = config.crmLookupToken;
  if (!expected) {
    return {
      ok: false,
      statusCode: 503,
      error: 'CRM_LOOKUP_TOKEN is not configured on the server.'
    };
  }
  const authHeader = String(req.headers.authorization || '').trim();
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  const apiKey = String(req.headers['x-api-key'] || req.headers['x-crm-token'] || bearerToken || '').trim();

  if (!apiKey || !constantTimeMatch(apiKey, expected)) {
    return {
      ok: false,
      statusCode: 401,
      error: 'Unauthorized CRM lookup request.'
    };
  }
  return { ok: true };
}

export function normalizeSamvaadTranscript(rawTranscript, defaultTimestamp = '') {
  const ts = normalizeUtcIsoTimestamp(defaultTimestamp, new Date().toISOString());
  if (typeof rawTranscript === 'string') {
    const trimmed = rawTranscript.trim();
    if (!trimmed) return { turns: [], rawTurns: [], fullText: '' };
    const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const turns = lines.map((line) => {
      const lower = line.toLowerCase();
      const speaker = lower.startsWith('ai') || lower.startsWith('agent') || lower.startsWith('assistant')
        ? 'assistant'
        : lower.startsWith('system')
          ? 'system'
          : 'user';
      return { speaker, text: line.replace(/^(ai agent|assistant|agent|customer|caller|user|system)\s*:\s*/i, ''), timestamp: ts, language: '' };
    });
    return { turns, rawTurns: turns, fullText: trimmed };
  }

  if (!Array.isArray(rawTranscript)) {
    return { turns: [], rawTurns: [], fullText: '' };
  }

  const turns = [];
  const rawTurns = [];

  for (const entry of rawTranscript) {
    if (!entry || typeof entry !== 'object') continue;
    const rawRole = String(entry.role || entry.speaker || 'user').toLowerCase();
    const speaker = rawRole === 'agent' || rawRole === 'assistant' || rawRole === 'bot' || rawRole === 'ai'
      ? 'assistant'
      : rawRole === 'system'
        ? 'system'
        : 'user';

    const text = String(entry.indic_text || entry.en_text || entry.text || entry.content || '').trim();
    if (!text) continue;

    const timestamp = normalizeUtcIsoTimestamp(entry.timestamp, ts) || String(entry.timestamp || ts);
    turns.push({
      speaker,
      text,
      timestamp,
      language: entry.indic_text ? 'indic' : ''
    });
    rawTurns.push({
      role: rawRole,
      speaker,
      text,
      en_text: typeof entry.en_text === 'string' ? entry.en_text.trim() : '',
      indic_text: typeof entry.indic_text === 'string' ? entry.indic_text.trim() : '',
      timestamp
    });
  }

  const fullText = turns
    .map((t) => `${t.speaker === 'assistant' ? 'AI Agent' : t.speaker === 'system' ? 'System' : 'Customer'}: ${t.text}`)
    .join('\n');

  return { turns, rawTurns, fullText };
}

const IGNORED_VAR_VALUES = new Set(['none', 'n/a', 'na', 'null', 'undefined', '-', 'nil']);

const DEFAULT_SARVAM_SENTINELS = new Set([
  'NO_JOB_ID',
  'NO_INTERACTION_ID',
  'NO_FAILURE_REASON',
  'NO_USER_ID',
  'NO_END_REASON',
  'NO_CAMPAIGN_ID',
  'NO_COHORT_ID',
  'NONE',
  'NULL'
]);

function cleanSarvamSentinel(value, extraSentinels = []) {
  const str = String(value ?? '').trim();
  if (!str) return '';
  const upper = str.toUpperCase();
  if (DEFAULT_SARVAM_SENTINELS.has(upper) || extraSentinels.includes(upper)) return '';
  return str;
}

function readVarString(vars, keys) {
  for (const key of keys) {
    const val = vars?.[key];
    if (typeof val === 'string' && val.trim() && !IGNORED_VAR_VALUES.has(val.trim().toLowerCase())) {
      return val.trim();
    }
  }
  return '';
}

function readVarBool(vars, keys) {
  for (const key of keys) {
    const val = vars?.[key];
    if (val === true || val === 'true' || val === 'yes' || val === '1') return true;
    if (val === false || val === 'false' || val === 'no' || val === '0') return false;
  }
  return undefined;
}

function readVarArray(vars, keys) {
  for (const key of keys) {
    const val = vars?.[key];
    if (Array.isArray(val)) {
      return val
        .map((x) => String(x || '').trim())
        .filter((x) => x && !IGNORED_VAR_VALUES.has(x.toLowerCase()));
    }
    if (typeof val === 'string' && val.trim()) {
      return val
        .split(/[;|,]/)
        .map((x) => x.trim())
        .filter((x) => x && !IGNORED_VAR_VALUES.has(x.toLowerCase()));
    }
  }
  return [];
}

function parseClassification(raw) {
  const upper = String(raw || '').trim().toUpperCase().replace(/\s+/g, '_');
  const allowed = ['HOT', 'WARM', 'COLD', 'NOT_INTERESTED', 'DO_NOT_CALL', 'NEEDS_HUMAN', 'UNKNOWN'];
  return allowed.includes(upper) ? upper : 'UNKNOWN';
}

function customerOptOutInTranscript(transcript) {
  const customerRole = /^(?:customer|caller|user|human)$/i;
  const text = Array.isArray(transcript)
    ? transcript.filter((turn) => customerRole.test(turn?.role || turn?.speaker || ''))
        .map((turn) => [turn.indic_text, turn.en_text, turn.text || turn.content].filter(Boolean).join(' '))
        .join('\n')
    : String(transcript || '').split(/\r?\n/)
        .filter((line) => /^(?:customer|caller|user|human)\s*:/i.test(line.trim()))
        .join('\n');
  return /\b(?:do not call|don['’]t call|mat call|call mat|(?:phone|fon) mat|number hatao|remove my number|stop calling)\b|(?:फोन|फ़ोन|कॉल)\s+(?:फिर\s+|दोबारा\s+)?मत|मत\s+(?:फोन|फ़ोन|कॉल)/i.test(text);
}

function heuristicTranscriptSignals(fullText = '', transcript) {
  const lower = fullText.toLowerCase();
  const doNotCall = customerOptOutInTranscript(transcript);
  const appointmentRequested = /(appointment|consultation|demo|meeting|book.*slot|schedule.*(?:call|meeting|demo))/.test(lower);
  const callbackRequested = /(call back|callback|baad mein call|wapas call|evening mein call)/.test(lower);
  const whatsappConsent = /(whatsapp.*(?:bhej|send|kar)|haan whatsapp|yes.*whatsapp)/.test(lower);
  const recordingConsent = /(recording.*(?:theek|ok|yes|haan)|consent.*record)/.test(lower);

  const objections = [];
  if (/(mahanga|expensive|budget se zyada|price high|costly|too expensive)/.test(lower)) objections.push('Price / budget concern');
  if (/(busy|baad mein|not right now|abhi time nahi)/.test(lower)) objections.push('Timing / busy right now');
  if (/(already have|pehle se|existing agency|existing vendor|using another)/.test(lower)) objections.push('Already using another provider');

  let classification = 'WARM';
  if (doNotCall) classification = 'DO_NOT_CALL';
  else if (appointmentRequested) classification = 'HOT';

  return {
    doNotCall,
    siteVisitRequested: appointmentRequested,
    callbackRequested,
    whatsappConsent: doNotCall ? false : whatsappConsent,
    recordingConsent,
    objections,
    classification
  };
}

export async function extractSamvaadInsights({ config, payload, fullText, callId, store = null }) {
  config = await providerConfigForStore(store, config);
  const vars = {
    ...(payload.output_agent_variables || {}),
    ...(payload.final_agent_variables || {})
  };
  const direction = payload.direction ||
    (String(vars.call_direction || payload.metadata?.direction || '').toLowerCase() === 'outbound' ? 'outbound' : 'inbound');

  const heuristic = heuristicTranscriptSignals(fullText, payload.interaction_transcript || fullText);
  const qualCtx = getCompanyQualification({ store });
  const legacyCommercialEnabled = qualCtx.legacyCommercialEnabled;

  let aiAnalysis = null;
  if (fullText && fullText.length >= 12 && config.sarvamApiKey) {
    try {
      aiAnalysis = await analyzeTranscriptWithSarvam({
        apiKey: config.sarvamApiKey,
        model: config.sarvamAnalysisModel,
        transcript: fullText,
        direction,
        call_id: callId,
        duration_seconds: Number(payload.duration) || 0,
        from_number: payload.user_phone_number,
        to_number: payload.agent_phone_number || '',
        qualificationFields: qualCtx.fields,
        companyName: qualCtx.companyName,
        industry: qualCtx.industry
      });
    } catch {
      // Never lose live Samvaad webhook data if Sarvam Chat analysis temporarily errors
    }
  }

  const varName = readVarString(vars, ['customer_name', 'caller_name', 'user_name', 'name', 'lead_name']);
  const varBudget = legacyCommercialEnabled ? readVarString(vars, ['budget', 'budget_range', 'budget_interest', 'price_budget']) : '';
  const varCustomerCity = readVarString(vars, ['customer_location', 'customer_city', 'caller_city', 'city']);
  const varPropertyLocation = legacyCommercialEnabled ? readVarString(vars, ['preferred_property_location', 'preferred_location', 'property_location']) : '';
  const varProperty = legacyCommercialEnabled ? readVarString(vars, ['property_type', 'preferred_property', 'property_interest', 'purpose']) : '';
  const varPlotSize = legacyCommercialEnabled ? readVarString(vars, ['required_plot_size', 'plot_size', 'area_required']) : '';
  const varBuyingPurpose = legacyCommercialEnabled ? readVarString(vars, ['buying_purpose', 'purpose']) : '';
  const varRateQuoted = legacyCommercialEnabled ? readVarString(vars, ['rate_quoted', 'quoted_rate']) : '';
  const varRateUnit = legacyCommercialEnabled ? readVarString(vars, ['rate_unit']) : '';
  const varPurchaseTimeline = legacyCommercialEnabled ? readVarString(vars, ['purchase_timeline', 'timeline']) : '';
  const varReferralSource = legacyCommercialEnabled ? readVarString(vars, ['referral_source', 'lead_source_detail']) : '';
  const varReferredBy = legacyCommercialEnabled ? readVarString(vars, ['referred_by', 'referrer_name']) : '';
  const varPropertyRefId = legacyCommercialEnabled ? readVarString(vars, ['property_reference_id', 'plot_code', 'listing_ref']) : '';
  const varSummary = readVarString(vars, ['summary', 'call_summary', 'notes']);
  const varNextAction = readVarString(vars, ['next_action', 'followup_action']);
  const varClassification = parseClassification(readVarString(vars, ['lead_disposition', 'interest_level', 'classification', 'lead_status', 'lead_temperature']));
  const varVisitTime = readVarString(vars, legacyCommercialEnabled
    ? ['preferred_appointment_time', 'appointment_time', 'preferred_visit_time', 'visit_time', 'site_visit_time']
    : ['preferred_appointment_time', 'appointment_time']);
  const varCallbackTime = readVarString(vars, ['preferred_callback_time', 'callback_time']);
  const varObjections = readVarArray(vars, ['objections', 'concerns']);
  const varRequests = readVarArray(vars, ['requests', 'previous_requests', 'customer_requests', 'customer_questions']);

  const varDnc = readVarBool(vars, ['do_not_call', 'dnc', 'opt_out']);
  const varVisitReq = readVarBool(vars, legacyCommercialEnabled
    ? ['appointment_requested', 'consultation_requested', 'wants_appointment', 'site_visit_requested', 'wants_site_visit']
    : ['appointment_requested', 'consultation_requested', 'wants_appointment']);
  const varCallbackReq = readVarBool(vars, ['callback_requested', 'wants_callback']);
  const varBrochureReq = readVarBool(vars, ['brochure_requested', 'wants_brochure']);
  const varWhatsapp = readVarBool(vars, ['whatsapp_consent', 'whatsapp_opt_in']);
  const varRecordingConsent = payload.recording_consent ?? readVarBool(vars, ['recording_consent', 'call_recording_consent']);

  const classification = varDnc === true || aiAnalysis?.interest_level === 'DO_NOT_CALL' || heuristic.doNotCall
    ? 'DO_NOT_CALL'
    : (varClassification !== 'UNKNOWN'
        ? varClassification
        : (aiAnalysis?.interest_level && aiAnalysis.interest_level !== 'UNKNOWN'
            ? aiAnalysis.interest_level
            : heuristic.classification));

  const doNotCall = classification === 'DO_NOT_CALL';
  const siteVisitRequested = Boolean((varVisitReq ?? aiAnalysis?.appointment_requested ?? (legacyCommercialEnabled ? aiAnalysis?.site_visit_requested : undefined) ?? heuristic.siteVisitRequested) && !doNotCall);
  const callbackRequested = Boolean(((varCallbackReq ?? aiAnalysis?.callback_requested ?? heuristic.callbackRequested) || classification === 'NEEDS_HUMAN') && !doNotCall);
  const brochureRequested = Boolean((varBrochureReq ?? aiAnalysis?.brochure_requested) && !doNotCall);
  const whatsappConsent = doNotCall ? false : Boolean(varWhatsapp ?? aiAnalysis?.whatsapp_consent ?? heuristic.whatsappConsent);
  const recordingConsent = Boolean(varRecordingConsent ?? aiAnalysis?.recording_consent ?? heuristic.recordingConsent);

  const mergedObjections = [...new Set([
    ...varObjections,
    ...(aiAnalysis?.objections || []),
    ...(aiAnalysis ? [] : heuristic.objections)
  ])];

  const mergedRequests = [...new Set([
    ...varRequests,
    ...(aiAnalysis?.previous_requests || []),
    ...(siteVisitRequested ? [`Appointment / consultation requested${varVisitTime || aiAnalysis?.preferred_visit_time ? ` (${varVisitTime || aiAnalysis?.preferred_visit_time})` : ''}`] : []),
    ...(callbackRequested ? [`Callback requested${varCallbackTime || aiAnalysis?.preferred_callback_time ? ` (${varCallbackTime || aiAnalysis?.preferred_callback_time})` : ''}`] : [])
  ])];

  const resolvedPropertyLocation = legacyCommercialEnabled
    ? (aiAnalysis?.preferred_property_location || aiAnalysis?.preferred_location || varPropertyLocation || null)
    : null;
  const variableQualification = Object.fromEntries(qualCtx.fields.map((field) => {
    const snakeKey = field.key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    const value = [field.key, snakeKey, `qualification_${snakeKey}`]
      .map((key) => vars?.[key])
      .find((candidate) => ['string', 'number', 'boolean'].includes(typeof candidate) && String(candidate).trim());
    return [field.key, value === undefined ? '' : String(value).trim()];
  }).filter(([, value]) => value));
  const qualification = normalizeQualification(qualCtx.fields, { ...variableQualification, ...(aiAnalysis?.qualification || {}) });

  const mergedAnalysis = {
    business: qualCtx.companyName || 'the company',
    project: '',
    industry: qualCtx.industry || '',
    legacy_commercial_fields_enabled: legacyCommercialEnabled,
    qualification,
    call_id: callId,
    interaction_id: payload.interaction_id,
    direction,
    from_number: payload.user_phone_number,
    to_number: payload.agent_phone_number || '',
    duration_seconds: Math.max(0, Number(payload.duration) || 0),
    customer_name: aiAnalysis?.customer_name || varName || null,
    customer_location: aiAnalysis?.customer_location || varCustomerCity || null,
    preferred_location: resolvedPropertyLocation,
    preferred_property_location: resolvedPropertyLocation,
    existing_or_new_customer: aiAnalysis?.existing_or_new_customer || 'unknown',
    preferred_language: aiAnalysis?.preferred_language || null,
    intent: aiAnalysis?.intent || (siteVisitRequested ? 'consultation' : 'general'),
    purpose: legacyCommercialEnabled ? (aiAnalysis?.purpose || 'unknown') : 'unknown',
    buying_purpose: legacyCommercialEnabled ? (aiAnalysis?.buying_purpose || varBuyingPurpose || 'not_discussed') : 'not_discussed',
    budget: legacyCommercialEnabled ? (aiAnalysis?.budget || varBudget || null) : null,
    rate_quoted: aiAnalysis?.rate_quoted || varRateQuoted || null,
    rate_unit: aiAnalysis?.rate_unit || varRateUnit || null,
    rate_source: aiAnalysis?.rate_source || null,
    preferred_property: legacyCommercialEnabled ? (aiAnalysis?.preferred_property || varProperty || null) : null,
    property_type: legacyCommercialEnabled ? (aiAnalysis?.property_type || aiAnalysis?.preferred_property || varProperty || null) : null,
    required_plot_size: legacyCommercialEnabled ? (aiAnalysis?.required_plot_size || varPlotSize || null) : null,
    purchase_timeline: legacyCommercialEnabled ? (aiAnalysis?.purchase_timeline || varPurchaseTimeline || null) : null,
    referral_source: legacyCommercialEnabled ? (aiAnalysis?.referral_source || varReferralSource || null) : null,
    referred_by: legacyCommercialEnabled ? (aiAnalysis?.referred_by || varReferredBy || null) : null,
    property_reference_id: legacyCommercialEnabled ? (aiAnalysis?.property_reference_id || varPropertyRefId || null) : null,
    amenities_requested: legacyCommercialEnabled ? (aiAnalysis?.amenities_requested || []) : [],
    questions_asked: aiAnalysis?.questions_asked || [],
    objections: mergedObjections,
    previous_requests: mergedRequests,
    interest_level: classification,
    sentiment: aiAnalysis?.sentiment || 'Unavailable',
    call_outcome: aiAnalysis?.call_outcome || null,
    appointment_requested: siteVisitRequested,
    site_visit_requested: legacyCommercialEnabled ? siteVisitRequested : false,
    // Always false: AI/webhook NEVER confirms a site visit booking without human coordination
    site_visit_confirmed: false,
    preferred_appointment_time: varVisitTime || aiAnalysis?.preferred_appointment_time || null,
    preferred_visit_time: legacyCommercialEnabled ? (varVisitTime || aiAnalysis?.preferred_visit_time || null) : null,
    callback_requested: callbackRequested,
    preferred_callback_time: varCallbackTime || aiAnalysis?.preferred_callback_time || null,
    whatsapp_consent: whatsappConsent,
    recording_consent: recordingConsent,
    brochure_requested: brochureRequested,
    human_followup_required: Boolean(aiAnalysis?.human_followup_required || callbackRequested || siteVisitRequested || brochureRequested || mergedObjections.length > 0),
    do_not_call: doNotCall,
    summary: aiAnalysis?.summary || varSummary || (fullText ? `Samvaad ${direction} call captured (${Math.round(Number(payload.duration) || 0)}s).` : 'Samvaad call webhook captured with no transcript turns.'),
    next_action: aiAnalysis?.next_action || varNextAction || (siteVisitRequested ? 'Team member confirm appointment or consultation time' : 'Human review and follow-up'),
    next_actions: aiAnalysis?.next_actions || [],
    pending_team_actions: aiAnalysis?.pending_team_actions || [],
    status: aiAnalysis ? 'samvaad_ai_extracted' : 'samvaad_variables_extracted',
    created_at: new Date().toISOString()
  };

  return {
    direction,
    classification,
    doNotCall,
    whatsappConsent,
    recordingConsent,
    siteVisitRequested,
    callbackRequested,
    objections: mergedObjections,
    requests: mergedRequests,
    analysis: mergedAnalysis
  };
}

function safeRecordingFilename(interactionId, callId) {
  const safeBase = String(interactionId || callId)
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 120);
  return `${safeBase || callId}.wav`;
}

export async function storeRecordingAudio({ config, store, callId, interactionId, customerId, consentGranted, audioBuffer, mimeType = 'audio/wav', durationSeconds = 0, source = 'sarvam_analytics' }) {
  if (!audioBuffer || !audioBuffer.byteLength) {
    return store.upsertRecording({
      callId,
      interactionId,
      customerId,
      source,
      mimeType,
      sizeBytes: 0,
      durationSeconds,
      consentGranted: Boolean(consentGranted),
      consentBasis: consentGranted ? 'Verified recording consent' : 'Awaiting recording consent',
      status: 'unavailable',
      fetchedAt: new Date().toISOString(),
      isSample: false
    });
  }

  const dir = path.resolve(config.recordingsDir);
  await fs.mkdir(dir, { recursive: true });
  const filename = safeRecordingFilename(interactionId, callId);
  const fullPath = path.join(dir, path.basename(filename));
  await fs.writeFile(fullPath, Buffer.from(audioBuffer));

  return store.upsertRecording({
    callId,
    interactionId,
    customerId,
    source,
    storagePath: path.basename(filename),
    mimeType,
    sizeBytes: audioBuffer.byteLength,
    durationSeconds,
    consentGranted: Boolean(consentGranted),
    consentBasis: consentGranted ? 'Explicit consent or compliance setting enabled' : 'Stored under policy',
    status: 'stored',
    lastError: '',
    fetchedAt: new Date().toISOString(),
    isSample: false
  });
}

function getAnalyticsUrl({ orgId, workspaceId, appId, suffix }) {
  return `${SARVAM_ANALYTICS_BASE}/${encodeURIComponent(orgId)}/${encodeURIComponent(workspaceId)}/${encodeURIComponent(appId)}${suffix}`;
}

export function resolveAnalyticsWindow(startDatetime, endDatetime, daysBack = 30) {
  const endMs = endDatetime ? Date.parse(endDatetime) : Date.now();
  const safeEnd = Number.isFinite(endMs) ? new Date(endMs) : new Date();
  const startMs = startDatetime ? Date.parse(startDatetime) : (safeEnd.getTime() - daysBack * 86_400_000);
  const safeStart = Number.isFinite(startMs) ? new Date(startMs) : new Date(safeEnd.getTime() - daysBack * 86_400_000);
  return {
    startIso: safeStart.toISOString(),
    endIso: safeEnd.toISOString()
  };
}

export function normalizeSarvamForwardedCallsPayload(source = {}) {
  const rawList = Array.isArray(source.forwarded_calls)
    ? source.forwarded_calls.filter((entry) => entry && typeof entry === 'object')
    : [];
  const primaryFwd = rawList.find((entry) => /connect|answer|bridge|success|completed/i.test(String(entry?.status || '')))
    || rawList[0]
    || null;
  const existingFwdObj = source.forwarded_call && typeof source.forwarded_call === 'object'
    ? source.forwarded_call
    : null;

  const synthesizedFwd = primaryFwd
    ? {
        ...primaryFwd,
        status: cleanSarvamSentinel(primaryFwd.status) || '',
        connected: /connect|answer|bridge|success|completed/i.test(String(primaryFwd.status || '')),
        transfer_type: cleanSarvamSentinel(primaryFwd.transfer_type) || 'blind',
        destination_phone: String(primaryFwd.forwarded_to?.value || primaryFwd.destination_phone || primaryFwd.phone_number || '').trim(),
        duration_seconds: Number(primaryFwd.duration_in_seconds ?? primaryFwd.duration_seconds ?? 0) || 0,
        initiated_at: primaryFwd.initiated_at ? normalizeUtcIsoTimestamp(primaryFwd.initiated_at, '') : '',
        started_at: primaryFwd.started_at ? normalizeUtcIsoTimestamp(primaryFwd.started_at, '') : '',
        ended_at: primaryFwd.ended_at ? normalizeUtcIsoTimestamp(primaryFwd.ended_at, '') : '',
        hangup_cause: cleanSarvamSentinel(primaryFwd.hangup_cause) || '',
        hangup_source: cleanSarvamSentinel(primaryFwd.hangup_source) || '',
        has_recording: Boolean(primaryFwd.has_recording),
        recording_url: cleanSarvamSentinel(primaryFwd.recording_url) || ''
      }
    : null;

  const normalizedFwd = existingFwdObj
    ? (synthesizedFwd ? { ...synthesizedFwd, ...existingFwdObj } : existingFwdObj)
    : synthesizedFwd;

  const resolvedTransferStatus =
    cleanSarvamSentinel(source.transfer_status) ||
    cleanSarvamSentinel(normalizedFwd?.status) ||
    cleanSarvamSentinel(primaryFwd?.status) ||
    undefined;

  return {
    forwardedCalls: rawList,
    forwardedCall: normalizedFwd || undefined,
    transferStatus: resolvedTransferStatus
  };
}

export function mapSarvamAnalyticsItem(item = {}, { appId = '', expectedDeploymentId = '', fallbackDirection = 'inbound', isAttempt = false } = {}) {
  const rawInteractionId = isAttempt ? item.interaction_id : (item.interaction_id || item.id);
  const interactionId = cleanSarvamSentinel(rawInteractionId);
  const attemptId = cleanSarvamSentinel(item.attempt_id) ||
    cleanSarvamSentinel(item.job_id) ||
    (isAttempt ? cleanSarvamSentinel(item.id) : '') ||
    undefined;
  const failureReason = cleanSarvamSentinel(item.failure_reason);
  const vars = item.final_agent_variables || item.agent_variables || null;
  const outputVars = item.output_agent_variables || item.agent_variables || null;
  const rawTranscript = item.interaction_transcript || item.original_transcript || item.transcript || item.messages || null;
  const rawDirection = String(item.direction || item.channel_direction || fallbackDirection || 'inbound').toLowerCase();
  const direction = rawDirection.includes('outbound') ? 'outbound' : 'inbound';
  const isDebugCall = item.is_debug_call === 1 || item.is_debug_call === true || String(item.is_debug_call || '').toLowerCase() === 'true';

  const channelInfo = {
    ...(item.channel_info && typeof item.channel_info === 'object' ? item.channel_info : {}),
    ...(cleanSarvamSentinel(item.connectivity_status, ['NONE', 'NULL', 'UNKNOWN']) ? { connectivity_status: item.connectivity_status } : {}),
    ...(cleanSarvamSentinel(item.ended_by) ? { ended_by: item.ended_by } : {}),
    ...(cleanSarvamSentinel(item.channel_provider) ? { channel_provider: item.channel_provider } : {}),
    ...(cleanSarvamSentinel(item.language_name, ['NONE', 'NULL', 'UNKNOWN']) ? { language_name: item.language_name } : {}),
    ...(item.user_contact_masked ? { user_contact_masked: item.user_contact_masked } : {}),
    ...(item.average_agent_response_time_in_seconds !== undefined && item.average_agent_response_time_in_seconds !== null
      ? { avg_agent_response_time_s: Number(item.average_agent_response_time_in_seconds) }
      : {}),
    is_debug_call: isDebugCall
  };

  const resolvedStatus = cleanSarvamSentinel(item.status, ['NONE', 'NULL', 'UNKNOWN']) ||
    cleanSarvamSentinel(item.connectivity_status, ['NONE', 'NULL', 'UNKNOWN']);
  const rawAudioUrl = String(item.recording_url || item.audio_url || '').trim();
  const safeAudioUrl = rawAudioUrl && !rawAudioUrl.includes('NO_INTERACTION_ID') && interactionId ? rawAudioUrl : '';
  const rawUserPhone = cleanSarvamSentinel(
    item.user_phone_number || item.user_contact || item.to_phone_number || item.caller_phone || item.phone_number
  );

  const parentInteractionId = cleanSarvamSentinel(
    item.parent_interaction_id || item.forwarded_from_interaction_id || item.source_interaction_id
  );
  const isForwardedCall = Boolean(
    item.is_forwarded_call ||
    item.forwarded_call === true ||
    parentInteractionId ||
    String(item.interaction_type || '').toLowerCase() === 'forwarded'
  );
  const resolvedEndedBy = cleanSarvamSentinel(item.ended_by);
  const resolvedEndReason = cleanSarvamSentinel(item.end_reason || item.termination_reason);
  const normalizedForwarding = normalizeSarvamForwardedCallsPayload(item);

  return {
    interactionId,
    attemptId,
    isDebugCall,
    isForwardedCall,
    parentInteractionId,
    rawTranscript,
    payload: {
      app_id: item.app_id || appId,
      app_version: item.app_version,
      deployment_id: item.deployment_id || expectedDeploymentId || (isDebugCall ? 'studio_debug' : 'analytics_sync'),
      interaction_id: interactionId || undefined,
      parent_interaction_id: parentInteractionId || undefined,
      is_forwarded_call: isForwardedCall || undefined,
      attempt_id: attemptId,
      status: resolvedStatus,
      connectivity_status: cleanSarvamSentinel(item.connectivity_status, ['NONE', 'NULL', 'UNKNOWN']) || undefined,
      ended_by: resolvedEndedBy || undefined,
      end_reason: resolvedEndReason || undefined,
      failure_reason: failureReason || null,
      transfer_status: normalizedForwarding.transferStatus,
      forwarded_call: normalizedForwarding.forwardedCall || (item.forwarded_call === true ? true : undefined),
      forwarded_calls: normalizedForwarding.forwardedCalls.length ? normalizedForwarding.forwardedCalls : undefined,
      user_phone_number: rawUserPhone || '',
      agent_phone_number: item.agent_phone_number || item.bot_contact_identifier || '',
      duration: Number(item.duration ?? item.duration_in_seconds ?? item.duration_seconds ?? 0),
      interaction_transcript: rawTranscript || [],
      final_agent_variables: vars,
      output_agent_variables: outputVars,
      channel_info: channelInfo,
      recording_url: safeAudioUrl,
      start_datetime: normalizeUtcIsoTimestamp(
        isAttempt ? (item.start_datetime || item.attempted_at || item.created_at) : (item.start_datetime || item.attempted_at || item.created_at),
        ''
      ),
      end_datetime: item.end_datetime
        ? normalizeUtcIsoTimestamp(item.end_datetime, '')
        : (isAttempt ? '' : normalizeUtcIsoTimestamp(item.updated_at || '', '')),
      answered_at: cleanSarvamSentinel(item.answered_at || item.connected_at)
        ? normalizeUtcIsoTimestamp(item.answered_at || item.connected_at, '')
        : undefined,
      direction,
      recording_consent: typeof item.recording_consent === 'boolean' ? item.recording_consent : undefined,
      metadata: item.metadata || null
    }
  };
}

export async function fetchSamvaadInteractions({
  apiKey,
  orgId,
  workspaceId,
  appId,
  startDatetime,
  endDatetime,
  limit = 25,
  offset = 0,
  includeTranscript = true,
  includeForwardedCalls = true,
  forwardedOnly = false
}) {
  const { startIso, endIso } = resolveAnalyticsWindow(startDatetime, endDatetime, 30);
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
    include_transcript: String(Boolean(includeTranscript)),
    include_forwarded_calls: String(Boolean(includeForwardedCalls)),
    start_datetime: startIso,
    end_datetime: endIso
  });
  if (forwardedOnly) {
    params.set('forwarded_only', 'true');
  }

  const url = `${getAnalyticsUrl({ orgId, workspaceId, appId, suffix: '/interactions' })}?${params.toString()}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'X-API-Key': apiKey },
    signal: AbortSignal.timeout(25_000)
  });
  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 240);
    const err = new Error(`Sarvam Analytics interactions request failed (HTTP ${res.status})${errText ? `: ${errText}` : ''}`);
    err.httpStatus = res.status;
    err.statusCode = 502;
    throw err;
  }
  return res.json();
}

export async function fetchSamvaadTranscript({ apiKey, orgId, workspaceId, appId, interactionId }) {
  const url = getAnalyticsUrl({
    orgId,
    workspaceId,
    appId,
    suffix: `/transcripts/${encodeURIComponent(interactionId)}`
  });
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'X-API-Key': apiKey },
    signal: AbortSignal.timeout(20_000)
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 240);
    const err = new Error(`Sarvam Analytics transcript failed (HTTP ${res.status})${errText ? `: ${errText}` : ''}`);
    err.httpStatus = res.status;
    throw err;
  }
  return res.json();
}

async function fetchAnalyticsAudioBlob(url, apiKey, label = 'Sarvam Analytics recording') {
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'X-API-Key': apiKey },
    signal: AbortSignal.timeout(45_000)
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 240);
    const err = new Error(`${label} failed (HTTP ${res.status})${errText ? `: ${errText}` : ''}`);
    err.httpStatus = res.status;
    throw err;
  }
  const arrayBuf = await res.arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuf),
    mimeType: res.headers.get('content-type') || 'audio/wav'
  };
}

export async function fetchSamvaadRecording({ apiKey, orgId, workspaceId, appId, interactionId }) {
  const url = getAnalyticsUrl({
    orgId,
    workspaceId,
    appId,
    suffix: `/recordings/${encodeURIComponent(interactionId)}`
  });
  return fetchAnalyticsAudioBlob(url, apiKey, 'Sarvam Analytics recording');
}

export async function fetchSamvaadForwardedRecording({ apiKey, orgId, workspaceId, appId, interactionId }) {
  const url = getAnalyticsUrl({
    orgId,
    workspaceId,
    appId,
    suffix: `/recordings/${encodeURIComponent(interactionId)}/forwarded`
  });
  return fetchAnalyticsAudioBlob(url, apiKey, 'Sarvam Analytics forwarded recording');
}

export async function fetchSamvaadAttempts({ apiKey, orgId, workspaceId, appId, startDatetime, endDatetime, limit = 25, offset = 0, filterConditions = null }) {
  const { startIso, endIso } = resolveAnalyticsWindow(startDatetime, endDatetime, 30);
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
    start_datetime: startIso,
    end_datetime: endIso
  });
  if (Array.isArray(filterConditions) && filterConditions.length > 0) {
    params.set('filter_conditions', JSON.stringify(filterConditions));
  }
  const url = `${getAnalyticsUrl({ orgId, workspaceId, appId, suffix: '/attempts' })}?${params.toString()}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'X-API-Key': apiKey },
    signal: AbortSignal.timeout(20_000)
  });
  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 240);
    const err = new Error(`Sarvam Analytics attempts failed (HTTP ${res.status})${errText ? `: ${errText}` : ''}`);
    err.httpStatus = res.status;
    err.statusCode = 502;
    throw err;
  }
  return res.json();
}

export async function fetchSamvaadTraces({ apiKey, orgId, workspaceId, appId, interactionId }) {
  const url = getAnalyticsUrl({
    orgId,
    workspaceId,
    appId,
    suffix: `/traces/${encodeURIComponent(interactionId)}`
  });
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'X-API-Key': apiKey },
    signal: AbortSignal.timeout(20_000)
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 240);
    const err = new Error(`Sarvam Analytics traces failed (HTTP ${res.status})${errText ? `: ${errText}` : ''}`);
    err.httpStatus = res.status;
    throw err;
  }
  return res.json();
}

export async function fetchSarvamDeployments({ apiKey, orgId, workspaceId }) {
  const url = `${SARVAM_APP_AUTHORING_BASE}/orgs/${encodeURIComponent(orgId)}/workspaces/${encodeURIComponent(workspaceId)}/deployments`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'X-API-Key': apiKey },
    signal: AbortSignal.timeout(20_000)
  });
  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 240);
    const err = new Error(`Sarvam Voice Agents list deployments failed (HTTP ${res.status})${errText ? `: ${errText}` : ''}`);
    err.httpStatus = res.status;
    throw err;
  }
  return res.json();
}

export async function fetchSarvamDeploymentDetails({ apiKey, orgId, workspaceId, deploymentId }) {
  const url = `${SARVAM_APP_AUTHORING_BASE}/orgs/${encodeURIComponent(orgId)}/workspaces/${encodeURIComponent(workspaceId)}/deployments/${encodeURIComponent(deploymentId)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'X-API-Key': apiKey },
    signal: AbortSignal.timeout(20_000)
  });
  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 240);
    const err = new Error(`Sarvam Voice Agents deployment lookup failed (HTTP ${res.status})${errText ? `: ${errText}` : ''}`);
    err.httpStatus = res.status;
    throw err;
  }
  return res.json();
}

function normalizeSarvamWebhookConfig(value, { allowWebhookId = false } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const metadata = value.metadata && typeof value.metadata === 'object' && !Array.isArray(value.metadata)
    ? value.metadata
    : undefined;
  const webhookId = String(value.webhook_id || '').trim();
  if (allowWebhookId && webhookId) {
    return { webhook_id: webhookId, ...(metadata ? { metadata } : {}) };
  }
  const url = String(value.url || value.callback_url || '').trim();
  if (!url) return null;
  return { url, ...(metadata ? { metadata } : {}) };
}

export async function updateSarvamDeploymentVersion({
  apiKey,
  orgId,
  workspaceId,
  deploymentId,
  targetAppVersion,
  expectedPhone = '',
  currentDeployment = null,
  refreshActiveRouting = false
}) {
  const versionNum = Number(targetAppVersion);
  if (!Number.isInteger(versionNum) || versionNum < 1) {
    const err = new Error('Target Sarvam app_version must be a positive integer.');
    err.statusCode = 400;
    throw err;
  }

  const before = currentDeployment || await fetchSarvamDeploymentDetails({ apiKey, orgId, workspaceId, deploymentId });
  const connData = collectDeploymentConnectionData(before, {
    sarvamConnectionId: '',
    sarvamAgentPhoneNumber: String(expectedPhone || '').trim()
  });
  if (!expectedPhone || !connData.isPhoneMatched) {
    const err = new Error('Safety abort: live Sarvam deployment does not match the configured calling number.');
    err.statusCode = 409;
    throw err;
  }

  // Preserve name, description, phone/connection bindings, schedule, and webhook config identically
  const webhookConfig = normalizeSarvamWebhookConfig(before.webhook_config, { allowWebhookId: true });
  const patchBody = {
    ...(before.name ? { name: before.name } : {}),
    ...(before.description !== undefined && before.description !== null ? { description: before.description } : {}),
    app_version: versionNum,
    ...(Array.isArray(before.connection_configs) ? { connection_configs: before.connection_configs } : {}),
    ...(before.inbound_config !== undefined ? { inbound_config: before.inbound_config } : {}),
    ...(webhookConfig ? { webhook_config: webhookConfig } : before.webhook_config === null ? { webhook_config: null } : {})
  };

  const url = `${SARVAM_APP_AUTHORING_BASE}/orgs/${encodeURIComponent(orgId)}/workspaces/${encodeURIComponent(workspaceId)}/deployments/${encodeURIComponent(deploymentId)}`;
  const statusUrl = `${url}/status`;
  const headers = {
    'Content-Type': 'application/json',
    'X-API-Key': apiKey
  };

  const readBackAmbiguousWrite = async (cause) => {
    let observed;
    try {
      observed = await fetchSarvamDeploymentDetails({ apiKey, orgId, workspaceId, deploymentId });
    } catch (readError) {
      const err = new Error(`Sarvam deployment update outcome is unknown after ${cause?.message || 'an ambiguous provider response'}; read-back verification also failed (${readError?.message || 'deployment lookup failed'}). Check the current deployment before retrying.`);
      err.statusCode = 502;
      err.code = 'SARVAM_DEPLOYMENT_OUTCOME_UNKNOWN';
      err.httpStatus = Number(cause?.status || cause?.httpStatus || 0);
      err.cause = cause;
      throw err;
    }
    if (Number(observed?.app_version) === versionNum) {
      return {
        before,
        patchResponse: { recoveredAfterAmbiguousWrite: true },
        after: observed,
        verifiedAppVersion: Number(observed.app_version),
        recoveredAfterAmbiguousWrite: true
      };
    }
    const err = new Error(`Sarvam deployment update outcome is unknown: the provider did not confirm app version ${versionNum}, and read-back currently shows ${observed?.app_version ?? 'no version'}. Check the current deployment before retrying.`);
    err.statusCode = 502;
    err.code = 'SARVAM_DEPLOYMENT_OUTCOME_UNKNOWN';
    err.httpStatus = Number(cause?.status || cause?.httpStatus || 0);
    err.observedAppVersion = observed?.app_version ?? null;
    err.cause = cause;
    throw err;
  };

  const patchDeployment = async () => {
    try {
      return await fetch(url, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(patchBody),
        signal: AbortSignal.timeout(25_000)
      });
    } catch (err) {
      return readBackAmbiguousWrite(err);
    }
  };

  let didPause = false;
  const isCurrentlyActive = String(before?.status || '').toLowerCase() === 'active';
  const pauseDeployment = async () => {
    const pauseRes = await fetch(statusUrl, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ action: 'pause' }),
      signal: AbortSignal.timeout(20_000)
    });
    if (!pauseRes.ok) {
      const pauseErr = (await pauseRes.text().catch(() => '')).slice(0, 300);
      const err = new Error(`Could not pause Sarvam deployment before version switch (HTTP ${pauseRes.status})${pauseErr ? `: ${pauseErr}` : ''}`);
      err.httpStatus = pauseRes.status;
      err.statusCode = 502;
      throw err;
    }
    didPause = true;
  };
  const resumeDeployment = async () => {
    if (!didPause) return;
    await fetch(statusUrl, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ action: 'resume' }),
      signal: AbortSignal.timeout(20_000)
    }).catch(() => {});
    didPause = false;
  };

  let res;
  try {
    // Force Sarvam's telephony routing cache to flush on live inbound company switches
    // (patching an active deployment returns 200 OK while edge routers can keep serving the old app_version).
    if (refreshActiveRouting && isCurrentlyActive) {
      await pauseDeployment();
    }

    res = await patchDeployment();
    if (res?.recoveredAfterAmbiguousWrite) {
      await resumeDeployment();
      return res;
    }

    if (!res.ok) {
      const firstErrText = (await res.text().catch(() => '')).slice(0, 300);
      if (res.status >= 500) {
        await resumeDeployment();
        return readBackAmbiguousWrite({ status: res.status, message: `HTTP ${res.status}${firstErrText ? `: ${firstErrText}` : ''}` });
      }
      const requiresPauseToEdit = !didPause && res.status === 422 && /paused|active/i.test(firstErrText);
      if (!requiresPauseToEdit) {
        const err = new Error(`Sarvam deployment update failed (HTTP ${res.status})${firstErrText ? `: ${firstErrText}` : ''}`);
        err.httpStatus = res.status;
        err.statusCode = res.status >= 400 && res.status < 500 ? res.status : 502;
        throw err;
      }

      await pauseDeployment();
      res = await patchDeployment();
      if (res?.recoveredAfterAmbiguousWrite) {
        await resumeDeployment();
        return res;
      }
      if (!res.ok) {
        const errText = (await res.text().catch(() => '')).slice(0, 300);
        if (res.status >= 500) {
          await resumeDeployment();
          return await readBackAmbiguousWrite({ status: res.status, message: `HTTP ${res.status}${errText ? `: ${errText}` : ''}` });
        }
        const err = new Error(`Sarvam deployment update failed (HTTP ${res.status})${errText ? `: ${errText}` : ''}`);
        err.httpStatus = res.status;
        err.statusCode = res.status >= 400 && res.status < 500 ? res.status : 502;
        throw err;
      }
    }
  } finally {
    await resumeDeployment();
  }

  const patchResponse = await res.json().catch(() => ({}));
  let after;
  try {
    after = await fetchSarvamDeploymentDetails({ apiKey, orgId, workspaceId, deploymentId });
  } catch (err) {
    return readBackAmbiguousWrite(err);
  }
  if (String(after?.status || '').toLowerCase() === 'paused' && isCurrentlyActive) {
    await fetch(statusUrl, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ action: 'resume' }),
      signal: AbortSignal.timeout(20_000)
    }).catch(() => {});
    after = await fetchSarvamDeploymentDetails({ apiKey, orgId, workspaceId, deploymentId });
  }

  if (Number(after?.app_version) !== versionNum) {
    const err = new Error(`Sarvam deployment read-back did not confirm requested app version ${versionNum}; provider reports ${after?.app_version ?? 'no version'}. Check the current deployment before retrying.`);
    err.statusCode = 502;
    err.code = 'SARVAM_DEPLOYMENT_READBACK_MISMATCH';
    err.observedAppVersion = after?.app_version ?? null;
    throw err;
  }

  return {
    before,
    patchResponse,
    after,
    verifiedAppVersion: Number(after?.app_version)
  };
}

const SARVAM_EVALS_BASE = 'https://apps.sarvam.ai/api/evals/v1';

export async function createSarvamEvalTestSuite({ apiKey, orgId, workspaceId, name, description, scenarios }) {
  const url = `${SARVAM_EVALS_BASE}/${encodeURIComponent(orgId)}/${encodeURIComponent(workspaceId)}/test-suites`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': apiKey
    },
    body: JSON.stringify({
      name,
      description,
      max_turns: 6,
      scenarios
    }),
    signal: AbortSignal.timeout(25_000)
  });
  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 300);
    const err = new Error(`Sarvam Evals test suite creation failed (HTTP ${res.status})${errText ? `: ${errText}` : ''}`);
    err.httpStatus = res.status;
    throw err;
  }
  return res.json();
}

export async function runSarvamEvalSuite({ apiKey, orgId, workspaceId, testSuiteId, appId, appVersion, runName }) {
  const url = `${SARVAM_EVALS_BASE}/${encodeURIComponent(orgId)}/${encodeURIComponent(workspaceId)}/test-suites/${encodeURIComponent(testSuiteId)}/runs`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': apiKey
    },
    body: JSON.stringify({
      app_id: appId,
      app_version: Number(appVersion),
      frequency: 1,
      run_name: runName || `m2w-v${appVersion}-${Date.now()}`,
      on_end_eval: true
    }),
    signal: AbortSignal.timeout(25_000)
  });
  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 300);
    const err = new Error(`Sarvam Evals run failed (HTTP ${res.status})${errText ? `: ${errText}` : ''}`);
    err.httpStatus = res.status;
    throw err;
  }
  return res.json();
}

export async function fetchSarvamEvalRunStatus({ apiKey, orgId, workspaceId, testSuiteId, runId }) {
  const base = `${SARVAM_EVALS_BASE}/${encodeURIComponent(orgId)}/${encodeURIComponent(workspaceId)}/test-suites/${encodeURIComponent(testSuiteId)}/runs/${encodeURIComponent(runId)}`;
  const [statusRes, resultsRes] = await Promise.all([
    fetch(base, { method: 'GET', headers: { 'X-API-Key': apiKey }, signal: AbortSignal.timeout(15_000) }),
    fetch(`${base}/results`, { method: 'GET', headers: { 'X-API-Key': apiKey }, signal: AbortSignal.timeout(15_000) }).catch(() => null)
  ]);
  const run = statusRes.ok ? await statusRes.json().catch(() => null) : null;
  const results = resultsRes && resultsRes.ok ? await resultsRes.json().catch(() => null) : null;
  return { run, results };
}

function collectDeploymentConnectionData(deployment = {}, config = {}) {
  const expectedPhone = authorizedSarvamPhone(config);
  const connectionConfigs = Array.isArray(deployment.connection_configs)
    ? deployment.connection_configs
    : Array.isArray(deployment.connection_config)
      ? deployment.connection_config
      : Array.isArray(deployment.connections)
        ? deployment.connections
        : (deployment.connection_config && typeof deployment.connection_config === 'object')
          ? [deployment.connection_config]
          : [];

  const topPhones = Array.isArray(deployment.phone_numbers) ? deployment.phone_numbers : [];
  const connPhones = connectionConfigs.flatMap((c) => {
    const arr = Array.isArray(c?.phone_numbers) ? c.phone_numbers : [];
    const one = c?.phone_number || c?.agent_phone_number ? [c.phone_number || c.agent_phone_number] : [];
    return [...arr, ...one];
  });
  const singlePhone = deployment.phone_number || deployment.agent_phone_number
    ? [deployment.phone_number || deployment.agent_phone_number]
    : [];
  const phoneNumbers = [...new Set([...topPhones, ...connPhones, ...singlePhone].filter(Boolean))];
  const connectionHasExpectedPhone = (connection) => Boolean(expectedPhone && (
    (Array.isArray(connection?.phone_numbers) && connection.phone_numbers.some((phone) => phonesMatch(phone, expectedPhone))) ||
    phonesMatch(connection?.phone_number || connection?.agent_phone_number || '', expectedPhone)
  ));
  const expectedPhoneConnection = connectionConfigs.find(connectionHasExpectedPhone) || null;
  const configuredConnection = config.sarvamConnectionId
    ? connectionConfigs.find((connection) => connection?.connection_id === config.sarvamConnectionId) || null
    : null;
  const topLevelPhoneMatched = Boolean(expectedPhone && [...topPhones, ...singlePhone].some((phone) => phonesMatch(phone, expectedPhone)));
  const matchedConn = config.sarvamConnectionId
    ? configuredConnection
    : expectedPhoneConnection || connectionConfigs[0] || null;
  const isPhoneMatched = config.sarvamConnectionId
    ? Boolean(configuredConnection && connectionHasExpectedPhone(configuredConnection))
    : Boolean(expectedPhoneConnection || topLevelPhoneMatched);

  const connectionId = config.sarvamConnectionId || matchedConn?.connection_id || deployment.connection_id || '';
  const appId = deployment.app_id || config.samvaadExpectedAppId || '';
  const rawVersion = deployment.app_version ?? config.sarvamAppVersion ?? null;
  const appVersion = rawVersion !== null && rawVersion !== undefined && rawVersion !== '' ? Number(rawVersion) : null;
  const deploymentStatus = String(deployment.status || 'unknown').toLowerCase();
  const isOutboundAvailable = matchedConn?.is_outbound_available !== false;
  const deploymentName = deployment.name || deployment.deployment_name || deployment.display_name || '';
  const agentName = deployment.app_name || deployment.agent_name || '';

  return {
    appId,
    appVersion: Number.isFinite(appVersion) ? appVersion : null,
    deploymentId: deployment.deployment_id || config.samvaadExpectedDeploymentId || '',
    deploymentName,
    agentName,
    deploymentStatus,
    phoneNumbers,
    connectionId,
    isPhoneMatched,
    isOutboundAvailable
  };
}

function findMatchingDeployment(items = [], { expectedDeploymentId, expectedAppId, config }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    items.find((d) => expectedDeploymentId && d?.deployment_id === expectedDeploymentId) ||
    items.find((d) => expectedAppId && d?.app_id === expectedAppId) ||
    items.find((d) => collectDeploymentConnectionData(d, config).isPhoneMatched) ||
    null
  );
}

/**
 * Verifies live Sarvam Voice Agents connectivity & deployment metadata using authenticated X-API-Key requests.
 * Runs the documented two-step discovery flow (GET .../deployments -> GET .../deployments/{deployment_id}).
 * Never claims Connected or Ready unless a real HTTP 200 response from apps.sarvam.ai succeeds.
 */
export async function verifySarvamVoiceAgentsSetup({ config, store = null }) {
  if (typeof store?.resolveProviderConfig === 'function') config = await store.resolveProviderConfig(config);
  const checkedAt = new Date().toISOString();
  const orgId = config.sarvamOrgId;
  const workspaceId = config.sarvamWorkspaceId;
  const apiKey = config.samvaadApiKey || config.sarvamAnalyticsApiKey;
  const apiKeyVar = config.samvaadApiKeyVar || 'SAMVAAD_API_KEY';
  const expectedDeploymentId = config.samvaadExpectedDeploymentId;
  const expectedAppId = config.samvaadExpectedAppId;
  const expectedPhone = authorizedSarvamPhone(config);

  const missing = [];
  if (!orgId) missing.push('SARVAM_ORG_ID');
  if (!workspaceId) missing.push('SARVAM_WORKSPACE_ID');
  if (!apiKey) missing.push(apiKeyVar);
  if (!expectedDeploymentId) missing.push('SARVAM_SAMVAAD_DEPLOYMENT_ID');
  if (!expectedPhone) missing.push('authorized Sarvam calling number');

  if (missing.length) {
    const error = `Missing required Sarvam Voice Agents configuration: ${missing.join(', ')}.`;
    const unverifiedSnapshot = {
      verified: false,
      checkedAt,
      appId: expectedAppId || '',
      agentName: 'AI Voice Agent',
      deploymentId: expectedDeploymentId || '',
      deploymentName: 'AI Voice Deployment',
      appVersion: config.sarvamAppVersion ?? null,
      connectionId: config.sarvamConnectionId || '',
      agentPhoneNumber: expectedPhone,
      deploymentStatus: 'unverified',
      isPhoneMatched: false,
      outboundReady: false,
      lastHttpStatus: null,
      lastError: error
    };
    if (store) await store.updateSettings({ sarvamVoiceStatus: unverifiedSnapshot });
    return { ok: false, connected: false, outboundReady: false, missing, error };
  }

  try {
    let listMatched = null;
    try {
      const listRes = await fetchSarvamDeployments({ apiKey, orgId, workspaceId });
      const items = Array.isArray(listRes?.items)
        ? listRes.items
        : Array.isArray(listRes?.deployments)
          ? listRes.deployments
          : Array.isArray(listRes?.data)
            ? listRes.data
            : (Array.isArray(listRes) ? listRes : []);
      listMatched = findMatchingDeployment(items, { expectedDeploymentId, expectedAppId, config });
    } catch (listErr) {
      // Only allow fallback to single deployment lookup if list route returns 404/405; preserve 401/403/etc.
      if (listErr?.httpStatus !== 404 && listErr?.httpStatus !== 405) {
        throw listErr;
      }
    }

    const targetDeploymentId = listMatched?.deployment_id || expectedDeploymentId;
    let detailDeployment = null;
    try {
      const detail = await fetchSarvamDeploymentDetails({
        apiKey,
        orgId,
        workspaceId,
        deploymentId: targetDeploymentId
      });
      detailDeployment = detail?.deployment || detail;
    } catch (detailErr) {
      if (listMatched && detailErr?.httpStatus === 404) {
        detailDeployment = listMatched;
      } else {
        throw detailErr;
      }
    }

    const rawDeployment = { ...(listMatched || {}), ...(detailDeployment || {}) };
    const extracted = collectDeploymentConnectionData(rawDeployment, config);

    if (expectedAppId && extracted.appId && extracted.appId !== expectedAppId) {
      throw new Error(`Deployment ${extracted.deploymentId} points to unexpected app_id ${extracted.appId} (expected ${expectedAppId}).`);
    }

    const outboundReady = Boolean(
      extracted.appId &&
      Number.isFinite(extracted.appVersion) &&
      extracted.connectionId &&
      extracted.isPhoneMatched &&
      extracted.isOutboundAvailable &&
      extracted.deploymentStatus === 'active'
    );

    let lastError = '';
    if (!extracted.isPhoneMatched) {
      lastError = `Deployment does not include the authorized calling number ${expectedPhone}.`;
    } else if (!extracted.connectionId) {
      lastError = `No verified connection_id found for ${expectedPhone} on deployment ${extracted.deploymentId}.`;
    } else if (!Number.isFinite(extracted.appVersion)) {
      lastError = `Deployment ${extracted.deploymentId} did not return a numeric app_version.`;
    } else if (extracted.deploymentStatus !== 'active') {
      lastError = `Deployment ${extracted.deploymentId} status is "${extracted.deploymentStatus}" (must be active).`;
    } else if (!extracted.isOutboundAvailable) {
      lastError = `Connection ${extracted.connectionId} reports outbound calling unavailable.`;
    }

    const verifiedSnapshot = {
      verified: true,
      verifiedAt: checkedAt,
      checkedAt,
      appId: extracted.appId,
      agentName: extracted.agentName || 'AI Voice Agent',
      appVersion: extracted.appVersion,
      deploymentId: extracted.deploymentId,
      deploymentName: extracted.deploymentName || 'AI Voice Deployment',
      deploymentStatus: extracted.deploymentStatus,
      phoneNumbers: extracted.phoneNumbers,
      agentPhoneNumber: expectedPhone,
      connectionId: extracted.connectionId,
      isPhoneMatched: extracted.isPhoneMatched,
      isOutboundAvailable: extracted.isOutboundAvailable,
      outboundReady,
      lastHttpStatus: 200,
      lastError
    };

    if (store) await store.updateSettings({ sarvamVoiceStatus: verifiedSnapshot });

    return {
      ok: outboundReady,
      connected: true,
      outboundReady,
      ...verifiedSnapshot,
      error: lastError
    };
  } catch (err) {
    const error = err?.message || 'Sarvam Voice Agents verification failed.';
    const failedSnapshot = {
      verified: false,
      checkedAt,
      appId: expectedAppId || '',
      agentName: 'AI Voice Agent',
      deploymentId: expectedDeploymentId || '',
      deploymentName: 'AI Voice Deployment',
      appVersion: config.sarvamAppVersion ?? null,
      connectionId: config.sarvamConnectionId || '',
      agentPhoneNumber: expectedPhone,
      deploymentStatus: 'error',
      isPhoneMatched: false,
      outboundReady: false,
      lastHttpStatus: err?.httpStatus || 502,
      lastError: error
    };
    if (store) await store.updateSettings({ sarvamVoiceStatus: failedSnapshot });
    return {
      ok: false,
      connected: false,
      outboundReady: false,
      error,
      httpStatus: err?.httpStatus || 502
    };
  }
}

const PLACEHOLDER_CUSTOMER_NAMES = new Set([
  'prospective customer',
  'prospective',
  'pending',
  'pending consent lead',
  'unknown',
  'unknown caller',
  'unknown customer',
  'caller',
  'customer',
  'lead',
  'new lead',
  'guest',
  'user',
  'test',
  'sir',
  'maam',
  'madam',
  'ji',
  'na',
  'n/a',
  'none',
  'null',
  'undefined'
]);

export function resolveVerifiedOutboundCustomerName({
  inputName = '',
  leadName = '',
  customerName = '',
  memoryName = ''
} = {}) {
  const candidates = [inputName, leadName, customerName, memoryName];
  for (const raw of candidates) {
    const cleaned = String(raw || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || cleaned.length < 2) continue;
    const lower = cleaned.toLowerCase();
    if (PLACEHOLDER_CUSTOMER_NAMES.has(lower)) continue;
    if (/^(?:caller|customer|lead|unknown|prospective|visitor|enquiry|inquiry)\b/i.test(cleaned)) continue;
    if (/[\d+@]/.test(cleaned)) continue;
    const withoutHonorifics = cleaned
      .replace(/^(?:mr\.?|mrs\.?|ms\.?|dr\.?|shri|smt\.?)\s+/i, '')
      .replace(/\s+ji$/i, '')
      .trim();
    const firstToken = withoutHonorifics.split(/\s+/)[0] || '';
    if (firstToken.length >= 2 && !PLACEHOLDER_CUSTOMER_NAMES.has(firstToken.toLowerCase())) {
      return {
        fullName: withoutHonorifics,
        firstName: firstToken
      };
    }
  }
  return {
    fullName: '',
    firstName: ''
  };
}

export function renderOutboundGreetingTemplate(rawTemplate = '', verifiedFirstName = '') {
  const fallbackOutbound =
    'Namaste ji, main aapki company ki taraf se AI assistant baat kar raha hoon. Kya abhi do minute baat kar sakte hain?';
  const base = String(rawTemplate || '').trim() || fallbackOutbound;
  const cleanFirst = String(verifiedFirstName || '').trim();

  if (cleanFirst) {
    return base
      .replace(/\{\{\s*(?:user_name|customer_name|name|first_name)\s*\}\}/gi, cleanFirst)
      .replace(/\{(?:user_name|customer_name|name|first_name)\}/gi, cleanFirst)
      .replace(/\bji\s+ji\b/gi, 'ji')
      .replace(/\s+,/g, ',')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  return base
    .replace(/\b(Namaste|Hello|Pranam|Hi)\s+\{\{\s*(?:user_name|customer_name|name|first_name)\s*\}\}\s+ji\b/gi, '$1 ji')
    .replace(/\b(Namaste|Hello|Pranam|Hi)\s+\{(?:user_name|customer_name|name|first_name)\}\s+ji\b/gi, '$1 ji')
    .replace(/\{\{\s*(?:user_name|customer_name|name|first_name)\s*\}\}\s+ji\b/gi, 'ji')
    .replace(/\{(?:user_name|customer_name|name|first_name)\}\s+ji\b/gi, 'ji')
    .replace(/\{\{\s*[^}]+\s*\}\}/g, '')
    .replace(/\{(?:user_name|customer_name|name|first_name)\}/gi, '')
    .replace(/\b(Namaste|Hello|Pranam)\s*,\s*ji\b/gi, '$1 ji')
    .replace(/\bji\s+ji\b/gi, 'ji')
    .replace(/\s+,/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function buildOutboundCallGreetingAndVariables({
  agent = null,
  scriptVersion = null,
  liveScriptVersion = null,
  lead = null,
  customer = null,
  memory = null,
  input = {}
} = {}) {
  const rawOutboundGreeting =
    scriptVersion?.editedConfig?.outboundGreeting ||
    liveScriptVersion?.editedConfig?.outboundGreeting ||
    agent?.outboundGreeting ||
    `Namaste {{user_name}} ji, main ${agent?.business || 'hamari company'} ki taraf se AI assistant baat kar raha hoon. Kya abhi do minute baat kar sakte hain?`;

  const { fullName, firstName } = resolveVerifiedOutboundCustomerName({
    inputName: input?.customerName,
    leadName: lead?.name,
    customerName: customer?.name,
    memoryName: memory?.customerName
  });

  const initialBotMessage = renderOutboundGreetingTemplate(rawOutboundGreeting, firstName);
  const customerCity = String(
    lead?.city ||
    customer?.city ||
    memory?.preferredLocation ||
    lead?.preferredLocation ||
    customer?.preferredLocation ||
    ''
  ).trim();
  const budgetInterest = String(
    lead?.budget ||
    customer?.budget ||
    memory?.budget ||
    lead?.propertyInterest ||
    customer?.propertyInterest ||
    memory?.propertyPreference ||
    ''
  ).trim();
  const hasPriorEnquiry = Boolean(
    lead ||
    customer ||
    (memory && Number(memory.interactionCount) > 0) ||
    input?.consentConfirmed
  );

  const agentVariables = {
    user_name: firstName || '',
    initial_greeting: initialBotMessage,
    customer_city: customerCity,
    budget_interest: budgetInterest,
    prior_enquiry: hasPriorEnquiry ? 'true' : 'false'
  };

  const appOverrides = {
    initial_bot_message: initialBotMessage
  };

  return {
    rawOutboundGreeting,
    initialBotMessage,
    verifiedCustomerName: fullName,
    verifiedFirstName: firstName,
    agentVariables,
    appOverrides
  };
}

export async function createSarvamOutboundCallRequest({
  apiKey,
  orgId,
  workspaceId,
  appId,
  appVersion,
  connectionId,
  agentPhoneNumber = '',
  userPhoneNumber,
  webhookConfig = null,
  agentVariables = null,
  appOverrides = null
}) {
  if (!String(agentPhoneNumber || '').trim()) {
    const err = new Error('A verified Sarvam agent phone number is required before an outbound request can be sent.');
    err.statusCode = 400;
    err.code = 'SARVAM_AGENT_PHONE_REQUIRED';
    throw err;
  }
  const url = `${SARVAM_OUTBOUNDS_BASE}/orgs/${encodeURIComponent(orgId)}/workspaces/${encodeURIComponent(workspaceId)}/outbounds`;
  const payload = {
    app_config: {
      app_id: appId,
      app_version: Number(appVersion),
      connection_config: {
        connection_id: connectionId,
        agent_phone_number: agentPhoneNumber
      }
    },
    user_config: {
      user_phone_number: userPhoneNumber
    }
  };
  if (agentVariables && typeof agentVariables === 'object' && Object.keys(agentVariables).length > 0) {
    payload.app_config.agent_variables = agentVariables;
  }
  if (appOverrides && typeof appOverrides === 'object' && Object.keys(appOverrides).length > 0) {
    payload.app_config.app_overrides = appOverrides;
  }
  const normalizedWebhookConfig = normalizeSarvamWebhookConfig(webhookConfig, { allowWebhookId: true });
  if (normalizedWebhookConfig) {
    payload.webhook_config = normalizedWebhookConfig;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': apiKey
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25_000)
  });

  const text = await res.text().catch(() => '');
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    const rawDetail = parsed?.detail || parsed?.message || parsed?.error;
    const validationDetail = Array.isArray(rawDetail)
      ? rawDetail.slice(0, 5).map(({ loc, msg }) => {
          const field = Array.isArray(loc) ? loc.join('.') : '';
          return [field, typeof msg === 'string' ? msg : (msg ? JSON.stringify(msg) : 'Invalid value')].filter(Boolean).join(' — ');
        }).join(' / ')
      : '';
    const objectDetail = rawDetail && typeof rawDetail === 'object' && !Array.isArray(rawDetail)
      ? (
          typeof rawDetail.message === 'string' && rawDetail.message.trim()
            ? rawDetail.message.trim()
            : (typeof rawDetail.error === 'string' && rawDetail.error.trim()
                ? rawDetail.error.trim()
                : (typeof rawDetail.detail === 'string' && rawDetail.detail.trim()
                    ? rawDetail.detail.trim()
                    : JSON.stringify(rawDetail).slice(0, 240)))
        )
      : '';
    const baseDetail = validationDetail || (typeof rawDetail === 'string' ? rawDetail.trim() : '') || objectDetail;
    const classified = classifySarvamProviderError({ httpStatus: res.status, detail: baseDetail });
    const detail = baseDetail || classified.summary;
    const err = new Error(`Sarvam Instant Outbound failed (HTTP ${res.status})${detail ? `: ${detail}` : ''}`);
    err.httpStatus = res.status;
    err.code = classified.code;
    err.errorCategory = classified.category;
    err.actionHint = classified.actionHint;
    err.providerFailureReason = String(detail);
    err.attemptId = cleanSarvamSentinel(parsed?.attempt_id || parsed?.attemptId);
    throw err;
  }
  if (!parsed?.attempt_id) {
    const err = new Error('Sarvam accepted the outbound request but did not return an attempt_id, so call status cannot be reconciled yet.');
    err.httpStatus = res.status;
    err.code = 'SARVAM_ACCEPTED_WITHOUT_ATTEMPT_ID';
    throw err;
  }
  parsed.responseStatus = res.status;
  return parsed;
}

function isProviderCallRestriction(reason) {
  return /\b(?:ndnc|dnd|ncpr)\b|regulatory restriction|registered (?:under|with) .*do not (?:call|disturb)/i.test(reason);
}

/**
 * Initiates a verified outbound call via Sarvam Instant Outbound API using the authorized configured calling number.
 * Enforces: E.164 phone format, DNC check, consent verification, calling hours, and live deployment verification.
 * Stores attempt_id with status="initiated" and NEVER claims the customer answered until confirmed.
 */
export async function initiateSarvamOutboundCall({ config, store, input, actor }) {
  if (typeof store?.resolveProviderConfig === 'function') config = await store.resolveProviderConfig(config);
  const callerPhone = authorizedSarvamPhone(config);
  if (!callerPhone) {
    throw outboundError('TELEPHONY_NOT_CONNECTED', 'Select and verify a calling number from this customer account’s Sarvam deployment before dialing.', 503);
  }
  const checkPlatformPolicy = async () => {
    if (typeof store.platformPolicy === 'function') {
      assertWorkspaceOperation(await store.platformPolicy(actor?.companyRole || actor?.role || '', true),
        'aiCalling', ...(input.campaignId ? ['campaigns'] : []));
    }
  };
  await checkPlatformPolicy();
  // The legacy owner account has one platform-managed live deployment. Customer accounts use
  // their own Sarvam deployment and verified number, so switching workspaces never changes it.
  if (config.providerAccountMode !== 'customer_account' && typeof store.companyContext === 'function' && config.nodeEnv !== 'test' && config.isTest !== true) {
    const company = await store.companyContext();
    if (!company.isLive) {
      throw outboundError(
        'COMPANY_SCRIPT_NOT_LIVE',
        `${company.name}'s script is not live on the phone line right now (${company.liveName} is live). Publish ${company.name}'s script in AI Assistant first.`,
        409
      );
    }
  }
  // Server-side company/provider resolution before any dial (never trusts client-supplied company data).
  const callContext = await resolveCallContext({ store, config });
  if (callContext) {
    await store.createCallEvent({
      eventType: 'outbound_context_resolved',
      source: 'outbound_crm',
      status: 'processed',
      metadata: { ...callContext }
    }).catch(() => {});
  }
  const checkEligibility = async (expectedPhone) => {
    const result = await assessOutboundEligibility({
      config, store, input, actor, callerPhone
    });
    if (expectedPhone && result.phone !== expectedPhone) {
      throw outboundError('OUTBOUND_DESTINATION_MISMATCH', 'The saved destination changed. Confirm the new number before calling.', 409);
    }
    if (!result.eligible) {
      await store.createCallEvent({
        eventType: 'outbound_eligibility_blocked',
        source: 'outbound_crm',
        status: 'skipped',
        metadata: {
          userPhoneNumber: maskPhoneNumber(result.phone),
          destinationSource: input.phone ? 'manual_input' : 'lead_record',
          leadId: result.lead?.leadId || '',
          customerId: result.customer?.customerId || '',
          blockCode: result.code,
          restrictionSources: result.restrictions.map(({ type, at }) => ({ type, at }))
        }
      }).catch(() => {});
      throw outboundError(result.code, result.reason, result.statusCode);
    }
    return result;
  };
  const permission = await checkEligibility();
  const e164Phone = permission.phone;

  // Resolve explicit committed target script/version first (never allow uncommitted draft versions or silently ignore script selection)
  let requestedAppVersion = null;
  let targetScriptVersion = null;
  let targetCallScript = null;
  if (input.scriptId && typeof store.getCallScript === 'function') {
    targetCallScript = await store.getCallScript(input.scriptId);
    if (!targetCallScript) {
      const err = new Error(`Selected calling script (${input.scriptId}) was not found.`);
      err.statusCode = 404;
      err.code = 'CALL_SCRIPT_NOT_FOUND';
      throw err;
    }
    if (targetCallScript.linkedVersionId && !input.scriptVersionId) {
      targetScriptVersion = await store.getScriptVersion(targetCallScript.linkedVersionId);
    }
    const pubVer = Number(targetCallScript.publishedVersion || targetScriptVersion?.sarvamAppVersion || 0);
    if (!Number.isInteger(pubVer) || pubVer < 1) {
      const err = new Error(
        `Calling script "${targetCallScript.name}" is still a draft and has not been published to Sarvam yet. Publish it in AI Assistant before using it for live calls.`
      );
      err.statusCode = 409;
      err.code = 'UNPUBLISHED_CALL_SCRIPT';
      throw err;
    }
    requestedAppVersion = pubVer;
  }
  if (input.scriptVersionId) {
    targetScriptVersion = await store.getScriptVersion(input.scriptVersionId);
    if (!targetScriptVersion) {
      const err = new Error(`Script version ${input.scriptVersionId} was not found.`);
      err.statusCode = 404;
      err.code = 'SCRIPT_VERSION_NOT_FOUND';
      throw err;
    }
    const isCommittedState = ['committed', 'tested', 'live', 'archived'].includes(targetScriptVersion.lifecycleStatus);
    if (!isCommittedState || !Number.isInteger(Number(targetScriptVersion.sarvamAppVersion)) || Number(targetScriptVersion.sarvamAppVersion) < 1) {
      const err = new Error(
        `Blocked outbound call: version "${targetScriptVersion.label}" is "${targetScriptVersion.lifecycleStatus}" without a Sarvam-committed app_version. Commit it on Sarvam before dialing.`
      );
      err.statusCode = 409;
      err.code = 'UNCOMMITTED_SCRIPT_VERSION';
      throw err;
    }
    requestedAppVersion = Number(targetScriptVersion.sarvamAppVersion);
  } else if (!requestedAppVersion && Number.isInteger(Number(input.appVersion)) && Number(input.appVersion) >= 1) {
    requestedAppVersion = Number(input.appVersion);
  }

  const customerAccountProvider = config.providerAccountMode === 'customer_account';
  const companyPublished = customerAccountProvider
    ? await getCurrentPublishedCompanyScript(store, { agentId: callContext?.agentId || '' })
    : null;
  if (customerAccountProvider) {
    if (!companyPublished) {
      throw outboundError(
        'COMPANY_SCRIPT_NOT_PUBLISHED',
        'This company has no verified CRM script version published to Sarvam. Publish the current CRM version before dialing.',
        409
      );
    }
    const currentVersion = companyPublished.version;
    if (input.scriptId && !targetCallScript?.linkedVersionId) {
      throw outboundError(
        'CALL_SCRIPT_VERSION_LINK_REQUIRED',
        'This calling-script record is not linked to a published CRM agent version. Link and publish it in AI Agent Studio before dialing.',
        409
      );
    }
    if ((targetCallScript && targetCallScript.linkedVersionId !== currentVersion.versionId)
      || (targetScriptVersion && targetScriptVersion.versionId !== currentVersion.versionId)
      || (requestedAppVersion && Number(requestedAppVersion) !== Number(currentVersion.sarvamAppVersion))) {
      throw outboundError(
        'STALE_COMPANY_SCRIPT_SELECTED',
        `The selected version is not this company’s latest verified CRM publication. The next call must use ${currentVersion.label} (Sarvam v${currentVersion.sarvamAppVersion}).`,
        409
      );
    }
    if (config.nodeEnv !== 'test' && config.isTest !== true && !isCompanyScriptVerifiedInWorkspace(currentVersion, config)) {
      throw outboundError('COMPANY_SCRIPT_WORKSPACE_MISMATCH', 'Publish this CRM script in the connected Sarvam workspace before calling.', 409);
    }
    await assertCompanyAgentIdentity({ store, agent: companyPublished.agent, version: currentVersion, action: 'place this outbound call', config });
    targetScriptVersion = currentVersion;
    requestedAppVersion = Number(currentVersion.sarvamAppVersion);
  }

  // Confirm Sarvam Voice Agents credentials & verify live deployment version/connection before dialing
  const verification = await verifySarvamVoiceAgentsSetup({ config, store });
  if (!verification.ok || !verification.outboundReady) {
    const err = new Error(verification.error || 'Sarvam Voice Agents Outbound Calling is Not Ready.');
    err.statusCode = 503;
    err.code = 'TELEPHONY_NOT_CONNECTED';
    throw err;
  }

  if (config.nodeEnv !== 'test' && config.isTest !== true) {
    const readinessSettings = await store.getSettings();
    const callingReadiness = getTelephonyStatus(config, readinessSettings);
    const billingAllowsRecheck = callingReadiness.creditState === 'pending_recheck'
      && callingReadiness.verified
      && callingReadiness.scriptIdentityVerified
      && Boolean(callingReadiness.connectionId)
      && callingReadiness.appVersion !== null;
    if (!callingReadiness.telephonyReady && !billingAllowsRecheck) {
      const err = new Error(callingReadiness.lastError || 'Outbound calling is blocked by the current provider readiness state.');
      err.statusCode = 503;
      err.code = callingReadiness.creditState !== 'available'
        ? 'SARVAM_CREDITS_REQUIRED'
        : (callingReadiness.scriptIdentityError ? 'COMPANY_SCRIPT_NOT_PUBLISHED' : 'TELEPHONY_NOT_CONNECTED');
      throw err;
    }
  }

  const targetAppVersion = requestedAppVersion || verification.appVersion;
  if (config.providerAccountMode !== 'customer_account' && typeof store.companyContext === 'function' && config.nodeEnv !== 'test' && config.isTest !== true) {
    const currentPublished = await getVerifiedLiveCompanyScript(store);
    const requestedScriptId = targetScriptVersion?.versionId || '';
    if (!currentPublished) {
      const err = new Error('Outbound calling is blocked until this company has a verified, identity-safe published script version.');
      err.statusCode = 409;
      err.code = 'LIVE_SCRIPT_IDENTITY_UNVERIFIED';
      throw err;
    }
    if (requestedScriptId && requestedScriptId !== currentPublished.version.versionId) {
      const err = new Error('The selected script is not the current published version for this company. Select the current version in AI Agent Studio.');
      err.statusCode = 409;
      err.code = 'STALE_LIVE_SCRIPT_SELECTED';
      throw err;
    }
    if (targetCallScript && !requestedScriptId) {
      const err = new Error('This calling-script record has no link to the current published agent version. Refresh it in AI Agent Studio before calling.');
      err.statusCode = 409;
      err.code = 'CALL_SCRIPT_VERSION_LINK_REQUIRED';
      throw err;
    }
    if (requestedScriptId && Number(currentPublished.version.sarvamAppVersion) !== Number(targetAppVersion)) {
      const err = new Error('The selected script version does not match the verified live provider version.');
      err.statusCode = 409;
      err.code = 'LIVE_PROVIDER_VERSION_MISMATCH';
      throw err;
    }
  }
  const defaultAgent = companyPublished?.agent || await store.getAgent(targetScriptVersion?.agentId || undefined);
  const allVersions = typeof store.listScriptVersions === 'function'
    ? await store.listScriptVersions(defaultAgent?.agentId || 'agent-default').catch(() => [])
    : [];
  const liveScriptVersion = companyPublished?.version ||
    allVersions.find((v) => v.lifecycleStatus === 'live') ||
    allVersions.find((v) => Number(v.sarvamAppVersion) === Number(targetAppVersion)) ||
    null;
  if (customerAccountProvider && (!targetScriptVersion || !isVerifiedPublishedCompanyVersion(targetScriptVersion))) {
    throw outboundError(
      'COMPANY_SCRIPT_NOT_PUBLISHED',
      'This company’s selected CRM script does not have a verified Sarvam publication. No call was placed.',
      409
    );
  }

  const [leadProfile, customerProfile, memoryProfile] = await Promise.all([
    permission.lead ? store.getLead(permission.lead.leadId) : null,
    permission.customer ? store.getCustomer(permission.customer.customerId) : null,
    permission.memory ? store.getMemoryByCustomerId(permission.memory.customerId) : null
  ]);
  const lead = outboundRecordPhone(leadProfile) === e164Phone ? leadProfile : null;
  const existingCustomer = outboundRecordPhone(customerProfile) === e164Phone ? customerProfile : null;
  const existingMemory = outboundRecordPhone(memoryProfile) === e164Phone ? memoryProfile : null;
  const effectiveScriptVersion = !customerAccountProvider && targetCallScript?.outboundGreeting
    ? {
        ...(targetScriptVersion || liveScriptVersion || {}),
        editedConfig: {
          ...((targetScriptVersion || liveScriptVersion)?.editedConfig || {}),
          outboundGreeting: targetCallScript.outboundGreeting
        }
      }
    : (targetScriptVersion || liveScriptVersion);
  const outboundGreetingContext = buildOutboundCallGreetingAndVariables({
    agent: defaultAgent,
    scriptVersion: effectiveScriptVersion,
    liveScriptVersion,
    lead,
    customer: existingCustomer,
    memory: existingMemory,
    input
  });

  // Section 12: Attach customer-verified per-call follow-up context WITHOUT modifying global live script
  let linkedFollowUp = null;
  let followUpContextApplied = false;
  if (input.followUpId && typeof store.getFollowUp === 'function') {
    linkedFollowUp = await store.getFollowUp(input.followUpId).catch(() => null);
    if (linkedFollowUp) {
      const latestSum = (linkedFollowUp.callId && store.getCallSummaryByCallId)
        ? await store.getCallSummaryByCallId(linkedFollowUp.callId).catch(() => null)
        : null;
      const compCtx = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
      const fuCtx = buildFollowUpOutboundContext({
        followUp: linkedFollowUp,
        lead,
        customer: existingCustomer,
        memory: existingMemory,
        latestSummary: latestSum,
        agent: defaultAgent,
        companyName: compCtx?.name || defaultAgent?.business || 'the company'
      });
      if (fuCtx) {
        followUpContextApplied = true;
        outboundGreetingContext.agentVariables = {
          ...outboundGreetingContext.agentVariables,
          ...fuCtx.agentVariables
        };
        if (!customerAccountProvider) {
          outboundGreetingContext.initialBotMessage = fuCtx.contextualGreeting;
          outboundGreetingContext.appOverrides = {
            ...(outboundGreetingContext.appOverrides || {}),
            initial_bot_message: fuCtx.contextualGreeting
          };
        }
      } else {
        // Mismatched customer — refuse to leak follow-up context across customers
        linkedFollowUp = null;
      }
    }
  }

  const consentDecision = await recordOutboundConsent({ store, contact: permission, actor });
  const customer = await store.upsertCustomerByPhone(e164Phone, {
    phone: e164Phone,
    name: existingCustomer?.name || outboundGreetingContext.verifiedCustomerName || lead?.name || undefined,
    leadId: existingCustomer?.leadId || lead?.leadId || undefined,
    isSample: false
  }, { expectedOutboundCustomerId: permission.customer?.customerId || '' });
  // Deployment checks and onboarding can await storage or network I/O. Recheck
  // the same destination against fresh CRM records immediately before dialing.
  const lastPermission = await checkEligibility(e164Phone);
  if (input.campaignId) {
    const campaign = await store.getCampaign(input.campaignId);
    if (!campaign || campaign.isArchived || campaign.status !== 'running') {
      throw outboundError('CAMPAIGN_STATE_CHANGED', 'This campaign is no longer running.', 409);
    }
    if (campaign.requireExplicitConsent && !lastPermission.consentOnFile) {
      throw outboundError('CONSENT_REQUIRED', 'Documented permission is required for this campaign.', 403);
    }
  }
  await checkPlatformPolicy();
  if (customerAccountProvider) {
    const latest = await getCurrentPublishedCompanyScript(store, { agentId: defaultAgent.agentId });
    if (latest?.version?.versionId !== targetScriptVersion.versionId) {
      throw outboundError('STALE_COMPANY_SCRIPT_SELECTED', 'The published script changed while the call was being prepared. Start the call again to use the latest version.', 409);
    }
  }

  const supportedVariables = customerAccountProvider
    ? new Set(targetScriptVersion.sarvamSyncMeta?.outboundVariableNames || ['user_name', 'initial_greeting'])
    : null;
  const agentVariables = supportedVariables
    ? Object.fromEntries(Object.entries(outboundGreetingContext.agentVariables).filter(([name]) => supportedVariables.has(name)))
    : outboundGreetingContext.agentVariables;
  const outboundWebhookConfig = config.sarvamOutboundWebhookId
    ? {
        webhook_id: config.sarvamOutboundWebhookId,
        metadata: {
          ...(callContext?.companyId ? { company_id: callContext.companyId } : {}),
          ...(callContext?.customerAccountId ? { customer_account_id: callContext.customerAccountId } : {})
        }
      }
    : null;
  let sarvamResp = null;
  try {
    // Only attach a stored, HMAC-signed Sarvam webhook_id when explicitly configured.
    // Never attach unsigned inline URLs or unreachable localhost/temporary tunnel callbacks.
    sarvamResp = await createSarvamOutboundCallRequest({
      apiKey: config.samvaadApiKey || config.sarvamAnalyticsApiKey,
      orgId: config.sarvamOrgId,
      workspaceId: config.sarvamWorkspaceId,
      appId: targetScriptVersion?.sarvamAppId || verification.appId,
      appVersion: targetAppVersion,
      connectionId: verification.connectionId,
      agentPhoneNumber: callerPhone,
      userPhoneNumber: e164Phone,
      webhookConfig: outboundWebhookConfig,
      agentVariables,
      appOverrides: outboundGreetingContext.appOverrides
    });
  } catch (dialErr) {
    const acceptedWithoutAttemptId = dialErr?.code === 'SARVAM_ACCEPTED_WITHOUT_ATTEMPT_ID';
    const providerFailureReason = acceptedWithoutAttemptId
      ? ''
      : String(dialErr?.providerFailureReason || dialErr?.message || 'Sarvam rejected the outbound request.');
    const failureCallId = `out-${randomUUID().slice(0, 10)}`;
    const failedCallStatus = acceptedWithoutAttemptId ? 'initiated' : 'failed';
    const startedAt = new Date().toISOString();
    const { call: failedCall } = await store.recordOrUpdateCall({
      callId: failureCallId,
      companyId: callContext?.companyId || '',
      customerAccountId: callContext?.customerAccountId || '',
      attemptId: dialErr?.attemptId || undefined,
      connectionId: verification.connectionId,
      customerId: customer.customerId,
      leadId: lead?.leadId || '',
      campaignId: input.campaignId || '',
      followUpId: linkedFollowUp?.followUpId || '',
      agentId: defaultAgent?.agentId || 'agent-default',
      agentName: defaultAgent?.name || 'AI Voice Agent',
      direction: 'outbound',
      channel: 'samvaad_outbound',
      status: failedCallStatus,
      source: 'sarvam_instant_outbound',
      appId: targetScriptVersion?.sarvamAppId || verification.appId,
      appVersion: String(targetAppVersion),
      scriptId: targetCallScript?.scriptId || '',
      scriptName: targetScriptVersion?.label || liveScriptVersion?.label || '',
      scriptVersionId: targetScriptVersion?.versionId || liveScriptVersion?.versionId || '',
      deploymentId: verification.deploymentId,
      userPhoneNumber: e164Phone,
      agentPhoneNumber: callerPhone,
      normalizedPhone: e164Phone,
      startedAt,
      ...(acceptedWithoutAttemptId ? {} : { endedAt: new Date().toISOString() }),
      failureReason: providerFailureReason,
      providerStatus: acceptedWithoutAttemptId ? 'accepted' : 'failed',
      aiSummary: acceptedWithoutAttemptId
        ? 'Sarvam accepted the request but did not return an attempt_id. Call connection status is unconfirmed.'
        : providerFailureReason,
      n8nDispatched: false,
      n8nExecutionStatus: acceptedWithoutAttemptId ? 'awaiting_attempt_id' : 'failed_to_start',
      isSample: false
    });
    const maskedNumber = maskPhoneNumber(e164Phone);
    const safeProviderFailureReason = providerFailureReason
      .replaceAll(e164Phone, maskedNumber)
      .replaceAll(e164Phone.replace(/\D/g, ''), maskedNumber)
      .replaceAll(e164Phone.replace(/\D/g, '').slice(2), maskedNumber);
    await store.createCallEvent({
      callId: failedCall.callId,
      attemptId: failedCall.attemptId || '',
      eventType: acceptedWithoutAttemptId ? 'outbound_attempt_id_missing' : 'outbound_initiate_failed',
      source: 'sarvam_instant_outbound',
      status: acceptedWithoutAttemptId ? 'processed' : 'failed',
      lastError: safeProviderFailureReason || (acceptedWithoutAttemptId ? dialErr.message : 'Sarvam rejected the outbound request.'),
      metadata: {
        userPhoneNumber: maskedNumber,
        requestedPhoneNumber: input.phone ? maskPhoneNumber(input.phone) : '',
        destinationSource: input.phone ? 'manual_input' : (lead ? 'lead_record' : 'unresolved'),
        leadId: lead?.leadId || '',
        agentPhoneNumber: callerPhone,
        appId: targetScriptVersion?.sarvamAppId || verification.appId,
        appVersion: targetAppVersion,
        connectionId: verification.connectionId,
        deploymentId: verification.deploymentId,
        responseHttpStatus: dialErr?.httpStatus || null,
        attemptId: dialErr?.attemptId || '',
        failureReason: safeProviderFailureReason
      }
    });
    if (Number(dialErr?.httpStatus) === 402) {
      await store.updateSettings?.({
        sarvamBillingStatus: {
          state: 'blocked',
          httpStatus: 402,
          errorCategory: dialErr?.errorCategory || 'insufficient_credits',
          observedAt: startedAt,
          checkedAt: startedAt,
          source: 'live_outbound_rejected',
          lastError: safeProviderFailureReason || 'Sarvam credits or billing activation are required (HTTP 402).'
        }
      }).catch(() => {});
    }
    const isPaymentRequired = Number(dialErr?.httpStatus) === 402;
    const err = new Error(dialErr?.message || 'Sarvam Instant Outbound request failed.');
    err.statusCode = isPaymentRequired ? 402 : 502;
    err.httpStatus = dialErr?.httpStatus || 502;
    err.errorCategory = dialErr?.errorCategory || (isPaymentRequired ? 'insufficient_credits' : 'network_or_deployment_error');
    err.code = acceptedWithoutAttemptId
      ? 'SARVAM_ACCEPTED_WITHOUT_ATTEMPT_ID'
      : isPaymentRequired
        ? 'PROVIDER_PAYMENT_REQUIRED'
        : isProviderCallRestriction(providerFailureReason) ? 'PROVIDER_CALL_RESTRICTED' : 'SARVAM_OUTBOUND_FAILED';
    throw err;
  }

  const attemptId = String(sarvamResp.attempt_id).trim();
  const responseHttpStatus = Number(sarvamResp.responseStatus) || null;
  const startedAt = new Date().toISOString();

  await store.updateSettings?.({
    sarvamBillingStatus: {
      state: 'available',
      httpStatus: responseHttpStatus || 200,
      observedAt: startedAt,
      checkedAt: startedAt,
      source: 'live_outbound_accepted',
      lastError: ''
    }
  }).catch(() => {});

  const { call } = await store.recordOrUpdateCall({
    callId: `out-${randomUUID().slice(0, 10)}`,
    companyId: callContext?.companyId || '',
    customerAccountId: callContext?.customerAccountId || '',
    attemptId,
    connectionId: verification.connectionId,
    customerId: customer.customerId,
    leadId: lead?.leadId || '',
      campaignId: input.campaignId || '',
    followUpId: linkedFollowUp?.followUpId || '',
    agentId: defaultAgent?.agentId || 'agent-default',
    agentName: defaultAgent?.name || 'AI Voice Agent',
    direction: 'outbound',
    channel: 'samvaad_outbound',
    status: 'initiated',
    source: 'sarvam_instant_outbound',
    appId: targetScriptVersion?.sarvamAppId || verification.appId,
    appVersion: String(targetAppVersion),
    scriptId: targetCallScript?.scriptId || '',
    scriptName: targetCallScript?.name || targetScriptVersion?.label || liveScriptVersion?.label || '',
    scriptVersionId: targetScriptVersion?.versionId || liveScriptVersion?.versionId || '',
    deploymentId: verification.deploymentId,
    userPhoneNumber: e164Phone,
    agentPhoneNumber: callerPhone,
    normalizedPhone: e164Phone,
    startedAt,
    aiSummary: `Outbound call initiated via Sarvam Voice Agents (${callerPhone}). Customer has not answered yet; awaiting provider status sync.`,
    n8nDispatched: false,
    n8nExecutionStatus: 'awaiting_completion',
    isSample: false
  });

  await store.createCallEvent({
    callId: call.callId,
    attemptId,
    customerId: customer.customerId,
    eventType: 'outbound_initiated',
    source: 'sarvam_instant_outbound',
    status: 'processed',
    metadata: {
      attemptId,
      userPhoneNumber: maskPhoneNumber(e164Phone),
      requestedPhoneNumber: input.phone ? maskPhoneNumber(input.phone) : '',
      destinationSource: input.phone ? 'manual_input' : (lead ? 'lead_record' : 'unresolved'),
      leadId: lead?.leadId || '',
      agentPhoneNumber: callerPhone,
      appId: targetScriptVersion?.sarvamAppId || verification.appId,
      appVersion: targetAppVersion,
      connectionId: verification.connectionId,
      responseHttpStatus,
      webhookConfigured: Boolean(outboundWebhookConfig),
      webhookMode: outboundWebhookConfig ? 'sarvam_webhook_id' : 'analytics_polling_fallback',
      consentDecisionId: consentDecision?.decisionId || permission.latest?.decisionId || '',
      consentBasis: permission.consentOnFile || permission.newEvidence ? 'documented' : 'operator_manual_dial',
      initiatedBy: actor?.userId || '',
      initialBotMessage: outboundGreetingContext.initialBotMessage,
      agentVariables: outboundGreetingContext.agentVariables,
      followUpId: linkedFollowUp?.followUpId || '',
      followUpContextApplied
    }
  });

  // Record initiated attempt on linked follow-up WITHOUT marking it completed!
  if (linkedFollowUp?.followUpId && typeof store.updateFollowUp === 'function') {
    const existingAttempts = Array.isArray(linkedFollowUp.attempts) ? linkedFollowUp.attempts : [];
    await store.updateFollowUp(linkedFollowUp.followUpId, {
      attempts: [
        {
          callId: call.callId,
          attemptedAt: startedAt,
          status: 'initiated',
          durationSeconds: 0,
          outcome: 'Call initiated — awaiting answer',
          method: 'ai_callback',
          triggeredBy: actor?.name || actor?.email || 'Team'
        },
        ...existingAttempts
      ]
    }).catch(() => {});
  }

  return {
    ok: true,
    attemptId,
    callId: call.callId,
    followUpId: linkedFollowUp?.followUpId || '',
    followUpContextApplied,
    status: 'initiated',
    answered: false,
    agentPhoneNumber: callerPhone,
    userPhoneNumber: e164Phone,
    appId: targetScriptVersion?.sarvamAppId || verification.appId,
    appVersion: targetAppVersion,
    scriptVersionId: targetScriptVersion?.versionId || liveScriptVersion?.versionId || '',
    connectionId: verification.connectionId,
    initialBotMessage: outboundGreetingContext.initialBotMessage,
    agentVariables: outboundGreetingContext.agentVariables,
    call
  };
}

function buildN8nEventEnvelope({ call, customer, lead, appointment, extracted = null, payload = {}, transfer = null }) {
  const analysis = extracted?.analysis || {};
  const legacyCommercialEnabled = analysis.legacy_commercial_fields_enabled !== false;
  return {
    source: 'sarvam_samvaad',
    idempotency_key: transfer ? `transfer:${transfer.transferId}` : `call:${call.callId}`,
    customerAccountId: call.customerAccountId || '',
    companyId: call.companyId || '',
    assistantId: call.agentId || '',
    assignedNumber: call.agentPhoneNumber || '',
    publishedScriptVersion: call.scriptVersionId || '',
    integrationReference: call.connectionId || '',
    call_id: call.callId,
    interaction_id: call.interactionId || '',
    attempt_id: call.attemptId || '',
    call_status: call.status || 'completed',
    direction: call.direction || extracted?.direction || 'inbound',
    app_id: payload.app_id || call.appId || '',
    deployment_id: payload.deployment_id || call.deploymentId || '',
    customer_id: customer?.customerId || call.customerId || '',
    lead_id: lead?.leadId || call.leadId || '',
    appointment_id: appointment?.appointmentId || null,
    user_phone_number: payload.user_phone_number || call.userPhoneNumber || '',
    agent_phone_number: payload.agent_phone_number || call.agentPhoneNumber || '',
    customer_name: analysis.customer_name || customer?.name || '',
    customer_location: analysis.preferred_location || customer?.city || '',
    budget: legacyCommercialEnabled ? (analysis.budget || customer?.budget || '') : '',
    preferred_property: legacyCommercialEnabled ? (analysis.preferred_property || customer?.propertyInterest || '') : '',
    objections: extracted?.objections || call.objections || [],
    interest_level: extracted?.classification || lead?.classification || 'UNKNOWN',
    callback_requested: Boolean(extracted?.callbackRequested || transfer?.callbackRequired),
    preferred_callback_time: analysis.preferred_callback_time || lead?.callbackTime || '',
    appointment_requested: Boolean(extracted?.siteVisitRequested),
    site_visit_requested: legacyCommercialEnabled && Boolean(extracted?.siteVisitRequested),
    site_visit_confirmed: false,
    preferred_appointment_time: analysis.preferred_appointment_time || analysis.preferred_visit_time || lead?.preferredVisitTime || '',
    preferred_visit_time: legacyCommercialEnabled ? (analysis.preferred_visit_time || lead?.preferredVisitTime || '') : '',
    whatsapp_consent: Boolean(extracted?.whatsappConsent ?? lead?.whatsappConsent),
    do_not_call: Boolean(extracted?.doNotCall ?? lead?.doNotCall),
    summary: analysis.summary || call.aiSummary || '',
    next_action: analysis.next_action || '',
    duration_seconds: call.durationSeconds || 0,
    transcript: call.transcriptText || '',
    started_at: call.startedAt,
    ended_at: call.endedAt,
    transfer_requested: Boolean(transfer || call.transferRequested),
    transfer_status: transfer?.transferStatus || call.transferStatus || '',
    transfer_callback_required: Boolean(transfer?.callbackRequired ?? call.callbackRequired),
    human_transfer: transfer
      ? {
          transfer_id: transfer.transferId,
          requested: true,
          status: transfer.transferStatus,
          status_label: TRANSFER_STATUS_LABELS[transfer.transferStatus] || transfer.transferStatus,
          trigger_reason: transfer.transferTriggerReason || '',
          executive_name: transfer.executiveName || '',
          transfer_destination: transfer.transferDestination || '',
          callback_required: Boolean(transfer.callbackRequired),
          callback_status: transfer.callbackStatus,
          provider_end_reason: transfer.providerEndReason || '',
          failure_reason: transfer.failureReason || ''
        }
      : null
  };
}

async function persistTransferOutcome({
  config,
  store,
  call,
  customer,
  lead,
  agent,
  assessment,
  source = 'samvaad_webhook',
  payload = {},
  consentOk = false,
  fetchRecordingIfPermitted = true
}) {
  if (!assessment?.transferRequested) return null;

  let forwardedRecordingPath = '';
  let forwardedRecordingStatus = assessment.forwardedRecordingUrl ? 'available_remote' : 'unavailable';

  const targetFwdRecInteractionId = assessment.parentInteractionId || call.interactionId || assessment.forwardedInteractionId;
  if (
    consentOk &&
    fetchRecordingIfPermitted &&
    targetFwdRecInteractionId &&
    (config.samvaadApiKey || config.sarvamAnalyticsApiKey) &&
    config.sarvamOrgId &&
    config.sarvamWorkspaceId &&
    (call.appId || config.samvaadExpectedAppId)
  ) {
    try {
      const fwdAudio = await fetchSamvaadForwardedRecording({
        apiKey: config.samvaadApiKey || config.sarvamAnalyticsApiKey,
        orgId: config.sarvamOrgId,
        workspaceId: config.sarvamWorkspaceId,
        appId: call.appId || config.samvaadExpectedAppId,
        interactionId: targetFwdRecInteractionId
      });
      if (fwdAudio?.buffer?.byteLength) {
        const dir = path.resolve(config.recordingsDir);
        await fs.mkdir(dir, { recursive: true });
        const filename = `forwarded-${safeRecordingFilename(targetFwdRecInteractionId, call.callId)}`;
        await fs.writeFile(path.join(dir, path.basename(filename)), Buffer.from(fwdAudio.buffer));
        forwardedRecordingPath = path.basename(filename);
        forwardedRecordingStatus = 'stored';
      }
    } catch {
      // Forwarded recording is optional and often 404 when no executive bridge occurred
    }
  }

  const { transfer, created } = await store.upsertTransfer({
    idempotencyKey: assessment.idempotencyKey,
    callId: call.callId,
    interactionId: call.interactionId || assessment.parentInteractionId || undefined,
    forwardedInteractionId: assessment.forwardedInteractionId || undefined,
    attemptId: call.attemptId || payload.attempt_id || undefined,
    forwardedAttemptId: assessment.isForwardedLeg ? (payload.attempt_id || '') : '',
    customerId: customer?.customerId || call.customerId || '',
    customerName: customer?.name || lead?.name || '',
    customerPhone: call.userPhoneNumber || customer?.phone || '',
    leadId: lead?.leadId || call.leadId || '',
    agentId: agent?.agentId || call.agentId || 'agent-default',
    agentName: agent?.name || call.agentName || 'AI Voice Agent',
    callDirection: call.direction || 'inbound',
    transferRequested: true,
    transferTriggerReason: assessment.transferTriggerReason,
    transferDestination: assessment.transferDestination,
    executiveName: assessment.executiveName,
    transferStatus: assessment.transferStatus,
    providerEndReason: assessment.providerEndReason,
    providerStatus: assessment.providerStatus,
    transferAttemptedAt: assessment.transferAttemptedAt,
    transferConnectedAt: assessment.transferConnectedAt,
    transferEndedAt: assessment.transferEndedAt,
    failureReason: assessment.failureReason,
    callbackRequired: assessment.callbackRequired,
    callbackStatus: assessment.callbackStatus,
    providerReference: assessment.providerReference,
    forwardedRecordingUrl: assessment.forwardedRecordingUrl,
    ...(forwardedRecordingPath ? { forwardedRecordingPath } : {}),
    forwardedRecordingStatus,
    source,
    metadata: assessment.metadata,
    isSample: false
  });

  await store.recordOrUpdateCall({
    callId: call.callId,
    transferId: transfer.transferId,
    transferRequested: true,
    transferTriggerReason: transfer.transferTriggerReason,
    transferDestination: transfer.transferDestination,
    transferStatus: transfer.transferStatus,
    providerEndReason: transfer.providerEndReason,
    forwardedInteractionId: transfer.forwardedInteractionId || '',
    forwardedRecordingAvailable: Boolean(transfer.forwardedRecordingPath || transfer.forwardedRecordingUrl),
    callbackRequired: Boolean(transfer.callbackRequired),
    callbackStatus: transfer.callbackStatus
  });

  if (lead?.leadId && transfer.callbackRequired) {
    const nextClass = ['UNKNOWN', 'COLD'].includes(lead.classification) ? 'NEEDS_HUMAN' : lead.classification;
    await store.updateLead(lead.leadId, {
      followUpStatus: 'pending',
      classification: lead.doNotCall ? 'DO_NOT_CALL' : nextClass
    });
  }

  return { transfer, created };
}

async function maybeDispatchTransferCallbackN8n({
  config,
  store,
  triggerN8n,
  transfer,
  call,
  customer,
  lead,
  payload
}) {
  const targetUrl = config.n8nFollowupWebhookUrl || config.n8nWebhookUrl;
  if (!triggerN8n || !transfer?.callbackRequired || transfer.n8nNotified || !targetUrl) {
    return { status: transfer?.n8nNotified ? 'already_notified' : 'unchanged', ok: true };
  }
  const envelope = buildN8nEventEnvelope({
    call,
    customer,
    lead,
    appointment: null,
    extracted: null,
    payload,
    transfer
  });
  const dispatchRes = await dispatchN8nWebhook({
    config,
    url: targetUrl,
    eventType: 'samvaad.human_transfer_callback_required',
    payload: envelope
  });
  if (dispatchRes.ok) {
    await store.updateTransfer(transfer.transferId, { n8nNotified: true, n8nExecutionStatus: 'succeeded' });
    return { status: 'succeeded', ok: true };
  }
  return { status: 'retry_pending', ok: false, error: dispatchRes.error || dispatchRes.status };
}

/**
 * Full Phase 3 CRM Ingestion Pipeline for live Sarvam Samvaad Inbound & Instant Outbound webhooks
 * and Analytics API backfill.
 * Stores all local/MongoDB records BEFORE dispatching n8n so offline n8n never drops a call.
 */
export async function ingestSamvaadInteraction({
  config,
  store,
  payload,
  source = 'samvaad_webhook',
  triggerN8n = true,
  fetchRecordingIfPermitted = true
}) {
  config = await providerConfigForStore(store, config);
  const interactionId = cleanSarvamSentinel(payload.interaction_id);
  const attemptId = cleanSarvamSentinel(payload.attempt_id);
  // Official Sarvam Instant Outbound completion webhook sends `connectivity_status`
  // (`connected` | `no_answer` | `busy` | `failed`) while Analytics/legacy payloads may send `status`.
  const rawStatus = (
    cleanSarvamSentinel(payload.connectivity_status, ['NONE', 'NULL', 'UNKNOWN'])
    || cleanSarvamSentinel(payload.status, ['NONE', 'NULL', 'UNKNOWN'])
  ).toLowerCase();
  const payloadHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24);

  // Case 0: Separate forwarded call leg arriving with parent_interaction_id reconciles existing transfer cleanly
  const parentInteractionId = cleanSarvamSentinel(
    payload.parent_interaction_id ||
    payload.channel_info?.parent_interaction_id ||
    payload.forwarded_from_interaction_id ||
    payload.metadata?.parent_interaction_id
  );
  const isForwardedLeg = Boolean(
    payload.is_forwarded_call ||
    payload.channel_info?.is_forwarded_call ||
    parentInteractionId
  );

  if (isForwardedLeg && parentInteractionId) {
    const parentCall = await store.getCallByInteractionId(parentInteractionId);
    if (parentCall) {
      const existingTransfer = await store.getTransferByCallOrInteraction({
        callId: parentCall.callId,
        interactionId: parentInteractionId,
        forwardedInteractionId: interactionId
      });
      const agent = await store.getAgent(parentCall.agentId);
      const customer = parentCall.customerId ? await store.getCustomer(parentCall.customerId) : null;
      const lead = parentCall.leadId ? await store.getLead(parentCall.leadId) : null;
      const assessment = assessCallTransferFromPayload({
        payload: { ...payload, parent_interaction_id: parentInteractionId, is_forwarded_call: true },
        turns: [],
        fullText: '',
        existingCall: parentCall,
        existingTransfer,
        agent
      });
      if (
        existingTransfer &&
        existingTransfer.forwardedInteractionId === (interactionId || existingTransfer.forwardedInteractionId) &&
        existingTransfer.transferStatus === assessment.transferStatus &&
        existingTransfer.transferStatus !== 'status_not_confirmed'
      ) {
        return {
          duplicate: true,
          forwardedLegReconciled: true,
          call: parentCall,
          transfer: existingTransfer,
          customerId: parentCall.customerId || '',
          leadId: parentCall.leadId || '',
          recordingStatus: parentCall.recordingId ? 'linked' : 'unchanged'
        };
      }
      const settings = await store.getSettings();
      const requireConsent = settings.requireExplicitRecordingConsent ?? config.recordingConsentRequired;
      const consentOk = !requireConsent || Boolean(parentCall.recordingConsent);
      const outcome = await persistTransferOutcome({
        config,
        store,
        call: parentCall,
        customer,
        lead,
        agent,
        assessment,
        source,
        payload,
        consentOk,
        fetchRecordingIfPermitted
      });
      const updatedCall = await store.getCall(parentCall.callId);
      const n8nResult = await maybeDispatchTransferCallbackN8n({
        config,
        store,
        triggerN8n,
        transfer: outcome?.transfer,
        call: updatedCall || parentCall,
        customer,
        lead,
        payload
      });
      return {
        duplicate: false,
        forwardedLegReconciled: true,
        call: updatedCall,
        transfer: outcome?.transfer || null,
        customerId: updatedCall?.customerId || '',
        leadId: updatedCall?.leadId || '',
        recordingStatus: updatedCall?.recordingId ? 'linked' : 'unchanged',
        n8n: n8nResult
      };
    }
  }

  const byInteraction = interactionId ? await store.getCallByInteractionId(interactionId) : null;
  const byAttempt = attemptId ? await store.getCallByAttemptId(attemptId) : null;
  const existingCall = byInteraction || byAttempt || null;

  const previewTranscript = normalizeSamvaadTranscript(
    payload.interaction_transcript,
    payload.start_datetime || existingCall?.startedAt
  );
  const existingHasTranscript = Boolean(
    existingCall &&
    ((typeof existingCall.transcriptText === 'string' && existingCall.transcriptText.trim().length > 0) ||
      (Array.isArray(existingCall.transcriptTurns) && existingCall.transcriptTurns.length > 0))
  );
  const incomingHasTranscript = Boolean(previewTranscript.turns.length > 0 || previewTranscript.fullText.length > 0);
  const incomingHasAgentVars = Boolean(
    (payload.final_agent_variables && Object.keys(payload.final_agent_variables).length > 0) ||
    (payload.output_agent_variables && Object.keys(payload.output_agent_variables).length > 0)
  );
  const existingHasAgentVars = Boolean(
    existingCall &&
    ((existingCall.finalAgentVariables && Object.keys(existingCall.finalAgentVariables).length > 0) ||
      (existingCall.outputAgentVariables && Object.keys(existingCall.outputAgentVariables).length > 0))
  );
  const needsTranscriptOrVarEnrichment = Boolean(
    existingCall &&
    ((!existingHasTranscript && incomingHasTranscript) || (!existingHasAgentVars && incomingHasAgentVars))
  );

  const terminalStatuses = TERMINAL_CALL_STATUSES;
  const isDuplicateInteraction = Boolean(
    byInteraction &&
    byInteraction.status === 'completed' &&
    !needsTranscriptOrVarEnrichment
  );
  const isDuplicateAttempt = Boolean(
    !interactionId &&
    byAttempt &&
    terminalStatuses.has(byAttempt.status) &&
    (!rawStatus || byAttempt.status === rawStatus || (rawStatus === 'connected' && byAttempt.status === 'completed')) &&
    !needsTranscriptOrVarEnrichment
  );

  if (isDuplicateInteraction || isDuplicateAttempt) {
    // Enrich missing authoritative provider fields (without altering final outcome) and normalize legacy timestamps
    if (existingCall?.callId) {
      const enrichPatch = {};
      const incomingConnectivity = cleanSarvamSentinel(payload.connectivity_status, ['NONE', 'NULL', 'UNKNOWN']);
      const incomingEndedBy = cleanSarvamSentinel(payload.ended_by || payload.channel_info?.ended_by);
      const incomingEndReason = cleanSarvamSentinel(payload.end_reason || payload.termination_reason);
      if (existingCall.startedAt && !String(existingCall.startedAt).endsWith('Z')) {
        enrichPatch.startedAt = normalizeUtcIsoTimestamp(existingCall.startedAt, existingCall.startedAt);
      }
      if (existingCall.endedAt && !String(existingCall.endedAt).endsWith('Z')) {
        enrichPatch.endedAt = normalizeUtcIsoTimestamp(existingCall.endedAt, existingCall.endedAt);
      }
      if (!existingCall.endedAt && payload.end_datetime) {
        enrichPatch.endedAt = normalizeUtcIsoTimestamp(payload.end_datetime, '');
      }
      if (!existingCall.connectivityStatus && incomingConnectivity) {
        enrichPatch.connectivityStatus = incomingConnectivity;
      }
      if (!existingCall.endedBy && incomingEndedBy) {
        enrichPatch.endedBy = incomingEndedBy;
      }
      if (!existingCall.providerEndReason && incomingEndReason) {
        enrichPatch.providerEndReason = incomingEndReason;
      }
      if (!existingCall.providerStatus && rawStatus) {
        enrichPatch.providerStatus = rawStatus;
      }
      const incomingDuration = Number(payload.duration ?? payload.duration_in_seconds);
      if (!(Number(existingCall.durationSeconds) > 0) && Number.isFinite(incomingDuration) && incomingDuration > 0) {
        enrichPatch.durationSeconds = incomingDuration;
      }
      if (source === 'sarvam_manual_refresh' || source === 'sarvam_active_poll') {
        enrichPatch.lastSyncedAt = new Date().toISOString();
      }
      if (Object.keys(enrichPatch).length > 0) {
        await store.recordOrUpdateCall({ callId: existingCall.callId, ...enrichPatch });
      }
    }

    const forwardedNormalization = normalizeSarvamForwardedCallsPayload(payload);
    const hasTransferSignal = Boolean(
      forwardedNormalization.forwardedCall ||
      forwardedNormalization.forwardedCalls.length > 0 ||
      forwardedNormalization.transferStatus ||
      payload.transfer_connected !== undefined ||
      /transfer/i.test(String(payload.end_reason || payload.ended_by || payload.channel_info?.end_reason || ''))
    );
    const existingTransfer = existingCall
      ? await store.getTransferByCallOrInteraction({ callId: existingCall.callId, interactionId })
      : null;

    if (
      isDuplicateInteraction &&
      hasTransferSignal &&
      (!existingTransfer ||
        ['status_not_confirmed', 'requested'].includes(existingTransfer.transferStatus) ||
        ['status_not_confirmed', 'requested', ''].includes(existingCall?.transferStatus || ''))
    ) {
      const normalizedTransferPayload = {
        ...payload,
        ...(forwardedNormalization.forwardedCall ? { forwarded_call: forwardedNormalization.forwardedCall } : {}),
        ...(forwardedNormalization.forwardedCalls.length ? { forwarded_calls: forwardedNormalization.forwardedCalls } : {}),
        ...(forwardedNormalization.transferStatus ? { transfer_status: forwardedNormalization.transferStatus } : {})
      };
      const agent = await store.getAgent(existingCall.agentId);
      const customer = existingCall.customerId ? await store.getCustomer(existingCall.customerId) : null;
      const lead = existingCall.leadId ? await store.getLead(existingCall.leadId) : null;
      const assessment = assessCallTransferFromPayload({
        payload: normalizedTransferPayload,
        turns: existingCall.transcriptTurns || [],
        fullText: existingCall.transcriptText || '',
        existingCall,
        existingTransfer,
        agent
      });
      const settings = await store.getSettings();
      const requireConsent = settings.requireExplicitRecordingConsent ?? config.recordingConsentRequired;
      const consentOk = !requireConsent || Boolean(existingCall.recordingConsent);
      const outcome = await persistTransferOutcome({
        config,
        store,
        call: existingCall,
        customer,
        lead,
        agent,
        assessment,
        source,
        payload: normalizedTransferPayload,
        consentOk,
        fetchRecordingIfPermitted
      });
      const updatedCall = await store.getCall(existingCall.callId);
      const n8nResult = await maybeDispatchTransferCallbackN8n({
        config,
        store,
        triggerN8n,
        transfer: outcome?.transfer,
        call: updatedCall || existingCall,
        customer,
        lead,
        payload
      });
      return {
        duplicate: false,
        transferUpdated: true,
        call: updatedCall,
        transfer: outcome?.transfer || null,
        customerId: existingCall.customerId || '',
        leadId: existingCall.leadId || '',
        recordingStatus: existingCall.recordingId ? 'linked' : 'unchanged',
        n8n: n8nResult
      };
    }

    await store.createCallEvent({
      callId: existingCall.callId,
      interactionId,
      attemptId,
      customerId: existingCall.customerId || '',
      eventType: 'samvaad_webhook_duplicate',
      source,
      payloadHash,
      status: 'duplicate_ignored'
    });
    return {
      duplicate: true,
      staleEventIgnored: Boolean(byInteraction?.status === 'completed' && ['no_answer', 'busy', 'declined', 'rejected', 'unreachable', 'switched_off', 'disconnected', 'failed', 'missed', 'dropped', 'cancelled', 'canceled'].includes(rawStatus)),
      call: existingCall,
      customerId: existingCall.customerId || '',
      leadId: existingCall.leadId || '',
      recordingStatus: existingCall.recordingId ? 'linked' : 'unchanged'
    };
  }

  const resolvedUserPhone = String(
    payload.user_phone_number ||
    payload.channel_info?.user_phone_number ||
    payload.channel_info?.to_number ||
    existingCall?.userPhoneNumber ||
    payload.channel_info?.user_contact_masked ||
    ''
  ).trim();
  if (!resolvedUserPhone) {
    const err = new Error('user_phone_number is required (missing from webhook payload and no matching outbound attempt found).');
    err.statusCode = 400;
    throw err;
  }

  const resolvedAgentPhone = String(
    payload.agent_phone_number ||
    payload.channel_info?.agent_phone_number ||
    existingCall?.agentPhoneNumber ||
    authorizedSarvamPhone(config)
  ).trim();
  const resolvedAppId = payload.app_id || existingCall?.appId || config.samvaadExpectedAppId || '';
  const resolvedDeploymentId = payload.deployment_id || existingCall?.deploymentId || config.samvaadExpectedDeploymentId || '';
  const resolvedDirection = payload.direction ||
    (attemptId || existingCall?.direction === 'outbound' ? 'outbound' : 'inbound');
  const normalizedPhone = normalizePhoneNumber(resolvedUserPhone);

  const startedAt = payload.start_datetime
    ? normalizeUtcIsoTimestamp(payload.start_datetime, existingCall?.startedAt || new Date().toISOString())
    : (existingCall?.startedAt || new Date().toISOString());
  const hasExplicitEndedAt = Boolean(payload.end_datetime && String(payload.end_datetime).trim());
  const endedAt = hasExplicitEndedAt
    ? normalizeUtcIsoTimestamp(payload.end_datetime, '')
    : (existingCall?.endedAt || '');
  const { turns, rawTurns, fullText } = normalizeSamvaadTranscript(payload.interaction_transcript, startedAt);
  const callId = existingCall?.callId || (resolvedDirection === 'outbound' ? `out-${randomUUID().slice(0, 10)}` : `samvaad-${randomUUID().slice(0, 10)}`);
  const rawDurationValue = payload.duration ?? payload.duration_in_seconds;
  const parsedDuration = rawDurationValue !== undefined && rawDurationValue !== null && rawDurationValue !== ''
    ? Number(rawDurationValue)
    : NaN;
  const durationSeconds = Number.isFinite(parsedDuration) && parsedDuration > 0
    ? parsedDuration
    : Math.max(0, Number(existingCall?.durationSeconds) || 0);
  const webhookReceivedAt = new Date().toISOString();
  const resolvedConnectivityStatus = cleanSarvamSentinel(payload.connectivity_status, ['NONE', 'NULL', 'UNKNOWN'])
    || cleanSarvamSentinel(existingCall?.connectivityStatus, ['NONE', 'NULL', 'UNKNOWN'])
    || '';
  const resolvedEndedBy = cleanSarvamSentinel(payload.ended_by || payload.channel_info?.ended_by)
    || cleanSarvamSentinel(existingCall?.endedBy)
    || '';

  // Case A: Unanswered / Busy / Declined / Unreachable / Disconnected / Cancelled / Failed outbound attempt
  const unansweredStatuses = new Set(['no_answer', 'busy', 'declined', 'rejected', 'unreachable', 'switched_off', 'out_of_coverage', 'disconnected', 'failed', 'missed', 'dropped', 'cancelled', 'canceled']);
  if (unansweredStatuses.has(rawStatus) && (!fullText || durationSeconds === 0)) {
    const normalizedTerminalStatus = normalizeCallStatus(rawStatus);
    // Out-of-order / delayed event protection: never downgrade a completed call that already has transcript/duration
    if (existingCall && existingCall.status === 'completed' && (existingHasTranscript || Number(existingCall.durationSeconds || 0) > 0)) {
      await store.createCallEvent({
        callId: existingCall.callId,
        interactionId: interactionId || existingCall.interactionId || '',
        attemptId: attemptId || existingCall.attemptId || '',
        customerId: existingCall.customerId || '',
        eventType: 'samvaad_stale_event_ignored',
        source,
        payloadHash,
        status: 'duplicate_ignored',
        metadata: { ignoredStatus: rawStatus, preservedStatus: existingCall.status }
      });
      return {
        duplicate: true,
        staleEventIgnored: true,
        call: existingCall,
        customerId: existingCall.customerId || '',
        leadId: existingCall.leadId || '',
        recordingStatus: existingCall.recordingId ? 'linked' : 'unchanged'
      };
    }

    const companyCtx = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
    const ownerCompanyId = existingCall?.companyId || companyCtx?.companyId || currentCompanyId();
    const ownerAccountId = existingCall?.customerAccountId || companyCtx?.customerAccountId || config.customerAccountId || '';

    const customer = await store.upsertCustomerByPhone(resolvedUserPhone, {
      phone: resolvedUserPhone,
      lastCallAt: existingCall?.startedAt || startedAt,
      isSample: false
    });
    let lead = existingCall?.leadId ? await store.getLead(existingCall.leadId) : null;
    if (!lead && customer.leadId) lead = await store.getLead(customer.leadId);
    if (!lead) lead = await store.findLeadByPhone(resolvedUserPhone);
    if (lead) {
      lead = await store.updateLead(lead.leadId, {
        customerId: customer.customerId,
        normalizedPhone,
        callDirection: resolvedDirection,
        followUpStatus: 'pending'
      });
    }

    const rawFailureReason = cleanSarvamSentinel(payload.failure_reason);
    const priorFailureReason = cleanSarvamSentinel(existingCall?.failureReason);
    const failureReason = rawFailureReason || (
      priorFailureReason && !/^Outbound attempt ended with status ".+"\.$/.test(priorFailureReason)
        ? priorFailureReason
        : ''
    );
    const providerEndReason = cleanSarvamSentinel(payload.end_reason || payload.termination_reason);
    const outcomeSummary = failureReason || (normalizedTerminalStatus === 'busy'
      ? 'The recipient line was busy. Sarvam returned no detailed failure reason.'
      : ['no_answer', 'missed'].includes(normalizedTerminalStatus)
        ? 'The recipient did not answer. Sarvam returned no detailed failure reason.'
        : normalizedTerminalStatus === 'declined'
          ? 'The provider reported that the call was declined.'
          : normalizedTerminalStatus === 'unreachable'
            ? 'The provider reported that the recipient was unreachable.'
            : normalizedTerminalStatus === 'disconnected'
              ? 'The call disconnected before conversation completed.'
              : normalizedTerminalStatus === 'cancelled'
                ? 'The outbound call attempt was cancelled before completion.'
                : `Sarvam reported the outbound attempt as ${normalizedTerminalStatus.replace(/_/g, ' ')} and returned no detailed failure reason.`);
    const { call } = await store.recordOrUpdateCall({
      callId,
      companyId: ownerCompanyId,
      customerAccountId: ownerAccountId,
      routingSource: existingCall?.routingSource || (resolvedDirection === 'outbound' ? 'outbound_company_script' : 'inbound_default_route'),
      attemptId: attemptId || existingCall?.attemptId || undefined,
      interactionId: interactionId || existingCall?.interactionId || undefined,
      followUpId: existingCall?.followUpId || '',
      connectionId: existingCall?.connectionId || config.sarvamConnectionId || '',
      customerId: customer.customerId,
      leadId: lead?.leadId || '',
      agentId: existingCall?.agentId || 'agent-default',
      agentName: existingCall?.agentName || 'AI Voice Agent',
      direction: resolvedDirection,
      channel: resolvedDirection === 'outbound' ? 'samvaad_outbound' : 'samvaad_inbound',
      status: normalizedTerminalStatus,
      source,
      appId: resolvedAppId,
      appVersion: payload.app_version !== undefined && payload.app_version !== null
        ? String(payload.app_version)
        : (existingCall?.appVersion || ''),
      deploymentId: resolvedDeploymentId,
      userPhoneNumber: resolvedUserPhone,
      agentPhoneNumber: resolvedAgentPhone,
      normalizedPhone,
      startedAt,
      endedAt: hasExplicitEndedAt ? endedAt : '',
      webhookReceivedAt,
      lastSyncedAt: webhookReceivedAt,
      durationSeconds,
      failureReason,
      providerStatus: rawStatus,
      connectivityStatus: resolvedConnectivityStatus || rawStatus,
      endedBy: resolvedEndedBy,
      providerEndReason,
      channelInfo: payload.channel_info || existingCall?.channelInfo || null,
      aiSummary: outcomeSummary,
      n8nDispatched: false,
      n8nExecutionStatus: 'skipped_unanswered',
      isSample: false
    });

    await store.createCallEvent({
      callId: call.callId,
      attemptId: call.attemptId || '',
      interactionId: call.interactionId || '',
      customerId: customer.customerId,
      eventType: 'outbound_attempt_update',
      source,
      payloadHash,
      status: 'processed',
      metadata: {
        outcome: rawStatus,
        failureReason,
        providerEndReason,
        userPhoneNumber: maskPhoneNumber(resolvedUserPhone),
        agentPhoneNumber: resolvedAgentPhone
      }
    });

    const summaryRes = await generateAndPersistCallSummary({
      config,
      store,
      call,
      customer,
      lead,
      transcriptText: '',
      turns: [],
      precomputedAnalysis: null,
      source
    });

    // Summary generation records transcript availability, but must not replace the provider's
    // terminal call outcome with the generic "no transcript" description on CallRecord.
    await store.recordOrUpdateCall({
      callId: call.callId,
      failureReason,
      providerStatus: rawStatus,
      providerEndReason,
      aiSummary: outcomeSummary
    });

    return {
      duplicate: false,
      call: await store.getCall(call.callId),
      callSummary: summaryRes.summary || null,
      customer,
      lead,
      recordingStatus: 'unavailable',
      n8n: { status: 'skipped_unanswered', ok: true }
    };
  }

  // Case B: Mid-call ringing, connected, or in-progress attempt ping before completion arrives.
  // IMPORTANT (per official Sarvam Instant Outbound webhook docs):
  // `connectivity_status: "connected"` on a completion webhook OR Analytics /attempts record
  // means an answered call that has ALREADY ENDED — NEVER treat it as an active in-progress call.
  const isCompletionConnected = rawStatus === 'connected' && (
    Boolean(cleanSarvamSentinel(payload.connectivity_status, ['NONE', 'NULL', 'UNKNOWN']))
    || Boolean(payload.end_datetime)
    || Boolean(cleanSarvamSentinel(payload.ended_by))
    || Boolean(cleanSarvamSentinel(payload.end_reason || payload.termination_reason))
    || durationSeconds > 0
    || Boolean(interactionId)
    || Boolean(turns.length)
    || source === 'sarvam_active_poll'
    || source === 'sarvam_attempts_sync'
    || source === 'sarvam_analytics_sync'
  );
  const inProgressStatuses = new Set(['connected', 'answered', 'initiated', 'queued', 'ringing', 'in_progress', 'active', 'calling', 'pending']);
  if (inProgressStatuses.has(rawStatus) && !isCompletionConnected && !turns.length && durationSeconds === 0 && !interactionId) {
    const mappedInProgressStatus = (rawStatus === 'connected' || rawStatus === 'answered')
      ? 'connected'
      : (rawStatus === 'in_progress' || rawStatus === 'active')
        ? 'in_progress'
        : rawStatus === 'ringing'
          ? 'ringing'
          : rawStatus === 'queued'
            ? 'queued'
            : 'initiated';
    const isConfirmedConnected = mappedInProgressStatus === 'connected' || mappedInProgressStatus === 'in_progress';
    const providerAnswerIso = cleanSarvamSentinel(payload.answered_at || payload.connected_at)
      ? normalizeUtcIsoTimestamp(payload.answered_at || payload.connected_at, '')
      : '';
    const confirmedAnsweredAt = isConfirmedConnected
      ? (providerAnswerIso || existingCall?.answeredAt || (source === 'samvaad_webhook' ? webhookReceivedAt : ''))
      : (existingCall?.answeredAt || '');
    const companyCtx = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
    const ownerCompanyId = existingCall?.companyId || companyCtx?.companyId || currentCompanyId();
    const ownerAccountId = existingCall?.customerAccountId || companyCtx?.customerAccountId || config.customerAccountId || '';
    const customer = await store.upsertCustomerByPhone(resolvedUserPhone, {
      phone: resolvedUserPhone,
      lastCallAt: startedAt,
      lastInteractionId: interactionId || undefined,
      isSample: false
    });
    const { call } = await store.recordOrUpdateCall({
      callId,
      companyId: ownerCompanyId,
      customerAccountId: ownerAccountId,
      routingSource: existingCall?.routingSource || (resolvedDirection === 'outbound' ? 'outbound_company_script' : 'inbound_default_route'),
      attemptId: attemptId || existingCall?.attemptId || undefined,
      interactionId: interactionId || existingCall?.interactionId || undefined,
      followUpId: existingCall?.followUpId || '',
      connectionId: existingCall?.connectionId || config.sarvamConnectionId || '',
      customerId: customer.customerId,
      leadId: existingCall?.leadId || customer.leadId || '',
      agentId: existingCall?.agentId || 'agent-default',
      agentName: existingCall?.agentName || 'AI Voice Agent',
      direction: resolvedDirection,
      channel: resolvedDirection === 'outbound' ? 'samvaad_outbound' : 'samvaad_inbound',
      status: mappedInProgressStatus,
      source,
      providerStatus: rawStatus,
      providerEndReason: cleanSarvamSentinel(payload.end_reason || payload.termination_reason),
      appId: resolvedAppId,
      appVersion: payload.app_version !== undefined && payload.app_version !== null
        ? String(payload.app_version)
        : (existingCall?.appVersion || ''),
      deploymentId: resolvedDeploymentId,
      userPhoneNumber: resolvedUserPhone,
      agentPhoneNumber: resolvedAgentPhone,
      normalizedPhone,
      startedAt,
      ...(confirmedAnsweredAt ? { answeredAt: confirmedAnsweredAt, connectedAt: confirmedAnsweredAt } : {}),
      webhookReceivedAt,
      channelInfo: payload.channel_info || existingCall?.channelInfo || null,
      aiSummary: isConfirmedConnected
        ? `Outbound call connected via ${resolvedAgentPhone}. Conversation in progress.`
        : mappedInProgressStatus === 'ringing'
          ? `Customer phone is ringing via ${resolvedAgentPhone}.`
          : `Outbound call ${mappedInProgressStatus} via ${resolvedAgentPhone}. Awaiting answer or completion.`,
      isSample: false
    });
    await store.createCallEvent({
      callId: call.callId,
      attemptId: call.attemptId || '',
      interactionId: call.interactionId || '',
      customerId: customer.customerId,
      eventType: mappedInProgressStatus === 'connected'
        ? 'outbound_connected'
        : mappedInProgressStatus === 'ringing'
          ? 'outbound_ringing'
          : 'outbound_attempt_update',
      source,
      payloadHash,
      status: 'processed'
    });
    return {
      duplicate: false,
      call,
      customer,
      leadId: call.leadId || '',
      recordingStatus: 'unavailable',
      n8n: { status: 'awaiting_completion', ok: true }
    };
  }

  const forwardedForNewCall = normalizeSarvamForwardedCallsPayload(payload);
  const normalizedPayload = {
    ...payload,
    ...(forwardedForNewCall.forwardedCall ? { forwarded_call: forwardedForNewCall.forwardedCall } : {}),
    ...(forwardedForNewCall.forwardedCalls.length ? { forwarded_calls: forwardedForNewCall.forwardedCalls } : {}),
    ...(forwardedForNewCall.transferStatus ? { transfer_status: forwardedForNewCall.transferStatus } : {}),
    app_id: resolvedAppId,
    deployment_id: resolvedDeploymentId,
    user_phone_number: resolvedUserPhone,
    agent_phone_number: resolvedAgentPhone,
    direction: resolvedDirection
  };

  const extracted = await extractSamvaadInsights({ config, payload: normalizedPayload, fullText, callId, store });
  const legacyCommercialEnabled = extracted.analysis.legacy_commercial_fields_enabled !== false;
  const optOut = extracted.doNotCall ? optOutFields(`call:${interactionId || attemptId || callId}`, endedAt) : {};

  // 1. Find or create Customer by normalized phone
  const customer = await store.upsertCustomerByPhone(resolvedUserPhone, {
    phone: resolvedUserPhone,
    name: extracted.analysis.customer_name || undefined,
    city: extracted.analysis.customer_location || undefined,
    ...(legacyCommercialEnabled ? {
      preferredLocation: extracted.analysis.preferred_location || undefined,
      budget: extracted.analysis.budget || undefined,
      propertyInterest: extracted.analysis.preferred_property || undefined
    } : {}),
    objections: extracted.objections,
    classification: extracted.classification === 'UNKNOWN' ? 'WARM' : extracted.classification,
    whatsappConsent: extracted.whatsappConsent,
    doNotCall: extracted.doNotCall,
    ...optOut,
    incrementCalls: existingCall?.status !== 'completed',
    lastCallAt: startedAt,
    lastInteractionId: interactionId || existingCall?.interactionId || '',
    isSample: false
  });

  // 2. Find or create/update Lead linked to Customer
  let lead = existingCall?.leadId ? await store.getLead(existingCall.leadId) : null;
  if (!lead) lead = customer.leadId ? await store.getLead(customer.leadId) : null;
  if (!lead) lead = await store.findLeadByPhone(resolvedUserPhone);

  const leadClassification = extracted.classification === 'UNKNOWN' ? (lead?.classification || 'WARM') : extracted.classification;
  const extractedQual = extracted.analysis?.qualification && typeof extracted.analysis.qualification === 'object'
    ? extracted.analysis.qualification
    : {};
  const mergedLeadQualification = {
    ...(lead?.qualification && typeof lead.qualification === 'object' ? lead.qualification : {}),
    ...Object.fromEntries(Object.entries(extractedQual).filter(([, v]) => String(v || '').trim()))
  };
  if (lead) {
    lead = await store.updateLead(lead.leadId, {
      customerId: customer.customerId,
      normalizedPhone,
      name: extracted.analysis.customer_name || lead.name,
      city: extracted.analysis.customer_location || lead.city,
      ...(legacyCommercialEnabled ? {
        preferredLocation: extracted.analysis.preferred_location || lead.preferredLocation,
        propertyInterest: extracted.analysis.preferred_property || lead.propertyInterest,
        budget: extracted.analysis.budget || lead.budget
      } : {}),
      ...(Object.keys(mergedLeadQualification).length ? { qualification: mergedLeadQualification } : {}),
      requirementSummary: extracted.analysis.summary || lead.requirementSummary,
      objections: [...new Set([...(lead.objections || []), ...extracted.objections])],
      classification: storedCallRestriction(lead) ? 'DO_NOT_CALL' : leadClassification,
      callDirection: extracted.direction,
      lastCallDurationSeconds: durationSeconds,
      lastCallTranscript: fullText || lead.lastCallTranscript,
      lastInteractionId: interactionId || lead.lastInteractionId,
      followUpStatus: extracted.callbackRequested || extracted.siteVisitRequested || extracted.analysis.human_followup_required ? 'pending' : lead.followUpStatus,
      callbackTime: extracted.analysis.preferred_callback_time || lead.callbackTime,
      siteVisitRequested: Boolean(lead.siteVisitRequested || extracted.siteVisitRequested),
      siteVisitConfirmed: false,
      preferredVisitTime: extracted.analysis.preferred_visit_time || lead.preferredVisitTime,
      whatsappConsent: extracted.doNotCall ? false : Boolean(lead.whatsappConsent || extracted.whatsappConsent),
      doNotCall: Boolean(storedCallRestriction(lead) || extracted.doNotCall),
      ...optOut
    });
  } else {
    lead = await store.createLead({
      customerId: customer.customerId,
      normalizedPhone,
      name: extracted.analysis.customer_name || customer.name,
      phone: resolvedUserPhone,
      city: extracted.analysis.customer_location || '',
      ...(legacyCommercialEnabled ? {
        preferredLocation: extracted.analysis.preferred_location || '',
        propertyInterest: extracted.analysis.preferred_property || '',
        propertyType: extracted.analysis.preferred_property || '',
        budget: extracted.analysis.budget || ''
      } : {}),
      project: '',
      qualification: mergedLeadQualification,
      requirementSummary: extracted.analysis.summary,
      objections: extracted.objections,
      leadSource: source,
      classification: leadClassification,
      callDirection: extracted.direction,
      lastCallDurationSeconds: durationSeconds,
      lastCallTranscript: fullText,
      lastInteractionId: interactionId || '',
      followUpStatus: extracted.callbackRequested || extracted.siteVisitRequested || extracted.analysis.human_followup_required ? 'pending' : 'none',
      callbackTime: extracted.analysis.preferred_callback_time || '',
      siteVisitRequested: extracted.siteVisitRequested,
      siteVisitConfirmed: false,
      preferredVisitTime: extracted.analysis.preferred_visit_time || '',
      whatsappConsent: extracted.whatsappConsent,
      doNotCall: extracted.doNotCall,
      ...optOut,
      consentBasis: extracted.doNotCall ? 'Customer opted out' : 'Samvaad call interaction',
      isSample: false
    });
  }

  if (lead?.leadId && customer.leadId !== lead.leadId) {
    await store.upsertCustomerByPhone(resolvedUserPhone, { leadId: lead.leadId });
  }

  // 3. Persist CallRecord cleanly BEFORE external webhooks
  const defaultAgent = await store.getAgent();
  const mainCompanyCtx = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
  const startCtxRecord = interactionId && typeof store.getPlatformRecord === 'function'
    ? await store.getPlatformRecord('inbound_call_context', interactionId).catch(() => null)
    : null;
  const startCtx = startCtxRecord?.value || null;
  const mainCompanyId = existingCall?.companyId || startCtx?.companyId || mainCompanyCtx?.companyId || currentCompanyId();
  const mainAccountId = existingCall?.customerAccountId || mainCompanyCtx?.customerAccountId || config.customerAccountId || '';
  const channel = extracted.direction === 'outbound' ? 'samvaad_outbound' : 'samvaad_inbound';
  const rawAvgResponseSec = Number(payload.channel_info?.avg_agent_response_time_s ?? payload.average_agent_response_time_in_seconds);
  const avgResponseLatencyMs = Number.isFinite(rawAvgResponseSec) && rawAvgResponseSec > 0
    ? Math.round(rawAvgResponseSec * 1000)
    : (existingCall?.avgResponseLatencyMs || 0);
  const { call } = await store.recordOrUpdateCall({
    callId,
    companyId: mainCompanyId,
    customerAccountId: mainAccountId,
    routingSource: existingCall?.routingSource || (extracted.direction === 'outbound' ? 'outbound_company_script' : 'inbound_default_route'),
    ...(existingCall?.scriptVersionId || startCtx?.scriptVersionId ? { scriptVersionId: existingCall?.scriptVersionId || startCtx.scriptVersionId } : {}),
    interactionId: interactionId || undefined,
    attemptId: attemptId || existingCall?.attemptId || undefined,
    connectionId: existingCall?.connectionId || config.sarvamConnectionId || '',
    customerId: customer.customerId,
    leadId: lead.leadId,
    followUpId: existingCall?.followUpId || '',
    agentId: defaultAgent?.agentId || 'agent-default',
    agentName: defaultAgent?.name || 'AI Voice Agent',
    direction: extracted.direction,
    channel: extracted.direction === 'outbound' ? 'samvaad_outbound' : 'samvaad_inbound',
    status: 'completed',
    providerStatus: rawStatus || 'completed',
    connectivityStatus: resolvedConnectivityStatus || rawStatus || 'connected',
    endedBy: resolvedEndedBy,
    lastSyncedAt: webhookReceivedAt,
    ...(cleanSarvamSentinel(payload.answered_at || payload.connected_at)
      ? {
          answeredAt: normalizeUtcIsoTimestamp(payload.answered_at || payload.connected_at, ''),
          connectedAt: normalizeUtcIsoTimestamp(payload.answered_at || payload.connected_at, '')
        }
      : {}),
    source,
    appId: resolvedAppId,
    appVersion: payload.app_version !== undefined && payload.app_version !== null
      ? String(payload.app_version)
      : (existingCall?.appVersion || (startCtx?.appVersion != null ? String(startCtx.appVersion) : '')),
    deploymentId: resolvedDeploymentId,
    userPhoneNumber: resolvedUserPhone,
    agentPhoneNumber: resolvedAgentPhone,
    normalizedPhone,
    startedAt,
    endedAt,
    webhookReceivedAt,
    durationSeconds,
    transcriptTurns: turns,
    transcriptText: fullText,
    aiSummary: extracted.analysis.summary,
    objections: extracted.objections,
    analysis: extracted.analysis,
    finalAgentVariables: payload.final_agent_variables || null,
    outputAgentVariables: payload.output_agent_variables || null,
    channelInfo: payload.channel_info || existingCall?.channelInfo || null,
    interestClassification: extracted.classification,
    recordingReference: existingCall?.recordingReference || payload.recording_url || '',
    recordingConsent: extracted.recordingConsent,
    providerEndReason: cleanSarvamSentinel(payload.end_reason || payload.termination_reason),
    avgResponseLatencyMs,
    failureReason: '',
    n8nDispatched: false,
    n8nExecutionStatus: triggerN8n ? 'pending_dispatch' : 'skipped',
    isSample: false
  });

  // 4. Persist structured Transcript record
  const transcriptDoc = await store.upsertTranscript({
    callId: call.callId,
    interactionId: interactionId || undefined,
    customerId: customer.customerId,
    source,
    language: defaultAgent?.primaryLanguage || 'hi-IN',
    turns: rawTurns,
    fullText,
    rawPayload: payload.interaction_transcript || null,
    isSample: false
  });

  // 5. Log unconfirmed appointment / consultation request if requested
  let appointment = null;
  if (extracted.siteVisitRequested && !extracted.doNotCall) {
    const existingAppointments = await store.listAppointments();
    appointment = existingAppointments.find(
      (a) => (interactionId && a.sourceInteractionId === interactionId) || a.sourceCallId === call.callId
    ) || null;
    if (!appointment) {
      appointment = await store.createAppointment({
        customerId: customer.customerId,
        leadId: lead.leadId,
        leadName: lead.name,
        leadPhone: resolvedUserPhone,
        project: '',
        requestedTime: extracted.analysis.preferred_visit_time || 'Time to be confirmed by coordinator',
        confirmedTime: '',
        status: 'pending_verification',
        siteVisitConfirmed: false,
        sourceCallId: call.callId,
        sourceInteractionId: interactionId || '',
        notes: 'Logged from Sarvam Samvaad call. Pending human review & confirmation.',
        isSample: false
      });
    }
  }

  // 6. Enforce Recording Consent & optionally fetch Recording binary from Analytics API
  const settings = await store.getSettings();
  const requireConsent = settings.requireExplicitRecordingConsent ?? config.recordingConsentRequired;
  const consentOk = !requireConsent || extracted.recordingConsent;
  let recordingDoc = null;

  if (!consentOk) {
    recordingDoc = await store.upsertRecording({
      callId: call.callId,
      interactionId: interactionId || undefined,
      customerId: customer.customerId,
      source: 'samvaad_webhook',
      mimeType: 'audio/wav',
      durationSeconds: call.durationSeconds,
      consentGranted: false,
      consentBasis: 'Blocked by recording consent requirement (explicit caller consent not recorded)',
      status: 'blocked_no_consent',
      fetchedAt: new Date().toISOString(),
      isSample: false
    });
  } else if (
    interactionId &&
    fetchRecordingIfPermitted &&
    (config.samvaadApiKey || config.sarvamAnalyticsApiKey) &&
    config.sarvamOrgId &&
    config.sarvamWorkspaceId &&
    resolvedAppId
  ) {
    try {
      const recRes = await fetchSamvaadRecording({
        apiKey: config.samvaadApiKey || config.sarvamAnalyticsApiKey,
        orgId: config.sarvamOrgId,
        workspaceId: config.sarvamWorkspaceId,
        appId: resolvedAppId,
        interactionId
      });
      recordingDoc = await storeRecordingAudio({
        config,
        store,
        callId: call.callId,
        interactionId,
        customerId: customer.customerId,
        consentGranted: extracted.recordingConsent,
        audioBuffer: recRes?.buffer || null,
        mimeType: recRes?.mimeType || 'audio/wav',
        durationSeconds: call.durationSeconds,
        source: 'sarvam_analytics'
      });
    } catch (err) {
      recordingDoc = await store.upsertRecording({
        callId: call.callId,
        interactionId,
        customerId: customer.customerId,
        source: 'sarvam_analytics',
        mimeType: 'audio/wav',
        durationSeconds: call.durationSeconds,
        consentGranted: extracted.recordingConsent,
        status: 'error',
        lastError: err?.message || 'Analytics recording fetch error',
        fetchedAt: new Date().toISOString(),
        isSample: false
      });
    }
  } else {
    recordingDoc = await store.upsertRecording({
      callId: call.callId,
      interactionId: interactionId || undefined,
      customerId: customer.customerId,
      source: 'samvaad_webhook',
      mimeType: 'audio/wav',
      durationSeconds: call.durationSeconds,
      consentGranted: extracted.recordingConsent,
      consentBasis: extracted.recordingConsent ? 'Consent granted; Analytics API sync pending' : 'Consent optional policy',
      status: 'unavailable',
      fetchedAt: new Date().toISOString(),
      isSample: false
    });
  }

  await store.recordOrUpdateCall({
    callId: call.callId,
    transcriptId: transcriptDoc.transcriptId,
    recordingId: recordingDoc?.recordingId || '',
    recordingReference: recordingDoc?.status === 'stored' ? `/api/recordings/${recordingDoc.recordingId}/audio` : ''
  });

  // 6b. Evaluate & persist honest Human Call Transfer outcome (NEVER fabricate executive connection)
  const transferAssessment = assessCallTransferFromPayload({
    payload: normalizedPayload,
    turns,
    fullText,
    existingCall,
    agent: defaultAgent,
    extracted
  });
  let transferDoc = null;
  if (transferAssessment.transferRequested) {
    const transferOutcome = await persistTransferOutcome({
      config,
      store,
      call,
      customer,
      lead,
      agent: defaultAgent,
      assessment: transferAssessment,
      source,
      payload: normalizedPayload,
      consentOk,
      fetchRecordingIfPermitted
    });
    transferDoc = transferOutcome?.transfer || null;
    if (transferDoc) {
      await createOrUpdateFollowUpFromTransfer({ store, transfer: transferDoc, lead, customer }).catch(() => {});
    }
  }

  // 7. Update Persistent Customer Memory (NEVER modifies Agent prompts or verified KB)
  const memory = await store.upsertMemoryByCustomerId(customer.customerId, {
    normalizedPhone,
    customerName: customer.name,
    previousSummary: extracted.analysis.summary,
    budget: extracted.analysis.budget || customer.budget,
    propertyPreference: extracted.analysis.preferred_property || customer.propertyInterest,
    preferredLocation: extracted.analysis.preferred_location || customer.preferredLocation || '',
    objections: extracted.objections,
    previousRequests: extracted.requests,
    appendHistory: {
      date: endedAt,
      callId: call.callId,
      interactionId: interactionId || attemptId,
      summary: extracted.analysis.summary,
      nextAction: extracted.analysis.next_action,
      classification: extracted.classification,
      source
    },
    incrementCount: true,
    lastInteractionId: interactionId || attemptId,
    lastInteractionAt: endedAt,
    doNotCall: Boolean(storedCallRestriction(customer) || extracted.doNotCall),
    ...optOut
  });

  // 7b. Persist structured CallSummary record & run safe CRM follow-up sync
  const summaryRes = await generateAndPersistCallSummary({
    config,
    store,
    call,
    customer,
    lead,
    transcriptText: fullText,
    turns,
    precomputedAnalysis: fullText ? extracted.analysis : null,
    mode: 'direct',
    source: extracted.analysis?.status || source,
    expectAsyncTranscript: Boolean(interactionId && durationSeconds > 5 && !fullText)
  });

  // 8. Record core CRM sync event
  await store.createCallEvent({
    callId: call.callId,
    interactionId,
    attemptId: call.attemptId || '',
    customerId: customer.customerId,
    eventType: 'crm_synced',
    source,
    payloadHash,
    status: 'processed',
    metadata: {
      leadId: lead.leadId,
      transcriptId: transcriptDoc.transcriptId,
      recordingStatus: recordingDoc?.status || 'unavailable',
      memoryId: memory.memoryId
    }
  });

  // 9. Execute native post-call workflows (replaces expired n8n Cloud without losing calls);
  //    optionally dispatch external n8n webhook only when explicitly enabled.
  const nativeWorkflows = await executeNativePostCallWorkflows({
    store,
    call,
    customer: summaryRes?.customer || customer,
    lead: summaryRes?.lead || lead,
    appointment: summaryRes?.appointment || appointment,
    extracted,
    summaryRes,
    source
  });

  let n8nResult = { status: config.n8nEnabled === false ? 'native_backend' : 'skipped', ok: true, error: '', mode: 'native_backend' };
  if (triggerN8n && config.n8nEnabled === false) {
    await store.recordOrUpdateCall({ callId: call.callId, n8nDispatched: false, n8nExecutionStatus: 'native_backend' });
  } else if (triggerN8n) {
    const targetUrl = (extracted.siteVisitRequested && config.n8nSiteVisitWebhookUrl) ||
      config.n8nFollowupWebhookUrl ||
      config.n8nWebhookUrl;
    const updatedCallForN8n = await store.getCall(call.callId);
    const envelope = buildN8nEventEnvelope({
      call: updatedCallForN8n || call,
      customer,
      lead,
      appointment,
      extracted,
      payload: normalizedPayload,
      transfer: transferDoc
    });

    if (!targetUrl) {
      await store.recordOrUpdateCall({ callId: call.callId, n8nDispatched: false, n8nExecutionStatus: 'not_configured' });
      await store.createCallEvent({
        callId: call.callId,
        interactionId,
        attemptId: call.attemptId || '',
        customerId: customer.customerId,
        eventType: 'n8n_dispatch',
        source: 'n8n',
        status: 'skipped',
        lastError: 'N8N follow-up webhook URL not configured.',
        metadata: { envelope }
      });
      n8nResult = { status: 'not_configured', ok: false, error: 'N8N follow-up webhook URL not configured.' };
    } else if (transferDoc?.n8nNotified) {
      n8nResult = { status: 'already_notified', ok: true };
    } else {
      const dispatchRes = await dispatchN8nWebhook({
        config,
        url: targetUrl,
        eventType: resolvedDirection === 'outbound' ? 'samvaad.outbound_completed' : 'samvaad.call_completed',
        payload: envelope
      });
      if (dispatchRes.ok) {
        await store.recordOrUpdateCall({ callId: call.callId, n8nDispatched: true, n8nExecutionStatus: 'succeeded' });
        if (transferDoc?.transferId) {
          transferDoc = await store.updateTransfer(transferDoc.transferId, {
            n8nNotified: true,
            n8nExecutionStatus: 'succeeded'
          });
        }
        await store.createCallEvent({
          callId: call.callId,
          interactionId,
          attemptId: call.attemptId || '',
          customerId: customer.customerId,
          eventType: 'n8n_dispatch',
          source: 'n8n',
          status: 'processed',
          metadata: { targetUrl, httpStatus: dispatchRes.httpStatus, transferId: transferDoc?.transferId || '' }
        });
        n8nResult = { status: 'succeeded', ok: true };
      } else {
        await store.recordOrUpdateCall({ callId: call.callId, n8nDispatched: false, n8nExecutionStatus: 'retry_pending' });
        await store.createCallEvent({
          callId: call.callId,
          interactionId,
          attemptId: call.attemptId || '',
          customerId: customer.customerId,
          eventType: 'n8n_dispatch',
          source: 'n8n',
          status: 'retry_pending',
          retryCount: 0,
          nextRetryAt: new Date(Date.now() + 60_000).toISOString(),
          lastError: dispatchRes.error || dispatchRes.status,
          metadata: {
            targetUrl,
            eventType: resolvedDirection === 'outbound' ? 'samvaad.outbound_completed' : 'samvaad.call_completed',
            envelope
          }
        });
        n8nResult = { status: 'retry_pending', ok: false, error: dispatchRes.error || dispatchRes.status };
      }
    }
  }

  const finalCall = await store.getCall(call.callId);

  // 10. Generate a human-reviewable Call Learning / Prompt Proposal safely (NEVER auto-publishes)
  if (finalCall && !finalCall.isSample) {
    try {
      await generateCallImprovementProposal({ config, store, call: finalCall, force: false });
    } catch {
      // Never block or lose a live call sync if optional QA proposal generation fails
    }
  }

  return {
    duplicate: false,
    call: finalCall,
    callSummary: summaryRes?.summary || null,
    transfer: transferDoc,
    customer: summaryRes?.customer || customer,
    lead: summaryRes?.lead || lead,
    transcript: transcriptDoc,
    recording: recordingDoc,
    appointment: summaryRes?.appointment || appointment,
    memory,
    nativeWorkflows,
    n8n: n8nResult
  };
}

export async function retryPendingN8nEvents({ config, store }) {
  const pending = await store.listRetryPendingEvents();
  const results = [];

  for (const evt of pending) {
    if (evt.eventType !== 'n8n_dispatch') continue;
    const envelope = evt.metadata?.envelope;
    const configuredUrl = String(
      (evt.metadata?.envelope?.site_visit_requested && config.n8nSiteVisitWebhookUrl) ||
      config.n8nFollowupWebhookUrl ||
      config.n8nWebhookUrl ||
      ''
    ).trim();
    const targetUrl = configuredUrl;

    if (!envelope || !targetUrl) {
      await store.updateCallEvent(evt.eventId, { status: 'skipped', lastError: 'Missing webhook URL or stored envelope for retry.' });
      results.push({ eventId: evt.eventId, status: 'skipped' });
      continue;
    }

    const res = await dispatchN8nWebhook({
      config,
      url: targetUrl,
      eventType: evt.metadata?.eventType || 'samvaad.call_completed',
      payload: envelope
    });

    if (res.ok) {
      await store.updateCallEvent(evt.eventId, {
        status: 'processed',
        retryCount: (evt.retryCount || 0) + 1,
        lastError: ''
      });
      if (evt.callId) {
        await store.recordOrUpdateCall({ callId: evt.callId, n8nDispatched: true, n8nExecutionStatus: 'succeeded_on_retry' });
      }
      results.push({ eventId: evt.eventId, status: 'processed' });
    } else if (res.executionState === 'workflow_not_active' || res.status === 'not_configured') {
      // External n8n workflow is not active/registered in n8n Cloud; CRM record is already persisted directly
      await store.updateCallEvent(evt.eventId, {
        status: 'skipped',
        retryCount: (evt.retryCount || 0) + 1,
        lastError: res.error || 'n8n workflow not active in n8n Cloud; CRM record saved directly by backend.'
      });
      if (evt.callId) {
        await store.recordOrUpdateCall({
          callId: evt.callId,
          n8nDispatched: false,
          n8nExecutionStatus: 'direct_backend'
        });
      }
      results.push({ eventId: evt.eventId, status: 'skipped', reason: 'workflow_not_active' });
    } else {
      const retryCount = (evt.retryCount || 0) + 1;
      await store.updateCallEvent(evt.eventId, {
        status: retryCount >= 10 ? 'failed' : 'retry_pending',
        retryCount,
        nextRetryAt: new Date(Date.now() + retryCount * 120_000).toISOString(),
        lastError: res.error || res.status
      });
      results.push({ eventId: evt.eventId, status: retryCount >= 10 ? 'failed' : 'retry_pending', error: res.error });
    }
  }

  return { retried: results.length, results };
}

function evaluateExistingCallSyncState(existingCall, mappedPayload = {}) {
  const existingHasTranscript = Boolean(
    existingCall &&
    ((typeof existingCall.transcriptText === 'string' && existingCall.transcriptText.trim().length > 0) ||
      (Array.isArray(existingCall.transcriptTurns) && existingCall.transcriptTurns.length > 0))
  );
  const existingHasVars = Boolean(
    existingCall &&
    ((existingCall.finalAgentVariables && Object.keys(existingCall.finalAgentVariables).length > 0) ||
      (existingCall.outputAgentVariables && Object.keys(existingCall.outputAgentVariables).length > 0))
  );
  const incomingHasVars = Boolean(
    (mappedPayload.final_agent_variables && Object.keys(mappedPayload.final_agent_variables).length > 0) ||
    (mappedPayload.output_agent_variables && Object.keys(mappedPayload.output_agent_variables).length > 0)
  );
  const hasTransferUpgradeSignal = Boolean(
    mappedPayload.forwarded_call ||
    (Array.isArray(mappedPayload.forwarded_calls) && mappedPayload.forwarded_calls.length > 0) ||
    mappedPayload.transfer_status
  );
  const needsTransferUpgrade = Boolean(
    existingCall &&
    hasTransferUpgradeSignal &&
    existingCall.transferStatus !== 'connected_to_executive'
  );
  const terminalNonCompleted = new Set(['busy', 'no_answer', 'missed', 'declined', 'rejected', 'unreachable', 'switched_off', 'out_of_coverage', 'disconnected', 'failed', 'dropped', 'cancelled', 'canceled']);
  const incomingStatusLower = String(mappedPayload.status || '').toLowerCase().trim();
  const normalizedIncomingTerminal = normalizeCallStatus(incomingStatusLower);
  const incomingHasConversation = Boolean(
    (Array.isArray(mappedPayload.interaction_transcript) && mappedPayload.interaction_transcript.length > 0) ||
    (typeof mappedPayload.interaction_transcript === 'string' && mappedPayload.interaction_transcript.trim().length > 0) ||
    Number(mappedPayload.duration || 0) > 0
  );
  const alreadySettledNonCompleted = Boolean(
    existingCall &&
    terminalNonCompleted.has(String(existingCall.status || '').toLowerCase().trim()) &&
    !existingHasTranscript &&
    Number(existingCall.durationSeconds || 0) === 0 &&
    !incomingHasConversation &&
    (!normalizedIncomingTerminal || normalizedIncomingTerminal === String(existingCall.status || '').toLowerCase().trim() || terminalNonCompleted.has(normalizedIncomingTerminal))
  );
  const alreadySyncedAndSettled = Boolean(
    existingCall &&
    (
      alreadySettledNonCompleted ||
      (
        existingCall.status === 'completed' &&
        (existingHasTranscript || Number(mappedPayload.duration || 0) <= 2) &&
        (existingHasVars || !incomingHasVars) &&
        !needsTransferUpgrade
      )
    )
  );
  return { existingHasTranscript, alreadySyncedAndSettled };
}

export async function syncSamvaadAnalyticsHistory({ config, store, params = {} }) {
  config = await providerConfigForStore(store, config);
  const apiKey = config.samvaadApiKey || config.sarvamAnalyticsApiKey;
  if (!apiKey) {
    const err = new Error('SAMVAAD_API_KEY (Sarvam Voice Agents Workspace API Key) is required for Analytics API sync.');
    err.statusCode = 503;
    throw err;
  }
  const orgId = params.org_id || config.sarvamOrgId;
  const workspaceId = params.workspace_id || config.sarvamWorkspaceId;
  const appId = params.app_id || config.samvaadExpectedAppId;
  if (!orgId || !workspaceId || !appId) {
    const err = new Error('SARVAM_ORG_ID, SARVAM_WORKSPACE_ID, and SARVAM_SAMVAAD_APP_ID are required for Analytics API sync.');
    err.statusCode = 400;
    throw err;
  }

  const pageSize = Math.min(Math.max(Number(params.limit) || 50, 1), 100);
  const initialOffset = Math.max(0, Number(params.offset) || 0);
  const paginateAll = params.paginate_all !== false && initialOffset === 0;
  const maxPages = 20;

  let currentOffset = initialOffset;
  let totalReported = null;
  const rawRows = [];

  for (let pageIdx = 0; pageIdx < maxPages; pageIdx += 1) {
    const listResponse = await fetchSamvaadInteractions({
      apiKey,
      orgId,
      workspaceId,
      appId,
      startDatetime: params.start_datetime,
      endDatetime: params.end_datetime,
      limit: pageSize,
      offset: currentOffset,
      includeTranscript: params.include_transcript,
      includeForwardedCalls: params.include_forwarded_calls !== false,
      forwardedOnly: Boolean(params.forwarded_only)
    });

    const pageRows = Array.isArray(listResponse)
      ? listResponse
      : (listResponse.interactions || listResponse.data || listResponse.items || []);

    if (typeof listResponse?.total === 'number' && Number.isFinite(listResponse.total)) {
      totalReported = listResponse.total;
    }

    rawRows.push(...pageRows);

    if (!paginateAll || pageRows.length < pageSize) {
      break;
    }
    currentOffset += pageRows.length;
    if (totalReported !== null && currentOffset >= totalReported) {
      break;
    }
  }

  // Process main calls before forwarded legs so parent CallRecords exist for reconciliation
  const rows = [...rawRows].sort((a, b) => {
    const aFwd = Boolean(a?.is_forwarded_call || a?.parent_interaction_id || a?.forwarded_from_interaction_id);
    const bFwd = Boolean(b?.is_forwarded_call || b?.parent_interaction_id || b?.forwarded_from_interaction_id);
    if (aFwd !== bFwd) return Number(aFwd) - Number(bFwd);
    const aMs = parseUtcEpochMs(a?.start_datetime || a?.created_at, 0);
    const bMs = parseUtcEpochMs(b?.start_datetime || b?.created_at, 0);
    return aMs - bMs;
  });

  let imported = 0;
  let duplicates = 0;
  let skippedDebug = 0;
  const errors = [];

  for (const item of rows) {
    const mapped = mapSarvamAnalyticsItem(item, {
      appId,
      expectedDeploymentId: config.samvaadExpectedDeploymentId,
      fallbackDirection: 'inbound'
    });
    const interactionId = mapped.interactionId;
    if (!interactionId) continue;
    // Company workspaces: process each provider call only in the company that owns it.
    if (typeof store.ownsProviderCall === 'function'
      && !(await store.ownsProviderCall({
        attemptId: mapped.attemptId || '',
        interactionId,
        deploymentId: mapped.payload.deployment_id || '',
        appId: mapped.payload.app_id || appId
      }))) continue;

    if (mapped.isDebugCall && !params.include_debug) {
      const linkedAttempt = mapped.attemptId ? await store.getCallByAttemptId(mapped.attemptId) : null;
      if (!linkedAttempt) {
        skippedDebug += 1;
        continue;
      }
    }

    try {
      const existingCall = await store.getCallByInteractionId(interactionId);
      const { existingHasTranscript, alreadySyncedAndSettled } = evaluateExistingCallSyncState(
        existingCall,
        mapped.payload
      );

      if (alreadySyncedAndSettled && !params.force_reingest) {
        duplicates += 1;
        continue;
      }

      let transcriptData = mapped.rawTranscript;
      const hasTranscript = Array.isArray(transcriptData) ? transcriptData.length > 0 : Boolean(transcriptData);
      if (!hasTranscript && !existingHasTranscript && params.include_transcript !== false) {
        const fetchedTr = await fetchSamvaadTranscript({ apiKey, orgId, workspaceId, appId, interactionId });
        transcriptData = fetchedTr?.interaction_transcript || fetchedTr?.original_transcript || fetchedTr?.messages || fetchedTr?.transcript || fetchedTr || [];
      }

      const res = await ingestSamvaadInteraction({
        config: { ...config, sarvamOrgId: orgId, sarvamWorkspaceId: workspaceId },
        store,
        payload: {
          ...mapped.payload,
          interaction_transcript: transcriptData || []
        },
        source: 'sarvam_analytics_sync',
        triggerN8n: Boolean(params.trigger_n8n),
        fetchRecordingIfPermitted: Boolean(params.include_recordings)
      });

      if (res.duplicate) duplicates += 1;
      else imported += 1;
    } catch (err) {
      errors.push({ interactionId, error: err?.message || 'Sync item error' });
    }
  }

  const syncedIso = new Date().toISOString();
  try {
    const settings = await store.getSettings();
    await store.updateSettings({
      sarvamVoiceStatus: {
        ...(settings.sarvamVoiceStatus || {}),
        lastSyncedAt: syncedIso,
        lastProviderReconciliationAt: syncedIso
      }
    });
  } catch {
    // non-fatal status timestamp update
  }
  if (!params._skipBillingReconcile) {
    await reconcileSarvamBillingStatusFromCalls({ config, store, nowIso: syncedIso }).catch(() => {});
  }

  return {
    ok: true,
    totalProviderCount: totalReported ?? rows.length,
    scanned: rows.length,
    imported,
    duplicates,
    skippedDebug,
    errors,
    syncedAt: syncedIso
  };
}

export async function syncSarvamAttempts({ config, store, params = {} }) {
  config = await providerConfigForStore(store, config);
  const apiKey = config.samvaadApiKey || config.sarvamAnalyticsApiKey;
  if (!apiKey) {
    const err = new Error('SAMVAAD_API_KEY (Sarvam Voice Agents Workspace API Key) is required for Attempts API sync.');
    err.statusCode = 503;
    throw err;
  }
  const orgId = params.org_id || config.sarvamOrgId;
  const workspaceId = params.workspace_id || config.sarvamWorkspaceId;
  const appId = params.app_id || config.samvaadExpectedAppId;
  if (!orgId || !workspaceId || !appId) {
    const err = new Error('SARVAM_ORG_ID, SARVAM_WORKSPACE_ID, and SARVAM_SAMVAAD_APP_ID are required for Attempts API sync.');
    err.statusCode = 400;
    throw err;
  }

  const pageSize = Math.min(Math.max(Number(params.limit) || 50, 1), 100);
  const initialOffset = Math.max(0, Number(params.offset) || 0);
  const paginateAll = params.paginate_all !== false && initialOffset === 0;
  const maxPages = 20;

  let currentOffset = initialOffset;
  let totalReported = null;
  const rows = [];

  for (let pageIdx = 0; pageIdx < maxPages; pageIdx += 1) {
    const listResponse = await fetchSamvaadAttempts({
      apiKey,
      orgId,
      workspaceId,
      appId,
      startDatetime: params.start_datetime,
      endDatetime: params.end_datetime,
      limit: pageSize,
      offset: currentOffset
    });

    const pageRows = Array.isArray(listResponse)
      ? listResponse
      : (listResponse.attempts || listResponse.items || listResponse.data || []);

    if (typeof listResponse?.total === 'number' && Number.isFinite(listResponse.total)) {
      totalReported = listResponse.total;
    }

    rows.push(...pageRows);

    if (!paginateAll || pageRows.length < pageSize) {
      break;
    }
    currentOffset += pageRows.length;
    if (totalReported !== null && currentOffset >= totalReported) {
      break;
    }
  }

  let updated = 0;
  let duplicates = 0;
  let skippedDebug = 0;
  const errors = [];

  for (const item of rows) {
    const mapped = mapSarvamAnalyticsItem(item, {
      appId,
      expectedDeploymentId: config.samvaadExpectedDeploymentId,
      fallbackDirection: 'outbound',
      isAttempt: true
    });
    const attemptId = mapped.attemptId || '';
    const interactionId = mapped.interactionId || '';
    if (!attemptId && !interactionId) continue;
    if (typeof store.ownsProviderCall === 'function'
      && !(await store.ownsProviderCall({
        attemptId,
        interactionId,
        deploymentId: mapped.payload.deployment_id || '',
        appId: mapped.payload.app_id || appId
      }))) continue;

    if (mapped.isDebugCall && !params.include_debug) {
      const linkedAttempt = attemptId ? await store.getCallByAttemptId(attemptId) : null;
      if (!linkedAttempt) {
        skippedDebug += 1;
        continue;
      }
    }

    try {
      const existingCall = interactionId
        ? (await store.getCallByInteractionId(interactionId)) || (attemptId ? await store.getCallByAttemptId(attemptId) : null)
        : (attemptId ? await store.getCallByAttemptId(attemptId) : null);
      const { existingHasTranscript, alreadySyncedAndSettled } = evaluateExistingCallSyncState(
        existingCall,
        mapped.payload
      );

      if (alreadySyncedAndSettled && !params.force_reingest) {
        duplicates += 1;
        continue;
      }

      let transcriptData = mapped.rawTranscript;
      const hasTranscript = Array.isArray(transcriptData) ? transcriptData.length > 0 : Boolean(transcriptData);
      if (interactionId && interactionId.includes('/') && !hasTranscript && !existingHasTranscript && params.include_transcript !== false) {
        const fetchedTr = await fetchSamvaadTranscript({ apiKey, orgId, workspaceId, appId, interactionId });
        transcriptData = fetchedTr?.interaction_transcript || fetchedTr?.original_transcript || fetchedTr?.messages || fetchedTr?.transcript || fetchedTr || null;
      }

      const res = await ingestSamvaadInteraction({
        config: { ...config, sarvamOrgId: orgId, sarvamWorkspaceId: workspaceId },
        store,
        payload: {
          ...mapped.payload,
          interaction_transcript: transcriptData || []
        },
        source: 'sarvam_attempts_sync',
        triggerN8n: Boolean(params.trigger_n8n),
        fetchRecordingIfPermitted: Boolean(params.include_recordings)
      });

      if (res.duplicate) duplicates += 1;
      else updated += 1;
    } catch (err) {
      errors.push({ attemptId: attemptId || interactionId, error: err?.message || 'Attempt sync error' });
    }
  }

  const syncedIso = new Date().toISOString();
  try {
    const settings = await store.getSettings();
    await store.updateSettings({
      sarvamVoiceStatus: {
        ...(settings.sarvamVoiceStatus || {}),
        lastAttemptsSyncedAt: syncedIso,
        lastProviderReconciliationAt: syncedIso
      }
    });
  } catch {
    // non-fatal
  }
  if (!params._skipBillingReconcile) {
    await reconcileSarvamBillingStatusFromCalls({ config, store, nowIso: syncedIso }).catch(() => {});
  }

  return {
    ok: true,
    totalProviderCount: totalReported ?? rows.length,
    scanned: rows.length,
    updated,
    imported: updated,
    duplicates,
    skippedDebug,
    errors,
    syncedAt: syncedIso
  };
}

// Shared single-flight guard + cooldown so rapid active-call polls from multiple tabs
// or 2-3s intervals coalesce into at most one lightweight Sarvam request per 2 seconds.
const ACTIVE_SYNC_COOLDOWN_MS = 2_000;
let activeSyncInFlight = null;
let lastActiveSyncAtMs = 0;
let lastActiveSyncResult = null;

/**
 * Lightweight active-call-only status reconciliation against Sarvam Analytics /attempts.
 * - Zero Sarvam requests when no call is active.
 * - One targeted narrow-window request per unique (orgId, workspaceId, appId) instead of
 *   scanning 30 days across every company sequentially.
 * - Preserves company isolation by routing each matched attempt strictly to its owning companyId.
 * - Works for all existing and dynamically created future companies.
 */
export async function syncActiveCallsStatus({
  config,
  store,
  fetchAttemptsFn = fetchSamvaadAttempts,
  fetchTranscriptFn = fetchSamvaadTranscript,
  nowMs = Date.now(),
  bypassCooldown = false
} = {}) {
  if (activeSyncInFlight) return activeSyncInFlight;
  if (!bypassCooldown && lastActiveSyncResult && nowMs - lastActiveSyncAtMs < ACTIVE_SYNC_COOLDOWN_MS) {
    return { ...lastActiveSyncResult, coalesced: true };
  }

  activeSyncInFlight = (async () => {
    try {
      const companies = [];
      if (store.registry?.list) {
        await store.registry.refresh?.().catch(() => {});
        for (const comp of store.registry.list()) {
          if (comp.archived || comp.platformStatus === 'pending_approval') continue;
          companies.push(comp);
        }
      } else {
        const ctx = typeof store.companyContext === 'function' ? await store.companyContext().catch(() => null) : null;
        companies.push({ companyId: ctx?.companyId || '', name: ctx?.name || '' });
      }

      const maxActiveAgeMs = 24 * 60 * 60 * 1000;
      const activeTargets = [];
      for (const comp of companies) {
        const runner = store.registry?.list && comp.companyId ? (fn) => runInCompany(comp.companyId, fn) : (fn) => fn();
        await runner(async () => {
          const calls = await store.listCalls({ limit: 50 }).catch(() => []);
          const compActive = calls.filter((c) => {
            if (!c || c.isSample || c.channel === 'browser_mic' || c.channel === 'browser_text') return false;
            if (!isActiveCallStatus(c.status)) return false;
            if (!c.attemptId && !c.interactionId) return false;
            const startedMs = Date.parse(c.startedAt || c.createdAt || '');
            return !Number.isFinite(startedMs) || nowMs - startedMs <= maxActiveAgeMs;
          });
          if (!compActive.length) return;
          const compCfg = await providerConfigForStore(store, config);
          const apiKey = compCfg.samvaadApiKey || compCfg.sarvamAnalyticsApiKey;
          const orgId = compCfg.sarvamOrgId;
          const workspaceId = compCfg.sarvamWorkspaceId;
          if (!apiKey || !orgId || !workspaceId) return;
          for (const call of compActive) {
            const appId = call.appId || compCfg.samvaadExpectedAppId;
            if (!appId) continue;
            activeTargets.push({
              companyId: comp.companyId || call.companyId || '',
              call,
              apiKey,
              orgId,
              workspaceId,
              appId,
              expectedDeploymentId: call.deploymentId || compCfg.samvaadExpectedDeploymentId || '',
              providerConfig: { ...compCfg, sarvamOrgId: orgId, sarvamWorkspaceId: workspaceId }
            });
          }
        });
      }

      if (!activeTargets.length) {
        const emptyRes = { ok: true, activeCount: 0, updated: 0, skipped: true, syncedAt: new Date(nowMs).toISOString() };
        lastActiveSyncAtMs = Date.now();
        lastActiveSyncResult = emptyRes;
        return emptyRes;
      }

      // Group active calls by shared provider app so one single Sarvam request serves all companies on that app
      const groups = new Map();
      for (const target of activeTargets) {
        const groupKey = `${target.orgId}|${target.workspaceId}|${target.appId}`;
        if (!groups.has(groupKey)) groups.set(groupKey, []);
        groups.get(groupKey).push(target);
      }

      let updated = 0;
      const errors = [];
      const allMatchedCallIds = new Set();
      for (const targets of groups.values()) {
        const sample = targets[0];
        const earliestMs = targets.reduce((min, t) => {
          const ms = Date.parse(t.call.startedAt || t.call.createdAt || '');
          return Number.isFinite(ms) ? Math.min(min, ms) : min;
        }, nowMs);
        const startDatetime = new Date(earliestMs - 10 * 60_000).toISOString();
        const endDatetime = new Date(Date.now() + 2 * 60_000).toISOString();
        const pageSize = 100;
        const maxPages = 5;

        const byAttemptId = new Map();
        const byInteractionId = new Map();
        const unmatchedIds = new Set();
        for (const t of targets) {
          if (t.call.attemptId) {
            byAttemptId.set(t.call.attemptId, t);
            unmatchedIds.add(t.call.callId);
          }
          if (t.call.interactionId) {
            byInteractionId.set(t.call.interactionId, t);
            unmatchedIds.add(t.call.callId);
          }
        }

        // Sarvam Analytics /attempts is ordered by attempt_id UUID (NOT chronologically),
        // so paginate with early exit until every active target is matched or pages end.
        const matchedItems = [];
        for (let pageIdx = 0; pageIdx < maxPages && unmatchedIds.size > 0; pageIdx += 1) {
          let response;
          try {
            response = await fetchAttemptsFn({
              apiKey: sample.apiKey,
              orgId: sample.orgId,
              workspaceId: sample.workspaceId,
              appId: sample.appId,
              startDatetime,
              endDatetime,
              limit: pageSize,
              offset: pageIdx * pageSize
            });
          } catch (err) {
            errors.push({ appId: sample.appId, error: err?.message || 'Attempts fetch failed' });
            break;
          }

          const rows = Array.isArray(response)
            ? response
            : (response?.attempts || response?.items || response?.data || []);

          for (const item of rows) {
            const mapped = mapSarvamAnalyticsItem(item, {
              appId: sample.appId,
              expectedDeploymentId: sample.expectedDeploymentId,
              fallbackDirection: 'outbound',
              isAttempt: true
            });
            const matchedTarget = (mapped.attemptId && byAttemptId.get(mapped.attemptId))
              || (mapped.interactionId && byInteractionId.get(mapped.interactionId))
              || null;
            if (!matchedTarget) continue;
            if (unmatchedIds.has(matchedTarget.call.callId)) {
              unmatchedIds.delete(matchedTarget.call.callId);
              allMatchedCallIds.add(matchedTarget.call.callId);
              matchedItems.push({ mapped, matchedTarget });
            }
          }

          const total = typeof response?.total === 'number' && Number.isFinite(response.total) ? response.total : null;
          if (rows.length < pageSize) break;
          if (total !== null && (pageIdx + 1) * pageSize >= total) break;
        }

        for (const { mapped, matchedTarget } of matchedItems) {
          const runner = store.registry?.list && matchedTarget.companyId
            ? (fn) => runInCompany(matchedTarget.companyId, fn)
            : (fn) => fn();

          await runner(async () => {
            try {
              const existingCall = await store.getCall(matchedTarget.call.callId);
              if (!existingCall || !isActiveCallStatus(existingCall.status)) return;
              const { alreadySyncedAndSettled, existingHasTranscript } = evaluateExistingCallSyncState(existingCall, mapped.payload);
              if (alreadySyncedAndSettled) return;

              let transcriptData = mapped.rawTranscript;
              const hasTranscript = Array.isArray(transcriptData) ? transcriptData.length > 0 : Boolean(transcriptData);
              if (mapped.interactionId && mapped.interactionId.includes('/') && !hasTranscript && !existingHasTranscript) {
                const fetchedTr = await fetchTranscriptFn({
                  apiKey: matchedTarget.apiKey,
                  orgId: matchedTarget.orgId,
                  workspaceId: matchedTarget.workspaceId,
                  appId: matchedTarget.appId,
                  interactionId: mapped.interactionId
                }).catch(() => null);
                transcriptData = fetchedTr?.interaction_transcript || fetchedTr?.original_transcript || fetchedTr?.messages || fetchedTr?.transcript || fetchedTr || null;
              }

              const res = await ingestSamvaadInteraction({
                config: matchedTarget.providerConfig,
                store,
                payload: {
                  ...mapped.payload,
                  interaction_transcript: transcriptData || []
                },
                source: 'sarvam_active_poll',
                triggerN8n: false,
                fetchRecordingIfPermitted: false
              });
              if (!res?.duplicate) updated += 1;
            } catch (err) {
              errors.push({ callId: matchedTarget.call.callId, error: err?.message || 'Active sync ingest error' });
            }
          });
        }
      }

      const result = {
        ok: true,
        activeCount: activeTargets.length,
        groupsQueried: groups.size,
        updated,
        errors,
        syncedAt: new Date().toISOString()
      };
      // Persist lastSyncedAt quietly on still-unmatched active calls (no callevents flooding)
      for (const target of activeTargets) {
        if (allMatchedCallIds.has(target.call.callId)) continue;
        const runner = store.registry?.list && target.companyId
          ? (fn) => runInCompany(target.companyId, fn)
          : (fn) => fn();
        await runner(async () => {
          await store.recordOrUpdateCall({
            callId: target.call.callId,
            lastSyncedAt: result.syncedAt
          }).catch(() => {});
        });
      }
      lastActiveSyncAtMs = Date.now();
      lastActiveSyncResult = result;
      return result;
    } finally {
      activeSyncInFlight = null;
    }
  })();

  return activeSyncInFlight;
}

/**
 * Scoped single-attempt reconciliation against Sarvam Analytics APIs.
 * - Never initiates a new outbound call.
 * - Queries Sarvam /attempts with exact `filter_conditions` by `attempt_id` first
 *   (falling back to bounded pagination only if the provider ignores the filter or
 *   when reconciling solely by `interaction_id`).
 * - When an interaction_id exists, enriches duration, end_datetime, ended_by, and transcript.
 * - Persists `lastSyncedAt` even when the provider has not indexed the attempt yet.
 */
export async function reconcileSingleCallAttempt({
  config,
  store,
  callId,
  fetchAttemptsFn = fetchSamvaadAttempts,
  fetchInteractionsFn = fetchSamvaadInteractions,
  fetchTranscriptFn = fetchSamvaadTranscript
} = {}) {
  const syncedAt = new Date().toISOString();
  const existingCall = callId ? await store.getCall(callId) : null;
  if (!existingCall) {
    const err = new Error('Call record not found.');
    err.statusCode = 404;
    throw err;
  }
  if (!existingCall.attemptId && !existingCall.interactionId) {
    return {
      ok: true,
      foundInProvider: false,
      updated: false,
      syncedAt,
      providerOutcome: existingCall.providerStatus || existingCall.status || '',
      note: 'This call has no Sarvam attempt or interaction ID yet.',
      call: existingCall
    };
  }

  const compCfg = await providerConfigForStore(store, config);
  const apiKey = compCfg.samvaadApiKey || compCfg.sarvamAnalyticsApiKey;
  const orgId = compCfg.sarvamOrgId;
  const workspaceId = compCfg.sarvamWorkspaceId;
  const appId = existingCall.appId || compCfg.samvaadExpectedAppId;
  if (!apiKey || !orgId || !workspaceId || !appId) {
    const err = new Error('Sarvam Analytics credentials or app mapping are incomplete for this company.');
    err.statusCode = 503;
    throw err;
  }

  const baseMs = Date.parse(existingCall.startedAt || existingCall.createdAt || '');
  const startDatetime = Number.isFinite(baseMs)
    ? new Date(baseMs - 15 * 60_000).toISOString()
    : new Date(Date.now() - 24 * 60 * 60_000).toISOString();
  const endDatetime = new Date(Date.now() + 5 * 60_000).toISOString();
  const expectedDeploymentId = existingCall.deploymentId || compCfg.samvaadExpectedDeploymentId || '';

  let matchedMapped = null;
  if (existingCall.attemptId) {
    // Primary exact lookup via Sarvam Analytics filter_conditions (verified HTTP 200)
    const filteredRes = await fetchAttemptsFn({
      apiKey,
      orgId,
      workspaceId,
      appId,
      startDatetime,
      endDatetime,
      limit: 20,
      offset: 0,
      filterConditions: [{ field: 'attempt_id', operator: 'equals', value: existingCall.attemptId }]
    });
    const filteredRows = Array.isArray(filteredRes)
      ? filteredRes
      : (filteredRes?.attempts || filteredRes?.items || filteredRes?.data || []);
    const exactAttempt = filteredRows.find(
      (item) => cleanSarvamSentinel(item.attempt_id || item.job_id || item.id) === existingCall.attemptId
    );
    if (exactAttempt) {
      matchedMapped = mapSarvamAnalyticsItem(exactAttempt, {
        appId,
        expectedDeploymentId,
        fallbackDirection: existingCall.direction || 'outbound',
        isAttempt: true
      });
    } else if (filteredRows.length >= 20) {
      // Fallback bounded pagination only if provider returned unfiltered rows
      for (let pageIdx = 0; pageIdx < 5 && !matchedMapped; pageIdx += 1) {
        const res = await fetchAttemptsFn({
          apiKey, orgId, workspaceId, appId, startDatetime, endDatetime, limit: 100, offset: pageIdx * 100
        });
        const rows = Array.isArray(res) ? res : (res?.attempts || res?.items || res?.data || []);
        const hit = rows.find((item) => cleanSarvamSentinel(item.attempt_id || item.job_id || item.id) === existingCall.attemptId);
        if (hit) {
          matchedMapped = mapSarvamAnalyticsItem(hit, {
            appId,
            expectedDeploymentId,
            fallbackDirection: existingCall.direction || 'outbound',
            isAttempt: true
          });
          break;
        }
        if (rows.length < 100) break;
      }
    }
  }

  // Enrich from /interactions when we have an interactionId (or the call only has interactionId)
  const lookupInteractionId = matchedMapped?.interactionId || existingCall.interactionId || '';
  if (lookupInteractionId && lookupInteractionId.includes('/')) {
    const needsInteractionDetails = !matchedMapped
      || !(Number(matchedMapped.payload.duration) > 0)
      || !matchedMapped.payload.end_datetime
      || !matchedMapped.payload.ended_by;
    if (needsInteractionDetails) {
      const intRes = await fetchInteractionsFn({
        apiKey,
        orgId,
        workspaceId,
        appId,
        startDatetime,
        endDatetime,
        limit: 50,
        offset: 0,
        includeTranscript: false
      }).catch(() => null);
      const intRows = Array.isArray(intRes) ? intRes : (intRes?.interactions || intRes?.items || intRes?.data || []);
      const intHit = intRows.find((row) => cleanSarvamSentinel(row.interaction_id || row.id) === lookupInteractionId);
      if (intHit) {
        const mappedInt = mapSarvamAnalyticsItem(intHit, {
          appId,
          expectedDeploymentId,
          fallbackDirection: existingCall.direction || 'outbound',
          isAttempt: false
        });
        if (!matchedMapped) {
          matchedMapped = mappedInt;
        } else {
          matchedMapped.payload = {
            ...matchedMapped.payload,
            duration: Number(matchedMapped.payload.duration) > 0
              ? matchedMapped.payload.duration
              : mappedInt.payload.duration,
            start_datetime: matchedMapped.payload.start_datetime || mappedInt.payload.start_datetime,
            end_datetime: matchedMapped.payload.end_datetime || mappedInt.payload.end_datetime,
            ended_by: matchedMapped.payload.ended_by || mappedInt.payload.ended_by,
            failure_reason: matchedMapped.payload.failure_reason || mappedInt.payload.failure_reason,
            channel_info: {
              ...(mappedInt.payload.channel_info || {}),
              ...(matchedMapped.payload.channel_info || {})
            }
          };
        }
      }
    }
  }

  if (!matchedMapped) {
    await store.recordOrUpdateCall({ callId: existingCall.callId, lastSyncedAt: syncedAt }).catch(() => {});
    const refreshed = await store.getCall(existingCall.callId);
    return {
      ok: true,
      foundInProvider: false,
      updated: false,
      syncedAt,
      providerOutcome: existingCall.providerStatus || '',
      note: 'Sarvam Analytics has not published this attempt yet. Keep waiting — no new call was placed.',
      call: refreshed || existingCall
    };
  }

  let transcriptData = matchedMapped.rawTranscript;
  const hasIncomingTranscript = Array.isArray(transcriptData) ? transcriptData.length > 0 : Boolean(transcriptData);
  const existingHasTranscript = Boolean(
    (typeof existingCall.transcriptText === 'string' && existingCall.transcriptText.trim().length > 0) ||
    (Array.isArray(existingCall.transcriptTurns) && existingCall.transcriptTurns.length > 0)
  );
  if (matchedMapped.interactionId && matchedMapped.interactionId.includes('/') && !hasIncomingTranscript && !existingHasTranscript) {
    const fetchedTr = await fetchTranscriptFn({
      apiKey,
      orgId,
      workspaceId,
      appId,
      interactionId: matchedMapped.interactionId
    }).catch(() => null);
    transcriptData = fetchedTr?.interaction_transcript || fetchedTr?.original_transcript || fetchedTr?.messages || fetchedTr?.transcript || fetchedTr || null;
  }

  const prevSig = `${existingCall.status}|${existingCall.durationSeconds}|${existingCall.endedAt}|${existingCall.endedBy}|${existingCall.interactionId}|${existingCall.providerStatus}`;
  const ingestRes = await ingestSamvaadInteraction({
    config: compCfg,
    store,
    payload: {
      ...matchedMapped.payload,
      interaction_transcript: transcriptData || []
    },
    source: 'sarvam_manual_refresh',
    triggerN8n: false,
    fetchRecordingIfPermitted: false
  });
  await store.recordOrUpdateCall({ callId: existingCall.callId, lastSyncedAt: syncedAt }).catch(() => {});
  const updatedCall = await store.getCall(existingCall.callId);
  const nextSig = `${updatedCall?.status}|${updatedCall?.durationSeconds}|${updatedCall?.endedAt}|${updatedCall?.endedBy}|${updatedCall?.interactionId}|${updatedCall?.providerStatus}`;
  const changed = !ingestRes?.duplicate || prevSig !== nextSig;
  const providerOutcome = matchedMapped.payload.connectivity_status || matchedMapped.payload.status || '';
  return {
    ok: true,
    foundInProvider: true,
    updated: changed,
    syncedAt,
    providerOutcome,
    note: changed
      ? `Updated from Sarvam Analytics (${providerOutcome || updatedCall?.status || 'synced'}).`
      : `Matches latest Sarvam Analytics result (${providerOutcome || updatedCall?.status || 'synced'}).`,
    call: updatedCall || ingestRes?.call || existingCall
  };
}

const PROVIDER_ACCEPTED_OUTBOUND_STATUSES = new Set([
  'completed', 'busy', 'no_answer', 'missed', 'dropped',
  'connected', 'active', 'in_progress', 'ringing', 'queued', 'initiated'
]);

const HTTP_402_PATTERN = /\b402\b|insufficient\s+(?:balance|credits)|no\s+credits\s+available|credits?\s+exhausted/i;

/**
 * Reconciles cached sarvamBillingStatus strictly from persisted real provider call records
 * across all companies sharing the active customer account.
 * Never forces Calling Ready: clears a stale HTTP 402 only when a genuine provider-accepted
 * outbound call (with a real attemptId or interactionId) succeeded strictly AFTER both
 * sarvamBillingStatus.observedAt and any persisted 402 outbound failure on the same account.
 */
export async function reconcileSarvamBillingStatusFromCalls({ config, store, nowIso = new Date().toISOString() } = {}) {
  if (!store || typeof store.getSettings !== 'function' || typeof store.updateSettings !== 'function') {
    return { changed: false, state: 'unknown', reason: 'store_unavailable' };
  }
  const resolvedConfig = await providerConfigForStore(store, config || {});
  const settings = await store.getSettings();
  const billing = settings?.sarvamBillingStatus || {};
  const currentState = String(billing.state || 'unknown').toLowerCase();
  if (currentState === 'available') {
    return { changed: false, state: 'available', reason: 'already_available' };
  }

  const targetAccountId = String(resolvedConfig.customerAccountId || settings?.customerAccountId || '').trim();
  const expectedAppId = String(resolvedConfig.samvaadExpectedAppId || '').trim();

  const candidateStores = [];
  if (store.registry && typeof store.registry.companyIdsForWork === 'function' && typeof store.registry.storeFor === 'function') {
    await store.registry.refresh?.().catch(() => {});
    for (const cid of store.registry.companyIdsForWork()) {
      const rec = store.registry.getRecord?.(cid);
      const recAccountId = String(rec?.accountId || '').trim();
      if (!targetAccountId || !recAccountId || recAccountId === targetAccountId) {
        candidateStores.push(store.registry.storeFor(cid));
      }
    }
  } else if (typeof store.listCalls === 'function') {
    candidateStores.push(store);
  }

  const allCalls = [];
  for (const s of candidateStores) {
    if (typeof s?.listCalls !== 'function') continue;
    const rows = await s.listCalls({ includeSample: false }).catch(() => []);
    if (Array.isArray(rows)) allCalls.push(...rows);
  }

  let latestAccepted = null;
  let latestAcceptedMs = 0;
  let latest402 = null;
  let latest402Ms = 0;

  for (const call of allCalls) {
    if (!call || call.isSample) continue;
    if (String(call.direction || '').toLowerCase() !== 'outbound') continue;
    if (expectedAppId && call.appId && String(call.appId).trim() !== expectedAppId) continue;

    const status = String(call.status || '').toLowerCase().trim();
    const callMs = parseUtcEpochMs(call.startedAt || call.endedAt || call.createdAt, 0);
    if (!callMs) continue;

    const attemptId = cleanSarvamSentinel(call.attemptId);
    const interactionId = cleanSarvamSentinel(call.interactionId);
    if (PROVIDER_ACCEPTED_OUTBOUND_STATUSES.has(status) && (attemptId || interactionId)) {
      if (callMs > latestAcceptedMs) {
        latestAcceptedMs = callMs;
        latestAccepted = call;
      }
    } else if (status === 'failed' && HTTP_402_PATTERN.test(`${call.failureReason || ''} ${call.aiSummary || ''}`)) {
      if (callMs > latest402Ms) {
        latest402Ms = callMs;
        latest402 = call;
      }
    }
  }

  const cachedBlockedMs = currentState === 'blocked' ? parseUtcEpochMs(billing.observedAt, 0) : 0;
  const latestBlockingMs = Math.max(cachedBlockedMs, latest402Ms);

  if (latestAccepted && latestAcceptedMs > latestBlockingMs) {
    const observedAt = normalizeUtcIsoTimestamp(latestAccepted.startedAt || latestAccepted.endedAt || latestAccepted.createdAt, nowIso);
    const nextBilling = {
      state: 'available',
      httpStatus: 200,
      errorCategory: '',
      observedAt,
      checkedAt: nowIso,
      clearedAt: nowIso,
      source: 'provider_outbound_succeeded_after_402',
      evidenceCallId: latestAccepted.callId || '',
      evidenceAttemptId: cleanSarvamSentinel(latestAccepted.attemptId),
      evidenceInteractionId: cleanSarvamSentinel(latestAccepted.interactionId),
      lastError: ''
    };
    await store.updateSettings({ sarvamBillingStatus: nextBilling });
    return {
      changed: true,
      state: 'available',
      previousState: currentState,
      previousObservedAt: billing.observedAt || '',
      evidenceCallId: nextBilling.evidenceCallId,
      evidenceAttemptId: nextBilling.evidenceAttemptId,
      evidenceInteractionId: nextBilling.evidenceInteractionId,
      observedAt
    };
  }

  if (latest402 && latest402Ms > cachedBlockedMs && currentState !== 'pending_recheck') {
    const observedAt = normalizeUtcIsoTimestamp(latest402.startedAt || latest402.endedAt || latest402.createdAt, nowIso);
    const classified = classifySarvamProviderError({ httpStatus: 402, detail: latest402.failureReason || latest402.aiSummary || '' });
    await store.updateSettings({
      sarvamBillingStatus: {
        state: 'blocked',
        httpStatus: 402,
        errorCategory: classified.category,
        observedAt,
        checkedAt: nowIso,
        source: 'latest_persisted_outbound_provider_response',
        lastError: latest402.failureReason || classified.summary
      }
    });
    return { changed: true, state: 'blocked', observedAt, reason: 'newer_402_persisted' };
  }

  return {
    changed: false,
    state: currentState,
    reason: latestAccepted ? 'blocked_event_is_newer_or_equal' : 'no_newer_accepted_outbound_call'
  };
}

export async function reconcileSarvamProviderData({
  config,
  store,
  includeRecordings = false,
  includeDebug = false,
  triggerN8n = false
} = {}) {
  const beforeCalls = await store.listCalls({ includeSample: false });
  const crmCallsBefore = beforeCalls.length;

  const interactionsRes = await syncSamvaadAnalyticsHistory({
    config,
    store,
    params: {
      limit: 100,
      offset: 0,
      paginate_all: true,
      include_transcript: true,
      include_recordings: includeRecordings,
      include_debug: includeDebug,
      trigger_n8n: triggerN8n,
      _skipBillingReconcile: true
    }
  });

  const attemptsRes = await syncSarvamAttempts({
    config,
    store,
    params: {
      limit: 100,
      offset: 0,
      paginate_all: true,
      include_transcript: true,
      include_recordings: includeRecordings,
      include_debug: includeDebug,
      trigger_n8n: triggerN8n,
      _skipBillingReconcile: true
    }
  });

  const billingReconciliation = await reconcileSarvamBillingStatusFromCalls({ config, store }).catch(() => ({
    changed: false,
    state: 'unknown',
    reason: 'reconcile_error'
  }));

  // Backfill any CallRecord missing a CallSummary
  const [afterCalls, existingSummaries] = await Promise.all([
    store.listCalls({ includeSample: false }),
    store.listCallSummaries({ includeSample: false })
  ]);
  const summaryCallIds = new Set(existingSummaries.map((s) => s.callId));
  let backfilledSummaries = 0;

  for (const call of afterCalls) {
    if (!summaryCallIds.has(call.callId)) {
      try {
        const customer = call.customerId ? await store.getCustomer(call.customerId) : null;
        const lead = call.leadId ? await store.getLead(call.leadId) : null;
        await generateAndPersistCallSummary({
          config,
          store,
          call,
          customer,
          lead,
          transcriptText: call.transcriptText || '',
          turns: call.transcriptTurns || [],
          precomputedAnalysis: call.analysis || null,
          mode: 'direct',
          source: 'reconciliation_backfill'
        });
        backfilledSummaries += 1;
      } catch {
        // non-fatal per-call summary backfill
      }
    }
  }

  const retryRes = await retryPendingN8nEvents({ config, store }).catch(() => ({ retried: 0, results: [] }));
  const latestCall = afterCalls[0] || null;
  const reconciledAt = new Date().toISOString();

  try {
    const settings = await store.getSettings();
    await store.updateSettings({
      sarvamVoiceStatus: {
        ...(settings.sarvamVoiceStatus || {}),
        lastSyncedAt: reconciledAt,
        lastAttemptsSyncedAt: reconciledAt,
        lastProviderReconciliationAt: reconciledAt
      }
    });
  } catch {
    // non-fatal
  }

  return {
    ok: true,
    reconciledAt,
    providerInteractionsTotal: interactionsRes.totalProviderCount,
    providerInteractionsScanned: interactionsRes.scanned,
    providerAttemptsTotal: attemptsRes.totalProviderCount,
    providerAttemptsScanned: attemptsRes.scanned,
    crmCallsBefore,
    crmCallsAfter: afterCalls.length,
    importedInteractions: interactionsRes.imported,
    updatedAttempts: attemptsRes.updated,
    duplicatesSkipped: (interactionsRes.duplicates || 0) + (attemptsRes.duplicates || 0),
    debugSkipped: (interactionsRes.skippedDebug || 0) + (attemptsRes.skippedDebug || 0),
    backfilledSummaries,
    n8nRetried: retryRes.retried || 0,
    latestCallId: latestCall?.callId || '',
    latestInteractionId: latestCall?.interactionId || '',
    latestCallAt: latestCall?.startedAt || '',
    billingReconciliation,
    errors: [...(interactionsRes.errors || []), ...(attemptsRes.errors || [])]
  };
}

export function startSamvaadPeriodicSync({ config, store }) {
  if (!config.samvaadAutoSyncEnabled) {
    return { active: false, stop: () => {} };
  }

  const intervalMs = Math.max(30, Number(config.samvaadSyncIntervalSeconds) || 60) * 1000;
  let inFlight = false;
  let isFirstTick = true;

  const runSync = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      // Wait for MongoDB initial connect & company registry load before syncing so we don't
      // evaluate defaultCompany against the uninitialized legacy account scope at boot.
      if (typeof store.waitUntilReady === 'function') {
        await Promise.race([
          store.waitUntilReady().catch(() => null),
          new Promise((resolve) => setTimeout(resolve, 15_000))
        ]);
      }
      await store.registry?.refresh?.().catch(() => {});

      const lookbackHours = isFirstTick ? 7 * 24 : 48;
      isFirstTick = false;
      const startDatetime = new Date(Date.now() - lookbackHours * 3600 * 1000).toISOString();
      const endDatetime = new Date(Date.now() + 60_000).toISOString();
      const syncParams = {
        start_datetime: startDatetime,
        end_datetime: endDatetime,
        limit: 100,
        offset: 0,
        paginate_all: true,
        include_transcript: true,
        include_recordings: false,
        include_debug: false,
        trigger_n8n: false,
        _skipBillingReconcile: true
      };
      await runForAllCompanies(store, async () => {
        const companyCfg = await providerConfigForStore(store, config);
        if (!companyCfg.samvaadApiKey && !companyCfg.sarvamAnalyticsApiKey) return;
        await syncSamvaadAnalyticsHistory({ config, store, params: syncParams });
        await syncSarvamAttempts({ config, store, params: syncParams });
        await retryPendingN8nEvents({ config, store }).catch(() => {});
      });
      await reconcileSarvamBillingStatusFromCalls({ config, store }).catch(() => {});
    } catch (err) {
      console.warn(`[SAMVAAD SYNC] Periodic sync skipped: ${err?.message || 'unknown error'}`);
    } finally {
      inFlight = false;
    }
  };

  const startupTimer = setTimeout(runSync, 5_000);
  startupTimer.unref();
  const intervalTimer = setInterval(runSync, intervalMs);
  intervalTimer.unref();

  return {
    active: true,
    intervalMs,
    stop: () => {
      clearTimeout(startupTimer);
      clearInterval(intervalTimer);
    }
  };
}

export async function lookupCustomerMemoryOnStart({ store, input }) {
  const qualCtx = getCompanyQualification({ store });
  const rawPhone = input.caller_phone || input.user_phone_number || input.phone_number || input.phone || input.from || '';
  const normalizedPhone = normalizePhoneNumber(rawPhone);
  if (!normalizedPhone) {
    return {
      found: false,
      customer_found: false,
      normalized_phone: '',
      customer_name: '',
      user_name: '',
      do_not_call: false,
      previous_summary: '',
      prior_enquiry: '',
      budget: '',
      budget_interest: '',
      property_preference: '',
      preferred_location: '',
      customer_city: '',
      previous_objections: [],
      previous_requests: [],
      follow_up_history: [],
      interaction_count: 0,
      site_visit_requested: false,
      site_visit_confirmed: false,
      prompt_context: 'New caller — phone number unavailable for CRM lookup.'
    };
  }

  const customer = await store.findCustomerByPhone(normalizedPhone);
  if (!customer) {
    return {
      found: false,
      customer_found: false,
      normalized_phone: normalizedPhone,
      customer_name: '',
      user_name: '',
      do_not_call: false,
      previous_summary: '',
      prior_enquiry: '',
      budget: '',
      budget_interest: '',
      property_preference: '',
      preferred_location: '',
      customer_city: '',
      previous_objections: [],
      previous_requests: [],
      follow_up_history: [],
      interaction_count: 0,
      site_visit_requested: false,
      site_visit_confirmed: false,
      prompt_context: 'New caller — no prior history in the company CRM.'
    };
  }

  const [memory, lead, appointments, followUps] = await Promise.all([
    store.getMemoryByCustomerId(customer.customerId),
    customer.leadId ? store.getLead(customer.leadId) : store.findLeadByPhone(normalizedPhone),
    store.listAppointments(),
    store.listFollowUps ? store.listFollowUps() : Promise.resolve([])
  ]);

  const companyRecord = qualCtx.companyId ? store.registry?.getRecord(qualCtx.companyId) : null;
  const legacyCutoffMs = Date.parse(companyRecord?.profile?.initialized?.legacyArchivedAt || '');
  const lastContactMs = Date.parse(lead?.lastCallAt || customer.lastCallAt || lead?.createdAt || customer.createdAt || '');
  const hasLegacyCommercialData = Boolean(lead?.propertyType || lead?.propertyInterest || lead?.requiredPlotSize || customer.propertyInterest);
  const historicalBusinessContext = Boolean(qualCtx.companyId && !qualCtx.legacyCommercialEnabled && (
    hasLegacyCommercialData || (Number.isFinite(legacyCutoffMs) && (!Number.isFinite(lastContactMs) || lastContactMs < legacyCutoffMs))
  ));
  const openAppt = historicalBusinessContext ? null : appointments.find((a) => (a.customerId === customer.customerId || (lead && a.leadId === lead.leadId)) && a.status !== 'cancelled');
  const openFollowUp = followUps
    .filter((f) => ['pending', 'scheduled', 'in_progress'].includes(f.status))
    .find((f) => (lead && f.leadId === lead.leadId) || canonicalPhoneKey(f.normalizedPhone || f.phone) === canonicalPhoneKey(normalizedPhone));
  const safeOpenFollowUp = historicalBusinessContext ? null : openFollowUp;
  const enrichedFu = safeOpenFollowUp ? enrichFollowUpTask(safeOpenFollowUp, { lead, customer }) : null;
  const previousSummary = historicalBusinessContext ? '' : (memory?.previousSummary || lead?.requirementSummary || '');
  const budget = qualCtx.legacyCommercialEnabled ? (memory?.budget || customer.budget || lead?.budget || '') : '';
  const propertyPreference = qualCtx.legacyCommercialEnabled ? (memory?.propertyPreference || customer.propertyInterest || lead?.propertyType || '') : '';
  const preferredLocation = historicalBusinessContext ? (customer.city || lead?.city || '') : (memory?.preferredLocation || customer.preferredLocation || customer.city || lead?.city || '');
  const objections = memory?.objections?.length ? memory.objections : (customer.objections || []);
  const previousRequests = historicalBusinessContext ? [] : (memory?.previousRequests || []);
  const followUpHistory = historicalBusinessContext ? [] : (memory?.followUpHistory || []).slice(0, 5);

  const summaryParts = [
    `Returning caller${customer.name && !customer.name.startsWith('Caller ') ? `: ${customer.name}` : ''}.`,
    budget ? `Budget: ${budget}.` : '',
    propertyPreference ? `Interest: ${propertyPreference}.` : '',
    preferredLocation ? `Location focus: ${preferredLocation}.` : '',
    objections.length ? `Previous objections: ${objections.join('; ')}.` : '',
    previousRequests.length ? `Previous requests: ${previousRequests.join('; ')}.` : '',
    enrichedFu ? `Pending follow-up: ${enrichedFu.reason || enrichedFu.followUpTypeLabel} (${enrichedFu.dueDisplay}).` : '',
    previousSummary ? `Last summary: ${previousSummary}` : ''
  ].filter(Boolean);

  const cleanUserName = customer.name && !customer.name.startsWith('Caller ') ? customer.name : '';

  return {
    found: true,
    customer_found: true,
    customer_id: customer.customerId,
    lead_id: lead?.leadId || customer.leadId || '',
    normalized_phone: normalizedPhone,
    customer_name: customer.name,
    user_name: cleanUserName,
    classification: customer.classification || lead?.classification || 'WARM',
    do_not_call: Boolean(customer.doNotCall || memory?.doNotCall || lead?.doNotCall),
    whatsapp_consent: Boolean(customer.whatsappConsent || lead?.whatsappConsent),
    previous_summary: previousSummary,
    prior_enquiry: previousSummary || propertyPreference || '',
    budget,
    budget_interest: budget,
    property_preference: propertyPreference,
    preferred_location: preferredLocation,
    customer_city: customer.city || lead?.city || preferredLocation || '',
    previous_objections: objections,
    previous_requests: previousRequests,
    follow_up_history: followUpHistory,
    pending_followup_id: enrichedFu?.followUpId || '',
    pending_followup_reason: enrichedFu?.reason || '',
    pending_followup_due: enrichedFu?.dueDisplay || '',
    interaction_count: memory?.interactionCount || customer.totalCalls || 0,
    last_interaction_at: memory?.lastInteractionAt || customer.lastCallAt || '',
    appointment_requested: Boolean(!historicalBusinessContext && (lead?.siteVisitRequested || openAppt)),
    site_visit_requested: Boolean(qualCtx.legacyCommercialEnabled && (lead?.siteVisitRequested || openAppt)),
    site_visit_confirmed: Boolean(openAppt?.siteVisitConfirmed),
    preferred_visit_time: openAppt?.requestedTime || lead?.preferredVisitTime || '',
    prompt_context: summaryParts.join(' ')
  };
}

