export const EMPTY_CONSENT_EVIDENCE = { source: '', reference: '', occurredAt: '' };

export function outboundDestination(leadId, phone) {
  return leadId ? { leadId } : { phone: phone.trim() };
}

export function newOutboundReview(target, generation = 0) {
  return { target, generation, confirmed: false, evidence: EMPTY_CONSENT_EVIDENCE, check: null, callError: null };
}

export function outboundReviewReducer(state, action) {
  if (action.type === 'destination') {
    return action.target === state.target ? state : newOutboundReview(action.target, state.generation + 1);
  }
  if (action.generation !== undefined && action.generation !== state.generation) return state;
  switch (action.type) {
    case 'confirm':
      return { ...state, confirmed: action.checked, callError: null };
    case 'evidence':
      return { ...state, evidence: { ...state.evidence, [action.field]: action.value }, callError: null };
    case 'checked':
      return { ...state, check: action.check };
    case 'recheck':
      return { ...state, check: null };
    case 'callError':
      return { ...state, callError: action.error };
    default:
      return state;
  }
}

export function outboundConsentEvidence({ source, reference, occurredAt }) {
  const date = Date.parse(occurredAt);
  if (!source || reference.trim().length < 3 || !Number.isFinite(date)) return undefined;
  return { source, reference: reference.trim(), occurredAt: new Date(date).toISOString() };
}

/**
 * Maps real backend/provider call statuses strictly to honest UI states.
 * Never fabricates ringing or connected progress.
 */
export function callStatusStep(status, transferStatus = '') {
  const s = String(status || '').toLowerCase().trim();
  const tr = String(transferStatus || '').toLowerCase().trim();
  if (s === 'starting' || s === 'initiating') return 'starting';
  if (s === 'transferring' || (tr === 'initiated' && ['connected', 'in_progress', 'active'].includes(s))) {
    return 'transferring';
  }
  if (s === 'ringing') return 'ringing';
  if (s === 'in_progress' || s === 'active') return 'in_progress';
  if (s === 'connected' || s === 'answered') return 'connected';
  if (s === 'completed' || s === 'ended') return 'completed';
  if (s === 'busy') return 'busy';
  if (['no_answer', 'missed', 'unanswered'].includes(s)) return 'no_answer';
  if (s === 'declined' || s === 'rejected') return 'declined';
  if (s === 'unreachable' || s === 'switched_off' || s === 'out_of_coverage') return 'unreachable';
  if (s === 'disconnected') return 'disconnected';
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  if (['failed', 'error', 'dropped'].includes(s)) return 'failed';
  return 'connecting';
}

/**
 * Normalizes a local or E.164 phone number using the chosen default country code.
 */
export function normalizeOutboundInputPhone(rawPhone = '', countryCode = '+91') {
  const raw = String(rawPhone || '').trim();
  if (!raw) return { e164: '', valid: false, error: 'Please enter a mobile number.' };

  const ccDigits = String(countryCode || '+91').replace(/\D/g, '') || '91';
  const hasPlus = raw.startsWith('+');
  let digits = raw.replace(/\D/g, '');

  if (!digits) {
    return { e164: '', valid: false, error: 'Please enter a valid mobile number.' };
  }

  if (hasPlus) {
    if (digits.length < 10 || digits.length > 15) {
      return { e164: '', valid: false, error: 'Enter a valid international number (10 to 15 digits).' };
    }
    return { e164: `+${digits}`, valid: true, error: '' };
  }

  digits = digits.replace(/^0+/, '');

  if (ccDigits === '91') {
    if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
      return { e164: `+91${digits}`, valid: true, error: '' };
    }
    if (digits.length === 12 && digits.startsWith('91') && /^[6-9]\d{9}$/.test(digits.slice(2))) {
      return { e164: `+${digits}`, valid: true, error: '' };
    }
    if (digits.length < 10) {
      return { e164: '', valid: false, error: 'Enter a 10-digit Indian mobile number.' };
    }
    if (digits.length === 10) {
      return { e164: '', valid: false, error: 'Indian mobile numbers should start with 6, 7, 8, or 9.' };
    }
    return { e164: '', valid: false, error: 'Please check the mobile number length and try again.' };
  }

  if (digits.startsWith(ccDigits) && digits.length >= ccDigits.length + 7 && digits.length <= 15) {
    return { e164: `+${digits}`, valid: true, error: '' };
  }
  if (digits.length >= 7 && digits.length <= 12) {
    return { e164: `+${ccDigits}${digits}`, valid: true, error: '' };
  }
  return { e164: '', valid: false, error: 'Enter a valid mobile number for the selected country code.' };
}
