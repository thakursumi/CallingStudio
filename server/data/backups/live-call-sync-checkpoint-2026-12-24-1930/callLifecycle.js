/**
 * Normalized real-time call lifecycle helpers shared by ActiveCallContext,
 * LiveCallModal, FloatingCallPanel, OutboundCallsPage, and automated tests.
 * Strictly honest: never invents ringing/connected events or fake durations.
 */

export const AWAITING_STATUS_AFTER_MS = 3 * 60 * 1000;

export const CALL_TERMINAL_STATES = new Set([
  'completed',
  'busy',
  'no_answer',
  'declined',
  'unreachable',
  'disconnected',
  'failed',
  'cancelled'
]);

export const CALL_CONNECTED_STATES = new Set([
  'connected',
  'in_progress',
  'transferring'
]);

export const CALL_ACTIVE_STATES = new Set([
  'initiating',
  'connecting',
  'ringing',
  'connected',
  'in_progress',
  'transferring',
  'reconnecting',
  'awaiting_status'
]);

export const DEFAULT_TERMINATION_CAPABILITY = Object.freeze({
  supported: false,
  provider: 'sarvam',
  reason: 'Sarvam Instant Outbound API does not expose a remote hangup or cancel endpoint for active calls. Calls end when the customer hangs up or the AI assistant completes its script.'
});

export function normalizeCallState(status = '', transferStatus = '') {
  const s = String(status || '').toLowerCase().trim();
  const tr = String(transferStatus || '').toLowerCase().trim();
  if (!s || s === 'reconnecting' || s === 'unknown') return 'reconnecting';
  if (s === 'awaiting_status') return 'awaiting_status';
  if (s === 'starting' || s === 'initiating') return 'initiating';
  if (s === 'transferring' || (tr === 'initiated' && ['connected', 'in_progress', 'active', 'answered'].includes(s))) {
    return 'transferring';
  }
  if (s === 'queued' || s === 'initiated' || s === 'connecting' || s === 'calling' || s === 'pending') return 'connecting';
  if (s === 'ringing') return 'ringing';
  if (s === 'in_progress' || s === 'active') return 'in_progress';
  if (s === 'connected' || s === 'answered') return 'connected';
  if (s === 'completed' || s === 'ended') return 'completed';
  if (s === 'busy') return 'busy';
  if (s === 'no_answer' || s === 'missed' || s === 'unanswered') return 'no_answer';
  if (s === 'declined' || s === 'rejected') return 'declined';
  if (s === 'unreachable' || s === 'switched_off' || s === 'out_of_coverage') return 'unreachable';
  if (s === 'disconnected') return 'disconnected';
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  if (s === 'failed' || s === 'error' || s === 'dropped') return 'failed';
  return 'reconnecting';
}

export function isTerminalCallState(state = '') {
  return CALL_TERMINAL_STATES.has(String(state || '').toLowerCase().trim());
}

export function isConnectedCallState(state = '') {
  return CALL_CONNECTED_STATES.has(String(state || '').toLowerCase().trim());
}

export const CALL_STATE_META = Object.freeze({
  initiating: {
    title: 'Starting AI Call...',
    shortLabel: 'Starting',
    subtitle: 'Validating consent, script, and sending request to the phone network.',
    tone: 'violet',
    badgeClass: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-800',
    dotClass: 'bg-violet-500'
  },
  connecting: {
    title: 'Connecting to phone network...',
    shortLabel: 'Connecting',
    subtitle: 'Call request accepted by provider. Awaiting network status update.',
    tone: 'violet',
    badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800',
    dotClass: 'bg-indigo-500'
  },
  ringing: {
    title: 'Ringing...',
    shortLabel: 'Ringing',
    subtitle: 'Waiting for the customer to answer.',
    tone: 'violet',
    badgeClass: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-800',
    dotClass: 'bg-violet-500'
  },
  connected: {
    title: 'Call Connected',
    shortLabel: 'Connected',
    subtitle: 'Customer answered. Your AI assistant is on the call.',
    tone: 'emerald',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
    dotClass: 'bg-emerald-500'
  },
  in_progress: {
    title: 'Call Connected',
    shortLabel: 'In Progress',
    subtitle: 'AI assistant conversation is in progress.',
    tone: 'emerald',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
    dotClass: 'bg-emerald-500'
  },
  transferring: {
    title: 'Transferring Call',
    shortLabel: 'Transferring',
    subtitle: 'Connecting the customer to a human executive.',
    tone: 'emerald',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
    dotClass: 'bg-amber-500'
  },
  completed: {
    title: 'Call Completed',
    shortLabel: 'Completed',
    subtitle: 'The conversation has ended.',
    tone: 'emerald',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
    dotClass: 'bg-emerald-500'
  },
  busy: {
    title: 'Line Busy',
    shortLabel: 'Busy',
    subtitle: 'The customer’s phone line was busy.',
    tone: 'amber',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
    dotClass: 'bg-amber-500'
  },
  no_answer: {
    title: 'Customer Did Not Answer',
    shortLabel: 'No Answer',
    subtitle: 'The customer did not pick up before the call timed out.',
    tone: 'amber',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
    dotClass: 'bg-amber-500'
  },
  declined: {
    title: 'Call Declined',
    shortLabel: 'Declined',
    subtitle: 'The provider explicitly reported that the call was declined or rejected.',
    tone: 'rose',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800',
    dotClass: 'bg-rose-500'
  },
  unreachable: {
    title: 'Customer Unreachable',
    shortLabel: 'Unreachable',
    subtitle: 'The phone network reported the recipient as unreachable or switched off.',
    tone: 'amber',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
    dotClass: 'bg-amber-500'
  },
  disconnected: {
    title: 'Call Disconnected',
    shortLabel: 'Disconnected',
    subtitle: 'The call disconnected before completion.',
    tone: 'amber',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
    dotClass: 'bg-amber-500'
  },
  cancelled: {
    title: 'Call Cancelled',
    shortLabel: 'Cancelled',
    subtitle: 'The call attempt was cancelled before completion.',
    tone: 'slate',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700',
    dotClass: 'bg-slate-500'
  },
  failed: {
    title: 'Call Failed',
    shortLabel: 'Failed',
    subtitle: 'The phone network could not complete this call.',
    tone: 'rose',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800',
    dotClass: 'bg-rose-500'
  },
  awaiting_status: {
    title: 'Awaiting final call status',
    shortLabel: 'Awaiting Status',
    subtitle: 'The provider has not reported a final outcome yet. Bounded background reconciliation is still running — this call is not marked failed.',
    tone: 'amber',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
    dotClass: 'bg-amber-500'
  },
  reconnecting: {
    title: 'Waiting for call status',
    shortLabel: 'Reconnecting',
    subtitle: 'Confirming latest call status with the server. No second call has been placed.',
    tone: 'amber',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
    dotClass: 'bg-amber-500'
  }
});

/**
 * Computes elapsed connected seconds strictly from a confirmed answer/connected timestamp.
 * Returns null if no reliable answer timestamp exists (never fabricates from startedAt).
 */
export function computeElapsedSeconds(answerTimestampIso = '', nowMs = Date.now()) {
  if (!answerTimestampIso) return null;
  const startMs = Date.parse(String(answerTimestampIso));
  if (!Number.isFinite(startMs)) return null;
  return Math.max(0, Math.floor((nowMs - startMs) / 1000));
}

/**
 * Formats seconds strictly as MM:SS or HH:MM:SS.
 */
export function formatCallTimer(totalSeconds) {
  if (totalSeconds === null || totalSeconds === undefined || !Number.isFinite(Number(totalSeconds))) {
    return null;
  }
  const s = Math.max(0, Math.floor(Number(totalSeconds)));
  const hours = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hours > 0 ? `${pad(hours)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

/**
 * Builds the horizontal progress tracker strictly from confirmed call state and observed stages.
 * Unsupported / unemitted intermediate stages (like `ringing` when provider jumps straight to
 * `connected` or `completed`) are marked `skipped` rather than falsely ticked as confirmed.
 */
export function getProgressSteps(effectiveState = 'initiating', { observedStates = [], hadConfirmedConnection = false } = {}) {
  const state = normalizeCallState(effectiveState);
  const observed = new Set((observedStates || []).map((s) => normalizeCallState(s)));
  if (state === 'reconnecting' && observed.size === 0) {
    return [
      { id: 'initiating', label: 'Starting', status: 'current' },
      { id: 'connecting', label: 'Connecting', status: 'pending' },
      { id: 'ringing', label: 'Ringing', status: 'pending' },
      { id: 'connected', label: 'Connected', status: 'pending' },
      { id: 'completed', label: 'Completed', status: 'pending' }
    ];
  }

  const sawRinging = observed.has('ringing') || state === 'ringing';
  const sawConnected = hadConfirmedConnection
    || observed.has('connected')
    || observed.has('in_progress')
    || observed.has('transferring')
    || isConnectedCallState(state);

  const isFailedLike = ['busy', 'no_answer', 'declined', 'unreachable', 'disconnected', 'failed', 'cancelled'].includes(state);
  const lastTerminalLabel = state === 'busy'
    ? 'Line Busy'
    : state === 'no_answer'
      ? 'No Answer'
      : state === 'declined'
        ? 'Declined'
        : state === 'unreachable'
          ? 'Unreachable'
          : state === 'disconnected'
            ? 'Disconnected'
            : state === 'cancelled'
              ? 'Cancelled'
              : state === 'failed'
                ? 'Failed'
                : 'Completed';

  if (state === 'completed') {
    return [
      { id: 'initiating', label: 'Starting', status: 'done' },
      { id: 'connecting', label: 'Connecting', status: 'done' },
      { id: 'ringing', label: 'Ringing', status: sawRinging ? 'done' : 'skipped' },
      { id: 'connected', label: 'Connected', status: 'done' },
      { id: 'completed', label: 'Completed', status: 'done' }
    ];
  }

  if (isFailedLike) {
    const isRedTerminal = state === 'failed' || state === 'declined';
    return [
      { id: 'initiating', label: 'Starting', status: 'done' },
      { id: 'connecting', label: 'Connecting', status: state === 'failed' && !observed.has('connecting') && !sawConnected ? 'terminal_error' : 'done' },
      { id: 'ringing', label: 'Ringing', status: sawRinging ? 'done' : (sawConnected ? 'skipped' : 'pending') },
      { id: 'connected', label: 'Connected', status: sawConnected ? 'done' : 'pending' },
      { id: state, label: lastTerminalLabel, status: isRedTerminal ? 'terminal_error' : (state === 'cancelled' ? 'terminal_muted' : 'terminal_warn') }
    ];
  }

  if (isConnectedCallState(state)) {
    return [
      { id: 'initiating', label: 'Starting', status: 'done' },
      { id: 'connecting', label: 'Connecting', status: 'done' },
      { id: 'ringing', label: 'Ringing', status: sawRinging ? 'done' : 'skipped' },
      { id: 'connected', label: state === 'transferring' ? 'Transferring' : 'Connected', status: 'current' },
      { id: 'completed', label: 'Completed', status: 'pending' }
    ];
  }

  if (state === 'ringing') {
    return [
      { id: 'initiating', label: 'Starting', status: 'done' },
      { id: 'connecting', label: 'Connecting', status: 'done' },
      { id: 'ringing', label: 'Ringing', status: 'current' },
      { id: 'connected', label: 'Connected', status: 'pending' },
      { id: 'completed', label: 'Completed', status: 'pending' }
    ];
  }

  if (state === 'connecting') {
    return [
      { id: 'initiating', label: 'Starting', status: 'done' },
      { id: 'connecting', label: 'Connecting', status: 'current' },
      { id: 'ringing', label: 'Ringing', status: 'pending' },
      { id: 'connected', label: 'Connected', status: 'pending' },
      { id: 'completed', label: 'Completed', status: 'pending' }
    ];
  }

  // initiating (or reconnecting with observed initiating)
  return [
    { id: 'initiating', label: 'Starting', status: 'current' },
    { id: 'connecting', label: 'Connecting', status: 'pending' },
    { id: 'ringing', label: 'Ringing', status: 'pending' },
    { id: 'connected', label: 'Connected', status: 'pending' },
    { id: 'completed', label: 'Completed', status: 'pending' }
  ];
}

/**
 * Classifies outbound initiation/API errors cleanly without exposing raw secrets or numbers.
 * Marks network timeouts / accepted-without-attemptId as ambiguous so the UI reconciles
 * instead of pretending the call failed or auto-retrying a paid call.
 */
export function classifyCallError(err) {
  const code = String(err?.code || err?.payload?.code || '').toUpperCase();
  const httpStatus = Number(err?.payload?.httpStatus || err?.httpStatus || err?.status || 0);
  const category = String(err?.payload?.errorCategory || err?.errorCategory || '').toLowerCase();
  const rawMessage = String(err?.message || '').replace(/\+?\d[\d\s-]{8,}\d/g, '[redacted-number]').trim();
  const isNetworkAmbiguous =
    code === 'SARVAM_ACCEPTED_WITHOUT_ATTEMPT_ID'
    || Boolean(err?.payload?.ambiguous)
    || err?.name === 'AbortError'
    || /failed to fetch|network\s*error|timeout|timed\s*out|econnreset|etimedout/i.test(rawMessage);

  if (code === 'SARVAM_ACCEPTED_WITHOUT_ATTEMPT_ID' || (isNetworkAmbiguous && !httpStatus)) {
    return {
      code: code || 'INITIATION_STATUS_UNKNOWN',
      httpStatus: httpStatus || 0,
      ambiguous: true,
      title: 'Waiting for call status',
      message: code === 'SARVAM_ACCEPTED_WITHOUT_ATTEMPT_ID'
        ? 'The provider accepted the request without returning an attempt ID. Checking active calls — do not retry until status is confirmed.'
        : 'The request timed out or lost connection before confirmation. Checking active calls — no duplicate call was placed.',
      actionHint: 'Wait a few seconds for automatic reconciliation, or verify in Call History before retrying.'
    };
  }

  if (httpStatus === 402 || code === 'PROVIDER_PAYMENT_REQUIRED' || category === 'insufficient_credits') {
    return {
      code: code || 'PROVIDER_PAYMENT_REQUIRED',
      httpStatus: 402,
      ambiguous: false,
      title: 'Provider credits or billing required (HTTP 402)',
      message: rawMessage || 'Sarvam rejected the call because calling credits or billing activation are required.',
      actionHint: 'Check Sarvam organisation balance and billing status before retrying.'
    };
  }

  if (httpStatus === 401 || category === 'invalid_credentials') {
    return {
      code: code || 'PROVIDER_UNAUTHORIZED',
      httpStatus: 401,
      ambiguous: false,
      title: 'Provider authentication failed (HTTP 401)',
      message: rawMessage || 'The configured Sarvam credentials were rejected.',
      actionHint: 'An administrator should verify or reconnect the Sarvam account in Integrations.'
    };
  }

  if (httpStatus === 403 || category === 'missing_permissions' || code === 'DNC_BLOCKED' || code === 'CONSENT_REVOKED') {
    return {
      code: code || 'FORBIDDEN',
      httpStatus: 403,
      ambiguous: false,
      title: code === 'DNC_BLOCKED' ? 'Blocked by Do Not Call' : (code === 'CONSENT_REVOKED' ? 'Calling consent revoked' : 'Permission denied (HTTP 403)'),
      message: rawMessage || 'This action is not permitted with the current account or customer preferences.',
      actionHint: code === 'DNC_BLOCKED' || code === 'CONSENT_REVOKED'
        ? 'Review customer calling preferences before attempting another call.'
        : 'Verify workspace permissions and provider account access.'
    };
  }

  if (httpStatus === 409 || code === 'CALL_ALREADY_IN_PROGRESS') {
    return {
      code: code || 'CALL_ALREADY_IN_PROGRESS',
      httpStatus: 409,
      ambiguous: code === 'CALL_ALREADY_IN_PROGRESS',
      title: code === 'CALL_ALREADY_IN_PROGRESS' ? 'Call already requested' : 'Configuration conflict (HTTP 409)',
      message: rawMessage || 'A call request for this number is already in flight.',
      actionHint: 'Wait for the active call status to update before calling again.'
    };
  }

  if (httpStatus === 429) {
    return {
      code: code || 'RATE_LIMITED',
      httpStatus: 429,
      ambiguous: false,
      title: 'Provider rate limit reached (HTTP 429)',
      message: rawMessage || 'Too many calling requests were sent in a short window.',
      actionHint: 'Wait a moment before trying again.'
    };
  }

  if (httpStatus >= 500) {
    return {
      code: code || 'PROVIDER_UNAVAILABLE',
      httpStatus,
      ambiguous: false,
      title: `Calling service temporarily unavailable (HTTP ${httpStatus})`,
      message: rawMessage || 'The server or telephony provider returned an unexpected error.',
      actionHint: 'Check service health and verify Call History before placing another call.'
    };
  }

  return {
    code: code || 'CALL_FAILED',
    httpStatus: httpStatus || 0,
    ambiguous: false,
    title: 'Call could not be started',
    message: rawMessage || 'The calling request was rejected before dialing.',
    actionHint: 'Review the error details and try again when ready.'
  };
}
