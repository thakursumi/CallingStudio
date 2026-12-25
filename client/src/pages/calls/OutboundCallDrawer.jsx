import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CalendarCheck,
  CalendarClock,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  Download,
  ExternalLink,
  MessageSquareText,
  PhoneForwarded,
  PhoneOutgoing,
  Search,
  User,
  Volume2,
  X
} from 'lucide-react';
import {
  ClassificationBadge,
  EmptyState,
  FriendlyErrorNotice,
  LoadingState,
  StatusNotice
} from '../../components/UI.jsx';
import AuthenticatedAudioPlayer from './AuthenticatedAudioPlayer.jsx';
import { parseTranscriptTurns } from './CallTranscriptTab.jsx';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { resolveQualificationFields, LegacyPropertyDetails } from '../../components/QualificationFields.jsx';
import {
  formatCallOutcomeLabel,
  formatHumanDuration,
  formatRecordingReason,
  formatTransferStatusLabel,
  humanizeError,
  maskPhoneDisplay
} from '../../lib/friendlyErrors.js';

const DRAWER_TABS = [
  { id: 'overview', label: 'Overview', icon: ClipboardList },
  { id: 'recording', label: 'Recording', icon: Volume2 },
  { id: 'transcript', label: 'Transcript', icon: MessageSquareText },
  { id: 'followup', label: 'Follow-up', icon: CalendarClock }
];

function getTodayIstDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function cleanDisplay(val, fallback = 'Not Discussed') {
  const s = String(val ?? '').trim();
  if (!s || /^(unknown|not mentioned|n\/a|none|null|undefined)$/i.test(s)) return fallback;
  return s;
}

export default function OutboundCallDrawer({
  callId,
  initialTab = 'overview',
  open = false,
  uiMode = 'simple',
  user = null,
  onClose,
  onCallAgain,
  onViewCustomer,
  onUpdated,
  company = null
}) {
  const role = user?.role || 'agent';
  const isAdmin = role === 'admin';
  const isSalesExec = role === 'agent';
  const canViewForwardedAudio = isAdmin || role === 'manager';

  const [tab, setTab] = useState(initialTab);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // Transcript search & copy
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [copied, setCopied] = useState(false);

  // Follow-up & Appointment forms
  const [followupDate, setFollowupDate] = useState(getTodayIstDate);
  const [followupTime, setFollowupTime] = useState('11:00');
  const [followupNote, setFollowupNote] = useState('');
  const [savingFollowup, setSavingFollowup] = useState(false);
  const [visitTimeText, setVisitTimeText] = useState('');
  const [savingVisit, setSavingVisit] = useState(false);
  const [actionNotice, setActionNotice] = useState('');

  useEffect(() => {
    if (open) setTab(initialTab || 'overview');
  }, [open, initialTab, callId]);

  const loadDetail = useCallback(async () => {
    if (!callId) return;
    setLoading(true);
    setError(null);
    setActionNotice('');
    try {
      const res = await apiFetch(`/api/calls/${callId}`);
      setDetail(res);
      setVisitTimeText(res?.lead?.preferredVisitTime || '');
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setLoading(false);
    }
  }, [callId]);

  useEffect(() => {
    if (open && callId) {
      setTranscriptQuery('');
      loadDetail();
    }
  }, [open, callId, loadDetail]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const call = detail?.call || null;
  const lead = detail?.lead || null;
  const customer = detail?.customer || null;
  const callSummary = detail?.callSummary || null;
  const transfer = detail?.transfer || null;
  const recording = detail?.recording || null;
  const transcript = detail?.transcript || null;
  const appointment = detail?.appointment || null;
  const events = detail?.events || [];

  const rawTranscriptText = useMemo(() => {
    if (transcript?.fullText) return transcript.fullText;
    if (transcript?.rawText) return transcript.rawText;
    if (callSummary?.transcript) return callSummary.transcript;
    if (call?.transcriptText) return call.transcriptText;
    return '';
  }, [transcript, callSummary, call]);

  const turns = useMemo(() => {
    const structured = callSummary?.transcriptTurns?.length
      ? callSummary.transcriptTurns
      : (call?.transcriptTurns || []);
    return parseTranscriptTurns(rawTranscriptText, structured);
  }, [rawTranscriptText, callSummary, call]);

  const filteredTurns = useMemo(() => {
    const q = transcriptQuery.trim().toLowerCase();
    if (!q) return turns;
    return turns.filter((t) => t.text.toLowerCase().includes(q) || t.speaker.toLowerCase().includes(q));
  }, [turns, transcriptQuery]);

  const plainTranscriptText = useMemo(() => {
    if (rawTranscriptText.trim()) return rawTranscriptText.trim();
    return turns.map((t) => `${t.speaker}: ${t.text}`).join('\n');
  }, [rawTranscriptText, turns]);

  if (!open) return null;

  const displayName =
    callSummary?.structuredLeadData?.customer?.customerName ||
    lead?.name ||
    customer?.name ||
    'Customer';
  const rawPhone = call?.userPhoneNumber || lead?.phone || customer?.phone || '';
  const displayPhone = rawPhone ? (isSalesExec ? maskPhoneDisplay(rawPhone) : rawPhone) : 'Not Available';
  const playbackUrl = recording?.status === 'stored' ? `/api/recordings/${recording.recordingId}/audio` : '';
  const forwardedAudioUrl =
    transfer?.transferId && transfer?.forwardedRecordingStatus === 'stored' && canViewForwardedAudio
      ? `/api/transfers/${transfer.transferId}/recording`
      : '';

  const structured = callSummary?.structuredLeadData || {};
  const propData = structured.property || {};
  const qualification = callSummary?.qualification || structured.qualification || lead?.qualification || {};
  const qualRows = resolveQualificationFields(company, qualification).map((f) => [f.label || f.key, cleanDisplay(qualification[f.key])]);
  const salesData = structured.sales || {};
  const custData = structured.customer || {};
  const interestValue =
    callSummary?.interestLevel ||
    salesData.interestLevel ||
    call?.interestClassification ||
    lead?.classification ||
    '';

  const handleCopyTranscript = async () => {
    if (!plainTranscriptText) return;
    try {
      await navigator.clipboard.writeText(plainTranscriptText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors in restricted browsers
    }
  };

  const handleDownloadTranscript = () => {
    if (!plainTranscriptText) return;
    const blob = new Blob([plainTranscriptText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${call?.callId || 'call'}-transcript.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleScheduleFollowup = async (e) => {
    e.preventDefault();
    if (!followupDate) return;
    setSavingFollowup(true);
    setError(null);
    setActionNotice('');
    try {
      const slot = `${followupDate}${followupTime ? ` ${followupTime}` : ''}`;
      let targetLeadId = lead?.leadId || call?.leadId || '';
      if (!targetLeadId && rawPhone && !rawPhone.includes('*')) {
        const created = await apiFetch('/api/leads', {
          method: 'POST',
          body: JSON.stringify({
            name: displayName === 'Customer' ? `Customer ${rawPhone.slice(-4)}` : displayName,
            phone: rawPhone,
            leadSource: 'outbound_followup',
            preventDuplicate: true
          })
        });
        targetLeadId = created?.lead?.leadId || '';
      }
      if (!targetLeadId) {
        throw new Error('Could not link a customer profile to save this follow-up.');
      }
      await apiFetch(`/api/leads/${targetLeadId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          callbackTime: slot,
          followUpStatus: 'scheduled'
        })
      });
      if (followupNote.trim()) {
        await apiFetch(`/api/leads/${targetLeadId}/notes`, {
          method: 'POST',
          body: JSON.stringify({ text: `Scheduled follow-up (${slot}): ${followupNote.trim()}` })
        });
      }
      setFollowupNote('');
      setActionNotice(`Follow-up scheduled for ${slot} (IST).`);
      await loadDetail();
      onUpdated?.();
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setSavingFollowup(false);
    }
  };

  const handleRequestAppointment = async (e) => {
    e.preventDefault();
    if (!visitTimeText.trim()) return;
    setSavingVisit(true);
    setError(null);
    setActionNotice('');
    try {
      await apiFetch('/api/appointments', {
        method: 'POST',
        body: JSON.stringify({
          leadId: lead?.leadId || call?.leadId || '',
          leadName: displayName,
          leadPhone: rawPhone,
          requestedTime: visitTimeText.trim(),
          sourceCallId: call?.callId || '',
          status: 'requested'
        })
      });
      setActionNotice('Appointment request saved in Appointments.');
      await loadDetail();
      onUpdated?.();
    } catch (err) {
      setError(humanizeError(err));
    } finally {
      setSavingVisit(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Call Details">
      {/* Backdrop */}
      <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]" onClick={onClose} />

      {/* Right Slide-Over Panel */}
      <div className="relative z-10 w-full max-w-2xl bg-white dark:bg-slate-900 h-full shadow-2xl border-l border-slate-200 dark:border-slate-800 flex flex-col">
        {/* Drawer Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">{displayName}</h2>
              {call && (
                <span className="inline-flex rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                  {formatCallOutcomeLabel(call)}
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-mono text-slate-700 dark:text-slate-300">{displayPhone}</span>
              {call?.startedAt && (
                <>
                  <span>·</span>
                  <span>{formatDateTime(call.startedAt)}</span>
                </>
              )}
              {call && (
                <>
                  <span>·</span>
                  <span>{formatHumanDuration(call.durationSeconds)}</span>
                </>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
            aria-label="Close drawer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Drawer Tabs */}
        <div className="px-5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1 overflow-x-auto bg-slate-50/70 dark:bg-slate-950/40">
          {DRAWER_TABS.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-3 text-xs font-semibold border-b-2 transition whitespace-nowrap ${
                  active
                    ? 'border-teal-600 text-teal-700 dark:text-teal-300'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                <t.icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {loading && !detail && <LoadingState label="Loading call details…" />}
          {error && <FriendlyErrorNotice error={error} showAdvanced={isAdmin && uiMode === 'advanced'} onDismiss={() => setError(null)} />}
          {actionNotice && <StatusNotice type="success">{actionNotice}</StatusNotice>}

          {!loading && call && tab === 'overview' && (
            <div className="space-y-5">
              {/* Outcome & Interest Strip */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Call Outcome</div>
                  <div className="mt-1 font-bold text-slate-900 dark:text-white">
                    {cleanDisplay(callSummary?.callOutcome || call.callOutcome || formatCallOutcomeLabel(call), formatCallOutcomeLabel(call))}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Customer Interest</div>
                  <div className="mt-1">
                    {interestValue && interestValue !== 'UNKNOWN' ? (
                      <ClassificationBadge value={interestValue} />
                    ) : (
                      <span className="font-semibold text-slate-500">Not Available</span>
                    )}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Script Used</div>
                  <div className="mt-1 font-bold text-slate-900 dark:text-white truncate" title={call.scriptName || 'Published Script'}>
                    {call.scriptName || (call.appVersion ? 'Published Outgoing Script' : 'Not Recorded')}
                    {isAdmin && uiMode === 'advanced' && call.appVersion ? ` (v${call.appVersion})` : ''}
                  </div>
                </div>
              </div>

              {/* Conversation Summary */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-1.5">
                <h3 className="text-xs font-bold text-slate-900 dark:text-white">Conversation Summary</h3>
                <p className="text-slate-700 dark:text-slate-200 leading-relaxed">
                  {callSummary?.summaryText || call.aiSummary || 'No conversation summary is available for this call yet.'}
                </p>
              </div>

              {/* Customer & Requirements */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-bold text-slate-900 dark:text-white">Customer Requirements &amp; Info</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {[
                    ['Customer Name', cleanDisplay(displayName, 'Not Provided')],
                    ['Mobile Number', displayPhone],
                    ...qualRows,
                    ['Appointment Interest', appointment?.requestedTime
                      ? `${appointment.status === 'confirmed' ? 'Confirmed' : 'Requested'}: ${appointment.confirmedDateIso || appointment.requestedTime}`
                      : cleanDisplay(propData.preferredVisitTime || lead?.preferredVisitTime)],
                    ['Follow-up / Callback', cleanDisplay(salesData.callbackTime || lead?.callbackTime)],
                    ['Call Timing (IST)', `${formatDateTime(call.startedAt)} · ${formatHumanDuration(call.durationSeconds)}`]
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-3.5 py-2.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{label}</div>
                      <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-100 break-words">{value}</div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Human Transfer Section */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
                <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
                  <PhoneForwarded className="w-4 h-4 text-teal-600" />
                  Human Transfer Details
                </div>
                {transfer || call.transferRequested ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-slate-500">Transfer Status:</span>{' '}
                      <strong className="text-slate-900 dark:text-white">{formatTransferStatusLabel(transfer?.transferStatus || call.transferStatus)}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Executive:</span>{' '}
                      <strong className="text-slate-900 dark:text-white">{transfer?.destinationName || 'Senior Sales Executive'}</strong>
                    </div>
                    {transfer?.transferTriggerReason && (
                      <div className="sm:col-span-2 text-slate-600 dark:text-slate-300">
                        Reason: {transfer.transferTriggerReason}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-slate-500">No human executive transfer was requested during this call.</p>
                )}
              </div>

              {/* Advanced Mode Only: Technical Provider Details */}
              {isAdmin && uiMode === 'advanced' && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Technical Details (Advanced Mode)</div>
                  <div className="grid grid-cols-2 gap-2 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                    <div>Call ID: {call.callId}</div>
                    <div>Provider Version: {call.appVersion ? `v${call.appVersion}` : '—'}</div>
                    <div>Attempt ID: {call.attemptId || '—'}</div>
                    <div>Interaction ID: {call.interactionId || '—'}</div>
                    <div>Script ID: {call.scriptId || '—'}</div>
                    <div>Script Version ID: {call.scriptVersionId || '—'}</div>
                  </div>
                  {events.length > 0 && (
                    <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1">
                      <div className="text-[10px] font-semibold uppercase text-slate-400">Recent Events ({events.length})</div>
                      {events.slice(0, 5).map((ev) => (
                        <div key={ev.eventId || `${ev.eventType}-${ev.createdAt}`} className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
                          <span>{ev.eventType} ({ev.status})</span>
                          <span>{formatDateTime(ev.createdAt)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Recording Tab */}
          {!loading && call && tab === 'recording' && (
            <div className="space-y-4">
              {playbackUrl ? (
                <div className="rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/40 dark:bg-teal-950/20 p-5 space-y-3">
                  <div className="flex items-center gap-2 font-bold text-sm text-teal-900 dark:text-teal-200">
                    <CheckCircle2 className="w-4 h-4 text-teal-600" />
                    Call Recording Available
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">
                    Duration: <strong>{formatHumanDuration(recording?.durationSeconds || call.durationSeconds)}</strong>
                  </p>
                  <AuthenticatedAudioPlayer url={playbackUrl} label="Play Call Recording" />
                </div>
              ) : (
                <EmptyState
                  icon={Volume2}
                  title="Recording Not Available"
                  description={formatRecordingReason(recording)}
                />
              )}

              {forwardedAudioUrl && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
                  <div className="font-bold text-slate-900 dark:text-white">Executive Transfer Leg Recording</div>
                  <AuthenticatedAudioPlayer url={forwardedAudioUrl} label="Play Executive Transfer Audio" />
                </div>
              )}
            </div>
          )}

          {/* Transcript Tab */}
          {!loading && call && tab === 'transcript' && (
            <div className="space-y-4">
              {turns.length > 0 ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="relative flex-1 min-w-[200px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="search"
                        value={transcriptQuery}
                        onChange={(e) => setTranscriptQuery(e.target.value)}
                        placeholder="Search conversation…"
                        className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleCopyTranscript}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        {copied ? 'Copied' : 'Copy'}
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadTranscript}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download
                      </button>
                    </div>
                  </div>
                  <div className="space-y-2.5">
                    {filteredTurns.map((t) => (
                      <div key={t.id} className={`flex ${t.isAi ? 'justify-start' : 'justify-end'}`}>
                        <div
                          className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 leading-relaxed ${
                            t.isAi
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-tl-sm'
                              : 'bg-teal-50 dark:bg-teal-950/60 border border-teal-100 dark:border-teal-800 text-slate-900 dark:text-teal-50 rounded-tr-sm'
                          }`}
                        >
                          <div className="text-[10px] font-bold uppercase tracking-wide opacity-65 mb-0.5">{t.speaker}</div>
                          <div>{t.text}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <EmptyState
                  icon={MessageSquareText}
                  title={call.transcriptStatus === 'pending_transcript' ? 'Transcript Processing' : 'Transcript Unavailable'}
                  description={
                    call.transcriptStatus === 'pending_transcript'
                      ? 'The call finished recently and the conversation transcript is still syncing.'
                      : 'No spoken dialogue was recorded for this call (for example, unanswered or busy call).'
                  }
                />
              )}
            </div>
          )}

          {/* Follow-up Tab */}
          {!loading && call && tab === 'followup' && (
            <div className="space-y-5">
              {/* Current Follow-up Status */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Current Follow-up Status</div>
                <div className="font-bold text-slate-900 dark:text-white">
                  {lead?.callbackTime ? `Scheduled: ${lead.callbackTime}` : 'No callback scheduled yet'}
                </div>
                {appointment && (
                  <p className="text-slate-600 dark:text-slate-300">
                    Appointment: <strong>{appointment.confirmedDateIso || appointment.requestedTime}</strong> ({appointment.status})
                  </p>
                )}
              </div>

              {/* Schedule Callback Form */}
              <form onSubmit={handleScheduleFollowup} className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
                  <CalendarClock className="w-4 h-4 text-teal-600" />
                  Schedule Follow-up Call
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">Date (IST)</span>
                    <input
                      type="date"
                      required
                      value={followupDate}
                      onChange={(e) => setFollowupDate(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">Time (IST)</span>
                    <input
                      type="time"
                      value={followupTime}
                      onChange={(e) => setFollowupTime(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                    />
                  </label>
                </div>
                <label className="block space-y-1">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">Note (Optional)</span>
                  <textarea
                    rows={2}
                    value={followupNote}
                    onChange={(e) => setFollowupNote(e.target.value)}
                    placeholder="e.g., Share brochure and confirm weekend visit"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                </label>
                <button
                  type="submit"
                  disabled={savingFollowup || !followupDate}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white px-4 py-2 font-semibold"
                >
                  <CalendarClock className="w-3.5 h-3.5" />
                  {savingFollowup ? 'Saving…' : 'Save Follow-up'}
                </button>
              </form>

              {/* Quick Appointment Request */}
              <form onSubmit={handleRequestAppointment} className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
                  <CalendarCheck className="w-4 h-4 text-teal-600" />
                  Log Appointment Request
                </div>
                <label className="block space-y-1">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">Preferred Date / Slot</span>
                  <input
                    type="text"
                    value={visitTimeText}
                    onChange={(e) => setVisitTimeText(e.target.value)}
                    placeholder="e.g., Sunday 11:00 AM"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                </label>
                <button
                  type="submit"
                  disabled={savingVisit || !visitTimeText.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/70 hover:bg-teal-100/70 text-teal-800 dark:text-teal-200 px-4 py-2 font-semibold disabled:opacity-50"
                >
                  <CalendarCheck className="w-3.5 h-3.5" />
                  {savingVisit ? 'Saving…' : 'Save Appointment Request'}
                </button>
              </form>
            </div>
          )}
        </div>

        {/* Drawer Footer */}
        {call && (
          <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              {onCallAgain && !lead?.doNotCall && !call.doNotCall && (
                <button
                  type="button"
                  onClick={() => {
                    onCallAgain({
                      phone: rawPhone,
                      customerName: displayName === 'Customer' ? '' : displayName,
                      leadId: lead?.leadId || call.leadId || ''
                    });
                    onClose?.();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white px-3.5 py-2 font-semibold"
                >
                  <PhoneOutgoing className="w-3.5 h-3.5" />
                  Call Again
                </button>
              )}
              {onViewCustomer && (lead?.leadId || call.leadId || rawPhone) && (
                <button
                  type="button"
                  onClick={() => {
                    onViewCustomer({ leadId: lead?.leadId || call.leadId || '', phone: rawPhone, name: displayName });
                    onClose?.();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-3 py-2 font-semibold text-slate-700 dark:text-slate-200"
                >
                  <User className="w-3.5 h-3.5" />
                  View Customer
                </button>
              )}
            </div>
            <Link
              to={`/calls/${call.callId}`}
              className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-300 font-semibold hover:underline"
            >
              Full Call Page
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
