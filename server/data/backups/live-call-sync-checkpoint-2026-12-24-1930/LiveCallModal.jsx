import { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  CalendarCheck,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  Info,
  Loader2,
  MessageSquareText,
  Minimize2,
  Phone,
  PhoneCall,
  PhoneForwarded,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  User,
  Volume2,
  WifiOff,
  X
} from 'lucide-react';
import { formatDateTime } from '../../lib/api.js';
import {
  CALL_STATE_META,
  DEFAULT_TERMINATION_CAPABILITY,
  computeElapsedSeconds,
  formatCallTimer,
  getProgressSteps,
  isConnectedCallState,
  isTerminalCallState,
  normalizeCallState
} from '../../lib/callLifecycle.js';
import { formatHumanDuration, maskPhoneDisplay } from '../../lib/friendlyErrors.js';
import AuthenticatedAudioPlayer from '../../pages/calls/AuthenticatedAudioPlayer.jsx';
import { ClassificationBadge } from '../UI.jsx';

const WAVE_HEIGHTS = [0.45, 0.9, 0.6, 1.0, 0.7, 0.95, 0.5];

function useLiveTimer(answerTimestampIso, isRunning) {
  const [elapsed, setElapsed] = useState(() => (
    isRunning ? computeElapsedSeconds(answerTimestampIso) : null
  ));

  useEffect(() => {
    if (!isRunning || !answerTimestampIso) {
      setElapsed(null);
      return undefined;
    }
    const startMs = Date.parse(String(answerTimestampIso));
    if (!Number.isFinite(startMs)) {
      setElapsed(null);
      return undefined;
    }
    const tick = () => setElapsed(computeElapsedSeconds(answerTimestampIso, Date.now()));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [answerTimestampIso, isRunning]);

  return elapsed;
}

function CallOrb({ state, reconnecting, awaitingFinalStatus }) {
  const isConnected = isConnectedCallState(state) && !reconnecting;
  const isCompleted = state === 'completed';
  const isWarn = state === 'busy' || state === 'no_answer' || state === 'unreachable' || state === 'disconnected' || reconnecting || awaitingFinalStatus;
  const isError = state === 'failed' || state === 'declined';
  const isCancelled = state === 'cancelled';
  const isRinging = state === 'ringing' && !reconnecting && !awaitingFinalStatus;
  const isSpinning = (state === 'initiating' || state === 'connecting') && !reconnecting && !awaitingFinalStatus;

  const orbBg = isConnected || isCompleted
    ? 'bg-emerald-500 text-white shadow-emerald-500/35'
    : isError
      ? 'bg-rose-500 text-white shadow-rose-500/30'
      : isWarn
        ? 'bg-amber-500 text-white shadow-amber-500/30'
        : isCancelled
          ? 'bg-slate-500 text-white shadow-slate-500/25'
          : 'bg-gradient-to-br from-[#6254e8] to-indigo-600 text-white shadow-indigo-600/35';

  const ringBorder = isConnected || isCompleted
    ? 'border-emerald-400/55 dark:border-emerald-400/40'
    : isError
      ? 'border-rose-400/45'
      : isWarn
        ? 'border-amber-400/50'
        : isCancelled
          ? 'border-slate-300 dark:border-slate-600'
          : 'border-[#6254e8]/40 dark:border-violet-400/35';

  const Icon = isCompleted
    ? CheckCircle2
    : isError
      ? PhoneOff
      : state === 'busy' || state === 'no_answer' || state === 'unreachable'
        ? PhoneMissed
        : state === 'cancelled' || state === 'disconnected'
          ? PhoneOff
          : awaitingFinalStatus
            ? Clock
            : reconnecting
              ? WifiOff
            : state === 'transferring'
              ? PhoneForwarded
              : isConnected
                ? PhoneCall
                : isRinging
                  ? PhoneCall
                  : PhoneOutgoing;

  return (
    <div className="relative mx-auto flex h-24 w-24 items-center justify-center sm:h-28 sm:w-28" aria-hidden="true">
      {/* Subtle outer halo */}
      <div
        className={`absolute inset-1 rounded-full ${
          isConnected || isCompleted
            ? 'bg-emerald-500/10 dark:bg-emerald-400/10'
            : isError
              ? 'bg-rose-500/10'
              : isWarn
                ? 'bg-amber-500/10'
                : isCancelled
                  ? 'bg-slate-400/10'
                  : 'bg-[#6254e8]/10 dark:bg-violet-400/10'
        }`}
      />

      {/* Pulsating concentric rings for ringing / connected / reconnecting */}
      {(isRinging || isConnected || reconnecting) && (
        <>
          <span className={`call-ring-pulse absolute inset-3 rounded-full border-2 ${ringBorder}`} />
          <span className={`call-ring-pulse-delay absolute inset-3 rounded-full border ${ringBorder}`} />
        </>
      )}

      {/* Rotating concentric orbit rings for initiating / connecting */}
      {isSpinning && (
        <>
          <span className={`call-ring-orbit absolute inset-1.5 rounded-full border-2 border-dashed ${ringBorder}`} />
          <span
            className="call-ring-orbit-slow absolute inset-4 rounded-full border-2 border-transparent border-t-[#6254e8] border-r-indigo-400 dark:border-t-violet-400"
          />
        </>
      )}

      {/* Static ring for terminal states */}
      {(isCompleted || isError || isCancelled || state === 'busy' || state === 'no_answer' || state === 'unreachable' || state === 'disconnected' || awaitingFinalStatus) && (
        <span className={`absolute inset-3 rounded-full border-2 ${ringBorder}`} />
      )}

      {/* Center circular icon */}
      <div
        className={`relative z-10 flex h-14 w-14 items-center justify-center rounded-full shadow-lg sm:h-16 sm:w-16 ${orbBg} ${
          isCompleted ? 'call-check-pop' : ''
        }`}
      >
        <Icon className={`h-6 w-6 sm:h-7 sm:w-7 ${isRinging ? 'call-icon-ring' : ''}`} />
      </div>
    </div>
  );
}

function ProgressTracker({ steps }) {
  return (
    <nav aria-label="Call progress" className="w-full overflow-x-auto pb-1">
      <ol className="mx-auto flex min-w-[300px] max-w-lg items-start justify-between gap-1 px-1">
        {steps.map((step, idx) => {
          const isLast = idx === steps.length - 1;
          const isDone = step.status === 'done';
          const isCurrent = step.status === 'current';
          const isSkipped = step.status === 'skipped';
          const isError = step.status === 'terminal_error';
          const isWarn = step.status === 'terminal_warn';
          const isMuted = step.status === 'terminal_muted';

          const isConnectedStep = isCurrent && (step.id === 'connected' || step.id === 'in_progress' || step.id === 'transferring');
          const circleCls = isDone
            ? 'bg-emerald-500 border-emerald-500 text-white'
            : isConnectedStep
              ? 'bg-emerald-500 border-emerald-500 text-white ring-4 ring-emerald-500/20 dark:ring-emerald-400/25'
              : isCurrent
                ? 'bg-[#6254e8] border-[#6254e8] text-white ring-4 ring-[#6254e8]/18 dark:ring-violet-400/25'
                : isError
                  ? 'bg-rose-500 border-rose-500 text-white'
                  : isWarn
                    ? 'bg-amber-500 border-amber-500 text-white'
                    : isMuted
                      ? 'bg-slate-400 border-slate-400 text-white'
                      : isSkipped
                        ? 'border-dashed border-slate-300 bg-slate-50 text-slate-400 dark:border-slate-600 dark:bg-slate-800/60'
                        : 'border-slate-200 bg-white text-slate-400 dark:border-slate-700 dark:bg-slate-900';

          const connectorCls = isDone
            ? 'h-[2px] bg-emerald-400 dark:bg-emerald-500/80'
            : isSkipped
              ? 'h-0 bg-transparent border-t-2 border-dashed border-slate-300 dark:border-slate-600'
              : 'h-[2px] bg-slate-200 dark:bg-slate-700/80';

          const labelCls = isConnectedStep
            ? 'text-emerald-700 dark:text-emerald-300 font-semibold'
            : isCurrent
              ? 'text-[#5145cd] dark:text-violet-300 font-semibold'
              : isDone
                ? 'text-emerald-700 dark:text-emerald-300 font-medium'
                : isError
                  ? 'text-rose-700 dark:text-rose-300 font-semibold'
                  : isWarn
                    ? 'text-amber-700 dark:text-amber-300 font-semibold'
                    : isSkipped
                      ? 'text-slate-400 dark:text-slate-500 italic'
                      : 'text-slate-400 dark:text-slate-500';

          return (
            <li key={`${step.id}-${idx}`} className="relative flex flex-1 flex-col items-center text-center">
              {!isLast && (
                <span
                  aria-hidden="true"
                  className={`absolute left-1/2 top-3 w-full ${connectorCls}`}
                />
              )}
              <span
                title={isSkipped ? 'Not emitted separately by the provider for this call' : step.label}
                className={`relative z-10 flex h-6 w-6 items-center justify-center rounded-full border-2 transition-colors ${circleCls}`}
              >
                {isDone && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                {isCurrent && <span className="h-2 w-2 rounded-full bg-white animate-pulse" />}
                {isError && <X className="h-3.5 w-3.5 stroke-[3]" />}
                {isWarn && <span className="h-2 w-2 rounded-full bg-white" />}
                {isMuted && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                {isSkipped && <span className="text-[9px] font-bold">—</span>}
                {step.status === 'pending' && <span className="h-1.5 w-1.5 rounded-full bg-slate-300 dark:bg-slate-600" />}
              </span>
              <span className={`mt-1.5 text-[10px] leading-tight sm:text-[11px] ${labelCls}`}>
                {step.label}
              </span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export default function LiveCallModal({
  call,
  open = false,
  isSalesExec = false,
  terminationCapability = DEFAULT_TERMINATION_CAPABILITY,
  onMinimize,
  onDismiss,
  onRetry,
  onRefresh,
  reconciling = false,
  onOpenCallDetails,
  onOpenTranscript,
  onOpenRecording,
  onViewCustomer,
  onScheduleFollowUp
}) {
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);
  const [endingCall, setEndingCall] = useState(false);
  const [showEndInfo, setShowEndInfo] = useState(false);
  const [showInlinePlayer, setShowInlinePlayer] = useState(false);

  const rawState = call ? normalizeCallState(call.state || call.status, call.transferStatus) : 'initiating';
  const awaitingFinalStatus = Boolean(call?.awaitingFinalStatus && !isTerminalCallState(rawState) && !isConnectedCallState(rawState));
  const reconnecting = Boolean(call?.reconnecting && !isTerminalCallState(rawState));
  const effectiveState = reconnecting ? 'reconnecting' : (awaitingFinalStatus ? 'awaiting_status' : rawState);
  const terminal = isTerminalCallState(rawState);
  const connected = isConnectedCallState(rawState) && !reconnecting;
  const answerTimestamp = call?.answeredAt || call?.connectedAt || '';
  const liveElapsed = useLiveTimer(answerTimestamp, connected);

  useEffect(() => {
    setConfirmEndOpen(false);
    setEndingCall(false);
    setShowEndInfo(false);
    setShowInlinePlayer(false);
  }, [call?.callId]);

  // Escape minimizes active call (never pretends to end it!) or closes terminal modal
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (confirmEndOpen) {
        setConfirmEndOpen(false);
        return;
      }
      if (terminal) onDismiss?.(call?.callId);
      else onMinimize?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, terminal, confirmEndOpen, call?.callId, onDismiss, onMinimize]);

  const meta = CALL_STATE_META[effectiveState] || CALL_STATE_META.connecting;
  const lastConfirmedMeta = call?.lastConfirmedState ? CALL_STATE_META[call.lastConfirmedState] : null;
  const progressSteps = useMemo(() => getProgressSteps(rawState, {
    observedStates: call?.observedStates || [],
    hadConfirmedConnection: Boolean(call?.hadConfirmedConnection)
  }), [rawState, call?.observedStates, call?.hadConfirmedConnection]);

  if (!open || !call) return null;

  const displayPhone = call.userPhoneNumber
    ? (isSalesExec ? maskPhoneDisplay(call.userPhoneNumber) : call.userPhoneNumber)
    : 'Not available';
  const callingNumber = call.agentPhoneNumber || 'Shared calling number';
  const cleanScriptName = call.scriptName
    ? (call.appVersion ? call.scriptName.replace(/\s*\(Draft\)\s*$/i, '') : call.scriptName)
    : '';
  const scriptDisplay = cleanScriptName
    ? `${cleanScriptName}${call.appVersion ? ` · v${call.appVersion}` : ''}`
    : (call.appVersion ? `Published script · v${call.appVersion}` : 'Published script');
  const rawProvStatus = String(call.providerStatus || '').trim().toLowerCase();
  const statusDisplay = rawProvStatus && rawProvStatus !== rawState && rawProvStatus !== meta.shortLabel.toLowerCase()
    ? `${meta.shortLabel} (${call.providerStatus})`
    : meta.shortLabel;

  const timerDisplay = terminal
    ? (Number(call.durationSeconds) > 0 ? formatCallTimer(call.durationSeconds) : null)
    : (connected ? formatCallTimer(liveElapsed) : null);

  const isProcessingSummary = rawState === 'completed' && !call.summaryReady && !call.aiSummary?.trim();
  const isWaitingPostCall = rawState === 'completed' && !call.summaryReady;
  const canTerminate = Boolean(terminationCapability?.supported && !terminal && !call.localOnly);
  const interestVal = String(call.callInterest || '').toUpperCase();
  const hasRealInterest = Boolean(interestVal && interestVal !== 'UNKNOWN' && interestVal !== 'NOT_YET_CONTACTED');
  const failureText = call.errorInfo?.message || call.failureReason || '';
  const failureTitle = call.errorInfo?.title || meta.title;
  const failureHint = call.errorInfo?.actionHint || '';

  return (
    <div
      className="call-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-3 backdrop-blur-md sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="live-call-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          if (terminal) onDismiss?.(call.callId);
          else onMinimize?.();
        }
      }}
    >
      <div className="call-modal-enter relative flex max-h-[94vh] w-full max-w-[630px] flex-col overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-2xl shadow-slate-950/25 dark:border-slate-700/80 dark:bg-slate-900">
        {/* Top Accent Strip (note: avoid `teal-*` alias which maps to violet in styles.css) */}
        <div
          aria-hidden="true"
          className={`h-1.5 w-full ${
            connected || rawState === 'completed'
              ? 'bg-gradient-to-r from-emerald-500 via-emerald-400 to-green-500'
              : rawState === 'failed' || rawState === 'declined'
                ? 'bg-gradient-to-r from-rose-500 to-red-400'
                : rawState === 'busy' || rawState === 'no_answer' || rawState === 'unreachable' || rawState === 'disconnected' || reconnecting || awaitingFinalStatus
                  ? 'bg-gradient-to-r from-amber-500 to-orange-400'
                  : rawState === 'cancelled'
                    ? 'bg-slate-400'
                    : 'bg-gradient-to-r from-[#6254e8] via-indigo-500 to-violet-500'
          }`}
        />

        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass} ${!terminal ? 'animate-pulse' : ''}`} />
              {meta.shortLabel}
            </span>
            {call.companyName && (
              <span className="inline-flex min-w-0 items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                <Building2 className="h-3 w-3 shrink-0 text-[#6254e8] dark:text-violet-400" />
                <span className="truncate">{call.companyName}</span>
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {!terminal && (
              <button
                type="button"
                onClick={onMinimize}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                title="Minimize to floating widget (call stays active)"
                aria-label="Minimize call window"
              >
                <Minimize2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Minimize</span>
              </button>
            )}
            {terminal && (
              <button
                type="button"
                onClick={() => onDismiss?.(call.callId)}
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                aria-label="Close call summary"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-3.5 sm:px-6 sm:py-4">
          {/* Hero Orb + Live Status */}
          <div className="text-center" aria-live="polite">
            <CallOrb state={rawState} reconnecting={reconnecting} awaitingFinalStatus={awaitingFinalStatus} />

            <h2
              id="live-call-modal-title"
              className="mt-2 text-lg font-bold tracking-tight text-slate-900 dark:text-white sm:text-xl"
            >
              {rawState === 'failed' && call.errorInfo?.title ? failureTitle : meta.title}
            </h2>
            <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500 dark:text-slate-400 sm:text-sm">
              {reconnecting && lastConfirmedMeta
                ? `Last confirmed state: ${lastConfirmedMeta.shortLabel}. ${call.syncWarning || meta.subtitle}`
                : rawState === 'failed' && failureText
                  ? failureText
                  : effectiveState === 'connecting'
                    ? 'Call request accepted by provider. Sarvam reports the final outcome once the call ends (live ringing events are not exposed via this integration).'
                    : meta.subtitle}
            </p>

            {/* Accurate Connected / Final Duration Display */}
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2.5">
              {timerDisplay ? (
                <div
                  className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1 font-mono text-sm font-bold tabular-nums ${
                    connected || rawState === 'completed'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5" />
                  <span>{timerDisplay}</span>
                  {rawState === 'completed' && (
                    <span className="font-sans text-[11px] font-medium opacity-80">final</span>
                  )}
                </div>
              ) : connected ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                  <Clock className="h-3 w-3" />
                  Duration confirmed on call end
                </span>
              ) : null}

              {/* Visual Call Indicator Waveform (NOT fake live audio) */}
              {connected && (
                <div
                  className="inline-flex items-center gap-1 rounded-full border border-emerald-200/80 bg-emerald-50/70 px-3 py-1 dark:border-emerald-800/70 dark:bg-emerald-950/40"
                  title="Visual active-call status indicator (not live audio levels)"
                >
                  <div className="flex h-3.5 items-center gap-[3px]" aria-hidden="true">
                    {WAVE_HEIGHTS.map((h, i) => (
                      <span
                        key={i}
                        className="call-wave-bar w-[2.5px] rounded-full bg-emerald-500 dark:bg-emerald-400"
                        style={{ height: `${Math.round(h * 14)}px`, animationDelay: `${i * 110}ms` }}
                      />
                    ))}
                  </div>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                    Active
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Horizontal Progress Tracker */}
          <div className="mt-3.5 rounded-2xl border border-slate-100 bg-slate-50/70 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/40">
            <ProgressTracker steps={progressSteps} />
          </div>

          {/* Customer Identity & Call Context Grid */}
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="flex items-start gap-2 rounded-2xl border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-950/50">
              <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-violet-50 text-[#6254e8] dark:bg-violet-950/60 dark:text-violet-300">
                <User className="h-3 w-3" />
              </span>
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Customer</div>
                <div className="truncate text-xs font-bold text-slate-900 dark:text-white">
                  {call.customerName || 'Customer'}
                </div>
                <div className="truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
                  {displayPhone}
                </div>
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-2xl border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-950/50">
              <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300">
                <Sparkles className="h-3 w-3" />
              </span>
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">AI Assistant</div>
                <div className="truncate text-xs font-bold text-slate-900 dark:text-white">
                  {call.agentName || 'AI Voice Assistant'}
                </div>
                <div className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                  {call.companyName || 'Company workspace'}
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-950/50">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Calling Number</div>
              <div className="mt-0.5 truncate font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-100">
                {callingNumber}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-950/50">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Published Script</div>
              <div className="mt-0.5 truncate text-[11px] font-semibold text-slate-800 dark:text-slate-100" title={scriptDisplay}>
                {scriptDisplay}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-950/50">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Initiated (IST)</div>
              <div className="mt-0.5 truncate text-[11px] font-semibold text-slate-800 dark:text-slate-100">
                {call.startedAt ? formatDateTime(call.startedAt) : 'Just now'}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-950/50">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                {rawState === 'completed' ? 'Completed (IST)' : 'Call Status'}
              </div>
              <div className="mt-0.5 truncate text-[11px] font-semibold text-slate-800 dark:text-slate-100">
                {rawState === 'completed' && call.endedAt
                  ? formatDateTime(call.endedAt)
                  : statusDisplay}
              </div>
            </div>
          </div>

          {/* Ambiguous Timeout / Reconnecting / Awaiting Final Status Alert */}
          {(reconnecting || awaitingFinalStatus) && (
            <div className="mt-4 flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50/90 px-3.5 py-3 text-xs text-amber-900 dark:border-amber-800/80 dark:bg-amber-950/40 dark:text-amber-200">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-semibold">
                  {awaitingFinalStatus && !reconnecting ? 'Awaiting final provider status' : 'Checking active calls automatically'}
                </div>
                <p className="leading-relaxed">
                  {call.errorInfo?.actionHint || (awaitingFinalStatus && !reconnecting
                    ? 'The call is not marked failed. Bounded provider status checks continue in the background — click Refresh to check now.'
                    : 'A network delay never triggers a duplicate call or marks a call failed. Refresh status anytime below.')}
                </p>
              </div>
              {onRefresh && (
                <button
                  type="button"
                  onClick={() => onRefresh({ silent: false, forceSyncAttempts: true })}
                  disabled={reconciling}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-60 dark:border-amber-700 dark:bg-slate-900 dark:text-amber-200"
                >
                  <RefreshCw className={`h-3 w-3 ${reconciling ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              )}
            </div>
          )}

          {/* Sanitized Error Hint */}
          {rawState === 'failed' && failureHint && (
            <div className="mt-4 flex items-start gap-2.5 rounded-2xl border border-rose-200 bg-rose-50/80 px-3.5 py-3 text-xs text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              <p className="leading-relaxed">{failureHint}</p>
            </div>
          )}

          {/* Post-Call Completion Details Card */}
          {rawState === 'completed' && (
            <div className="mt-3 space-y-2.5 rounded-2xl border border-emerald-200/80 bg-emerald-50/40 p-3.5 dark:border-emerald-900/70 dark:bg-emerald-950/20">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                  {isWaitingPostCall ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#6254e8]" />
                      <span>Call completed — processing conversation</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span>Post-Call Summary</span>
                    </>
                  )}
                </div>
                {hasRealInterest ? (
                  <ClassificationBadge value={interestVal} />
                ) : (
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {isWaitingPostCall ? 'Analyzing…' : 'Interest not classified'}
                  </span>
                )}
              </div>

              {call.aiSummary && !isProcessingSummary && (
                <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-200">
                  {call.aiSummary}
                </p>
              )}

              <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                <div className="rounded-xl border border-slate-200/70 bg-white/90 px-2.5 py-2 dark:border-slate-800 dark:bg-slate-900/80">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Duration</div>
                  <div className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                    {Number(call.durationSeconds) > 0 ? formatHumanDuration(call.durationSeconds) : 'Not confirmed'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200/70 bg-white/90 px-2.5 py-2 dark:border-slate-800 dark:bg-slate-900/80">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Recording</div>
                  <div className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                    {call.hasRecording ? 'Available' : 'Unavailable'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200/70 bg-white/90 px-2.5 py-2 dark:border-slate-800 dark:bg-slate-900/80">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Transcript</div>
                  <div className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                    {call.hasTranscript ? (call.incompleteConversation ? 'Incomplete' : 'Ready') : (isWaitingPostCall ? 'Processing' : 'Unavailable')}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200/70 bg-white/90 px-2.5 py-2 dark:border-slate-800 dark:bg-slate-900/80">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Next Step</div>
                  <div className="mt-0.5 truncate font-semibold text-slate-900 dark:text-white">
                    {call.appointment
                      ? (call.appointment.status === 'confirmed' ? 'Appt Confirmed' : 'Appt Requested')
                      : (call.followupRequired ? 'Follow-up' : 'None logged')}
                  </div>
                </div>
              </div>

              {showInlinePlayer && call.hasRecording && call.playbackUrl && (
                <div className="rounded-xl border border-emerald-200 bg-white px-3 py-2 dark:border-emerald-800 dark:bg-slate-900">
                  <AuthenticatedAudioPlayer url={call.playbackUrl} label="Call Recording" />
                </div>
              )}

              {/* Post-call functional actions */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {call.callId && !call.localOnly && onOpenCallDetails && (
                  <button
                    type="button"
                    onClick={() => onOpenCallDetails(call)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#6254e8] px-3 py-2 text-xs font-semibold text-white transition hover:bg-[#5145cd]"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    View Call Details
                  </button>
                )}
                {call.hasRecording && call.playbackUrl && (
                  <button
                    type="button"
                    onClick={() => (onOpenRecording ? onOpenRecording(call) : setShowInlinePlayer((v) => !v))}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                    {showInlinePlayer ? 'Hide Recording' : 'Play Recording'}
                  </button>
                )}
                {call.hasTranscript && onOpenTranscript && (
                  <button
                    type="button"
                    onClick={() => onOpenTranscript(call)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <MessageSquareText className="h-3.5 w-3.5" />
                    View Transcript
                  </button>
                )}
                {(call.leadId || call.customerId) && onViewCustomer && (
                  <button
                    type="button"
                    onClick={() => onViewCustomer(call)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <User className="h-3.5 w-3.5" />
                    View Customer
                  </button>
                )}
                {call.callId && !call.localOnly && onScheduleFollowUp && (
                  <button
                    type="button"
                    onClick={() => onScheduleFollowUp(call)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    {call.appointment ? <CalendarCheck className="h-3.5 w-3.5" /> : <CalendarClock className="h-3.5 w-3.5" />}
                    Schedule Follow-up
                  </button>
                )}
              </div>
            </div>
          )}

          {/* End Call Unsupported Explanation */}
          {!terminal && !canTerminate && showEndInfo && (
            <div className="mt-4 flex items-start gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[11px] leading-relaxed text-slate-600 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#6254e8] dark:text-violet-400" />
              <span>{terminationCapability?.reason} Minimizing this window keeps tracking the live call and never hangs up on the customer.</span>
            </div>
          )}

          {/* Confirmation prompt (only if a future provider genuinely supports remote hangup) */}
          {canTerminate && confirmEndOpen && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200">
              <span className="font-semibold">End this active call on the phone network?</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmEndOpen(false)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={endingCall}
                  onClick={() => setEndingCall(true)}
                  className="rounded-lg bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
                >
                  {endingCall ? 'Ending call...' : 'Confirm End Call'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-950/50 sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            {!terminal ? (
              <>
                <button
                  type="button"
                  onClick={onMinimize}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Minimize2 className="h-3.5 w-3.5" />
                  Minimize
                </button>
                {canTerminate ? (
                  <button
                    type="button"
                    disabled={endingCall}
                    onClick={() => setConfirmEndOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-700 disabled:opacity-60"
                  >
                    <PhoneOff className="h-3.5 w-3.5" />
                    {endingCall ? 'Ending call...' : 'End Call'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowEndInfo((v) => !v)}
                    aria-disabled="true"
                    title={terminationCapability?.reason}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-100 px-3.5 py-2 text-xs font-semibold text-slate-500 transition hover:bg-slate-200/70 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
                  >
                    <PhoneOff className="h-3.5 w-3.5" />
                    End Call unavailable
                  </button>
                )}
              </>
            ) : (
              <>
                {onRetry && rawState !== 'completed' && (
                  <button
                    type="button"
                    onClick={() => onRetry(call)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#6254e8] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#5145cd]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Retry Call
                  </button>
                )}
                {onRetry && rawState === 'completed' && (
                  <button
                    type="button"
                    onClick={() => onRetry(call)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <Phone className="h-3.5 w-3.5" />
                    Call Again
                  </button>
                )}
                {call.callId && !call.localOnly && rawState !== 'completed' && onOpenCallDetails && (
                  <button
                    type="button"
                    onClick={() => onOpenCallDetails(call)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    View Call Details
                  </button>
                )}
              </>
            )}
          </div>

          {terminal ? (
            <button
              type="button"
              onClick={() => onDismiss?.(call.callId)}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              Close
            </button>
          ) : (
            <span className="text-[10px] text-slate-500 dark:text-slate-400">
              Live updates via backend sync
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
