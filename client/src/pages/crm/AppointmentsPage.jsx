import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  CalendarCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  PhoneOutgoing,
  Plus,
  RefreshCw,
  User,
  XCircle
} from 'lucide-react';
import {
  Card,
  CardHeader,
  EmptyState,
  FriendlyErrorNotice,
  Modal,
  PageHeader,
  SkeletonTable,
  StatusNotice,
  StatusPill
} from '../../components/UI.jsx';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import {
  formatAppointmentStatus,
  humanizeError,
  maskPhoneDisplay
} from '../../lib/friendlyErrors.js';

const DEFAULT_APPOINTMENT_TYPES = {
  software: ['Technical Consultation', 'Software Demo', 'Requirement Discussion', 'Project Meeting'],
  marketing: ['Marketing Consultation', 'Strategy Meeting', 'Marketing Audit', 'Campaign Discussion'],
  generic: ['Consultation', 'Product or Service Demo', 'Requirements Discussion', 'Follow-up Meeting']
};

function dateKeyInTimezone(date = new Date(), timezone = 'Asia/Kolkata') {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
  }
}

function appointmentDateKey(appt) {
  const candidate = appt.confirmedDateIso || appt.requestedDateIso || appt.resolvedDateIso || '';
  if (/^\d{4}-\d{2}-\d{2}/.test(String(candidate))) return String(candidate).slice(0, 10);
  if (appt.createdAt) {
    const d = new Date(appt.createdAt);
    if (!Number.isNaN(d.getTime())) return dateKeyInTimezone(d, appt.timezone);
  }
  return '';
}

export default function AppointmentsPage({ uiMode = 'simple', user, company, onRefreshNotifications }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const isSalesExec = user?.role === 'agent';

  const [appointments, setAppointments] = useState([]);
  const [tab, setTab] = useState(() => {
    const t = searchParams.get('tab');
    if (t === 'confirmed') return 'upcoming';
    if (['today', 'overdue', 'upcoming', 'pending', 'completed', 'cancelled', 'all'].includes(t)) return t;
    return 'pending';
  });
  const [confirmTarget, setConfirmTarget] = useState(null);
  const [view, setView] = useState('list');
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  });
  const defaultTimezone = company?.settings?.callingHours?.timezone || company?.profile?.timezone || 'Asia/Kolkata';
  const appointmentTypes = company?.profile?.appointmentTypes?.length
    ? company.profile.appointmentTypes
    : (DEFAULT_APPOINTMENT_TYPES[company?.profile?.industryKey || company?.industryKey] || DEFAULT_APPOINTMENT_TYPES.generic);
  const appointmentTypesKey = appointmentTypes.join('|');
  const [confirmForm, setConfirmForm] = useState({ confirmedDateIso: '', confirmedTimeSlot: '', timezone: defaultTimezone, assignedTo: '', notes: '' });
  const [createOpen, setCreateOpen] = useState(() => searchParams.get('action') === 'new');
  const [createForm, setCreateForm] = useState({ leadName: '', leadPhone: '', appointmentType: appointmentTypes[0] || '', subject: '', requestedDateIso: '', requestedLocalTime: '', timezone: defaultTimezone, durationMinutes: 30, assignedTo: '', meetingMode: 'phone', meetingLocation: '', meetingLink: '', notes: '' });

  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(null);
  const [errorObj, setErrorObj] = useState(null);
  const activeCompanyId = company?.companyId || '';
  const activeCompanyIdRef = useRef(activeCompanyId);
  activeCompanyIdRef.current = activeCompanyId;
  const apptsAbortRef = useRef(null);

  const load = useCallback(async () => {
    apptsAbortRef.current?.abort();
    const controller = new AbortController();
    apptsAbortRef.current = controller;
    setBusy(true);
    setErrorObj(null);
    try {
      const res = await apiFetch('/api/appointments', { companyId: activeCompanyId || undefined, signal: controller.signal });
      if (controller.signal.aborted || activeCompanyIdRef.current !== activeCompanyId) return;
      setAppointments(res.appointments || []);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (activeCompanyIdRef.current === activeCompanyId) setErrorObj(humanizeError(err));
    } finally {
      if (!controller.signal.aborted && activeCompanyIdRef.current === activeCompanyId) setBusy(false);
    }
  }, [activeCompanyId]);

  useEffect(() => {
    setAppointments([]);
    load();
    return () => apptsAbortRef.current?.abort();
  }, [load]);

  useEffect(() => {
    setCreateForm({ leadName: '', leadPhone: '', appointmentType: appointmentTypes[0] || '', subject: '', requestedDateIso: '', requestedLocalTime: '', timezone: defaultTimezone, durationMinutes: 30, assignedTo: '', meetingMode: 'phone', meetingLocation: '', meetingLink: '', notes: '' });
    setConfirmTarget(null);
  }, [activeCompanyId, appointmentTypesKey, defaultTimezone]);

  const openConfirmModal = useCallback((appt) => {
    setErrorObj(null);
    setConfirmTarget(appt);
    setConfirmForm({
      confirmedDateIso: String(appt.confirmedDateIso || appt.requestedDateIso || appt.resolvedDateIso || '').slice(0, 10),
      confirmedTimeSlot: /^\d{2}:\d{2}$/.test(appt.confirmedTimeSlot || '') ? appt.confirmedTimeSlot : (appt.requestedLocalTime || ''),
      timezone: appt.timezone || defaultTimezone,
      assignedTo: appt.assignedTo || '',
      notes: appt.notes || ''
    });
  }, [defaultTimezone]);

  useEffect(() => {
    if (searchParams.get('action') === 'new') setCreateOpen(true);
    const confirmId = searchParams.get('confirm');
    if (confirmId && appointments.length > 0) {
      const target = appointments.find((a) => a.appointmentId === confirmId);
      if (target) openConfirmModal(target);
    }
  }, [searchParams, appointments, openConfirmModal]);

  const handleConfirmVisit = async (e) => {
    e.preventDefault();
    if (!confirmTarget) return;
    setSaving(true);
    setErrorObj(null);
    setNotice(null);
    try {
      await apiFetch(`/api/appointments/${confirmTarget.appointmentId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: 'confirmed',
          confirmedDateIso: confirmForm.confirmedDateIso,
          confirmedTimeSlot: confirmForm.confirmedTimeSlot,
          timezone: confirmForm.timezone,
          assignedTo: confirmForm.assignedTo,
          notes: confirmForm.notes
        })
      });
      setConfirmTarget(null);
      if (searchParams.get('confirm')) setSearchParams({});
      await load();
      if (onRefreshNotifications) onRefreshNotifications();
      setNotice('Appointment confirmed for the selected date and local time.');
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (appt, status) => {
    setSaving(true);
    setErrorObj(null);
    try {
      await apiFetch(`/api/appointments/${appt.appointmentId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status })
      });
      await load();
      if (onRefreshNotifications) onRefreshNotifications();
      setNotice(`Appointment marked as ${formatAppointmentStatus(status)}.`);
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleCreateVisit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErrorObj(null);
    try {
      await apiFetch('/api/appointments', {
        method: 'POST',
        body: JSON.stringify({
          leadName: createForm.leadName,
          leadPhone: createForm.leadPhone,
          appointmentType: createForm.appointmentType,
          subject: createForm.subject,
          requestedTime: createForm.requestedDateIso && createForm.requestedLocalTime
            ? `${createForm.requestedDateIso} ${createForm.requestedLocalTime}`
            : createForm.requestedDateIso
              ? `Date ${createForm.requestedDateIso}; time to be confirmed`
              : createForm.requestedLocalTime
                ? `Time ${createForm.requestedLocalTime}; date to be confirmed`
                : 'Date and time to be confirmed',
          requestedDateIso: createForm.requestedDateIso,
          requestedLocalTime: createForm.requestedLocalTime,
          timezone: createForm.timezone,
          durationMinutes: Number(createForm.durationMinutes) || 30,
          assignedTo: createForm.assignedTo,
          meetingMode: createForm.meetingMode,
          meetingLocation: createForm.meetingLocation,
          meetingLink: createForm.meetingLink,
          notes: createForm.notes,
          status: 'requested'
        })
      });
      setCreateOpen(false);
      setCreateForm({ leadName: '', leadPhone: '', appointmentType: appointmentTypes[0] || '', subject: '', requestedDateIso: '', requestedLocalTime: '', timezone: defaultTimezone, durationMinutes: 30, assignedTo: '', meetingMode: 'phone', meetingLocation: '', meetingLink: '', notes: '' });
      if (searchParams.get('action')) setSearchParams({});
      await load();
      if (onRefreshNotifications) onRefreshNotifications();
      setNotice('Appointment request saved and awaiting confirmation. Calendar availability is not connected.');
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  const now = new Date();
  const activeVisits = appointments.filter((a) => !['completed', 'cancelled'].includes(a.status));
  const pendingList = activeVisits.filter((a) => a.status !== 'confirmed' && !a.siteVisitConfirmed);
  const confirmedActive = activeVisits.filter((a) => a.status === 'confirmed' || a.siteVisitConfirmed);

  const todayList = activeVisits.filter((a) => appointmentDateKey(a) === dateKeyInTimezone(now, a.timezone));
  const overdueList = activeVisits.filter((a) => {
    const explicitDate = a.confirmedDateIso || a.requestedDateIso || a.resolvedDateIso || '';
    const dk = /^\d{4}-\d{2}-\d{2}/.test(String(explicitDate)) ? String(explicitDate).slice(0, 10) : '';
    return Boolean(dk && dk < dateKeyInTimezone(now, a.timezone));
  });
  const upcomingList = confirmedActive.filter((a) => {
    const dk = appointmentDateKey(a);
    return !dk || dk >= dateKeyInTimezone(now, a.timezone);
  });
  const completedList = appointments.filter((a) => a.status === 'completed');
  const cancelledList = appointments.filter((a) => a.status === 'cancelled');

  const visibleList = tab === 'today'
    ? todayList
    : tab === 'overdue'
      ? overdueList
      : tab === 'upcoming'
        ? upcomingList
        : tab === 'pending'
          ? pendingList
          : tab === 'completed'
            ? completedList
            : tab === 'cancelled'
              ? cancelledList
            : appointments;
  const monthStart = new Date(Date.UTC(calendarMonth.getUTCFullYear(), calendarMonth.getUTCMonth(), 1));
  const calendarGridStart = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth(), 1 - monthStart.getUTCDay()));
  const calendarDays = Array.from({ length: 42 }, (_, idx) => new Date(Date.UTC(calendarGridStart.getUTCFullYear(), calendarGridStart.getUTCMonth(), calendarGridStart.getUTCDate() + idx)));
  const monthTitle = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(calendarMonth);
  const monthKey = `${calendarMonth.getUTCFullYear()}-${String(calendarMonth.getUTCMonth() + 1).padStart(2, '0')}`;
  const unscheduled = visibleList.filter((appt) => !appointmentDateKey(appt));

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Appointments"
        title="Appointments"
        subtitle="Manage company appointments, confirm requested times, and track outcomes."
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={load}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold hover:bg-slate-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} /> Refresh
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold"
            >
              <Plus className="w-4 h-4" /> Schedule Appointment
            </button>
          </div>
        }
      />

      {errorObj && <FriendlyErrorNotice error={errorObj} showAdvanced={uiMode === 'advanced'} onDismiss={() => setErrorObj(null)} />}
      {notice && <StatusNotice type="success">{notice}</StatusNotice>}

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {[
          { id: 'today', label: `Today (${todayList.length})` },
          { id: 'overdue', label: `Overdue (${overdueList.length})` },
          { id: 'upcoming', label: `Upcoming Confirmed (${upcomingList.length})` },
          { id: 'pending', label: `Awaiting Confirmation (${pendingList.length})` },
          { id: 'completed', label: `Completed (${completedList.length})` },
          { id: 'cancelled', label: `Cancelled (${cancelledList.length})` },
          { id: 'all', label: `All (${appointments.length})` }
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-1.5 rounded-full border font-semibold transition ${
              tab === t.id
                ? 'bg-teal-600 text-white border-teal-600'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="flex items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1 text-xs">
          <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')} className={`px-3 py-1.5 rounded-lg font-semibold ${view === 'list' ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900' : 'text-slate-500'}`}>List</button>
          <button type="button" aria-pressed={view === 'calendar'} onClick={() => setView('calendar')} className={`px-3 py-1.5 rounded-lg font-semibold ${view === 'calendar' ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900' : 'text-slate-500'}`}>Calendar</button>
        </div>
        {view === 'calendar' && (
          <div className="flex items-center gap-2 text-xs">
            <button type="button" aria-label="Previous month" onClick={() => setCalendarMonth((m) => new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() - 1, 1)))} className="p-2 rounded-lg border border-slate-200 dark:border-slate-700"><ChevronLeft className="w-3.5 h-3.5" /></button>
            <strong className="min-w-28 text-center">{monthTitle}</strong>
            <button type="button" aria-label="Next month" onClick={() => setCalendarMonth((m) => new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1)))} className="p-2 rounded-lg border border-slate-200 dark:border-slate-700"><ChevronRight className="w-3.5 h-3.5" /></button>
          </div>
        )}
      </div>

      <Card>
        <CardHeader
          title="Appointments"
          subtitle="Confirm the exact date and time with the customer. Calendar availability is not connected."
        />
        {busy && appointments.length === 0 ? (
          <SkeletonTable rows={5} />
        ) : view === 'calendar' ? (
          <div className="p-3 sm:p-5 space-y-4">
            <div className="grid grid-cols-7 border-l border-t border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => <div key={day} className="p-2 text-center text-[10px] font-bold uppercase tracking-wide text-slate-500 bg-slate-50 dark:bg-slate-800 border-r border-b border-slate-200 dark:border-slate-700">{day}</div>)}
              {calendarDays.map((day) => {
                const dayKey = day.toISOString().slice(0, 10);
                const dayAppointments = visibleList.filter((appt) => appointmentDateKey(appt) === dayKey);
                const inMonth = day.toISOString().slice(0, 7) === monthKey;
                return (
                  <div key={dayKey} className={`min-h-24 sm:min-h-28 p-1.5 border-r border-b border-slate-200 dark:border-slate-700 ${inMonth ? 'bg-white dark:bg-slate-900' : 'bg-slate-50/70 dark:bg-slate-950/50'}`}>
                    <div className={`text-[11px] font-semibold ${inMonth ? 'text-slate-700 dark:text-slate-200' : 'text-slate-400'}`}>{day.getUTCDate()}</div>
                    <div className="mt-1 space-y-1">
                      {dayAppointments.slice(0, 3).map((appt) => <button key={appt.appointmentId} type="button" onClick={() => openConfirmModal(appt)} className="block w-full truncate rounded-md bg-teal-50 dark:bg-teal-950/50 px-1.5 py-1 text-left text-[10px] font-semibold text-teal-800 dark:text-teal-200" title={`${appt.leadName} · ${appt.confirmedTimeSlot || appt.requestedLocalTime || 'Time to be confirmed'}`}>{appt.confirmedTimeSlot || appt.requestedLocalTime || 'Time TBD'} · {appt.leadName}</button>)}
                      {dayAppointments.length > 3 && <div className="text-[10px] text-slate-500">+{dayAppointments.length - 3} more</div>}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
              <div className="mb-2 text-xs font-bold text-slate-800 dark:text-slate-100">Unscheduled requests ({unscheduled.length})</div>
              {unscheduled.length ? <div className="space-y-1.5">{unscheduled.map((appt) => <button key={appt.appointmentId} type="button" onClick={() => openConfirmModal(appt)} className="flex w-full items-center justify-between gap-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-left text-xs"><span className="font-semibold">{appt.leadName} · {appt.appointmentType || 'Appointment'}</span><span className="text-slate-500">Date and time not set</span></button>)}</div> : <p className="text-[11px] text-slate-500">No unscheduled requests.</p>}
            </div>
          </div>
        ) : visibleList.length === 0 ? (
          <EmptyState
            icon={CalendarCheck}
            title="No appointments in this view"
            description="Schedule an appointment above or check another view."
          />
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {visibleList.map((appt) => {
              const phoneDisplay = appt.leadPhone
                ? (isSalesExec ? maskPhoneDisplay(appt.leadPhone) : appt.leadPhone)
                : 'No phone';
              const isConfirmed = appt.status === 'confirmed' || appt.siteVisitConfirmed;
              return (
                <div key={appt.appointmentId} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-slate-900 dark:text-white">{appt.leadName}</span>
                      <span className="font-mono text-slate-500">{phoneDisplay}</span>
                      <StatusPill tone={isConfirmed ? 'emerald' : appt.status === 'cancelled' ? 'rose' : 'amber'}>
                        {formatAppointmentStatus(appt.status)}
                      </StatusPill>
                      {appt.appointmentType && <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-1 font-semibold">{appt.appointmentType}</span>}
                    </div>

                    <div className="text-slate-600 dark:text-slate-300">
                      {appt.subject && <><strong>{appt.subject}</strong> · </>}
                      Requested: <strong>{appt.requestedTime}</strong>
                      {isConfirmed && appt.confirmedTime && (
                        <span className="ml-2 text-emerald-700 dark:text-emerald-400 font-semibold">
                          · Confirmed: {appt.confirmedDateIso} {appt.confirmedTimeSlot} ({appt.timezone || 'Asia/Kolkata'})
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500">
                      <span>{appt.durationMinutes || 30} min</span>
                      <span>{appt.meetingMode === 'in_person' ? 'In person' : appt.meetingMode === 'video' ? 'Video' : 'Phone'}</span>
                      {appt.meetingLocation && <span>{appt.meetingLocation}</span>}
                      {appt.meetingLink && <a href={appt.meetingLink} target="_blank" rel="noreferrer" className="text-teal-700 dark:text-teal-400 underline">Meeting link</a>}
                    </div>

                    {appt.notes && (
                      <div className="text-slate-500 dark:text-slate-400">{appt.notes}</div>
                    )}

                    {!isConfirmed && appt.status !== 'cancelled' && appt.ambiguityReason && (
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[11px]">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>{appt.ambiguityReason}</span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                      <span>Executive: <strong>{appt.assignedTo || 'Unassigned'}</strong></span>
                      <span>Logged: {formatDateTime(appt.createdAt)}</span>
                      {appt.sourceCallId && (
                        <Link to={`/calls/${appt.sourceCallId}`} className="text-teal-700 dark:text-teal-400 font-semibold hover:underline">
                          View Source Call
                        </Link>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {appt.leadPhone && appt.status !== 'cancelled' && appt.status !== 'completed' && (
                      <button
                        type="button"
                        onClick={() => navigate(
                          appt.leadId
                            ? `/outbound?leadId=${encodeURIComponent(appt.leadId)}`
                            : `/outbound?phone=${encodeURIComponent(appt.leadPhone)}`
                        )}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-teal-200 bg-teal-50/70 text-teal-700 font-semibold hover:bg-teal-100"
                      >
                        <PhoneOutgoing className="w-3.5 h-3.5" /> Call
                      </button>
                    )}
                    {appt.leadId && (
                      <button
                        type="button"
                        onClick={() => navigate(`/leads?lead=${encodeURIComponent(appt.leadId)}`)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold hover:bg-slate-50"
                      >
                        <User className="w-3.5 h-3.5" /> Customer
                      </button>
                    )}
                    {appt.status !== 'cancelled' && appt.status !== 'completed' && (
                      <button
                        type="button"
                        onClick={() => openConfirmModal(appt)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {isConfirmed ? 'Reschedule' : 'Confirm Appointment'}
                      </button>
                    )}
                    {isConfirmed && appt.status !== 'completed' && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleStatusChange(appt, 'completed')}
                        className="px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 font-semibold hover:bg-emerald-100"
                      >
                        Mark Completed
                      </button>
                    )}
                    {appt.status !== 'cancelled' && appt.status !== 'completed' && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleStatusChange(appt, 'cancelled')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 bg-rose-50 text-rose-700 font-semibold hover:bg-rose-100"
                      >
                        <XCircle className="w-3.5 h-3.5" /> Cancel
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Confirm / Reschedule Modal */}
      <Modal
        open={Boolean(confirmTarget)}
        onClose={() => {
          setConfirmTarget(null);
          if (searchParams.get('confirm')) setSearchParams({});
        }}
        title={`Confirm Appointment: ${confirmTarget?.leadName || ''}`}
        subtitle={`Customer requested: "${confirmTarget?.requestedTime || ''}". Enter the exact confirmed date and local time.`}
        footer={
          <>
            <button type="button" onClick={() => setConfirmTarget(null)} className="px-3.5 py-2 rounded-lg border text-xs font-medium">Cancel</button>
            <button type="submit" form="confirm-appointment-form" disabled={saving || !confirmForm.confirmedDateIso || !confirmForm.confirmedTimeSlot} className="px-4 py-2 rounded-lg bg-teal-600 text-white text-xs font-semibold disabled:opacity-40">
              {saving ? 'Saving...' : 'Confirm Appointment'}
            </button>
          </>
        }
      >
        <form id="confirm-appointment-form" onSubmit={handleConfirmVisit} className="space-y-3 text-xs">
          {confirmTarget?.resolvedDateIso && (
            <StatusNotice type="info" title="Suggested Calendar Date">
              Based on the call date, "{confirmTarget.requestedTime}" may refer to <strong>{confirmTarget.resolvedDateIso}</strong>. Confirm with the customer before saving.
            </StatusNotice>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-semibold">Exact Appointment Date</span>
              <input
                type="date"
                required
                value={confirmForm.confirmedDateIso}
                onChange={(e) => setConfirmForm((p) => ({ ...p, confirmedDateIso: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold">Exact Local Time</span>
              <input
                type="time"
                required
                value={confirmForm.confirmedTimeSlot}
                onChange={(e) => setConfirmForm((p) => ({ ...p, confirmedTimeSlot: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="font-semibold">Timezone</span>
            <input type="text" required value={confirmForm.timezone} onChange={(e) => setConfirmForm((p) => ({ ...p, timezone: e.target.value }))} placeholder="Asia/Kolkata" className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </label>
          <label className="block space-y-1">
            <span className="font-semibold">Assigned Executive</span>
            <input
              type="text"
              value={confirmForm.assignedTo}
              onChange={(e) => setConfirmForm((p) => ({ ...p, assignedTo: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-semibold">Notes</span>
            <textarea
              rows={2}
              value={confirmForm.notes}
              onChange={(e) => setConfirmForm((p) => ({ ...p, notes: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </label>
        </form>
      </Modal>

      {/* Schedule Appointment Modal */}
      <Modal
        open={createOpen}
        onClose={() => {
          setCreateOpen(false);
          if (searchParams.get('action')) setSearchParams({});
        }}
        title="Schedule Appointment"
        footer={
          <>
            <button type="button" onClick={() => setCreateOpen(false)} className="px-3.5 py-2 rounded-lg border text-xs font-medium">Cancel</button>
            <button type="submit" form="create-appointment-form" disabled={saving} className="px-4 py-2 rounded-lg bg-teal-600 text-white text-xs font-semibold">
              {saving ? 'Saving...' : 'Save Appointment'}
            </button>
          </>
        }
      >
        <form id="create-appointment-form" onSubmit={handleCreateVisit} className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-semibold">Customer Name *</span>
              <input required type="text" value={createForm.leadName} onChange={(e) => setCreateForm((p) => ({ ...p, leadName: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold">Mobile Number</span>
              <input type="tel" value={createForm.leadPhone} onChange={(e) => setCreateForm((p) => ({ ...p, leadPhone: e.target.value }))} placeholder="+91..." className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-semibold">Appointment Type *</span>
              <select required value={createForm.appointmentType} onChange={(e) => setCreateForm((p) => ({ ...p, appointmentType: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                {appointmentTypes.map((type) => <option key={type} value={type}>{type}</option>)}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-semibold">Subject</span>
              <input type="text" value={createForm.subject} onChange={(e) => setCreateForm((p) => ({ ...p, subject: e.target.value }))} placeholder="What will you discuss?" className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-semibold">Requested Date</span>
              <input type="date" value={createForm.requestedDateIso} onChange={(e) => setCreateForm((p) => ({ ...p, requestedDateIso: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold">Requested Time</span>
              <input type="time" value={createForm.requestedLocalTime} onChange={(e) => setCreateForm((p) => ({ ...p, requestedLocalTime: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-semibold">Timezone</span>
              <input required type="text" value={createForm.timezone} onChange={(e) => setCreateForm((p) => ({ ...p, timezone: e.target.value }))} placeholder="Asia/Kolkata" className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold">Duration (minutes)</span>
              <input required type="number" min="5" max="480" step="5" value={createForm.durationMinutes} onChange={(e) => setCreateForm((p) => ({ ...p, durationMinutes: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-semibold">Executive</span>
              <input type="text" value={createForm.assignedTo} onChange={(e) => setCreateForm((p) => ({ ...p, assignedTo: e.target.value }))} placeholder="Assign later" className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold">Meeting Mode</span>
              <select value={createForm.meetingMode} onChange={(e) => setCreateForm((p) => ({ ...p, meetingMode: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="phone">Phone</option><option value="video">Video</option><option value="in_person">In person</option>
              </select>
            </label>
          </div>
          {createForm.meetingMode !== 'phone' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {createForm.meetingMode === 'video' ? (
                <label className="block space-y-1 sm:col-span-2"><span className="font-semibold">Meeting Link</span><input type="url" value={createForm.meetingLink} onChange={(e) => setCreateForm((p) => ({ ...p, meetingLink: e.target.value }))} placeholder="https://" className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" /></label>
              ) : (
                <label className="block space-y-1 sm:col-span-2"><span className="font-semibold">Meeting Location</span><input type="text" value={createForm.meetingLocation} onChange={(e) => setCreateForm((p) => ({ ...p, meetingLocation: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" /></label>
              )}
            </div>
          )}
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
            Saving creates an appointment request. Calendar availability is not connected, so a selected time is not treated as confirmed.
          </div>
          <label className="block space-y-1">
            <span className="font-semibold">Notes</span>
            <textarea rows={2} value={createForm.notes} onChange={(e) => setCreateForm((p) => ({ ...p, notes: e.target.value }))} placeholder="Context for the appointment" className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </label>
        </form>
      </Modal>
    </div>
  );
}
