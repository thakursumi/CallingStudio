/**
 * Authoritative separation of:
 * 1. Call Delivery Status (telephony outcome)
 * 2. Individual Call Customer Interest (strictly evidence-based from this call)
 * 3. Human Transfer Status (separate from delivery status and interest)
 */

const UNANSWERED_OR_NON_CONVERSATION_STATUSES = new Set([
  'queued',
  'initiated',
  'connecting',
  'ringing',
  'no_answer',
  'missed',
  'unanswered',
  'busy',
  'declined',
  'rejected',
  'unreachable',
  'switched_off',
  'disconnected',
  'failed',
  'error',
  'dropped',
  'cancelled',
  'canceled'
]);

const INCOMPLETE_OR_VOICEMAIL_SUMMARY_RE =
  /(?:transcript\s+is\s+incomplete|lacks\s+substantive|was\s+cut\s+off|not\s+available|record\s+(?:a|the)\s+message|add\s+tone|voicemail|no\s+conversation\s+transcript|ended\s+before\s+qualification|very\s+brief|only\s+greeted|dropped\s+before)/i;

const EXPLICIT_NOT_INTERESTED_RE =
  /(?:not\s+interested|no\s+interest|don'?t\s+want|not\s+looking|nahi\s+chahiye|nahin\s+chahiye|interest\s+nahi|already\s+bought|wrong\s+number|do\s+not\s+call|don'?t\s+call\s+again|mat\s+call|remove\s+my\s+number)/i;

const CALLBACK_OR_FOLLOWUP_RE =
  /(?:call\s*(?:me\s*)?back|baad\s+mein|later|busy\s+right\s+now|schedule\s+a\s+call|send\s+(?:details|brochure|whatsapp)|whatsapp\s+par|senior\s+(?:executive|advisor)|human\s+representative)/i;

export function resolveCallDeliveryStatus(call = {}) {
  const s = String(call?.status || '').toLowerCase().trim();
  if (s === 'queued' || s === 'initiated' || s === 'connecting') {
    return { code: 'connecting', label: 'Connecting' };
  }
  if (s === 'ringing') {
    return { code: 'ringing', label: 'Ringing' };
  }
  if (s === 'connected' || s === 'active' || s === 'in_progress' || s === 'answered') {
    return { code: 'connected', label: 'Connected' };
  }
  if (s === 'completed' || s === 'ended') {
    return { code: 'completed', label: 'Completed' };
  }
  if (s === 'missed') {
    return { code: 'missed', label: 'Missed' };
  }
  if (s === 'no_answer' || s === 'unanswered') {
    return { code: 'no_answer', label: 'No Answer' };
  }
  if (s === 'busy') {
    return { code: 'busy', label: 'Line Busy' };
  }
  if (s === 'declined' || s === 'rejected') {
    return { code: 'declined', label: 'Declined' };
  }
  if (s === 'unreachable' || s === 'switched_off' || s === 'out_of_coverage') {
    return { code: 'unreachable', label: 'Unreachable' };
  }
  if (s === 'disconnected') {
    return { code: 'disconnected', label: 'Disconnected' };
  }
  if (s === 'cancelled' || s === 'canceled') {
    return { code: 'cancelled', label: 'Cancelled' };
  }
  if (s === 'failed' || s === 'error' || s === 'dropped') {
    return { code: 'failed', label: 'Failed' };
  }
  return { code: 'completed', label: 'Completed' };
}

/**
 * Classifies customer interest strictly for THIS individual call based on actual
 * conversation evidence. Never marks a call Not Interested simply because it was
 * unanswered, brief, busy, voicemail, incomplete, or requested a callback.
 */
export function resolveCallIndividualInterest(call = {}, summary = null) {
  const delivery = resolveCallDeliveryStatus(call);
  const rawStatus = String(call?.status || '').toLowerCase().trim();

  // Never classify non-connected/unanswered calls as Not Interested
  if (UNANSWERED_OR_NON_CONVERSATION_STATUSES.has(delivery.code) || UNANSWERED_OR_NON_CONVERSATION_STATUSES.has(rawStatus)) {
    if (['no_answer', 'busy', 'declined', 'unreachable', 'disconnected', 'failed', 'cancelled', 'connecting', 'ringing'].includes(delivery.code)) {
      return { code: 'NOT_YET_CONTACTED', label: 'Not Yet Contacted' };
    }
    return { code: 'UNKNOWN', label: 'Unknown' };
  }

  const sSales = summary?.structuredLeadData?.sales || {};
  const rawInterest = String(
    summary?.interestLevel ||
    sSales.interestLevel ||
    call?.interestClassification ||
    'UNKNOWN'
  ).toUpperCase().trim();

  if (rawInterest === 'DO_NOT_CALL' || sSales.doNotCall === true) {
    return { code: 'DO_NOT_CALL', label: 'Do Not Call' };
  }
  if (rawInterest === 'HOT') {
    return { code: 'HOT', label: 'Highly Interested' };
  }
  if (rawInterest === 'WARM') {
    return { code: 'WARM', label: 'Interested' };
  }
  if (rawInterest === 'FOLLOW_UP' || rawInterest === 'NEEDS_HUMAN' || sSales.callbackRequested || sSales.humanExecutiveRequested) {
    return { code: 'FOLLOW_UP', label: 'Follow-up Required' };
  }

  // Guardrail against false "Not Interested" / "COLD" on brief, voicemail, incomplete, or callback calls
  if (rawInterest === 'COLD' || rawInterest === 'NOT_INTERESTED') {
    const duration = Number(call?.durationSeconds || 0);
    const summaryText = String(summary?.summaryText || call?.aiSummary || '');
    const transcriptText = String(summary?.transcript || call?.transcriptText || '');
    const combined = `${summaryText} ${transcriptText}`.trim();
    const transcriptStatus = String(summary?.transcriptStatus || call?.transcriptStatus || '').toLowerCase();

    const hasExplicitRejection = EXPLICIT_NOT_INTERESTED_RE.test(combined);
    const looksIncompleteOrVoicemail =
      INCOMPLETE_OR_VOICEMAIL_SUMMARY_RE.test(summaryText) ||
      transcriptStatus === 'unavailable' ||
      transcriptStatus === 'pending_transcript' ||
      transcriptStatus === 'partial';

    if (!hasExplicitRejection && CALLBACK_OR_FOLLOWUP_RE.test(combined)) {
      return { code: 'FOLLOW_UP', label: 'Follow-up Required' };
    }
    if (!hasExplicitRejection && (looksIncompleteOrVoicemail || duration < 18)) {
      return { code: 'UNKNOWN', label: 'Unknown' };
    }
    return { code: 'NOT_INTERESTED', label: 'Not Interested' };
  }

  return { code: 'UNKNOWN', label: 'Unknown' };
}

export function resolveHumanTransferStatus(call = {}, transfer = null) {
  const requested = Boolean(transfer || call?.transferRequested || call?.transferStatus);
  if (!requested) {
    return { code: 'not_requested', label: 'Not Requested' };
  }
  const st = String(transfer?.transferStatus || call?.transferStatus || '').toLowerCase().trim();
  if (st === 'connected_to_executive' || st === 'connected') {
    return { code: 'connected', label: 'Connected' };
  }
  if (st === 'transfer_attempted' || st === 'connecting' || st === 'initiated') {
    return { code: 'connecting', label: 'Connecting' };
  }
  if (st === 'requested') {
    return { code: 'requested', label: 'Requested' };
  }
  if (st === 'no_answer' || st === 'unanswered') {
    return { code: 'unanswered', label: 'Unanswered' };
  }
  if (st === 'failed') {
    return { code: 'failed', label: 'Failed' };
  }
  return { code: 'outcome_not_confirmed', label: 'Outcome Not Confirmed' };
}

export function formatDurationCompact(seconds = 0) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s === 0) return '0s';
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
}

export function formatIstDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}
