import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Bot,
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  History,
  MessageSquareText,
  PhoneForwarded,
  PhoneOutgoing,
  RotateCcw,
  Send,
  ShieldCheck,
  User,
  X,
  XCircle
} from 'lucide-react';
import {
  CollapsibleSection,
  FriendlyErrorNotice,
  LoadingState,
  StatusNotice
} from '../../components/UI.jsx';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { formatHumanDuration, humanizeError, maskPhoneDisplay } from '../../lib/friendlyErrors.js';
import { QualificationFieldsView, LegacyPropertyDetails, hasQualificationValues } from '../../components/QualificationFields.jsx';
import { REMINDER_OPTIONS } from './FollowupScheduleModal.jsx';

const PRIORITY_BADGE = {
  high: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
  normal: 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800',
  low: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
};

export default function FollowupDetailsDrawer({
  followUpId = '',
  open = false,
  uiMode = 'simple',
  user = null,
  company = null,
  executives = [],
  onClose,
  onCallNow,
  onReschedule,
  onComplete,
  onCancel,
  onOpenCustomer,
  onOpenCall,
  onUpdated
}) {
  const isSalesExec = user?.role === 'agent';
  const isAdvanced = user?.role === 'admin' && uiMode === 'advanced';

  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [notice, setNotice] = useState('');
  const [errorObj, setErrorObj] = useState(null);

  const load = useCallback(async () => {
    if (!followUpId) return;
    setLoading(true);
    setErrorObj(null);
    try {
      const res = await apiFetch(`/api/followups/${followUpId}`);
      setDetail(res);
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setLoading(false);
    }
  }, [followUpId]);

  useEffect(() => {
    if (open && followUpId) {
      setNotice('');
      load();
    }
  }, [open, followUpId, load]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const fu = detail?.followUp || null;
  const cust = detail?.customerProfile || null;
  const prevConv = detail?.previousConversation || null;
  const transfer = detail?.transfer || null;
  const isOpenTask = fu && ['pending', 'scheduled', 'in_progress'].includes(fu.status);

  const patchTask = async (patch, msg) => {
    if (!fu) return;
    setSaving(true);
    setErrorObj(null);
    setNotice('');
    try {
      await apiFetch(`/api/followups/${fu.followUpId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch)
      });
      setNotice(msg);
      await load();
      onUpdated?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleReopen = async () => {
    if (!fu) return;
    setSaving(true);
    setErrorObj(null);
    try {
      await apiFetch(`/api/followups/${fu.followUpId}/reopen`, {
        method: 'POST',
        body: JSON.stringify({ reopenReason: 'Reopened from task details' })
      });
      setNotice('Follow-up reopened and returned to active tasks.');
      await load();
      onUpdated?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleAddNote = async (e) => {
    e.preventDefault();
    if (!fu || !noteText.trim()) return;
    setSaving(true);
    setErrorObj(null);
    try {
      await apiFetch(`/api/followups/${fu.followUpId}/notes`, {
        method: 'POST',
        body: JSON.stringify({ text: noteText.trim() })
      });
      setNoteText('');
      setNotice('Note added and synced with customer profile.');
      await load();
      onUpdated?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  const displayPhone = fu?.phone ? (isSalesExec ? maskPhoneDisplay(fu.phone) : fu.phone) : 'Not Available';

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-[1px]" onClick={onClose}>
      <div
        className="w-full max-w-2xl bg-white dark:bg-slate-900 h-full shadow-2xl border-l border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3 bg-slate-50/70 dark:bg-slate-900">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">
                {fu?.customerName || 'Follow-up Details'}
              </h2>
              {fu && (
                <span className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${PRIORITY_BADGE[fu.priority] || PRIORITY_BADGE.normal}`}>
                  {fu.priorityLabel} Priority
                </span>
              )}
              {fu?.isSeniorExecutive && (
                <span className="px-2 py-0.5 rounded-md border bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800 text-[11px] font-semibold inline-flex items-center gap-1">
                  <PhoneForwarded className="w-3 h-3" /> Senior Executive
                </span>
              )}
            </div>
            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2">
              <span className="font-mono">{displayPhone}</span>
              {fu?.serviceInterest && <span>· {fu.serviceInterest}</span>}
              {fu?.dueDisplay && (
                <span className={`font-semibold ${fu.schedulingState === 'overdue' ? 'text-rose-600' : 'text-teal-700 dark:text-teal-400'}`}>
                  · {fu.dueDisplay}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Close drawer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Action Strip */}
        {fu && (
          <div className="px-5 py-2.5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2 text-xs bg-white dark:bg-slate-900">
            {isOpenTask && !fu.effectiveDoNotCall && fu.phone && (
              <button
                type="button"
                onClick={() => onCallNow?.(fu)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold"
              >
                <PhoneOutgoing className="w-3.5 h-3.5" /> Call Now
              </button>
            )}
            {isOpenTask && (
              <>
                <button
                  type="button"
                  onClick={() => onReschedule?.(fu)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 font-semibold"
                >
                  <CalendarClock className="w-3.5 h-3.5" /> Reschedule
                </button>
                <button
                  type="button"
                  onClick={() => onComplete?.(fu)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-semibold"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" /> Mark Complete
                </button>
                <button
                  type="button"
                  onClick={() => onCancel?.(fu)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 font-medium"
                >
                  <XCircle className="w-3.5 h-3.5" /> Cancel
                </button>
              </>
            )}
            {!isOpenTask && (
              <button
                type="button"
                disabled={saving}
                onClick={handleReopen}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 font-semibold"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Reopen Follow-up
              </button>
            )}
            {fu.leadId && (
              <button
                type="button"
                onClick={() => onOpenCustomer?.(fu.leadId)}
                className="ml-auto inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 font-semibold hover:underline"
              >
                <User className="w-3.5 h-3.5" /> Customer Profile <ExternalLink className="w-3 h-3" />
              </button>
            )}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {errorObj && <FriendlyErrorNotice error={errorObj} showAdvanced={isAdvanced} onDismiss={() => setErrorObj(null)} />}
          {notice && <StatusNotice type="success">{notice}</StatusNotice>}

          {loading ? (
            <LoadingState label="Loading follow-up details…" />
          ) : !fu ? (
            <div className="text-center text-slate-500 py-8">Follow-up details unavailable.</div>
          ) : (
            <>
              {fu.effectiveDoNotCall && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">Do Not Call Active</div>
                    <p className="text-[11px]">Outbound calling and automated callbacks are blocked for this customer.</p>
                  </div>
                </div>
              )}

              {fu.dateNeedsReview && fu.dateReviewReason && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                  <div>
                    <div className="font-semibold">Callback Time Needs Confirmation</div>
                    <p className="text-[11px]">{fu.dateReviewReason}</p>
                  </div>
                </div>
              )}

              {/* Follow-up Reason & Original Statement */}
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 dark:text-white">Follow-up Reason</span>
                  <span className="text-[11px] text-slate-500">{fu.category || fu.followUpTypeLabel} · {fu.sourceLabel}</span>
                </div>
                <p className="text-slate-700 dark:text-slate-200 leading-relaxed">
                  {fu.reason || 'Customer follow-up requested.'}
                </p>
                {fu.originalCustomerStatement && (
                  <div className="text-[11px] text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-slate-200 dark:border-slate-700">
                    <span className="font-semibold text-slate-500">Customer stated: </span>
                    “{fu.originalCustomerStatement}”
                  </div>
                )}
                {fu.priorityReason && (
                  <div className="text-[11px] text-slate-500">
                    <strong>Priority reason:</strong> {fu.priorityReason}
                  </div>
                )}
              </div>

              {/* Quick Editable Task Controls */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                <label className="space-y-1">
                  <span className="text-[11px] font-semibold text-slate-500 block">Assigned Executive</span>
                  <select
                    disabled={saving}
                    value={fu.assignedExecutive || 'Unassigned'}
                    onChange={(e) => patchTask({ assignedExecutive: e.target.value }, `Assigned to ${e.target.value}.`)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="Unassigned">Unassigned</option>
                    {[...new Set([...executives, fu.assignedExecutive].filter((x) => x && x !== 'Unassigned'))].map((ex) => (
                      <option key={ex} value={ex}>{ex}</option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] font-semibold text-slate-500 block">Priority</span>
                  <select
                    disabled={saving}
                    value={fu.priority}
                    onChange={(e) => patchTask({ priority: e.target.value }, `Priority updated to ${e.target.value}.`)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="high">High</option>
                    <option value="normal">Normal</option>
                    <option value="low">Low</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] font-semibold text-slate-500 block">Reminder</span>
                  <select
                    disabled={saving || !isOpenTask}
                    value={fu.reminderPreference || '15m'}
                    onChange={(e) => patchTask({ reminderPreference: e.target.value }, 'Reminder preference updated.')}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-50"
                  >
                    {REMINDER_OPTIONS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                  </select>
                </label>

                <div className="sm:col-span-3 flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px]">
                  <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                    <Bell className="w-3.5 h-3.5 text-teal-600" />
                    Reminder status: <strong className="capitalize">{fu.reminderStatus || 'none'}</strong>
                    {fu.reminderTriggerAtIso && fu.reminderStatus === 'scheduled' && ` (${formatDateTime(fu.reminderTriggerAtIso)})`}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                    Method: <strong>{fu.methodLabel}</strong>
                  </span>
                </div>
              </div>

              {/* Optional Automatic AI Callback Panel */}
              {fu.method === 'ai_callback' && isOpenTask && !fu.effectiveDoNotCall && (
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                      <Bot className="w-4 h-4 text-teal-600" />
                      Automatic AI Callback
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${fu.autoCallbackEnabled ? 'bg-teal-100 text-teal-800' : 'bg-slate-100 text-slate-600'}`}>
                        {fu.autoCallbackEnabled ? fu.autoCallbackStatus : 'Disabled'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Off by default. Requires a confirmed future date &amp; time; validates DNC, consent, and calling hours right before dialing.
                    </p>
                    {fu.autoCallbackLastError && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300">{fu.autoCallbackLastError}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={saving || (!fu.autoCallbackEnabled && !fu.scheduledAtIso)}
                    onClick={() => patchTask(
                      { autoCallbackEnabled: !fu.autoCallbackEnabled },
                      fu.autoCallbackEnabled ? 'Automatic AI Callback disabled.' : 'Automatic AI Callback scheduled.'
                    )}
                    className={`shrink-0 px-3 py-1.5 rounded-lg font-semibold text-[11px] border disabled:opacity-40 ${
                      fu.autoCallbackEnabled
                        ? 'border-rose-200 text-rose-700 hover:bg-rose-50'
                        : 'border-teal-600 bg-teal-600 text-white hover:bg-teal-700'
                    }`}
                  >
                    {fu.autoCallbackEnabled ? 'Disable Auto-Call' : 'Enable Auto-Call'}
                  </button>
                </div>
              )}

              {/* Human Transfer Context */}
              {(transfer || fu.isSeniorExecutive) && (
                <div className="p-4 rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/40 dark:bg-indigo-950/20 space-y-1.5">
                  <div className="font-bold text-indigo-900 dark:text-indigo-200 inline-flex items-center gap-1.5">
                    <PhoneForwarded className="w-4 h-4" /> Senior Executive Callback Status
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <div>Requested Executive: <strong>{fu.requestedExecutive || transfer?.executiveName || 'Senior Sales Executive'}</strong></div>
                    <div>Transfer Outcome: <strong>{fu.transferStatusLabel || 'Callback Requested'}</strong></div>
                    <div>Callback Status: <strong className="capitalize">{fu.statusLabel}</strong></div>
                    {transfer?.transferAttemptedAt && (
                      <div>Transfer Attempted: <strong>{formatDateTime(transfer.transferAttemptedAt)}</strong></div>
                    )}
                  </div>
                </div>
              )}

              {/* Previous Conversation & Customer Requirements */}
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                    <MessageSquareText className="w-4 h-4 text-teal-600" /> Previous Conversation &amp; Requirements
                  </span>
                  {(prevConv?.callId || fu.callId) && (
                    <button
                      type="button"
                      onClick={() => onOpenCall?.(prevConv?.callId || fu.callId)}
                      className="text-[11px] font-semibold text-teal-700 dark:text-teal-400 hover:underline inline-flex items-center gap-1"
                    >
                      View Original Call <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>
                {prevConv?.summaryText ? (
                  <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{prevConv.summaryText}</p>
                ) : (
                  <p className="text-slate-500">No previous AI call summary recorded yet.</p>
                )}
                {cust && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px]">
                    <div><span className="text-slate-500">Interest:</span> <strong>{fu.interestLabel}</strong></div>
                  </div>
                )}
                {cust && (hasQualificationValues(cust.qualification) || company?.profile?.qualification?.fields?.length) && (
                  <QualificationFieldsView company={company} values={cust.qualification || {}} showEmpty={false} />
                )}
                {cust && <LegacyPropertyDetails record={cust} keys={['budget', 'propertyType', 'requiredPlotSize', 'preferredLocation', 'purchaseTimeline']} />}
              </div>

              {/* Completion Record */}
              {fu.status === 'completed' && (
                <div className="p-4 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20 space-y-1">
                  <div className="font-bold text-emerald-800 dark:text-emerald-200 inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4" /> Completed Record
                  </div>
                  <div className="text-[11px] text-emerald-900 dark:text-emerald-200">
                    Outcome: <strong>{fu.completionOutcome || 'Completed'}</strong> · By <strong>{fu.completedBy || 'Team'}</strong>
                    {fu.completedAt ? ` on ${formatDateTime(fu.completedAt)}` : ''}
                  </div>
                  {fu.completionNotes && <p className="text-[11px] text-slate-700 dark:text-slate-300">{fu.completionNotes}</p>}
                </div>
              )}

              {/* Callback Attempts & Reschedule History */}
              {(fu.attempts?.length > 0 || fu.rescheduleHistory?.length > 0) && (
                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                    <History className="w-4 h-4 text-teal-600" /> Follow-up History
                  </div>
                  {fu.attempts?.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-slate-500">Callback Attempts ({fu.attempts.length})</div>
                      {fu.attempts.map((a, idx) => (
                        <div key={`${a.callId || idx}`} className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 flex items-center justify-between gap-2 text-[11px]">
                          <div>
                            <span className="font-semibold text-slate-900 dark:text-white">{a.outcome || a.status}</span>
                            {a.durationSeconds > 0 && <span className="text-slate-500"> · {formatHumanDuration(a.durationSeconds)}</span>}
                          </div>
                          <span className="text-slate-500">{formatDateTime(a.attemptedAt)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {fu.rescheduleHistory?.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-slate-500">Reschedule History ({fu.rescheduleHistory.length})</div>
                      {fu.rescheduleHistory.map((h, idx) => (
                        <div key={idx} className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 text-[11px]">
                          <div className="flex items-center justify-between">
                            <span>
                              {h.previousDateIso || 'Unscheduled'} → <strong>{h.newDateIso}{h.newTime ? ` ${h.newTime}` : ''}</strong>
                            </span>
                            <span className="text-slate-500">{h.rescheduledBy} · {formatDateTime(h.rescheduledAt)}</span>
                          </div>
                          {h.reason && <div className="text-slate-500 mt-0.5">Reason: {h.reason}</div>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Notes */}
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-teal-600" /> Notes ({fu.notes?.length || 0})
                </div>
                <form onSubmit={handleAddNote} className="flex gap-2">
                  <input
                    type="text"
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    placeholder="Add a follow-up note (syncs to customer profile)…"
                    className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <button
                    type="submit"
                    disabled={saving || !noteText.trim()}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold disabled:opacity-40"
                  >
                    <Send className="w-3.5 h-3.5" /> Add
                  </button>
                </form>
                <div className="space-y-2">
                  {(fu.notes || []).length === 0 ? (
                    <p className="text-[11px] text-slate-400">No notes yet.</p>
                  ) : (
                    [...(fu.notes || [])].reverse().map((n) => (
                      <div key={n.noteId} className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 space-y-0.5">
                        <p className="text-slate-800 dark:text-slate-200">{n.text}</p>
                        <div className="text-[10px] text-slate-500">{n.author || 'Team'} · {formatDateTime(n.createdAt)}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Advanced Mode Technical Diagnostics ONLY */}
              {isAdvanced && (
                <CollapsibleSection title="Advanced Technical Diagnostics (Admin Only)" defaultOpen={false}>
                  <pre className="text-[11px] bg-slate-950 text-slate-200 p-3 rounded-lg overflow-x-auto">
                    {JSON.stringify({
                      followUpId: fu.followUpId,
                      idempotencyKey: fu.idempotencyKey || '',
                      leadId: fu.leadId,
                      callId: fu.callId,
                      transferId: fu.transferId,
                      reminderKey: fu.reminderKey,
                      reminderTriggerAtIso: fu.reminderTriggerAtIso,
                      autoCallbackStatus: fu.autoCallbackStatus,
                      autoCallbackNextRunAtIso: fu.autoCallbackNextRunAtIso,
                      autoCallbackHistory: fu.autoCallbackHistory
                    }, null, 2)}
                  </pre>
                </CollapsibleSection>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
