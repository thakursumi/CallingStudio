import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Maximize2, PhoneCall, PhoneMissed, PhoneOff, CheckCircle2, X } from 'lucide-react';
import { useActiveCalls } from '../context/ActiveCallContext.jsx';
import {
  CALL_STATE_META,
  computeElapsedSeconds,
  formatCallTimer,
  isConnectedCallState,
  isTerminalCallState,
  normalizeCallState
} from '../lib/callLifecycle.js';
import { maskPhoneDisplay } from '../lib/friendlyErrors.js';

function WidgetTimer({ call }) {
  const state = normalizeCallState(call.state || call.status, call.transferStatus);
  const connected = isConnectedCallState(state) && !call.reconnecting;
  const answerTs = call.answeredAt || call.connectedAt || '';
  const [elapsed, setElapsed] = useState(() => (connected ? computeElapsedSeconds(answerTs) : null));

  useEffect(() => {
    if (!connected || !answerTs) {
      setElapsed(null);
      return undefined;
    }
    const tick = () => setElapsed(computeElapsedSeconds(answerTs, Date.now()));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [connected, answerTs]);

  if (isTerminalCallState(state) && Number(call.durationSeconds) > 0) {
    return <span className="font-mono text-[11px] font-semibold tabular-nums">{formatCallTimer(call.durationSeconds)}</span>;
  }
  const formatted = connected ? formatCallTimer(elapsed) : null;
  if (!formatted) return null;
  return <span className="font-mono text-[11px] font-semibold tabular-nums">{formatted}</span>;
}

export default function FloatingCallPanel({ user }) {
  const ctx = useActiveCalls();
  const [listExpanded, setListExpanded] = useState(false);

  if (!ctx || !ctx.calls.length || ctx.modalOpen) return null;

  const isSalesExec = user?.role === 'agent';
  const calls = ctx.calls;
  const primary = ctx.focusedCall || calls[0];
  const primaryState = primary.reconnecting
    ? 'reconnecting'
    : (primary.awaitingFinalStatus && !isTerminalCallState(primary.state || primary.status) && !isConnectedCallState(primary.state || primary.status))
      ? 'awaiting_status'
      : normalizeCallState(primary.state || primary.status, primary.transferStatus);
  const primaryMeta = CALL_STATE_META[primaryState] || CALL_STATE_META.connecting;
  const primaryTerminal = isTerminalCallState(primaryState);
  const primaryConnected = isConnectedCallState(primaryState) && !primary.reconnecting;

  const iconBg = primaryConnected || primaryState === 'completed'
    ? 'bg-emerald-500 text-white shadow-emerald-500/30'
    : primaryState === 'failed' || primaryState === 'declined'
      ? 'bg-rose-500 text-white shadow-rose-500/25'
      : primaryState === 'busy' || primaryState === 'no_answer' || primaryState === 'unreachable' || primaryState === 'disconnected' || primary.reconnecting || primaryState === 'awaiting_status'
        ? 'bg-amber-500 text-white shadow-amber-500/25'
        : primaryState === 'cancelled'
          ? 'bg-slate-500 text-white'
          : 'bg-gradient-to-br from-[#6254e8] to-indigo-600 text-white shadow-indigo-500/30';

  const PrimaryIcon = primaryState === 'completed'
    ? CheckCircle2
    : primaryState === 'failed' || primaryState === 'declined' || primaryState === 'cancelled' || primaryState === 'disconnected'
      ? PhoneOff
      : primaryState === 'busy' || primaryState === 'no_answer' || primaryState === 'unreachable'
        ? PhoneMissed
        : PhoneCall;

  const phone = primary.userPhoneNumber
    ? (isSalesExec ? maskPhoneDisplay(primary.userPhoneNumber) : primary.userPhoneNumber)
    : '';

  return (
    <aside
      className="call-widget-enter fixed bottom-3 right-3 z-40 w-[min(94vw,368px)] overflow-hidden rounded-2xl border border-slate-200/90 bg-white/95 shadow-2xl shadow-slate-950/15 backdrop-blur-md dark:border-slate-700/90 dark:bg-slate-900/95 sm:bottom-5 sm:right-5"
      aria-live="polite"
      aria-label="Ongoing calls"
    >
      {/* Compact Primary Call Row */}
      <div className="flex items-center gap-3 px-3.5 py-3">
        <span className={`relative grid h-10 w-10 shrink-0 place-items-center rounded-xl shadow-md ${iconBg}`}>
          {!primaryTerminal && (
            <span className={`call-ring-pulse absolute inset-0 rounded-xl border-2 ${primaryConnected ? 'border-emerald-400' : 'border-violet-400'}`} aria-hidden="true" />
          )}
          <PrimaryIcon className={`relative h-4 w-4 ${primaryState === 'ringing' ? 'call-icon-ring' : ''}`} />
        </span>

        <button
          type="button"
          onClick={() => ctx.expandCall(primary.callId)}
          className="min-w-0 flex-1 text-left"
          aria-label={`Expand call for ${primary.customerName || 'customer'} in ${primary.companyName || 'company'}`}
        >
          <div className="flex items-center gap-1.5">
            <span className="truncate text-xs font-bold text-slate-900 dark:text-white">
              {primary.customerName || 'Customer call'}
            </span>
            {calls.length > 1 && (
              <span className="shrink-0 rounded-full bg-violet-100 px-1.5 py-0.5 text-[10px] font-bold text-[#5145cd] dark:bg-violet-950 dark:text-violet-300">
                +{calls.length - 1}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
            <span className="truncate font-medium text-slate-600 dark:text-slate-300">{primary.companyName || 'Workspace'}</span>
            <span>·</span>
            <span className={primaryConnected ? 'font-semibold text-emerald-600 dark:text-emerald-400' : ''}>{primaryMeta.shortLabel}</span>
            <WidgetTimer call={primary} />
          </div>
          {phone && !primaryTerminal && (
            <div className="mt-0.5 truncate font-mono text-[10px] text-slate-400">{phone}</div>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-0.5">
          {calls.length > 1 && (
            <button
              type="button"
              onClick={() => setListExpanded((v) => !v)}
              aria-label={listExpanded ? 'Hide call list' : 'Show all active calls'}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {listExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => ctx.expandCall(primary.callId)}
            aria-label="Expand call modal"
            title="Expand"
            className="rounded-lg p-1.5 text-[#6254e8] hover:bg-violet-50 dark:text-violet-300 dark:hover:bg-violet-950/60"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
          {primaryTerminal && (
            <button
              type="button"
              onClick={() => ctx.dismissCall(primary.callId)}
              aria-label="Dismiss call notification"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Multi-call list when multiple calls are tracked simultaneously */}
      {calls.length > 1 && listExpanded && (
        <div className="max-h-52 divide-y divide-slate-100 overflow-y-auto border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">
          {calls.map((entry) => {
            const st = entry.reconnecting ? 'reconnecting' : normalizeCallState(entry.state || entry.status, entry.transferStatus);
            const meta = CALL_STATE_META[st] || CALL_STATE_META.connecting;
            const term = isTerminalCallState(st);
            return (
              <div key={entry.callId} className="flex items-center gap-2 px-3.5 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/60">
                <span className={`h-2 w-2 shrink-0 rounded-full ${meta.dotClass} ${!term ? 'animate-pulse' : ''}`} />
                <button
                  type="button"
                  onClick={() => ctx.expandCall(entry.callId)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="truncate text-[11px] font-semibold text-slate-800 dark:text-slate-100">
                    {entry.customerName || 'Customer call'}
                  </div>
                  <div className="flex items-center gap-1 truncate text-[10px] text-slate-500 dark:text-slate-400">
                    <span className="truncate">{entry.companyName || 'Workspace'}</span>
                    <span>·</span>
                    <span>{meta.shortLabel}</span>
                    <WidgetTimer call={entry} />
                  </div>
                </button>
                {term && (
                  <button
                    type="button"
                    onClick={() => ctx.dismissCall(entry.callId)}
                    aria-label={`Dismiss ${entry.customerName || 'call'}`}
                    className="rounded p-1 text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {ctx.pollError && (
        <div className="border-t border-amber-100 bg-amber-50/90 px-3.5 py-1.5 text-[10px] font-medium text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300">
          {ctx.pollError}
        </div>
      )}
    </aside>
  );
}
