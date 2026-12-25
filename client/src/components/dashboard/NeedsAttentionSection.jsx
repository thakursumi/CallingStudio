import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  CalendarCheck,
  CheckCircle2,
  Clock,
  PhoneMissed,
  PhoneOutgoing,
  User
} from 'lucide-react';
import { Card, CardHeader, EmptyState, StatusPill } from '../UI.jsx';
import { apiFetch } from '../../lib/api.js';

const CATEGORY_META = {
  human_transfer: { label: 'Advisor Callback', tone: 'rose', icon: AlertTriangle },
  human_handoff: { label: 'Senior Advisor', tone: 'rose', icon: AlertTriangle },
  overdue_followup: { label: 'Overdue Follow-up', tone: 'rose', icon: Clock },
  hot_lead: { label: 'Hot Lead', tone: 'amber', icon: AlertTriangle },
  pending_followup: { label: 'Follow-up Due', tone: 'amber', icon: Clock },
  site_visit: { label: 'Confirm Appointment', tone: 'amber', icon: CalendarCheck },
  upcoming_visit: { label: 'Upcoming Appointment', tone: 'teal', icon: CalendarCheck },
  missed_call: { label: 'Missed Call', tone: 'amber', icon: PhoneMissed }
};

export default function NeedsAttentionSection({ items = [], onActionComplete }) {
  const navigate = useNavigate();
  const [scope, setScope] = useState('urgent');
  const [showAll, setShowAll] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [inlineError, setInlineError] = useState('');

  const businessItems = (items || []).filter((item) => item.audience === 'business' || !item.audience);
  const actionGroups = {
    urgent: businessItems.filter((item) => item.severity === 'urgent'),
    today: businessItems.filter((item) => item.severity === 'warning'),
    upcoming: businessItems.filter((item) => item.category === 'upcoming_visit' || item.severity === 'info')
  };
  const selectedItems = actionGroups[scope] || [];

  const handleMarkComplete = async (item) => {
    setBusyId(item.id);
    setInlineError('');
    try {
      if (item.actionType === 'transfer_callback' && item.transferIds?.length) {
        await apiFetch('/api/transfers/resolve-group', {
          method: 'POST',
          body: JSON.stringify({ transferIds: item.transferIds })
        });
      } else if (item.actionType === 'lead_followup' && item.leadId) {
        await apiFetch(`/api/leads/${item.leadId}`, {
          method: 'PATCH',
          body: JSON.stringify({ followUpStatus: 'completed' })
        });
      } else if ((item.actionType === 'confirm_visit' || item.actionType === 'upcoming_visit') && item.appointmentId) {
        await apiFetch(`/api/appointments/${item.appointmentId}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'completed' })
        });
      }
      if (onActionComplete) await onActionComplete();
    } catch (err) {
      setInlineError(err?.message || 'Could not update task right now. Please try again.');
    } finally {
      setBusyId('');
    }
  };

  const handleCallBack = (item) => {
    if (item.leadId) {
      navigate(`/outbound?leadId=${encodeURIComponent(item.leadId)}`);
    } else if (item.phone) {
      navigate(`/outbound?phone=${encodeURIComponent(item.phone)}`);
    } else {
      navigate('/outbound');
    }
  };

  return (
    <Card>
      <CardHeader
        title="Needs Your Attention"
        subtitle="Actionable customer callbacks, senior advisor requests, overdue follow-ups, appointments, and missed calls."
        action={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => navigate('/followups')}
              className="whitespace-nowrap shrink-0 text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline"
            >
              All Follow-ups →
            </button>
          </div>
        }
      />

      <div className="p-4">
        {inlineError && (
          <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {inlineError}
          </div>
        )}

        <div role="tablist" aria-label="Action priority" className="mb-3 inline-flex max-w-full gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1 dark:bg-slate-800/80">
          {[
            { id: 'urgent', label: 'Urgent' },
            { id: 'today', label: 'Today' },
            { id: 'upcoming', label: 'Upcoming' }
          ].map((tab) => (
            <button key={tab.id} type="button" role="tab" aria-selected={scope === tab.id} onClick={() => { setScope(tab.id); setShowAll(false); }} className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-[11px] font-semibold transition ${scope === tab.id ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white' : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100'}`}>
              {tab.label}<span className="ml-1.5 text-[10px] opacity-60">{actionGroups[tab.id].length}</span>
            </button>
          ))}
        </div>

        {selectedItems.length === 0 ? (
          <EmptyState
            icon={CheckCircle2}
            title={businessItems.length === 0 ? 'All caught up' : `No ${scope === 'urgent' ? 'urgent' : scope === 'today' ? 'today' : 'upcoming'} actions`}
            description={businessItems.length === 0 ? 'Callbacks, follow-ups, missed calls, and appointment requests will show here.' : 'Choose another priority to see open customer actions.'}
          />
        ) : (
          <>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {(showAll ? selectedItems : selectedItems.slice(0, 5)).map((item) => {
              const meta = CATEGORY_META[item.category] || { label: 'Action Needed', tone: 'slate', icon: AlertTriangle };
              const Icon = meta.icon;
              const isWorking = busyId === item.id;
              const canCompleteDirectly =
                (item.actionType === 'transfer_callback' && item.transferIds?.length > 0) ||
                (item.actionType === 'lead_followup' && Boolean(item.leadId)) ||
                (item.actionType === 'upcoming_visit' && Boolean(item.appointmentId));

              return (
                <div
                  key={item.id}
                  className="py-3 first:pt-0 last:pb-0 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div className={`mt-0.5 w-8 h-8 rounded-lg grid place-items-center shrink-0 ${
                      item.severity === 'urgent'
                        ? 'bg-rose-50 text-rose-600 dark:bg-rose-950/50 dark:text-rose-300'
                        : item.severity === 'warning'
                          ? 'bg-amber-50 text-amber-600 dark:bg-amber-950/50 dark:text-amber-300'
                          : 'bg-teal-50 text-teal-600 dark:bg-teal-950/50 dark:text-teal-300'
                    }`}>
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-white">{item.title}</span>
                        <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-1">{item.detail}</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0 pl-11 lg:pl-0">
                    {item.canCallBack && (
                      <button
                        type="button"
                        onClick={() => handleCallBack(item)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold transition"
                      >
                        <PhoneOutgoing className="w-3.5 h-3.5" />
                        Call Back
                      </button>
                    )}

                    {item.actionType === 'confirm_visit' && (
                      <button
                        type="button"
                        onClick={() => navigate(`/appointments?confirm=${encodeURIComponent(item.appointmentId || '')}`)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold transition"
                      >
                        <CalendarCheck className="w-3.5 h-3.5" />
                        Schedule / Confirm
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => navigate(
                        item.leadId
                          ? `/leads?lead=${encodeURIComponent(item.leadId)}`
                          : (item.route || '/')
                      )}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 transition"
                    >
                      <User className="w-3.5 h-3.5" />
                      {item.leadId ? 'View Customer' : (item.actionLabel || 'View')}
                    </button>

                    {canCompleteDirectly && (
                      <button
                        type="button"
                        disabled={isWorking}
                        onClick={() => handleMarkComplete(item)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-xs font-semibold hover:bg-emerald-100 disabled:opacity-50 transition"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {isWorking ? 'Saving...' : 'Mark Complete'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            </div>
            {selectedItems.length > 5 && <button type="button" onClick={() => setShowAll((value) => !value)} className="mt-3 text-[11px] font-semibold text-teal-700 hover:underline dark:text-teal-300">{showAll ? 'Show less' : `View all ${selectedItems.length} actions`}</button>}
          </>
        )}
      </div>
    </Card>
  );
}
