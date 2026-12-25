import { parseIndianBudgetRange } from './callSummary.js';

export const SALES_STAGES = [
  { id: 'new', label: 'New Lead' },
  { id: 'contact_attempted', label: 'Contact Attempted' },
  { id: 'interested', label: 'Interested' },
  { id: 'highly_interested', label: 'Highly Interested' },
  { id: 'followup_scheduled', label: 'Follow-up Scheduled' },
  // NOTE: stage ids site_visit_* are legacy identifiers persisted on old leads; they mean appointment/consultation.
  { id: 'site_visit_scheduled', label: 'Appointment Scheduled' },
  { id: 'site_visit_completed', label: 'Appointment Completed' },
  { id: 'negotiation', label: 'Negotiation' },
  { id: 'converted', label: 'Converted' },
  { id: 'closed', label: 'Closed' }
];

const STAGE_LABEL_MAP = Object.fromEntries(SALES_STAGES.map((s) => [s.id, s.label]));

const UNUSUALLY_HIGH_BUDGET_INR = 250_000_000; // ₹25 Crore review threshold (never silently overwritten)
const UNUSUALLY_LOW_BUDGET_INR = 100_000; // ₹1 Lakh review threshold

function trimNum(n) {
  if (!Number.isFinite(n)) return '';
  const rounded = Math.round(n * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/\.?0+$/, '');
}

/**
 * Formats an INR numeric amount in clean Indian currency units (₹ Lakh / ₹ Crore).
 */
export function formatInrAmount(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 10_000_000) {
    return `₹${trimNum(n / 10_000_000)} Crore`;
  }
  if (n >= 100_000) {
    return `₹${trimNum(n / 100_000)} Lakh`;
  }
  if (n >= 1_000) {
    return `₹${Math.round(n).toLocaleString('en-IN')}`;
  }
  return `₹${Math.round(n)}`;
}

/**
 * Normalizes Hindi/Hinglish/English budget phrases before numeric parsing.
 */
function normalizeIndicBudgetText(raw = '') {
  return String(raw || '')
    .replace(/करो[ड़ड]/g, ' crore ')
    .replace(/लाख/g, ' lakh ')
    .replace(/ह[ज़ज]ार/g, ' thousand ')
    .replace(/₹|rs\.?|inr/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses and formats customer budget cleanly in Indian currency while preserving the
 * original customer statement and flagging unusual/contradictory/ambiguous values for review.
 */
export function formatIndianBudget({ budget = '', budgetMin = null, budgetMax = null } = {}) {
  const rawStatement = String(budget || '').trim();
  const minNum = Number.isFinite(Number(budgetMin)) && Number(budgetMin) > 0 ? Number(budgetMin) : null;
  const maxNum = Number.isFinite(Number(budgetMax)) && Number(budgetMax) > 0 ? Number(budgetMax) : null;

  if (!rawStatement && !minNum && !maxNum) {
    return {
      display: 'Not Discussed',
      budgetMin: null,
      budgetMax: null,
      rawStatement: '',
      negotiable: false,
      needsReview: false,
      reviewReason: ''
    };
  }

  if (/\b(?:negotiable|flexible|open\s+budget|depends\s+on\s+(?:scope|requirement))\b/i.test(rawStatement) && !minNum && !maxNum) {
    return {
      display: 'Negotiable',
      budgetMin: null,
      budgetMax: null,
      rawStatement,
      negotiable: true,
      needsReview: false,
      reviewReason: ''
    };
  }

  let resolvedMin = minNum;
  let resolvedMax = maxNum;

  if (!resolvedMin && !resolvedMax && rawStatement) {
    const normalized = normalizeIndicBudgetText(rawStatement);
    const parsed = parseIndianBudgetRange(normalized);
    resolvedMin = parsed.budgetMin;
    resolvedMax = parsed.budgetMax;

    // Fallback for bare numeric values like "200000" or "5000000"
    if (!resolvedMin && !resolvedMax) {
      const bareDigits = normalized.replace(/,/g, '').match(/^\d{5,12}$/);
      if (bareDigits) {
        const val = Number(bareDigits[0]);
        if (Number.isFinite(val) && val >= 10_000) {
          resolvedMin = val;
          resolvedMax = val;
        }
      }
    }
  }

  // Non-numeric text mistakenly saved into budget (e.g. a product or company name)
  if (!resolvedMin && !resolvedMax) {
    const looksLikeProjectOrNoise = /^[a-z\s.&-]+$/i.test(rawStatement) && !/\d/.test(rawStatement);
    return {
      display: looksLikeProjectOrNoise ? 'Not Discussed' : rawStatement,
      budgetMin: null,
      budgetMax: null,
      rawStatement,
      negotiable: false,
      needsReview: Boolean(rawStatement),
      reviewReason: looksLikeProjectOrNoise
        ? `Saved budget "${rawStatement}" does not contain a numeric amount — review recommended.`
        : `Ambiguous budget statement "${rawStatement}" — review recommended.`
    };
  }

  let needsReview = false;
  let reviewReason = '';

  if (resolvedMin && resolvedMax && resolvedMin > resolvedMax) {
    needsReview = true;
    reviewReason = 'Minimum budget exceeds maximum budget — review recommended.';
    const tmp = resolvedMin;
    resolvedMin = resolvedMax;
    resolvedMax = tmp;
  }

  const peak = Math.max(resolvedMin || 0, resolvedMax || 0);
  const floor = Math.min(resolvedMin || peak, resolvedMax || peak);
  if (!needsReview && peak > UNUSUALLY_HIGH_BUDGET_INR) {
    needsReview = true;
    reviewReason = `Unusually high extracted budget (${formatInrAmount(peak)}) — confirm original statement before quoting.`;
  } else if (!needsReview && floor > 0 && floor < UNUSUALLY_LOW_BUDGET_INR) {
    needsReview = true;
    reviewReason = `Unusually low extracted budget (${formatInrAmount(floor)}) — verify if customer meant Lakhs or Crores.`;
  }

  let display = 'Not Discussed';
  if (resolvedMin && resolvedMax && resolvedMin !== resolvedMax) {
    display = `${formatInrAmount(resolvedMin)} – ${formatInrAmount(resolvedMax)}`;
  } else if (!resolvedMin && resolvedMax) {
    display = `Up to ${formatInrAmount(resolvedMax)}`;
  } else {
    display = formatInrAmount(resolvedMax || resolvedMin);
  }

  if (/\bnegotiable\b/i.test(rawStatement)) {
    display = `${display} (Negotiable)`;
  }

  return {
    display,
    budgetMin: resolvedMin,
    budgetMax: resolvedMax,
    rawStatement,
    negotiable: /\bnegotiable\b/i.test(rawStatement),
    needsReview,
    reviewReason
  };
}

function toIstDateKey(val) {
  if (!val) return '';
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

/**
 * Separates Customer Interest, Contact Status, Follow-up Status, Sales Stage,
 * Communication Eligibility, and Transparent Lead Prioritisation cleanly.
 */
export function enrichLeadCrmState(lead = {}, { calls = [], latestAppt = null, effectiveDoNotCall = false, outboundConsentOnFile = false } = {}) {
  const CALL_GENERATED_SOURCES = new Set([
    'samvaad_webhook', 'sarvam_analytics_sync', 'sarvam_attempts_sync', 'inbound_call', 'outbound_call', 'phone_call'
  ]);
  const COMPLETED_STATUSES = new Set(['completed', 'ended']);
  const UNREACHED_STATUSES = new Set(['no_answer', 'missed', 'unanswered', 'busy', 'failed', 'error', 'dropped']);

  const hasCompletedCall = calls.some((c) => COMPLETED_STATUSES.has(String(c.status || '').toLowerCase()) && Number(c.durationSeconds || 0) >= 8);
  const hasAnyCall = calls.length > 0 || Boolean(lead.lastInteractionId) || Number(lead.lastCallDurationSeconds || 0) > 0 || (lead.callDirection && lead.callDirection !== 'manual') || CALL_GENERATED_SOURCES.has(String(lead.leadSource || '').toLowerCase());
  const allAttemptsUnreached = calls.length > 0 && calls.every((c) => UNREACHED_STATUSES.has(String(c.status || '').toLowerCase()));

  // 1. Contact Status
  let contactStatus = 'not_yet_contacted';
  let contactStatusLabel = 'Not Yet Contacted';
  if (hasCompletedCall || Number(lead.lastCallDurationSeconds || 0) >= 8 || CALL_GENERATED_SOURCES.has(String(lead.leadSource || '').toLowerCase())) {
    contactStatus = 'contacted';
    contactStatusLabel = 'Contacted';
  } else if (allAttemptsUnreached && calls.length >= 2) {
    contactStatus = 'unable_to_reach';
    contactStatusLabel = 'Unable to Reach';
  } else if (hasAnyCall) {
    contactStatus = 'contact_attempted';
    contactStatusLabel = 'Contact Attempted';
  }

  const contacted = contactStatus === 'contacted' || contactStatus === 'contact_attempted' || contactStatus === 'unable_to_reach';

  // 2. Communication Eligibility
  let communicationEligibility = 'eligible';
  let communicationEligibilityLabel = 'Eligible';
  if (effectiveDoNotCall || lead.doNotCall || lead.classification === 'DO_NOT_CALL') {
    communicationEligibility = 'do_not_call';
    communicationEligibilityLabel = 'Do Not Call';
  } else if (!lead.phone && !lead.normalizedPhone) {
    communicationEligibility = 'restricted';
    communicationEligibilityLabel = 'Restricted';
  } else if (String(lead.consentBasis || '').toLowerCase() === 'pending_verification' && !outboundConsentOnFile && !contacted) {
    communicationEligibility = 'restricted';
    communicationEligibilityLabel = 'Restricted';
  }

  // 3. Customer Interest (Never classify uncontacted imports as Interested or unanswered as Not Interested)
  const rawCls = String(lead.classification || '').toUpperCase();
  let interestLevel = 'UNKNOWN';
  let interestLabel = 'Unknown';
  if (communicationEligibility === 'do_not_call') {
    interestLevel = 'DO_NOT_CALL';
    interestLabel = 'Do Not Call';
  } else if (rawCls === 'HOT') {
    interestLevel = 'HOT';
    interestLabel = 'Highly Interested';
  } else if (rawCls === 'NOT_INTERESTED' || (rawCls === 'COLD' && contactStatus === 'contacted')) {
    interestLevel = 'NOT_INTERESTED';
    interestLabel = 'Not Interested';
  } else if ((rawCls === 'WARM' || rawCls === 'NEEDS_HUMAN') && contactStatus === 'contacted') {
    interestLevel = 'WARM';
    interestLabel = 'Interested';
  } else if (rawCls === 'WARM' && lead.manuallyVerifiedFields?.includes('classification')) {
    interestLevel = 'WARM';
    interestLabel = 'Interested';
  }

  // 4. Follow-up Status (Never mark uncontacted default 'pending' leads as requiring follow-up!)
  const todayIst = toIstDateKey(new Date().toISOString());
  const rawFu = String(lead.followUpStatus || '').toLowerCase();
  const hasCallbackTime = Boolean(String(lead.callbackTime || '').trim());
  const callbackDay = toIstDateKey(lead.callbackTime);
  const hasGenuineFollowupNeed =
    hasCallbackTime ||
    rawCls === 'NEEDS_HUMAN' ||
    Boolean(lead.humanExecutiveRequested) ||
    rawFu === 'scheduled';

  let followupStatus = 'none';
  let followupStatusLabel = 'No Follow-up Required';
  if (rawFu === 'completed') {
    followupStatus = 'completed';
    followupStatusLabel = 'Completed';
  } else if (rawFu === 'cancelled') {
    followupStatus = 'cancelled';
    followupStatusLabel = 'Cancelled';
  } else if (communicationEligibility !== 'do_not_call' && hasGenuineFollowupNeed) {
    if (callbackDay && callbackDay < todayIst) {
      followupStatus = 'overdue';
      followupStatusLabel = 'Overdue';
    } else {
      followupStatus = 'scheduled';
      followupStatusLabel = hasCallbackTime ? 'Scheduled' : 'Follow-up Required';
    }
  }

  // 5. Sales Stage (Respect explicit saved salesStage when set, else derive honestly)
  const explicitStage = String(lead.salesStage || '').toLowerCase().trim();
  let salesStage = STAGE_LABEL_MAP[explicitStage] ? explicitStage : '';
  if (!salesStage) {
    if (latestAppt?.status === 'completed') salesStage = 'site_visit_completed';
    else if (latestAppt && ['confirmed', 'requested', 'needs_confirmation', 'rescheduled', 'pending_verification'].includes(latestAppt.status)) {
      salesStage = 'site_visit_scheduled';
    } else if (lead.siteVisitConfirmed || lead.siteVisitRequested) {
      salesStage = 'site_visit_scheduled';
    } else if (followupStatus === 'scheduled' || followupStatus === 'overdue') {
      salesStage = 'followup_scheduled';
    } else if (interestLevel === 'HOT') {
      salesStage = 'highly_interested';
    } else if (interestLevel === 'WARM') {
      salesStage = 'interested';
    } else if (interestLevel === 'NOT_INTERESTED' || communicationEligibility === 'do_not_call') {
      salesStage = 'closed';
    } else if (contactStatus === 'contact_attempted' || contactStatus === 'unable_to_reach') {
      salesStage = 'contact_attempted';
    } else {
      salesStage = 'new';
    }
  }
  const salesStageLabel = STAGE_LABEL_MAP[salesStage] || 'New Lead';

  // 6. Budget formatting & validation
  const budgetInfo = formatIndianBudget({
    budget: lead.budget,
    budgetMin: lead.budgetMin,
    budgetMax: lead.budgetMax
  });

  // 7. Transparent Evidence-Based Lead Prioritisation (Never treats uncontacted as Cold!)
  const reasons = [];
  let priorityCategory = 'Unqualified';
  if (communicationEligibility === 'do_not_call') {
    priorityCategory = 'Do Not Call';
    reasons.push('Customer opted out of calls — communication restricted');
  } else if (contactStatus === 'not_yet_contacted') {
    priorityCategory = 'Unqualified';
    reasons.push('Not yet contacted — awaiting first conversation');
  } else if (interestLevel === 'NOT_INTERESTED') {
    priorityCategory = 'Cold Lead';
    reasons.push('Customer expressed low or no interest');
  } else if (interestLevel === 'HOT' || lead.siteVisitConfirmed || latestAppt?.status === 'confirmed') {
    priorityCategory = 'Hot Lead';
    if (interestLevel === 'HOT') reasons.push('Expressed strong interest');
    if (budgetInfo.budgetMax) reasons.push(`Budget stated (${budgetInfo.display})`);
    if (lead.siteVisitConfirmed || latestAppt?.status === 'confirmed') reasons.push('Appointment confirmed');
    else if (lead.siteVisitRequested || latestAppt) reasons.push('Appointment requested');
    if (lead.purchaseTimeline) reasons.push(`Timeline: ${lead.purchaseTimeline}`);
  } else if (
    interestLevel === 'WARM' ||
    lead.siteVisitRequested ||
    latestAppt ||
    followupStatus === 'scheduled' ||
    followupStatus === 'overdue'
  ) {
    priorityCategory = 'Warm Lead';
    if (interestLevel === 'WARM') reasons.push('Expressed interest — needs follow-up');
    if (budgetInfo.budgetMax) reasons.push(`Budget stated (${budgetInfo.display})`);
    if (lead.propertyType || lead.requiredPlotSize) reasons.push('Shared requirements');
    if (lead.siteVisitRequested || latestAppt) reasons.push('Interested in an appointment');
    if (followupStatus === 'scheduled' || followupStatus === 'overdue') reasons.push('Requested follow-up / callback');
  } else {
    priorityCategory = 'Unqualified';
    reasons.push(contactStatus === 'contact_attempted' ? 'Call attempted — no full conversation yet' : 'Insufficient qualification details captured so far');
  }

  // Overview category bucket (compatible with existing 7 summary cards)
  let displayCategory = 'NOT_CONTACTED';
  if (communicationEligibility === 'do_not_call') displayCategory = 'DO_NOT_CALL';
  else if (interestLevel === 'HOT') displayCategory = 'HOT';
  else if (rawCls === 'NEEDS_HUMAN' || (followupStatus === 'scheduled' || followupStatus === 'overdue') && interestLevel !== 'WARM') displayCategory = 'FOLLOW_UP';
  else if (interestLevel === 'NOT_INTERESTED') displayCategory = 'NOT_INTERESTED';
  else if (interestLevel === 'WARM') displayCategory = 'WARM';
  else if (contactStatus === 'not_yet_contacted' || !contacted) displayCategory = 'NOT_CONTACTED';
  else displayCategory = 'NOT_CONTACTED';

  return {
    contacted,
    contactStatus,
    contactStatusLabel,
    interestLevel,
    interestLabel,
    followupStatus,
    followupStatusLabel,
    salesStage,
    salesStageLabel,
    communicationEligibility,
    communicationEligibilityLabel,
    budgetFormatted: budgetInfo.display,
    budgetMinNormalized: budgetInfo.budgetMin,
    budgetMaxNormalized: budgetInfo.budgetMax,
    budgetNeedsReview: budgetInfo.needsReview,
    budgetReviewReason: budgetInfo.reviewReason,
    priorityCategory,
    priorityReasons: reasons,
    displayCategory
  };
}
