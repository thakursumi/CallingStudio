/**
 * Shared call lifecycle rules, status progression guardrails, and verified
 * Sarvam provider capability metadata. Zero hardcoded company data.
 */

export const TERMINAL_CALL_STATUSES = new Set([
  'completed',
  'ended',
  'busy',
  'no_answer',
  'missed',
  'unanswered',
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

export const ACTIVE_CALL_STATUSES = new Set([
  'starting',
  'initiating',
  'queued',
  'initiated',
  'connecting',
  'ringing',
  'connected',
  'answered',
  'in_progress',
  'active',
  'transferring'
]);

export const CALL_STATUS_RANK = Object.freeze({
  starting: 1,
  initiating: 1,
  queued: 2,
  initiated: 3,
  connecting: 3,
  ringing: 4,
  connected: 5,
  answered: 5,
  in_progress: 6,
  active: 6,
  transferring: 6,
  busy: 10,
  no_answer: 10,
  missed: 10,
  unanswered: 10,
  declined: 10,
  rejected: 10,
  unreachable: 10,
  switched_off: 10,
  disconnected: 10,
  cancelled: 10,
  canceled: 10,
  failed: 10,
  error: 10,
  dropped: 10,
  completed: 12,
  ended: 12
});

export const SARVAM_TERMINATION_CAPABILITY = Object.freeze({
  supported: false,
  provider: 'sarvam',
  reason: 'Sarvam Instant Outbound API does not expose a remote hangup or cancel endpoint for active calls. Calls end when the customer hangs up or the AI assistant invokes its built-in end_call tool.'
});

export const SARVAM_LIFECYCLE_CAPABILITIES = Object.freeze({
  provider: 'sarvam',
  supportedStates: ['initiating', 'connecting', 'connected', 'completed', 'busy', 'no_answer', 'failed'],
  optionalWebhookStates: ['ringing', 'in_progress', 'declined', 'unreachable', 'disconnected', 'cancelled'],
  liveRingingGuaranteed: false,
  distinguishesRejectedFromBusy: false,
  answerTimestampSource: 'provider_event_only',
  termination: SARVAM_TERMINATION_CAPABILITY
});

export function normalizeCallStatus(rawStatus = '') {
  const s = String(rawStatus || '').toLowerCase().trim();
  if (!s) return '';
  if (s === 'canceled') return 'cancelled';
  if (s === 'ended') return 'completed';
  if (s === 'answered') return 'connected';
  if (s === 'active') return 'in_progress';
  if (s === 'calling' || s === 'pending' || s === 'starting' || s === 'initiating') return 'initiated';
  if (s === 'unanswered') return 'no_answer';
  if (s === 'rejected') return 'declined';
  if (s === 'switched_off' || s === 'out_of_coverage') return 'unreachable';
  if (s === 'error') return 'failed';
  return s;
}

export function isTerminalCallStatus(status = '') {
  return TERMINAL_CALL_STATUSES.has(String(status || '').toLowerCase().trim());
}

export function isActiveCallStatus(status = '') {
  const s = String(status || '').toLowerCase().trim();
  return Boolean(s) && !isTerminalCallStatus(s) && ACTIVE_CALL_STATUSES.has(s);
}

/**
 * Prevents delayed or out-of-order events from regressing an existing call status
 * (e.g., terminal -> active, connected -> ringing, completed with transcript -> failed).
 */
export function shouldIgnoreStatusRegression(existingCall, incomingStatus) {
  if (!existingCall?.status || !incomingStatus) return false;
  const cur = normalizeCallStatus(existingCall.status);
  const next = normalizeCallStatus(incomingStatus);
  if (!cur || !next || cur === next) return false;

  const curTerminal = isTerminalCallStatus(cur);
  const nextTerminal = isTerminalCallStatus(next);

  // Never regress a confirmed terminal call back to an active state
  if (curTerminal && !nextTerminal) return true;

  // Never downgrade a completed call (with transcript or duration > 0) to another terminal status
  const curHasConversation = Boolean(
    (typeof existingCall.transcriptText === 'string' && existingCall.transcriptText.trim().length > 0) ||
    (Array.isArray(existingCall.transcriptTurns) && existingCall.transcriptTurns.length > 0) ||
    Number(existingCall.durationSeconds || 0) > 0
  );
  if (cur === 'completed' && nextTerminal && next !== 'completed' && curHasConversation) return true;
  if (cur === 'completed' && nextTerminal && next !== 'completed' && existingCall.interactionId) return true;

  // Within active states, avoid moving backwards (e.g., connected -> initiated/ringing)
  const curRank = CALL_STATUS_RANK[cur] || 0;
  const nextRank = CALL_STATUS_RANK[next] || 0;
  if (!curTerminal && !nextTerminal && curRank > 0 && nextRank > 0 && nextRank < curRank) {
    return true;
  }

  return false;
}
