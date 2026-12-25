import { useEffect, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Loader2,
  MessageSquareText,
  PhoneCall,
  PhoneForwarded,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  User,
  X
} from 'lucide-react';
import { ClassificationBadge } from '../../components/UI.jsx';
import AuthenticatedAudioPlayer from './AuthenticatedAudioPlayer.jsx';
import { formatDateTime } from '../../lib/api.js';
import {
  formatHumanDuration,
  formatTransferStatusLabel,
  maskPhoneDisplay
} from '../../lib/friendlyErrors.js';

export const LIVE_STATUS_META = {
  starting: {
    label: 'Starting Call',
    hint: 'Sending your call request to the phone network.',
    badge: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800',
    active: true
  },
  connecting: {
    label: 'Connecting',
    hint: 'Waiting for the phone network to connect the call.',
    badge: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800',
    active: true
  },
  ringing: {
    label: 'Ringing',
    hint: 'Customer phone is ringing.',
    badge: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800',
    active: true
  },
  connected: {
    label: 'Call Connected',
    hint: 'The customer answered the call.',
    badge: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800',
    active: true
  },
  in_progress: {
    label: 'Conversation in Progress',
    hint: 'Your AI assistant is speaking with the customer.',
    badge: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800',
    active: true
  },
  transferring: {
    label: 'Transferring to Executive',
    hint: 'Connecting the customer to your senior executive.',
    badge: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
    active: true
  },
  completed: {
    label: 'Call Completed',
    hint: 'The call has ended.',
    badge: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
    active: false
  },
  no_answer: {
    label: 'No Answer',
    hint: 'The customer did not answer the call.',
    badge: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
    active: false
  },
  busy: {
    label: 'Line Busy',
    hint: 'The customer’s number was busy.',
    badge: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
    active: false
  },
  declined: {
    label: 'Declined',
    hint: 'The provider reported that the call was declined or rejected.',
    badge: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
    active: false
  },
  unreachable: {
    label: 'Unreachable',
    hint: 'The recipient was unreachable or switched off.',
    badge: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
    active: false
  },
  disconnected: {
    label: 'Disconnected',
    hint: 'The call disconnected before completion.',
    badge: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
    active: false
  },
  cancelled: {
    label: 'Call Cancelled',
    hint: 'The call attempt was cancelled before completion.',
    badge: 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700',
    active: false
  },
  failed: {
    label: 'Call Failed',
    hint: 'The phone network could not complete this call.',
    badge: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
    active: false
  }
};

function formatFieldValue(val, fallback = 'Not Discussed') {
  const s = String(val ?? '').trim();
  if (!s || /^(unknown|not mentioned|n\/a|none|null|undefined)$/i.test(s)) return fallback;
  return s;
}

import { resolveQualificationFields } from '../../components/QualificationFields.jsx';

export default function OutboundLiveCallCard({
  step,
  liveCallMeta,
  activeCall,
  completedDetail,
  summaryProcessing = false,
  isSalesExec = false,
  onDismiss,
  onOpenDrawer,
  onCallAgain,
  onViewCustomer,
  company = null
}) {
  const [liveElapsedSec, setLiveElapsedSec] = useState(null);

  const connectedAnchor = activeCall?.answeredAt || activeCall?.connectedAt || '';
  const isConnectedLive = step === 'connected' || step === 'in_progress' || step === 'transferring';

  // Only tick a live timer when provider actually confirms connected state with a timestamp
  useEffect(() => {
    if (!isConnectedLive || !connectedAnchor) {
      setLiveElapsedSec(null);
      return undefined;
    }
    const startMs = new Date(connectedAnchor).getTime();
    if (!Number.isFinite(startMs)) {
      setLiveElapsedSec(null);
      return undefined;
    }
    const update = () => {
      setLiveElapsedSec(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [isConnectedLive, connectedAnchor]);

  if (!step) return null;

  const meta = LIVE_STATUS_META[step] || LIVE_STATUS_META.connecting;
  const call = completedDetail?.call || activeCall || null;
  const lead = completedDetail?.lead || null;
  const customer = completedDetail?.customer || null;
  const callSummary = completedDetail?.callSummary || null;
  const transfer = completedDetail?.transfer || null;
  const recording = completedDetail?.recording || null;
  const appointment = completedDetail?.appointment || null;

  const displayName =
    callSummary?.structuredLeadData?.customer?.customerName ||
    lead?.name ||
    customer?.name ||
    call?.customerName ||
    liveCallMeta?.customerName ||
    'Customer';
  const rawPhone =
    call?.userPhoneNumber ||
    lead?.phone ||
    customer?.phone ||
    liveCallMeta?.phone ||
    '';
  const displayPhone = rawPhone ? (isSalesExec ? maskPhoneDisplay(rawPhone) : rawPhone) : 'Not Available';
  const startedAt = call?.startedAt || liveCallMeta?.startedAt || '';
  const rawScriptLabel = call?.scriptName || liveCallMeta?.scriptName || 'Default Calling Script';
  const scriptLabel = call?.appVersion ? rawScriptLabel.replace(/\s*\(Draft\)\s*$/i, '') : rawScriptLabel;
  const callId = call?.callId || liveCallMeta?.callId || '';

  const playbackUrl = recording?.status === 'stored' ? `/api/recordings/${recording.recordingId}/audio` : '';

  const structured = callSummary?.structuredLeadData || {};
  const propData = structured.property || {};
  const salesData = structured.sales || {};
  const custData = structured.customer || {};

  const interestValue =
    callSummary?.interestLevel ||
    salesData.interestLevel ||
    call?.interestClassification ||
    lead?.classification ||
    '';

  const qualification = callSummary?.qualification || structured.qualification || lead?.qualification || {};
  const qualRows = resolveQualificationFields(company, qualification).map((f) => [f.label || f.key, formatFieldValue(qualification[f.key])]);
  const appointmentText = appointment?.requestedTime
    ? `${appointment.status === 'confirmed' ? 'Confirmed' : 'Requested'}: ${appointment.confirmedDateIso || appointment.requestedTime}`
    : formatFieldValue(propData.siteVisitRequested ? (propData.preferredVisitTime || 'Interested in Appointment') : lead?.preferredVisitTime);
  const callbackText = formatFieldValue(
    salesData.callbackTime || lead?.callbackTime || (transfer?.callbackRequired ? 'Executive callback requested' : '')
  );
  const transferResultText = transfer || call?.transferRequested
    ? formatTransferStatusLabel(transfer?.transferStatus || call?.transferStatus)
    : 'Not Requested';
  const summaryText = String(callSummary?.summaryText || call?.aiSummary || '').trim();
  const isWaitingSummary = step === 'completed' && (summaryProcessing || !summaryText || /awaiting webhook|has not answered yet/i.test(summaryText));

  const durationDisplay = step === 'completed'
    ? formatHumanDuration(call?.durationSeconds)
    : liveElapsedSec !== null
      ? formatHumanDuration(liveElapsedSec)
      : Number(call?.durationSeconds) > 0
        ? formatHumanDuration(call.durationSeconds)
        : '—';

  const StatusIcon = meta.active
    ? Loader2
    : step === 'completed'
      ? CheckCircle2
      : step === 'failed'
        ? PhoneOff
        : step === 'transferring'
          ? PhoneForwarded
          : PhoneMissed;

  return (
    <div
      aria-live="polite"
      className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden"
    >
      {/* Live Status Header */}
      <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${meta.badge}`}>
            <StatusIcon className={`w-3.5 h-3.5 ${meta.active ? 'animate-spin' : ''}`} />
            {meta.label}
          </span>
          <div className="min-w-0">
            <span className="text-sm font-bold text-slate-900 dark:text-white">{displayName}</span>
            <span className="mx-2 text-slate-300 dark:text-slate-700">·</span>
            <span className="text-xs font-mono text-slate-600 dark:text-slate-300">{displayPhone}</span>
          </div>
        </div>
        {!meta.active && onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Dismiss call status"
            aria-label="Dismiss call status"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Live Call Metadata Bar */}
      <div className="px-5 py-3 bg-slate-50/70 dark:bg-slate-950/50 border-b border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Start Time (IST)</div>
          <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-100">{startedAt ? formatDateTime(startedAt) : 'Just now'}</div>
        </div>
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Duration</div>
          <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-100">{durationDisplay}</div>
        </div>
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Calling Script</div>
          <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-100 truncate" title={scriptLabel}>{scriptLabel}</div>
        </div>
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Status Update</div>
          <div className="mt-0.5 text-slate-600 dark:text-slate-300 truncate" title={meta.hint}>{meta.hint}</div>
        </div>
      </div>

      {/* In-Progress Notice */}
      {meta.active && (
        <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
          <div className="flex items-center gap-2">
            <PhoneCall className="w-4 h-4 text-teal-600 shrink-0" />
            <span>Status updates automatically from the phone network. You can safely visit other pages without losing track of this call.</span>
          </div>
          {callId && onOpenDrawer && (
            <button
              type="button"
              onClick={() => onOpenDrawer(callId, 'overview')}
              className="text-teal-700 dark:text-teal-300 font-semibold hover:underline shrink-0"
            >
              View Call Details →
            </button>
          )}
        </div>
      )}

      {/* Non-Completed Failure / Unanswered Reason */}
      {!meta.active && step !== 'completed' && (
        <div className="p-5 space-y-3 text-xs">
          {call?.failureReason && (
            <p className="text-rose-700 dark:text-rose-300 font-medium">{call.failureReason}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {onCallAgain && (
              <button
                type="button"
                onClick={() => onCallAgain({ phone: rawPhone, customerName: displayName, leadId: lead?.leadId || call?.leadId || '' })}
                className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white px-3.5 py-2 font-semibold"
              >
                <PhoneOutgoing className="w-3.5 h-3.5" />
                Call Again
              </button>
            )}
            {callId && onOpenDrawer && (
              <>
                <button
                  type="button"
                  onClick={() => onOpenDrawer(callId, 'followup')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-3.5 py-2 font-semibold text-slate-700 dark:text-slate-200"
                >
                  <CalendarClock className="w-3.5 h-3.5" />
                  Schedule Follow-up
                </button>
                <button
                  type="button"
                  onClick={() => onOpenDrawer(callId, 'overview')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-3.5 py-2 font-semibold text-slate-700 dark:text-slate-200"
                >
                  <FileText className="w-3.5 h-3.5" />
                  View Full Details
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Automatic Post-Call Summary (Completed Calls Only) */}
      {step === 'completed' && (
        <div className="p-5 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Post-Call Summary</h3>
              {isWaitingSummary && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-2.5 py-0.5 text-[11px] font-semibold">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Processing Call Summary…
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold text-slate-500">Customer Interest:</span>
              {interestValue && interestValue !== 'UNKNOWN' ? (
                <ClassificationBadge value={interestValue} />
              ) : (
                <span className="inline-flex rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Not Available
                </span>
              )}
            </div>
          </div>

          {/* Conversation Summary Text */}
          <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 mb-1">Conversation Summary</div>
            {isWaitingSummary ? (
              <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                Processing call transcript and extracting customer details. This panel updates automatically as soon as the summary is ready.
              </p>
            ) : (
              <p className="text-slate-800 dark:text-slate-100 leading-relaxed">
                {summaryText || 'Not Available'}
              </p>
            )}
          </div>

          {/* Structured Business Details Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
            {[
              ['Call Outcome', formatFieldValue(callSummary?.callOutcome || call?.callOutcome || 'Call Completed', 'Call Completed')],
              ...qualRows,
              ['Appointment Interest', appointmentText],
              ['Callback Requirements', callbackText],
              ['Human Transfer Result', transferResultText],
              ['Call Duration', formatHumanDuration(call?.durationSeconds)]
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-950/60 px-3 py-2">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{label}</div>
                <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-100 break-words">{value}</div>
              </div>
            ))}
          </div>

          {/* Inline Recording Player when stored */}
          {playbackUrl && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-100 dark:border-teal-900 bg-teal-50/40 dark:bg-teal-950/20 px-3.5 py-2.5">
              <span className="font-semibold text-teal-900 dark:text-teal-200">Call Recording Ready</span>
              <AuthenticatedAudioPlayer url={playbackUrl} label="Listen to Recording" />
            </div>
          )}

          {/* Post-Call Actions */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {callId && onOpenDrawer && (
              <>
                <button
                  type="button"
                  onClick={() => onOpenDrawer(callId, 'overview')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white px-3.5 py-2 font-semibold"
                >
                  <FileText className="w-3.5 h-3.5" />
                  View Full Details
                </button>
                {!playbackUrl && (
                  <button
                    type="button"
                    onClick={() => onOpenDrawer(callId, 'recording')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-3 py-2 font-semibold text-slate-700 dark:text-slate-200"
                  >
                    <Clock className="w-3.5 h-3.5" />
                    Listen to Recording
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onOpenDrawer(callId, 'transcript')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-3 py-2 font-semibold text-slate-700 dark:text-slate-200"
                >
                  <MessageSquareText className="w-3.5 h-3.5" />
                  View Transcript
                </button>
                <button
                  type="button"
                  onClick={() => onOpenDrawer(callId, 'followup')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-3 py-2 font-semibold text-slate-700 dark:text-slate-200"
                >
                  <CalendarClock className="w-3.5 h-3.5" />
                  Schedule Follow-up
                </button>
              </>
            )}
            {onCallAgain && (
              <button
                type="button"
                onClick={() => onCallAgain({ phone: rawPhone, customerName: displayName, leadId: lead?.leadId || call?.leadId || '' })}
                className="inline-flex items-center gap-1.5 rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/60 hover:bg-teal-100/70 text-teal-800 dark:text-teal-200 px-3 py-2 font-semibold"
              >
                <PhoneOutgoing className="w-3.5 h-3.5" />
                Call Again
              </button>
            )}
            {onViewCustomer && (lead?.leadId || call?.leadId || rawPhone) && (
              <button
                type="button"
                onClick={() => onViewCustomer({ leadId: lead?.leadId || call?.leadId || '', phone: rawPhone, name: displayName })}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-3 py-2 font-semibold text-slate-700 dark:text-slate-200"
              >
                <User className="w-3.5 h-3.5" />
                View Customer Profile
                <ExternalLink className="w-3 h-3 opacity-60" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
