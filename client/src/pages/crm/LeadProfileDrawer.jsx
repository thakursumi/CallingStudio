import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CalendarCheck,
  CalendarClock,
  Check,
  ClipboardList,
  Copy,
  Edit3,
  Eye,
  MessageSquareText,
  Phone,
  PhoneForwarded,
  PhoneIncoming,
  PhoneOutgoing,
  Plus,
  Send,
  Sparkles,
  StickyNote,
  Volume2,
  X
} from 'lucide-react';
import {
  CollapsibleSection,
  EmptyState,
  FriendlyErrorNotice,
  LoadingState,
  StatusNotice
} from '../../components/UI.jsx';
import CallRecordingPlayer from '../calls/CallRecordingPlayer.jsx';
import CallHistoryDrawer, { INTEREST_BADGE } from '../calls/CallHistoryDrawer.jsx';
import { PIPELINE_STAGES } from './LeadPipelineView.jsx';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { QualificationFieldsView, LegacyPropertyDetails } from '../../components/QualificationFields.jsx';
import {
  formatHumanDuration,
  humanizeError,
  maskPhoneDisplay
} from '../../lib/friendlyErrors.js';

const PROFILE_TABS = [
  { id: 'overview', label: 'Overview', icon: ClipboardList },
  { id: 'requirements', label: 'Requirements', icon: Sparkles },
  { id: 'calls', label: 'Call History', icon: Phone },
  { id: 'media', label: 'Recordings & Transcripts', icon: Volume2 },
  { id: 'followups', label: 'Follow-ups', icon: CalendarClock },
  { id: 'visits', label: 'Appointments', icon: CalendarCheck },
  { id: 'notes', label: 'Notes', icon: StickyNote },
  { id: 'timeline', label: 'Activity Timeline', icon: Activity }
];

const PRIORITY_TONE = {
  'Hot Lead': 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/50 dark:text-rose-200 dark:border-rose-800',
  'Warm Lead': 'bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/50 dark:text-teal-200 dark:border-teal-800',
  'Cold Lead': 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  Unqualified: 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/50 dark:text-sky-200 dark:border-sky-800',
  'Do Not Call': 'bg-red-100 text-red-800 border-red-300 dark:bg-red-950/60 dark:text-red-200 dark:border-red-800'
};

function getTodayIstDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function showVal(val, fallback = 'Not Discussed') {
  const s = String(val ?? '').trim();
  if (!s || /^(unknown|not mentioned|not discussed|n\/a|none|null|undefined)$/i.test(s)) return fallback;
  return s;
}

export default function LeadProfileDrawer({
  leadId,
  initialTab = 'overview',
  open = false,
  uiMode = 'simple',
  user = null,
  company = null,
  executives = [],
  onClose,
  onEditCustomer,
  onCallCustomer,
  onUpdated
}) {
  const role = user?.role || 'agent';
  const isAdmin = role === 'admin';
  const isManagerOrAdmin = isAdmin || role === 'manager';
  const isSalesExec = role === 'agent';
  const isAdvanced = isAdmin && uiMode === 'advanced';

  const [tab, setTab] = useState(initialTab);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorObj, setErrorObj] = useState(null);
  const [notice, setNotice] = useState('');
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [updatingQuick, setUpdatingQuick] = useState(false);

  // Nested Call History Drawer for deep-diving into any call
  const [callDrawer, setCallDrawer] = useState({ open: false, callId: '', tab: 'overview' });

  // Follow-up form
  const [fuDate, setFuDate] = useState(getTodayIstDate);
  const [fuTime, setFuTime] = useState('11:00');
  const [fuAssignee, setFuAssignee] = useState(user?.name || 'Sales Executive');
  const [fuReason, setFuReason] = useState('Callback requested');
  const [fuNote, setFuNote] = useState('');
  const [savingFu, setSavingFu] = useState(false);

  // Appointment form
  const [visitDate, setVisitDate] = useState('');
  const [visitSlot, setVisitSlot] = useState('');
  const [visitType, setVisitType] = useState(company?.profile?.appointmentTypes?.[0] || 'Consultation');
  const [visitSubject, setVisitSubject] = useState('');
  const [visitTimezone, setVisitTimezone] = useState(company?.profile?.timezone || 'Asia/Kolkata');
  const [visitDuration, setVisitDuration] = useState(30);
  const [visitMode, setVisitMode] = useState('phone');
  const [visitLocation, setVisitLocation] = useState('');
  const [visitLink, setVisitLink] = useState('');
  const [visitNotes, setVisitNotes] = useState('');
  const [savingVisit, setSavingVisit] = useState(false);

  // Notes form
  const [noteText, setNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const profileRequestRef = useRef(0);

  useEffect(() => {
    if (open) setTab(initialTab || 'overview');
  }, [open, initialTab, leadId]);

  const loadProfile = useCallback(async () => {
    if (!leadId) return;
    const requestId = ++profileRequestRef.current;
    setLoading(true);
    setErrorObj(null);
    try {
      const res = await apiFetch(`/api/leads/${leadId}`);
      if (requestId !== profileRequestRef.current) return;
      setProfile(res);
      if (res?.lead?.assignedAgent && res.lead.assignedAgent !== 'Unassigned') {
        setFuAssignee(res.lead.assignedAgent);
      }
    } catch (err) {
      if (requestId === profileRequestRef.current) setErrorObj(humanizeError(err));
    } finally {
      if (requestId === profileRequestRef.current) setLoading(false);
    }
  }, [leadId, company?.companyId]);

  useEffect(() => {
    if (open && leadId) {
      setNotice('');
      setProfile(null);
      loadProfile();
    }
  }, [open, leadId, loadProfile]);

  useEffect(() => {
    if (!open) {
      profileRequestRef.current += 1;
      setProfile(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !callDrawer.open) onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, callDrawer.open, onClose]);

  const appointmentTypes = company?.profile?.appointmentTypes?.length ? company.profile.appointmentTypes : ['Consultation'];
  const appointmentTypesKey = appointmentTypes.join('|');
  useEffect(() => {
    setVisitType(appointmentTypes[0] || 'Consultation');
    setVisitTimezone(company?.profile?.timezone || 'Asia/Kolkata');
  }, [company?.companyId, appointmentTypesKey, company?.profile?.timezone]);

  if (!open) return null;

  const lead = profile?.lead || null;
  const profileStages = Array.isArray(company?.profile?.pipelineStages) && company.profile.pipelineStages.length
    ? company.profile.pipelineStages
    : PIPELINE_STAGES;
  const stageOptions = [
    ...profileStages,
    ...PIPELINE_STAGES.filter((stage) => stage.id === lead?.salesStage && !profileStages.some((configured) => configured.id === stage.id))
  ];
  const calls = profile?.calls || [];
  const appointments = profile?.appointments || [];
  const callSummaries = profile?.callSummaries || [];
  const timeline = profile?.timeline || [];
  const latestSummary = callSummaries[0] || null;
  const sData = latestSummary?.structuredLeadData || {};
  const cData = sData.customer || {};
  const pData = sData.property || {};
  const qualificationValues = { ...(latestSummary?.qualification || {}), ...(lead?.qualification || {}) };
  const legacyRecord = {
    budget: lead?.budgetFormatted || lead?.budget,
    propertyType: lead?.propertyType || pData.propertyType,
    requiredPlotSize: lead?.requiredPlotSize || pData.requiredPlotSize,
    preferredPropertyLocation: lead?.preferredPropertyLocation || lead?.preferredLocation || pData.preferredPropertyLocation,
    buyingPurpose: lead?.buyingPurpose && lead.buyingPurpose !== 'not_discussed' ? lead.buyingPurpose : '',
    purchaseTimeline: lead?.purchaseTimeline || pData.purchaseTimeline,
    financingRequirement: lead?.financingRequirement
  };
  const legacyKeys = Object.keys(legacyRecord);
  const salesData = sData.sales || {};

  const phoneDisplay = lead?.phone ? (isSalesExec ? maskPhoneDisplay(lead.phone) : lead.phone) : 'Not Available';
  const canCopyPhone = Boolean(lead?.phone && !String(lead.phone).includes('*'));
  const interestMeta = INTEREST_BADGE[lead?.interestLevel] || INTEREST_BADGE.UNKNOWN;

  const handleQuickPatch = async (patch, successMsg) => {
    if (!lead) return;
    setUpdatingQuick(true);
    setErrorObj(null);
    setNotice('');
    try {
      await apiFetch(`/api/leads/${lead.leadId}`, {
        method: 'PATCH',
        body: JSON.stringify({ ...patch, markVerified: true })
      });
      setNotice(successMsg);
      await loadProfile();
      onUpdated?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setUpdatingQuick(false);
    }
  };

  const handleCopyPhone = async () => {
    if (!canCopyPhone) return;
    try {
      await navigator.clipboard.writeText(lead.phone);
      setCopiedPhone(true);
      setTimeout(() => setCopiedPhone(false), 1600);
    } catch {
      // ignore clipboard restriction
    }
  };

  const handleScheduleFollowup = async (e) => {
    e.preventDefault();
    if (!lead || !fuDate) return;
    setSavingFu(true);
    setErrorObj(null);
    setNotice('');
    try {
      await apiFetch('/api/followups', {
        method: 'POST',
        body: JSON.stringify({
          leadId: lead.leadId,
          customerName: lead.name,
          phone: lead.phone,
          serviceInterest: (lead.serviceInterests || []).join(', '),
          reason: fuReason || 'Callback requested',
          scheduledDateIso: fuDate,
          scheduledTime: fuTime || '',
          assignedExecutive: fuAssignee || 'Unassigned',
          notes: fuNote.trim(),
          allowDuplicate: true
        })
      });
      setFuNote('');
      setNotice(`Follow-up scheduled for ${fuDate}${fuTime ? ` ${fuTime}` : ''} (IST) and synced with Follow-ups.`);
      await loadProfile();
      onUpdated?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSavingFu(false);
    }
  };

  const handleScheduleVisit = async (e) => {
    e.preventDefault();
    if (!lead) return;
    setSavingVisit(true);
    setErrorObj(null);
    setNotice('');
    try {
      const requestedTime = visitDate && visitSlot
        ? `${visitDate} ${visitSlot}`
        : visitDate
          ? `Date ${visitDate}; time to be confirmed`
          : visitSlot
            ? `Time ${visitSlot}; date to be confirmed`
            : 'Date and time to be confirmed';
      await apiFetch('/api/appointments', {
        method: 'POST',
        body: JSON.stringify({
          leadId: lead.leadId,
          leadName: lead.name,
          leadPhone: lead.phone,
          appointmentType: visitType,
          subject: visitSubject,
          requestedTime,
          requestedDateIso: visitDate,
          requestedLocalTime: visitSlot,
          timezone: visitTimezone,
          durationMinutes: Number(visitDuration) || 30,
          meetingMode: visitMode,
          meetingLocation: visitLocation,
          meetingLink: visitLink,
          assignedTo: lead.assignedAgent && lead.assignedAgent !== 'Unassigned' ? lead.assignedAgent : (user?.name || 'Sales Coordinator'),
          notes: visitNotes.trim(),
          status: 'requested'
        })
      });
      setVisitNotes('');
      setVisitSubject('');
      setVisitDate('');
      setVisitSlot('');
      setNotice('Appointment request logged and awaiting confirmation. Calendar availability is not connected.');
      await loadProfile();
      onUpdated?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSavingVisit(false);
    }
  };

  const handleAddNote = async (e) => {
    e.preventDefault();
    if (!lead || !noteText.trim()) return;
    setSavingNote(true);
    setErrorObj(null);
    try {
      await apiFetch(`/api/leads/${lead.leadId}/notes`, {
        method: 'POST',
        body: JSON.stringify({ text: noteText.trim() })
      });
      setNoteText('');
      setNotice('Note saved to customer profile.');
      await loadProfile();
      onUpdated?.();
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSavingNote(false);
    }
  };

  const objections = [...new Set([...(salesData.objections || []), ...(lead?.objections || [])])].filter(Boolean);
  const questions = [...new Set(salesData.questionsAsked || [])].filter(Boolean);

  return (
    <>
      <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Customer Profile">
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]" onClick={onClose} />

        <div className="relative z-10 w-full max-w-4xl bg-white dark:bg-slate-900 h-full shadow-2xl border-l border-slate-200 dark:border-slate-800 flex flex-col">
          {/* Profile Header */}
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-bold text-slate-900 dark:text-white truncate">
                    {lead?.name || 'Customer Profile'}
                  </h2>
                  {lead && (
                    <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${interestMeta.cls}`}>
                      {lead.interestLabel}
                    </span>
                  )}
                  {lead?.archived && (
                    <span className="inline-flex rounded-full bg-slate-200 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                      Archived
                    </span>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="font-mono text-slate-700 dark:text-slate-300">{phoneDisplay}</span>
                  {lead?.email && <><span>·</span><span>{lead.email}</span></>}
                  {lead?.lastCallAt && <><span>·</span><span>Last contacted {formatDateTime(lead.lastCallAt)}</span></>}
                  {lead?.callbackTime && <><span>·</span><span className="text-teal-700 dark:text-teal-300 font-semibold">Next follow-up: {lead.callbackTime}</span></>}
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                aria-label="Close customer profile"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Quick Actions + Inline Stage & Executive Assignment */}
            {lead && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  {!lead.effectiveDoNotCall && lead.outboundPhoneValid && (
                    <button
                      type="button"
                      onClick={() => onCallCustomer?.(lead)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white px-3 py-1.5 font-semibold"
                    >
                      <PhoneOutgoing className="w-3.5 h-3.5" /> Call Customer
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onEditCustomer?.(lead)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-2.5 py-1.5 font-semibold text-slate-700 dark:text-slate-200"
                  >
                    <Edit3 className="w-3.5 h-3.5" /> Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('followups')}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-2.5 py-1.5 font-semibold text-slate-700 dark:text-slate-200"
                  >
                    <CalendarClock className="w-3.5 h-3.5" /> Follow-up
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('visits')}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-2.5 py-1.5 font-semibold text-slate-700 dark:text-slate-200"
                  >
                    <CalendarCheck className="w-3.5 h-3.5" /> Appointment
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('notes')}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-2.5 py-1.5 font-semibold text-slate-700 dark:text-slate-200"
                  >
                    <Plus className="w-3.5 h-3.5" /> Note
                  </button>
                  {canCopyPhone && (
                    <button
                      type="button"
                      onClick={handleCopyPhone}
                      className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 px-2.5 py-1.5 font-semibold text-slate-700 dark:text-slate-200"
                    >
                      {copiedPhone ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedPhone ? 'Copied' : 'Copy Number'}
                    </button>
                  )}
                </div>

          {/* Inline Stage & Executive Controls */}
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Sales stage"
                    disabled={updatingQuick}
                    value={lead.salesStage || 'new'}
                    onChange={(e) => handleQuickPatch({ salesStage: e.target.value }, 'Sales stage updated.')}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-[11px] font-semibold"
                  >
                    {stageOptions.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                  </select>

                  {isManagerOrAdmin && (
                    <select
                      aria-label="Assigned executive"
                      disabled={updatingQuick}
                      value={lead.assignedAgent || 'Unassigned'}
                      onChange={(e) => handleQuickPatch({ assignedAgent: e.target.value }, `Assigned to ${e.target.value}.`)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-[11px] font-semibold"
                    >
                      <option value="Unassigned">Unassigned</option>
                      {executives.map((ex) => <option key={ex.userId || ex.name} value={ex.name}>{ex.name}</option>)}
                    </select>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Profile Tabs */}
          <div className="px-5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1 overflow-x-auto bg-slate-50/70 dark:bg-slate-950/40">
            {PROFILE_TABS.map((t) => {
              const active = tab === t.id;
              const badgeCount = t.id === 'calls' ? calls.length
                : t.id === 'visits' ? appointments.length
                  : t.id === 'notes' ? (lead?.notes || []).length
                    : null;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-3 text-xs font-semibold border-b-2 transition whitespace-nowrap ${
                    active
                      ? 'border-teal-600 text-teal-700 dark:text-teal-300'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <t.icon className="w-3.5 h-3.5" />
                  {t.label}
                  {badgeCount !== null && badgeCount > 0 && (
                    <span className="rounded-full bg-slate-200/80 dark:bg-slate-800 px-1.5 text-[10px] font-bold">
                      {badgeCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Drawer Content */}
          <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
            {loading && !profile && <LoadingState label="Loading customer profile…" />}
            {errorObj && <FriendlyErrorNotice error={errorObj} showAdvanced={isAdvanced} onDismiss={() => setErrorObj(null)} />}
            {notice && <StatusNotice type="success">{notice}</StatusNotice>}

            {/* TAB 1: OVERVIEW + QUALIFICATION */}
            {!loading && lead && tab === 'overview' && (
              <div className="space-y-5">
                {/* Transparent Lead Prioritisation Card */}
                <div className={`rounded-xl border p-3.5 flex flex-wrap items-start justify-between gap-3 ${PRIORITY_TONE[lead.priorityCategory] || PRIORITY_TONE.Unqualified}`}>
                  <div className="space-y-1">
                    <div className="font-bold text-sm flex items-center gap-2">
                      Lead Priority: {lead.priorityCategory}
                    </div>
                    <ul className="text-[11px] list-disc list-inside space-y-0.5 opacity-90">
                      {(lead.priorityReasons || []).map((r, i) => <li key={i}>{r}</li>)}
                    </ul>
                  </div>
                  <select
                    aria-label="Review interest classification"
                    disabled={updatingQuick || lead.effectiveDoNotCall}
                    value={lead.classification || 'WARM'}
                    onChange={(e) => handleQuickPatch({ classification: e.target.value }, 'Customer interest classification updated.')}
                    className="rounded-lg border border-current/20 bg-white/80 dark:bg-slate-900/80 text-slate-800 dark:text-slate-100 px-2.5 py-1.5 text-[11px] font-semibold"
                  >
                    <option value="HOT">Highly Interested</option>
                    <option value="WARM">Interested</option>
                    <option value="NEEDS_HUMAN">Follow-up Required</option>
                    <option value="NOT_INTERESTED">Not Interested</option>
                    <option value="COLD">Cold Lead</option>
                  </select>
                </div>

                {/* 5 Separated Customer Attributes */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                  {[
                    ['Customer Interest', lead.interestLabel],
                    ['Contact Status', lead.contactStatusLabel],
                    ['Follow-up Status', lead.followupStatusLabel],
                    ['Sales Stage', lead.salesStageLabel],
                    ['Calling Eligibility', lead.communicationEligibilityLabel]
                  ].map(([lbl, val]) => (
                    <div key={lbl} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-3 py-2">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{lbl}</div>
                      <div className="mt-0.5 font-bold text-slate-900 dark:text-white">{val}</div>
                    </div>
                  ))}
                </div>

                {/* Conversation Summary */}
                {(lead.requirementSummary || latestSummary?.summaryText) && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-teal-600" />
                        Latest Conversation Summary
                      </div>
                      <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                        {latestSummary?.adminEdited ? 'Team Verified' : 'AI-Generated Summary'}
                      </span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-200 leading-relaxed">
                      {latestSummary?.summaryText || lead.requirementSummary}
                    </p>
                  </div>
                )}

                {/* Customer Qualification */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex items-center justify-between gap-2">
                    <div>
                      <h3 className="font-bold text-slate-900 dark:text-white">Customer Qualification</h3>
                      <p className="text-[11px] text-slate-500">
                        Confirmed profile details and conversation extractions. Missing details display Not Discussed.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onEditCustomer?.(lead)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50"
                    >
                      <Edit3 className="w-3.5 h-3.5" /> Correct Details
                    </button>
                  </div>
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {[
                      ['Current City', showVal(lead.city || cData.customerLocation)],
                      ['Business', showVal(lead.businessName || lead.businessType)],
                      ['Interested Services', showVal((lead.serviceInterests || []).join(', '))],
                      ['Lead Source', showVal(lead.leadSource)],
                      ['Reference', showVal(lead.referredBy || lead.referralSource || pData.referredBy)],
                      ['Main Concerns', objections.length > 0 ? objections.join('; ') : 'Not Discussed'],
                      ['Customer Questions', questions.length > 0 ? questions.join('; ') : 'Not Discussed'],
                      ['Appointment Status', appointments[0]?.status || 'Not Discussed'],
                      ['Appointment Type', appointments[0]?.appointmentType || 'Not Discussed'],
                      ['Preferred Appointment Date', showVal(appointments[0]?.confirmedDateIso || appointments[0]?.requestedDateIso || appointments[0]?.requestedTime)],
                      ['Preferred Callback Time', showVal(lead.callbackTime || salesData.preferredCallbackDateTime)],
                      ['Human Executive Requested', (lead.humanExecutiveRequested || (profile?.transfers || []).length > 0) ? 'Yes' : 'Not Discussed']
                    ].map(([label, value]) => {
                      const empty = value === 'Not Discussed';
                      return (
                        <div key={label} className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 px-3 py-2">
                          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{label}</div>
                          <div className={`mt-0.5 break-words ${empty ? 'text-slate-400 font-normal' : 'text-slate-900 dark:text-white font-semibold'}`}>
                            {value}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Tags & Custom Sheet Fields */}
                {((lead.tags || []).length > 0 || (lead.customFields && Object.keys(lead.customFields).length > 0)) && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
                    <div className="font-bold text-slate-900 dark:text-white">Tags &amp; Imported Fields</div>
                    {(lead.tags || []).length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {lead.tags.map((tg) => (
                          <span key={tg} className="rounded-full bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-200 px-2.5 py-0.5 text-[11px] font-semibold">
                            {tg}
                          </span>
                        ))}
                      </div>
                    )}
                    {lead.customFields && Object.keys(lead.customFields).length > 0 && (
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                        {Object.entries(lead.customFields).map(([k, v]) => (
                          <div key={k} className="text-[11px]">
                            <span className="text-slate-400">{k}:</span>{' '}
                            <strong className="text-slate-800 dark:text-slate-200">{String(v)}</strong>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Advanced Mode Technical Diagnostics ONLY */}
                {isAdvanced && (
                  <CollapsibleSection title="Technical Details (Advanced Mode)" defaultOpen={false}>
                    <div className="grid grid-cols-2 gap-2 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                      <div>Lead ID: {lead.leadId}</div>
                      <div>Customer ID: {lead.customerId || '—'}</div>
                      <div>Consent Basis: {lead.consentBasis || '—'}</div>
                      <div>Verified Fields: {(lead.manuallyVerifiedFields || []).join(', ') || 'None'}</div>
                      <div>Merged From: {(lead.mergedFromLeadIds || []).join(', ') || 'None'}</div>
                      <div>Assigned At: {lead.assignedAt ? formatDateTime(lead.assignedAt) : '—'}</div>
                    </div>
                  </CollapsibleSection>
                )}
              </div>
            )}

            {!loading && lead && tab === 'requirements' && (
              <div className="space-y-4">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <div><h3 className="font-bold text-slate-900 dark:text-white">Business &amp; Service Interest</h3><p className="text-[11px] text-slate-500">Company-specific prospect details for {company?.name || 'this workspace'}.</p></div>
                    <button type="button" onClick={() => onEditCustomer?.(lead)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold"><Edit3 className="w-3.5 h-3.5" /> Edit</button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      ['Business Name', lead.businessName], ['Business Type', lead.businessType], ['Website', lead.website], ['Location', lead.city], ['Interested Services', (lead.serviceInterests || []).join(', ')], ['Requirement Summary', lead.requirementSummary]
                    ].map(([label, value]) => <div key={label} className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 px-3 py-2"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{label}</div><div className="mt-0.5 break-words font-semibold text-slate-900 dark:text-white">{showVal(value)}</div></div>)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                  <h3 className="font-bold text-slate-900 dark:text-white">Qualification</h3>
                  <QualificationFieldsView company={company} values={qualificationValues} />
                </div>
                {legacyKeys.some((key) => legacyRecord[key]) && <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 p-4 space-y-2"><h3 className="font-bold text-amber-800 dark:text-amber-300">Historical details</h3><p className="text-[11px] text-slate-500">These fields are retained from earlier records and are not treated as current service interests.</p><LegacyPropertyDetails record={legacyRecord} keys={legacyKeys} /></div>}
              </div>
            )}

            {/* TAB 2: CALL HISTORY */}
            {!loading && lead && tab === 'calls' && (
              <div className="space-y-3">
                {calls.length === 0 ? (
                  <EmptyState
                    icon={Phone}
                    title="No calls recorded yet"
                    description="Incoming and outgoing calls with this customer will appear here individually."
                  />
                ) : (
                  calls.map((c) => (
                    <div key={c.callId} className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                            c.direction === 'inbound'
                              ? 'bg-teal-50 text-teal-700 border-teal-200'
                              : 'bg-sky-50 text-sky-700 border-sky-200'
                          }`}>
                            {c.direction === 'inbound' ? <PhoneIncoming className="w-3 h-3" /> : <PhoneOutgoing className="w-3 h-3" />}
                            {c.direction === 'inbound' ? 'Incoming' : 'Outgoing'}
                          </span>
                          <span className="font-semibold text-slate-900 dark:text-white">{formatDateTime(c.startedAt)}</span>
                          <span className="text-slate-400">·</span>
                          <span className="font-medium text-slate-700 dark:text-slate-300">{formatHumanDuration(c.durationSeconds)}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setCallDrawer({ open: true, callId: c.callId, tab: 'overview' })}
                          className="inline-flex items-center gap-1 rounded-lg border border-teal-200 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/40 text-teal-700 dark:text-teal-300 px-2.5 py-1 font-semibold hover:bg-teal-100"
                        >
                          <Eye className="w-3.5 h-3.5" /> Full Call Details
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span className="rounded bg-slate-100 dark:bg-slate-800 px-2 py-0.5 font-semibold">
                          Call Status: {c.callDeliveryLabel}
                        </span>
                        <span className="rounded bg-slate-100 dark:bg-slate-800 px-2 py-0.5 font-semibold">
                          Call Interest: {c.callInterestLabel}
                        </span>
                        {c.humanTransferStatus !== 'not_requested' && (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 px-2 py-0.5 font-semibold">
                            <PhoneForwarded className="w-3 h-3" /> Transfer: {c.humanTransferLabel}
                          </span>
                        )}
                        {c.scriptName && (
                          <span className="text-slate-500">Script: <strong>{c.scriptName}</strong></span>
                        )}
                      </div>

                      {c.aiSummary && (
                        <p className="text-slate-600 dark:text-slate-300 leading-relaxed">{c.aiSummary}</p>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}

            {/* TAB 3: RECORDINGS & TRANSCRIPTS */}
            {!loading && lead && tab === 'media' && (
              <div className="space-y-4">
                {calls.length === 0 ? (
                  <EmptyState
                    icon={Volume2}
                    title="No recordings or transcripts yet"
                    description="Recordings and conversation transcripts from completed calls will appear here."
                  />
                ) : (
                  calls.map((c) => (
                    <div key={c.callId} className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-bold text-slate-900 dark:text-white">
                          {c.direction === 'inbound' ? 'Incoming' : 'Outgoing'} Call · {formatDateTime(c.startedAt)} ({formatHumanDuration(c.durationSeconds)})
                        </div>
                        <button
                          type="button"
                          onClick={() => setCallDrawer({ open: true, callId: c.callId, tab: 'transcript' })}
                          className="text-teal-700 dark:text-teal-300 font-semibold hover:underline"
                        >
                          Open Transcript View →
                        </button>
                      </div>
                      {c.hasRecording && c.playbackUrl ? (
                        <CallRecordingPlayer
                          url={c.playbackUrl}
                          downloadUrl={`${c.playbackUrl}?download=1`}
                          filename={`call-${c.callId}.wav`}
                          knownDuration={c.durationSeconds}
                        />
                      ) : (
                        <p className="text-[11px] text-slate-500">Audio recording not stored for this call.</p>
                      )}
                      {c.transcriptText ? (
                        <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 p-3 max-h-48 overflow-y-auto whitespace-pre-wrap text-[11px] text-slate-700 dark:text-slate-200 leading-relaxed">
                          {c.transcriptText}
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-400">Transcript unavailable for this call.</p>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}

            {/* TAB 4: FOLLOW-UPS */}
            {!loading && lead && tab === 'followups' && (() => {
              const customerFollowUps = profile?.followUps || [];
              const fuSum = profile?.followUpSummary || {};
              return (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3 space-y-0.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Next Scheduled</div>
                    <div className="font-bold text-slate-900 dark:text-white text-xs">
                      {fuSum.nextScheduledFollowUp ? fuSum.nextScheduledFollowUp.dueDisplay : (lead.callbackTime || 'None scheduled')}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3 space-y-0.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Latest Completed</div>
                    <div className="font-bold text-slate-900 dark:text-white text-xs">
                      {fuSum.latestCompletedFollowUp
                        ? `${fuSum.latestCompletedFollowUp.followUpTypeLabel}${fuSum.latestCompletedFollowUp.completedAt ? ` · ${formatDateTime(fuSum.latestCompletedFollowUp.completedAt)}` : ''}`
                        : 'No completed tasks yet'}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3 space-y-0.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Executive Requests</div>
                    <div className="font-bold text-slate-900 dark:text-white text-xs">
                      {fuSum.pendingExecutiveCount > 0 ? `${fuSum.pendingExecutiveCount} pending` : 'None pending'}
                    </div>
                  </div>
                </div>

                {customerFollowUps.length > 0 && (
                  <div className="space-y-2">
                    <div className="font-bold text-slate-900 dark:text-white">Follow-up Tasks ({customerFollowUps.length})</div>
                    {customerFollowUps.map((f) => (
                      <div key={f.followUpId} className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-slate-900 dark:text-white">{f.followUpTypeLabel}</span>
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-semibold capitalize">
                            {f.statusLabel} · {f.dueDisplay}
                          </span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-300">{f.reason}</p>
                        <div className="text-[11px] text-slate-500 flex flex-wrap gap-3">
                          <span>Assigned: <strong>{f.assignedExecutive || 'Unassigned'}</strong></span>
                          <span>Attempts: <strong>{f.attemptsCount || 0}</strong></span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <form onSubmit={handleScheduleFollowup} className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                  <div className="font-bold text-slate-900 dark:text-white">Schedule Follow-up</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="font-semibold">Date (IST)</span>
                      <input type="date" required value={fuDate} onChange={(e) => setFuDate(e.target.value)} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" />
                    </label>
                    <label className="block space-y-1">
                      <span className="font-semibold">Time (IST)</span>
                      <input type="time" value={fuTime} onChange={(e) => setFuTime(e.target.value)} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" />
                    </label>
                    <label className="block space-y-1">
                      <span className="font-semibold">Assigned Executive</span>
                      <select value={fuAssignee} onChange={(e) => setFuAssignee(e.target.value)} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs">
                        <option value="Unassigned">Unassigned</option>
                        {executives.map((ex) => <option key={ex.userId || ex.name} value={ex.name}>{ex.name}</option>)}
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span className="font-semibold">Reason</span>
                      <select value={fuReason} onChange={(e) => setFuReason(e.target.value)} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs">
                        <option value="Callback requested">Callback requested</option>
                        <option value="Share brochure & pricing">Share brochure &amp; pricing</option>
                        <option value="Confirm appointment">Confirm appointment</option>
                        <option value="After appointment">After appointment</option>
                      </select>
                    </label>
                  </div>
                  <label className="block space-y-1">
                    <span className="font-semibold">Notes</span>
                    <textarea rows={2} value={fuNote} onChange={(e) => setFuNote(e.target.value)} placeholder="Optional follow-up note…" className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" />
                  </label>
                  <button type="submit" disabled={savingFu} className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white px-4 py-2 font-semibold">
                    <CalendarClock className="w-3.5 h-3.5" /> {savingFu ? 'Saving…' : 'Schedule Follow-up'}
                  </button>
                </form>
              </div>
              );
            })()}

            {/* TAB 5: APPOINTMENTS */}
            {!loading && lead && tab === 'visits' && (
              <div className="space-y-4">
                {appointments.length > 0 && (
                  <div className="space-y-2">
                    <div className="font-bold text-slate-900 dark:text-white">Existing Appointments ({appointments.length})</div>
                    {appointments.map((ap) => (
                      <div key={ap.appointmentId} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="font-bold text-slate-900 dark:text-white">{ap.appointmentType || 'Appointment'}{ap.subject ? ` · ${ap.subject}` : ''}</div>
                          <div className="text-[11px] text-slate-500">{ap.confirmedDateIso ? `${ap.confirmedDateIso} ${ap.confirmedTimeSlot || ''}` : ap.requestedTime} · {ap.timezone || visitTimezone} · Assigned: {ap.assignedTo || 'Unassigned'}</div>
                        </div>
                        <span className="rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 py-0.5 text-[11px] font-semibold capitalize">
                          {ap.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <form onSubmit={handleScheduleVisit} className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                  <div className="font-bold text-slate-900 dark:text-white">Request Appointment</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="font-semibold">Appointment Type</span>
                      <select required value={visitType} onChange={(e) => setVisitType(e.target.value)} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs">{appointmentTypes.map((type) => <option key={type} value={type}>{type}</option>)}</select>
                    </label>
                    <label className="block space-y-1">
                      <span className="font-semibold">Subject</span>
                      <input type="text" value={visitSubject} onChange={(e) => setVisitSubject(e.target.value)} placeholder="Discussion topic" className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" />
                    </label>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1"><span className="font-semibold">Requested Date</span><input type="date" value={visitDate} onChange={(e) => setVisitDate(e.target.value)} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" /></label>
                    <label className="block space-y-1"><span className="font-semibold">Requested Time</span><input type="time" value={visitSlot} onChange={(e) => setVisitSlot(e.target.value)} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" /></label>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <label className="block space-y-1"><span className="font-semibold">Timezone</span><input required type="text" value={visitTimezone} onChange={(e) => setVisitTimezone(e.target.value)} placeholder="Asia/Kolkata" className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" /></label>
                    <label className="block space-y-1"><span className="font-semibold">Duration (minutes)</span><input type="number" min="5" max="480" step="5" value={visitDuration} onChange={(e) => setVisitDuration(e.target.value)} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" /></label>
                    <label className="block space-y-1"><span className="font-semibold">Meeting Mode</span><select value={visitMode} onChange={(e) => setVisitMode(e.target.value)} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"><option value="phone">Phone</option><option value="video">Video</option><option value="in_person">In person</option></select></label>
                  </div>
                  {visitMode !== 'phone' && (visitMode === 'video' ? <label className="block space-y-1"><span className="font-semibold">Meeting Link</span><input type="url" value={visitLink} onChange={(e) => setVisitLink(e.target.value)} placeholder="https://" className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" /></label> : <label className="block space-y-1"><span className="font-semibold">Meeting Location</span><input type="text" value={visitLocation} onChange={(e) => setVisitLocation(e.target.value)} className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" /></label>)}
                  <label className="block space-y-1">
                    <span className="font-semibold">Notes</span>
                    <textarea rows={2} value={visitNotes} onChange={(e) => setVisitNotes(e.target.value)} placeholder="Appointment context" className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs" />
                  </label>
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">This creates a request only. No calendar availability is connected, so the selected time is not booked automatically.</div>
                  <button type="submit" disabled={savingVisit} className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white px-4 py-2 font-semibold">
                    <CalendarCheck className="w-3.5 h-3.5" /> {savingVisit ? 'Saving…' : 'Log Appointment Request'}
                  </button>
                </form>
              </div>
            )}

            {/* TAB 6: NOTES */}
            {!loading && lead && tab === 'notes' && (
              <div className="space-y-4">
                <form onSubmit={handleAddNote} className="flex gap-2">
                  <input
                    type="text"
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    placeholder="Add an internal note about this customer…"
                    className="flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={savingNote || !noteText.trim()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-45 text-white px-4 py-2 font-semibold"
                  >
                    <Send className="w-3.5 h-3.5" /> Save Note
                  </button>
                </form>

                {(lead.notes || []).length === 0 ? (
                  <EmptyState icon={StickyNote} title="No internal notes yet" description="Notes added by your team appear here chronologically." />
                ) : (
                  <div className="space-y-2.5">
                    {[...(lead.notes || [])].reverse().map((n) => (
                      <div key={n.noteId} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-3 space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-slate-400">
                          <strong className="text-slate-700 dark:text-slate-200">{n.author || 'Team'}</strong>
                          <span>{formatDateTime(n.createdAt)}</span>
                        </div>
                        <p className="text-slate-800 dark:text-slate-100 leading-relaxed">{n.text}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* TAB 7: ACTIVITY TIMELINE */}
            {!loading && lead && tab === 'timeline' && (
              <div className="space-y-3">
                {timeline.length === 0 ? (
                  <EmptyState icon={Activity} title="No activity logged yet" description="Calls, updates, follow-ups, and appointments appear here automatically." />
                ) : (
                  <div className="relative pl-5 border-l-2 border-slate-200 dark:border-slate-800 space-y-4">
                    {timeline.map((ev) => (
                      <div key={ev.id} className="relative">
                        <span className="w-2.5 h-2.5 rounded-full bg-teal-600 absolute -left-[26px] top-1 ring-4 ring-white dark:ring-slate-900" />
                        <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-950/50 p-3 space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold text-slate-900 dark:text-white">{ev.title}</span>
                            <span className="text-[11px] text-slate-400">{formatDateTime(ev.timestamp)} · {ev.source}</span>
                          </div>
                          {ev.detail && <p className="text-slate-600 dark:text-slate-300 leading-relaxed">{ev.detail}</p>}
                          {ev.callId && (
                            <button
                              type="button"
                              onClick={() => setCallDrawer({ open: true, callId: ev.callId, tab: 'overview' })}
                              className="text-[11px] font-semibold text-teal-700 dark:text-teal-300 hover:underline inline-flex items-center gap-1"
                            >
                              <MessageSquareText className="w-3 h-3" /> Open Call Details
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Nested Full Call Details Drawer */}
      <CallHistoryDrawer
        callId={callDrawer.callId}
        initialTab={callDrawer.tab}
        open={callDrawer.open}
        uiMode={uiMode}
        user={user}
        onClose={() => setCallDrawer((p) => ({ ...p, open: false }))}
        onCallAgain={({ leadId: lid, phone }) => {
          setCallDrawer((p) => ({ ...p, open: false }));
          onCallCustomer?.({ leadId: lid || lead?.leadId, phone });
        }}
        onUpdated={() => { loadProfile(); onUpdated?.(); }}
      />
    </>
  );
}
