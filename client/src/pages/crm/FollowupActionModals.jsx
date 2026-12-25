import { useEffect, useState } from 'react';
import { AlertTriangle, CalendarClock, CheckCircle2 } from 'lucide-react';
import { FriendlyErrorNotice, Modal } from '../../components/UI.jsx';
import { apiFetch } from '../../lib/api.js';
import { humanizeError } from '../../lib/friendlyErrors.js';
import { FOLLOWUP_TYPE_OPTIONS, getTodayIstKey, REMINDER_OPTIONS } from './FollowupScheduleModal.jsx';

function shiftIstDays(days) {
  const base = new Date(`${getTodayIstKey()}T12:00:00+05:30`);
  const next = new Date(base.getTime() + days * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(next);
}

function getLaterTodayTime() {
  const nowIst = new Date(Date.now() + 2 * 60 * 60_000);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(nowIst);
  const hh = Number(parts.find((p) => p.type === 'hour')?.value || '16');
  const clamped = Math.min(18, Math.max(10, hh));
  return `${String(clamped).padStart(2, '0')}:00`;
}

export const COMPLETION_OUTCOMES = [
  { id: 'customer_contacted', label: 'Customer contacted' },
  { id: 'information_provided', label: 'Information provided' },
  { id: 'senior_executive_connected', label: 'Senior executive connected' },
  { id: 'site_visit_scheduled', label: 'Appointment scheduled' },
  { id: 'customer_declined', label: 'Customer declined' },
  { id: 'no_longer_required', label: 'Follow-up no longer required' }
];

export function RescheduleFollowupModal({ task = null, onClose, onSaved }) {
  const [date, setDate] = useState(getTodayIstKey());
  const [time, setTime] = useState('11:00');
  const [timeNotConfirmed, setTimeNotConfirmed] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [reminderPreference, setReminderPreference] = useState('15m');
  const [saving, setSaving] = useState(false);
  const [errorObj, setErrorObj] = useState(null);

  useEffect(() => {
    if (!task) return;
    setErrorObj(null);
    setDate(task.scheduledDateIso || getTodayIstKey());
    setTime(task.scheduledTime || '11:00');
    setTimeNotConfirmed(!task.timeConfirmed);
    setReason('');
    setNote('');
    setReminderPreference(task.reminderPreference || '15m');
  }, [task]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!task?.followUpId || !date) return;
    setSaving(true);
    setErrorObj(null);
    try {
      const res = await apiFetch(`/api/followups/${task.followUpId}/reschedule`, {
        method: 'POST',
        body: JSON.stringify({
          scheduledDateIso: date,
          scheduledTime: timeNotConfirmed ? '' : time,
          reason: reason.trim(),
          note: note.trim(),
          reminderPreference
        })
      });
      onSaved?.(res.followUp);
      onClose?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(task)}
      onClose={onClose}
      title={`Reschedule Follow-up · ${task?.customerName || ''}`}
      subtitle="Updates this task in place while preserving previous scheduled dates and reminders."
      maxWidth="max-w-lg"
      footer={
        <>
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium">Cancel</button>
          <button
            type="submit"
            form="reschedule-followup-modal"
            disabled={saving || !date}
            className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold disabled:opacity-40"
          >
            {saving ? 'Saving…' : 'Save New Schedule'}
          </button>
        </>
      }
    >
      <form id="reschedule-followup-modal" onSubmit={handleSubmit} className="space-y-3.5 text-xs">
        {errorObj && <FriendlyErrorNotice error={errorObj} onDismiss={() => setErrorObj(null)} />}

        <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center justify-between text-[11px]">
          <span className="text-slate-500">Current schedule:</span>
          <span className="font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1">
            <CalendarClock className="w-3.5 h-3.5 text-teal-600" />
            {task?.scheduledDateIso
              ? `${task.scheduledDateIso} · ${task.timeConfirmed ? task.scheduledTimeDisplay : 'Time not confirmed'}`
              : 'Unscheduled'}
          </span>
        </div>

        {/* Shortcuts */}
        <div className="space-y-1">
          <span className="font-semibold text-[11px] text-slate-500">Quick Shortcuts</span>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => { setDate(getTodayIstKey()); setTime(getLaterTodayTime()); setTimeNotConfirmed(false); }}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 hover:bg-teal-50/50 font-medium"
            >
              Later Today
            </button>
            <button
              type="button"
              onClick={() => { setDate(shiftIstDays(1)); setTime('11:00'); setTimeNotConfirmed(false); }}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 hover:bg-teal-50/50 font-medium"
            >
              Tomorrow (11:00 AM)
            </button>
            <button
              type="button"
              onClick={() => { setDate(shiftIstDays(7)); setTime('11:00'); setTimeNotConfirmed(false); }}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 hover:bg-teal-50/50 font-medium"
            >
              Next Week
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="font-semibold">New Date (IST) *</span>
            <input
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </label>
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-semibold">New Time (IST)</span>
              <label className="inline-flex items-center gap-1 text-[11px] text-slate-500 cursor-pointer">
                <input
                  type="checkbox"
                  checked={timeNotConfirmed}
                  onChange={(e) => setTimeNotConfirmed(e.target.checked)}
                  className="rounded border-slate-300 text-teal-600"
                />
                Not confirmed
              </label>
            </div>
            <input
              type="time"
              disabled={timeNotConfirmed}
              value={timeNotConfirmed ? '' : time}
              onChange={(e) => setTime(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-40"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="font-semibold">Rescheduling Reason</span>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g., Customer was driving / asked for tomorrow"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-semibold">Reminder</span>
            <select
              value={reminderPreference}
              onChange={(e) => setReminderPreference(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {REMINDER_OPTIONS.map((opt) => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
            </select>
          </label>
        </div>

        <label className="block space-y-1">
          <span className="font-semibold">Additional Notes (optional)</span>
          <textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Notes saved to task history and customer profile…"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </label>
      </form>
    </Modal>
  );
}

export function CompleteFollowupModal({ task = null, executives = [], onClose, onCompleted }) {
  const [outcome, setOutcome] = useState('customer_contacted');
  const [notes, setNotes] = useState('');
  const [scheduleNext, setScheduleNext] = useState(false);
  const [nextDate, setNextDate] = useState(shiftIstDays(2));
  const [nextTime, setNextTime] = useState('11:00');
  const [nextReason, setNextReason] = useState('');
  const [nextType, setNextType] = useState('customer_callback');
  const [nextExec, setNextExec] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorObj, setErrorObj] = useState(null);

  useEffect(() => {
    if (!task) return;
    setErrorObj(null);
    setOutcome(task.isSeniorExecutive ? 'senior_executive_connected' : 'customer_contacted');
    setNotes('');
    setScheduleNext(false);
    setNextDate(shiftIstDays(2));
    setNextTime('11:00');
    setNextReason('');
    setNextType('customer_callback');
    setNextExec(task.assignedExecutive || 'Unassigned');
  }, [task]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!task?.followUpId) return;
    setSaving(true);
    setErrorObj(null);
    try {
      const res = await apiFetch(`/api/followups/${task.followUpId}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          completionOutcome: outcome,
          completionNotes: notes.trim(),
          scheduleNext,
          ...(scheduleNext ? {
            nextScheduledDateIso: nextDate,
            nextScheduledTime: nextTime,
            nextReason: nextReason.trim(),
            nextFollowUpType: nextType,
            nextAssignedExecutive: nextExec
          } : {})
        })
      });
      onCompleted?.(res);
      onClose?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(task)}
      onClose={onClose}
      title={`Complete Follow-up · ${task?.customerName || ''}`}
      subtitle="Record the actual outcome of this follow-up. Completing a task does not automatically change customer interest or mark a customer converted."
      maxWidth="max-w-lg"
      footer={
        <>
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium">Cancel</button>
          <button
            type="submit"
            form="complete-followup-modal"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-40"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {saving ? 'Saving…' : 'Mark Completed'}
          </button>
        </>
      }
    >
      <form id="complete-followup-modal" onSubmit={handleSubmit} className="space-y-3.5 text-xs">
        {errorObj && <FriendlyErrorNotice error={errorObj} onDismiss={() => setErrorObj(null)} />}

        <label className="block space-y-1">
          <span className="font-semibold">Completion Outcome *</span>
          <select
            value={outcome}
            onChange={(e) => setOutcome(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
          >
            {COMPLETION_OUTCOMES.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        </label>

        <label className="block space-y-1">
          <span className="font-semibold">Completion Notes (optional)</span>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Summarize what was discussed or shared with the customer…"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </label>

        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2.5">
          <label className="flex items-center gap-2 cursor-pointer font-semibold text-slate-800 dark:text-slate-200">
            <input
              type="checkbox"
              checked={scheduleNext}
              onChange={(e) => setScheduleNext(e.target.checked)}
              className="rounded border-slate-300 text-teal-600"
            />
            Schedule another follow-up right now
          </label>
          {scheduleNext && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <label className="block space-y-1">
                <span className="font-medium text-slate-600 dark:text-slate-300">Next Date *</span>
                <input
                  type="date"
                  required
                  value={nextDate}
                  onChange={(e) => setNextDate(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-slate-600 dark:text-slate-300">Next Time</span>
                <input
                  type="time"
                  value={nextTime}
                  onChange={(e) => setNextTime(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-slate-600 dark:text-slate-300">Type</span>
                <select
                  value={nextType}
                  onChange={(e) => setNextType(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {FOLLOWUP_TYPE_OPTIONS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-slate-600 dark:text-slate-300">Executive</span>
                <select
                  value={nextExec}
                  onChange={(e) => setNextExec(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="Unassigned">Unassigned</option>
                  {executives.map((ex) => <option key={ex} value={ex}>{ex}</option>)}
                </select>
              </label>
              <label className="block space-y-1 sm:col-span-2">
                <span className="font-medium text-slate-600 dark:text-slate-300">Next Follow-up Reason</span>
                <input
                  type="text"
                  value={nextReason}
                  onChange={(e) => setNextReason(e.target.value)}
                  placeholder="e.g., Follow up after family discussion"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </label>
            </div>
          )}
        </div>
      </form>
    </Modal>
  );
}

export function CancelFollowupModal({ task = null, onClose, onCancelled }) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorObj, setErrorObj] = useState(null);

  useEffect(() => {
    if (task) {
      setReason('');
      setErrorObj(null);
    }
  }, [task]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!task?.followUpId) return;
    setSaving(true);
    setErrorObj(null);
    try {
      const res = await apiFetch(`/api/followups/${task.followUpId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ cancellationReason: reason.trim() })
      });
      onCancelled?.(res.followUp);
      onClose?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(task)}
      onClose={onClose}
      title={`Cancel Follow-up · ${task?.customerName || ''}`}
      subtitle="Cancelling stops pending reminders and any scheduled automatic callback while keeping the task in Cancelled history."
      maxWidth="max-w-md"
      footer={
        <>
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium">Keep Active</button>
          <button
            type="submit"
            form="cancel-followup-modal"
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold disabled:opacity-40"
          >
            {saving ? 'Cancelling…' : 'Cancel Follow-up'}
          </button>
        </>
      }
    >
      <form id="cancel-followup-modal" onSubmit={handleSubmit} className="space-y-3 text-xs">
        {errorObj && <FriendlyErrorNotice error={errorObj} onDismiss={() => setErrorObj(null)} />}
        <label className="block space-y-1">
          <span className="font-semibold">Reason for Cancellation (optional)</span>
          <textarea
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g., Duplicate request, customer no longer looking…"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </label>
      </form>
    </Modal>
  );
}

export function AddFollowupNoteModal({ task = null, onClose, onSaved }) {
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorObj, setErrorObj] = useState(null);

  useEffect(() => {
    if (task) {
      setText('');
      setErrorObj(null);
    }
  }, [task]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!task?.followUpId || !text.trim()) return;
    setSaving(true);
    setErrorObj(null);
    try {
      const res = await apiFetch(`/api/followups/${task.followUpId}/notes`, {
        method: 'POST',
        body: JSON.stringify({ text: text.trim() })
      });
      onSaved?.(res.followUp);
      onClose?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(task)}
      onClose={onClose}
      title={`Add Note · ${task?.customerName || ''}`}
      subtitle="Note will be saved to this follow-up and synced with the customer profile."
      maxWidth="max-w-md"
      footer={
        <>
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium">Cancel</button>
          <button
            type="submit"
            form="add-fu-note-modal"
            disabled={saving || !text.trim()}
            className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold disabled:opacity-40"
          >
            {saving ? 'Saving…' : 'Save Note'}
          </button>
        </>
      }
    >
      <form id="add-fu-note-modal" onSubmit={handleSubmit} className="space-y-3 text-xs">
        {errorObj && <FriendlyErrorNotice error={errorObj} onDismiss={() => setErrorObj(null)} />}
        <textarea
          rows={3}
          required
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Write callback notes, customer preferences, or next steps…"
          className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
        />
      </form>
    </Modal>
  );
}

export function BulkFollowupModal({ action = '', selectedCount = 0, executives = [], onClose, onConfirm }) {
  const [exec, setExec] = useState(executives[0] || '');
  const [priority, setPriority] = useState('high');
  const [date, setDate] = useState(shiftIstDays(1));
  const [time, setTime] = useState('');
  const [reason, setReason] = useState('');
  const [overrideAgreed, setOverrideAgreed] = useState(false);
  const [saving, setSaving] = useState(false);

  const titles = {
    assign_executive: `Assign Executive (${selectedCount} tasks)`,
    change_priority: `Change Priority (${selectedCount} tasks)`,
    reschedule: `Reschedule Selected (${selectedCount} tasks)`,
    cancel: `Cancel Selected (${selectedCount} tasks)`
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onConfirm?.({
        action,
        assignedExecutive: exec,
        priority,
        scheduledDateIso: date,
        scheduledTime: time,
        reason: reason.trim(),
        confirmOverrideAgreedTimes: overrideAgreed
      });
      onClose?.();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(action)}
      onClose={onClose}
      title={titles[action] || 'Bulk Update'}
      subtitle={`This change will affect up to ${selectedCount} selected follow-up task${selectedCount === 1 ? '' : 's'}. Bulk selection never initiates automatic calls.`}
      maxWidth="max-w-md"
      footer={
        <>
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium">Cancel</button>
          <button
            type="submit"
            form="bulk-followup-confirm-form"
            disabled={saving || (action === 'assign_executive' && !exec)}
            className={`px-4 py-2 rounded-lg text-white text-xs font-semibold disabled:opacity-40 ${
              action === 'cancel' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-teal-600 hover:bg-teal-700'
            }`}
          >
            {saving ? 'Applying…' : `Confirm (${selectedCount})`}
          </button>
        </>
      }
    >
      <form id="bulk-followup-confirm-form" onSubmit={handleSubmit} className="space-y-3 text-xs">
        {action === 'assign_executive' && (
          <label className="block space-y-1">
            <span className="font-semibold">Assign To Executive</span>
            <select value={exec} onChange={(e) => setExec(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
              <option value="Unassigned">Unassigned</option>
              {executives.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
        )}
        {action === 'change_priority' && (
          <label className="block space-y-1">
            <span className="font-semibold">New Priority</span>
            <select value={priority} onChange={(e) => setPriority(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
              <option value="high">High</option>
              <option value="normal">Normal</option>
              <option value="low">Low</option>
            </select>
          </label>
        )}
        {action === 'reschedule' && (
          <>
            <div className="grid grid-cols-2 gap-2.5">
              <label className="block space-y-1">
                <span className="font-semibold">New Date (IST) *</span>
                <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold">Time (optional)</span>
                <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
              </label>
            </div>
            <label className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 cursor-pointer text-[11px]">
              <input type="checkbox" checked={overrideAgreed} onChange={(e) => setOverrideAgreed(e.target.checked)} className="mt-0.5 rounded border-amber-400 text-amber-600" />
              <span>
                <strong className="text-amber-900 dark:text-amber-200">Also reschedule customer-agreed callback times.</strong> If unchecked, tasks with customer-confirmed callback times will be safely skipped.
              </span>
            </label>
          </>
        )}
        {(action === 'reschedule' || action === 'cancel') && (
          <label className="block space-y-1">
            <span className="font-semibold">Reason (optional)</span>
            <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Add brief reason for audit history…" className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </label>
        )}
        {action === 'cancel' && (
          <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 flex items-start gap-2 text-[11px]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>Cancelled tasks stop all pending reminders and automatic callbacks, while remaining visible under the Cancelled tab.</span>
          </div>
        )}
      </form>
    </Modal>
  );
}
