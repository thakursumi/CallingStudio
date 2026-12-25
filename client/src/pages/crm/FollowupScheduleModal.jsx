import { useEffect, useState } from 'react';
import { AlertTriangle, Bot, CalendarClock, Phone, Search, ShieldCheck, UserCheck } from 'lucide-react';
import { FriendlyErrorNotice, Modal } from '../../components/UI.jsx';
import { apiFetch } from '../../lib/api.js';
import { humanizeError, maskPhoneDisplay } from '../../lib/friendlyErrors.js';

export const FOLLOWUP_TYPE_OPTIONS = [
  { id: 'customer_callback', label: 'Customer Callback' },
  { id: 'senior_executive_callback', label: 'Senior Executive Callback' },
  { id: 'pricing_discussion', label: 'Pricing Discussion' },
  { id: 'property_information', label: 'Business Information' },
  { id: 'site_visit_confirmation', label: 'Appointment Confirmation' },
  { id: 'site_visit_followup', label: 'Appointment Follow-up' },
  { id: 'customer_objection', label: 'Customer Objection' },
  { id: 'missed_call_followup', label: 'Missed Call Follow-up' },
  { id: 'general_followup', label: 'General Follow-up' }
];

export const REMINDER_OPTIONS = [
  { id: 'at_time', label: 'At scheduled time' },
  { id: '15m', label: '15 minutes before' },
  { id: '30m', label: '30 minutes before' },
  { id: '1h', label: '1 hour before' },
  { id: '1d', label: '1 day before' },
  { id: 'none', label: 'No reminder' }
];

export function getTodayIstKey() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

export default function FollowupScheduleModal({
  open = false,
  onClose,
  onCreated,
  executives = [],
  user = null,
  initialLead = null,
  company = null
}) {
  const isSalesExec = user?.role === 'agent';
  const categoryOptions = (company?.profile?.followUpCategories || []).filter(Boolean);
  const defaultCategory = categoryOptions[0] || 'General follow-up';
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [selectedLead, setSelectedLead] = useState(initialLead);

  const [form, setForm] = useState({
    customerName: '',
    phone: '',
    serviceInterest: '',
    category: defaultCategory,
    followUpType: 'customer_callback',
    reason: '',
    scheduledDateIso: getTodayIstKey(),
    scheduledTime: '',
    preferredTimeWindow: '',
    timeNotConfirmed: true,
    assignedExecutive: user?.name || 'Unassigned',
    method: 'human_executive_callback',
    priority: 'normal',
    reminderPreference: '15m',
    autoCallbackEnabled: false,
    autoCallbackMaxRetries: 2,
    notes: ''
  });
  const [saving, setSaving] = useState(false);
  const [errorObj, setErrorObj] = useState(null);
  const [duplicateInfo, setDuplicateInfo] = useState(null);

  useEffect(() => {
    if (!open) return;
    setErrorObj(null);
    setDuplicateInfo(null);
    if (initialLead) {
      setSelectedLead(initialLead);
      setForm((prev) => ({
        ...prev,
        customerName: initialLead.name || '',
        phone: initialLead.phone || '',
        serviceInterest: (initialLead.serviceInterests || []).join(', '),
        category: defaultCategory,
        assignedExecutive: (initialLead.assignedAgent && initialLead.assignedAgent !== 'Unassigned')
          ? initialLead.assignedAgent
          : (user?.name || 'Unassigned')
      }));
    } else {
      setSelectedLead(null);
      setSearchTerm('');
      setForm({
        customerName: '',
        phone: '',
        serviceInterest: '',
        category: defaultCategory,
        followUpType: 'customer_callback',
        reason: '',
        scheduledDateIso: getTodayIstKey(),
        scheduledTime: '',
        preferredTimeWindow: '',
        timeNotConfirmed: true,
        assignedExecutive: user?.name || 'Unassigned',
        method: 'human_executive_callback',
        priority: 'normal',
        reminderPreference: '15m',
        autoCallbackEnabled: false,
        autoCallbackMaxRetries: 2,
        notes: ''
      });
    }
  }, [open, initialLead, user?.name, company?.companyId, defaultCategory]);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const qs = new URLSearchParams({ limit: '20', page: '1' });
        if (searchTerm.trim()) qs.set('q', searchTerm.trim());
        const res = await apiFetch(`/api/leads?${qs.toString()}`);
        if (active) setSearchResults(res.leads || []);
      } catch {
        if (active) setSearchResults([]);
      } finally {
        if (active) setSearching(false);
      }
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, searchTerm]);

  const handleSelectLead = (lead) => {
    setSelectedLead(lead);
    setDuplicateInfo(null);
    setForm((prev) => ({
      ...prev,
      customerName: lead.name || '',
      phone: lead.phone || '',
      serviceInterest: (lead.serviceInterests || []).join(', '),
      assignedExecutive: (lead.assignedAgent && lead.assignedAgent !== 'Unassigned')
        ? lead.assignedAgent
        : prev.assignedExecutive
    }));
  };

  const submitForm = async (allowDuplicate = false) => {
    setSaving(true);
    setErrorObj(null);
    setDuplicateInfo(null);
    try {
      const effectiveTime = form.timeNotConfirmed ? '' : form.scheduledTime;
      const res = await apiFetch('/api/followups', {
        method: 'POST',
        body: JSON.stringify({
          leadId: selectedLead?.leadId || '',
          customerName: form.customerName.trim(),
          phone: form.phone.trim(),
          serviceInterest: form.serviceInterest.trim(),
          category: form.category || defaultCategory,
          followUpType: form.followUpType,
          reason: form.reason.trim() || 'Customer callback requested',
          scheduledDateIso: form.scheduledDateIso || '',
          scheduledTime: effectiveTime,
          preferredTimeWindow: form.timeNotConfirmed ? form.preferredTimeWindow : '',
          assignedExecutive: form.assignedExecutive || 'Unassigned',
          method: form.method,
          priority: form.priority,
          reminderPreference: form.reminderPreference,
          autoCallbackEnabled: Boolean(form.method === 'ai_callback' && !form.timeNotConfirmed && form.scheduledDateIso && effectiveTime && form.autoCallbackEnabled),
          autoCallbackMaxRetries: Number(form.autoCallbackMaxRetries ?? 2),
          notes: form.notes.trim(),
          allowDuplicate
        })
      });
      onCreated?.(res.followUp);
      onClose?.();
    } catch (err) {
      if (err?.code === 'DUPLICATE_FOLLOWUP' || err?.payload?.code === 'DUPLICATE_FOLLOWUP') {
        setDuplicateInfo(err?.payload?.existingFollowUp || { reason: err.message });
      } else {
        setErrorObj(humanizeError(err));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    submitForm(false);
  };

  const selectedIsDnc = Boolean(selectedLead?.effectiveDoNotCall || selectedLead?.doNotCall);
  const canEnableAutoCallback = form.method === 'ai_callback' && !selectedIsDnc && Boolean(form.scheduledDateIso) && !form.timeNotConfirmed && Boolean(form.scheduledTime);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Schedule Follow-up"
      subtitle="Create a daily sales callback task. Scheduling a follow-up creates a tracked task and does NOT automatically place a call unless explicitly enabled."
      maxWidth="max-w-2xl"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="schedule-followup-modal-form"
            disabled={saving || (!selectedLead && !form.phone.trim())}
            className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold disabled:opacity-40"
          >
            {saving ? 'Scheduling…' : 'Schedule Follow-up'}
          </button>
        </>
      }
    >
      <form id="schedule-followup-modal-form" onSubmit={handleSubmit} className="space-y-4 text-xs">
        {errorObj && <FriendlyErrorNotice error={errorObj} onDismiss={() => setErrorObj(null)} />}

        {duplicateInfo && (
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 space-y-2">
            <div className="flex items-start gap-2 text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
              <div>
                <div className="font-semibold">An open follow-up already exists for this customer</div>
                <p className="text-[11px] opacity-90 mt-0.5">
                  {duplicateInfo.reason || 'A similar open follow-up task is already active.'} You can keep the existing task or create a separate request if this is for a different purpose.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => submitForm(true)}
                disabled={saving}
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold"
              >
                Create Separate Follow-up Anyway
              </button>
            </div>
          </div>
        )}

        {/* Customer selector */}
        <div className="space-y-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-800 dark:text-slate-200">1. Select Customer</span>
            {selectedLead && (
              <button
                type="button"
                onClick={() => {
                  setSelectedLead(null);
                  setForm((p) => ({ ...p, customerName: '', phone: '' }));
                }}
                className="text-[11px] font-semibold text-teal-700 dark:text-teal-400 hover:underline"
              >
                Change Customer
              </button>
            )}
          </div>

          {!selectedLead ? (
            <>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search existing customers by name or mobile number…"
                  className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
              <div className="max-h-36 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
                {searching ? (
                  <div className="px-3 py-2 text-slate-400">Searching customers…</div>
                ) : searchResults.length === 0 ? (
                  <div className="px-3 py-2 text-slate-400">No matching customer — enter details manually below.</div>
                ) : (
                  searchResults.map((l) => (
                    <button
                      key={l.leadId}
                      type="button"
                      onClick={() => handleSelectLead(l)}
                      className="w-full text-left px-3 py-2 hover:bg-teal-50/60 dark:hover:bg-teal-950/30 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-900 dark:text-white">{l.name || 'Customer'}</span>
                        <span className="ml-2 font-mono text-slate-500">
                          {isSalesExec ? maskPhoneDisplay(l.phone) : l.phone}
                        </span>
                      </div>
                      <span className="text-[10px] text-slate-500 shrink-0">{(l.serviceInterests || []).join(', ') || '—'}</span>
                    </button>
                  ))
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-800">
              <div>
                <div className="font-semibold text-slate-900 dark:text-white">{selectedLead.name}</div>
                <div className="text-[11px] text-slate-500 font-mono">
                  {isSalesExec ? maskPhoneDisplay(selectedLead.phone) : selectedLead.phone} · {(selectedLead.serviceInterests || []).join(', ') || 'No service selected'}
                </div>
              </div>
              {selectedIsDnc && (
                <span className="px-2 py-0.5 rounded-md bg-red-100 text-red-800 border border-red-200 font-semibold text-[11px]">
                  Do Not Call
                </span>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
            <label className="block space-y-1">
              <span className="font-medium text-slate-600 dark:text-slate-300">Customer Name</span>
              <input
                type="text"
                value={form.customerName}
                onChange={(e) => setForm((p) => ({ ...p, customerName: e.target.value }))}
                placeholder="e.g., Rajesh Sharma"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-slate-600 dark:text-slate-300">Mobile Number *</span>
              <div className="relative">
                <Phone className="w-3 h-3 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required={!selectedLead}
                  value={form.phone}
                  onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))}
                  placeholder="+91 98XXXXXXXX"
                  className="w-full pl-7 pr-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </div>
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-slate-600 dark:text-slate-300">Interested service(s)</span>
              <input
                type="text"
                value={form.serviceInterest}
                onChange={(e) => setForm((p) => ({ ...p, serviceInterest: e.target.value }))}
                placeholder="Company service (optional)"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
          </div>
        </div>

        {/* Reason & Type */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="font-semibold">Company follow-up category</span>
            <select
              value={form.category || defaultCategory}
              onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {(categoryOptions.length ? categoryOptions : [defaultCategory]).map((category) => (
                <option key={category} value={category}>{category}</option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="font-semibold">Follow-up Type</span>
            <select
              value={form.followUpType}
              onChange={(e) => setForm((p) => ({
                ...p,
                followUpType: e.target.value,
                priority: e.target.value === 'senior_executive_callback' ? 'high' : p.priority,
                method: e.target.value === 'senior_executive_callback' ? 'human_executive_callback' : p.method
              }))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {FOLLOWUP_TYPE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.label}</option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="font-semibold">Priority</span>
            <select
              value={form.priority}
              onChange={(e) => setForm((p) => ({ ...p, priority: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              <option value="high">High Priority</option>
              <option value="normal">Normal Priority</option>
              <option value="low">Low Priority</option>
            </select>
          </label>
        </div>

        <label className="block space-y-1">
          <span className="font-semibold">Follow-up Reason</span>
          <input
            type="text"
            value={form.reason}
            onChange={(e) => setForm((p) => ({ ...p, reason: e.target.value }))}
            placeholder="e.g., Share requested details and confirm the appointment"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </label>

        {/* Date, Time & Time Not Confirmed */}
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold inline-flex items-center gap-1.5 text-slate-800 dark:text-slate-200">
              <CalendarClock className="w-3.5 h-3.5 text-teal-600" />
              Schedule (Asia/Kolkata IST)
            </span>
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] font-medium text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={form.timeNotConfirmed}
                onChange={(e) => setForm((p) => ({
                  ...p,
                  timeNotConfirmed: e.target.checked,
                  scheduledTime: e.target.checked ? '' : (p.scheduledTime || '11:00'),
                  autoCallbackEnabled: e.target.checked ? false : p.autoCallbackEnabled
                }))}
                className="rounded border-slate-300 text-teal-600"
              />
              Time not confirmed by customer
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <label className="block space-y-1">
              <span className="font-medium text-slate-600 dark:text-slate-300">Follow-up Date (optional)</span>
              <input
                type="date"
                value={form.scheduledDateIso}
                onChange={(e) => setForm((p) => ({ ...p, scheduledDateIso: e.target.value }))}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
            {form.timeNotConfirmed ? (
              <label className="block space-y-1">
                <span className="font-medium text-slate-600 dark:text-slate-300">Preferred Window</span>
                <select
                  value={form.preferredTimeWindow}
                  onChange={(e) => setForm((p) => ({ ...p, preferredTimeWindow: e.target.value }))}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">Time Not Confirmed</option>
                  <option value="morning">Morning</option>
                  <option value="afternoon">Afternoon</option>
                  <option value="evening">Evening</option>
                </select>
              </label>
            ) : (
              <label className="block space-y-1">
                <span className="font-medium text-slate-600 dark:text-slate-300">Confirmed Time (IST)</span>
                <input
                  type="time"
                  value={form.scheduledTime}
                  onChange={(e) => setForm((p) => ({ ...p, scheduledTime: e.target.value }))}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </label>
            )}
            <label className="block space-y-1">
              <span className="font-medium text-slate-600 dark:text-slate-300">Reminder</span>
              <select
                value={form.reminderPreference}
                onChange={(e) => setForm((p) => ({ ...p, reminderPreference: e.target.value }))}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {REMINDER_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>{opt.label}</option>
                ))}
              </select>
            </label>
          </div>
          <p className="text-[11px] text-slate-500">
            Leave date blank to keep in the Unscheduled Requests queue until the customer confirms.
          </p>
        </div>

        {/* Method & Assignee */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <span className="font-semibold block">Follow-up Method</span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setForm((p) => ({ ...p, method: 'human_executive_callback', autoCallbackEnabled: false }))}
                className={`px-2.5 py-2 rounded-lg border text-left transition flex items-center gap-1.5 ${
                  form.method === 'human_executive_callback'
                    ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-200 font-semibold'
                    : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50'
                }`}
              >
                <UserCheck className="w-3.5 h-3.5 shrink-0" />
                <span>Human Executive</span>
              </button>
              <button
                type="button"
                onClick={() => setForm((p) => ({ ...p, method: 'ai_callback' }))}
                className={`px-2.5 py-2 rounded-lg border text-left transition flex items-center gap-1.5 ${
                  form.method === 'ai_callback'
                    ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-200 font-semibold'
                    : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50'
                }`}
              >
                <Bot className="w-3.5 h-3.5 shrink-0" />
                <span>AI Callback</span>
              </button>
            </div>
          </div>

          <label className="block space-y-1">
            <span className="font-semibold">Assigned Executive</span>
            <select
              value={form.assignedExecutive}
              onChange={(e) => setForm((p) => ({ ...p, assignedExecutive: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              <option value="Unassigned">Unassigned</option>
              {[...new Set([...executives, user?.name].filter(Boolean))].map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </label>
        </div>

        {/* Optional Automated AI Callback (Disabled by default!) */}
        {form.method === 'ai_callback' && (
          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEnableAutoCallback}
                checked={form.autoCallbackEnabled && canEnableAutoCallback}
                onChange={(e) => setForm((p) => ({ ...p, autoCallbackEnabled: e.target.checked }))}
                className="mt-0.5 rounded border-slate-300 text-teal-600 disabled:opacity-40"
              />
              <div>
                <div className="font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-teal-600" />
                  Automatic AI Callback (Disabled by Default)
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {canEnableAutoCallback
                    ? 'When enabled, the backend scheduler will validate DNC, consent, and calling hours right before placing the AI call at the confirmed time.'
                    : 'To enable Automatic AI Callback, confirm both a date and exact IST time above (and ensure customer is not Do Not Call).'}
                </p>
              </div>
            </label>
          </div>
        )}

        <label className="block space-y-1">
          <span className="font-semibold">Additional Notes (optional)</span>
          <textarea
            rows={2}
            value={form.notes}
            onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))}
            placeholder="Add context, customer questions, or preparation notes for the callback…"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </label>
      </form>
    </Modal>
  );
}
