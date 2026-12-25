import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, ChevronRight, RefreshCw } from 'lucide-react';
import { Card, CardHeader, EmptyState, StatusPill } from '../UI.jsx';
import CallHistoryDrawer from '../../pages/calls/CallHistoryDrawer.jsx';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { formatHumanDuration } from '../../lib/friendlyErrors.js';

const STATUS_TONE = {
  completed: 'emerald', connected: 'emerald', ringing: 'sky', connecting: 'sky',
  busy: 'amber', missed: 'amber', no_answer: 'amber', unanswered: 'amber',
  failed: 'rose', dropped: 'rose', cancelled: 'slate'
};

const OUTCOME_LABELS = {
  HOT: 'Hot Lead',
  HIGHLY_INTERESTED: 'Highly Interested',
  WARM: 'Interested',
  INTERESTED: 'Interested',
  FOLLOW_UP_REQUIRED: 'Follow-up Required',
  NEEDS_HUMAN: 'Executive Requested',
  COLD: 'Low Interest',
  NOT_INTERESTED: 'Not Interested',
  DO_NOT_CALL: 'Do Not Call',
  UNKNOWN: 'Not Classified',
  NOT_YET_CONTACTED: 'Not Yet Contacted'
};

function formatOutcome(call) {
  if (call.callInterestLabel) return call.callInterestLabel;
  const raw = String(call.callInterest || call.interestClassification || call.summaryStatus || '').trim();
  if (!raw) return '—';
  const mapped = OUTCOME_LABELS[raw.toUpperCase()];
  if (mapped) return mapped;
  return raw.replace(/_/g, ' ');
}

function CallRow({ call, onOpen }) {
  const inbound = call.direction === 'inbound';
  const status = String(call.status || 'unknown').toLowerCase();
  const contact = call.customerName || call.leadName || call.callerName || call.userPhoneNumber || 'Caller';
  const outcome = formatOutcome(call);
  return (
    <tr className="group border-b border-slate-100 last:border-0 hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/40">
      <td className="py-3 pl-4 pr-3"><div className="max-w-[185px] truncate text-xs font-semibold text-slate-900 dark:text-slate-100">{contact}</div><div className="mt-0.5 text-[10px] text-slate-400">{call.userPhoneNumber || call.leadPhone || 'Phone unavailable'}</div></td>
      <td className="px-3 py-3"><span className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${inbound ? 'text-sky-700 dark:text-sky-300' : 'text-violet-700 dark:text-violet-300'}`}>{inbound ? <ArrowDownLeft className="h-3.5 w-3.5" /> : <ArrowUpRight className="h-3.5 w-3.5" />}{inbound ? 'Incoming' : 'Outgoing'}</span></td>
      <td className="px-3 py-3"><StatusPill tone={STATUS_TONE[status] || 'slate'}>{status.replace(/_/g, ' ').replace(/^\w/, (char) => char.toUpperCase())}</StatusPill></td>
      <td className="whitespace-nowrap px-3 py-3 text-xs text-slate-600 dark:text-slate-300">{formatHumanDuration(call.durationSeconds || 0)}</td>
      <td className="max-w-[150px] truncate px-3 py-3 text-[11px] text-slate-600 dark:text-slate-300" title={outcome}>{outcome}</td>
      <td className="whitespace-nowrap px-3 py-3 text-[11px] text-slate-500 dark:text-slate-400">{formatDateTime(call.startedAt || call.createdAt)}</td>
      <td className="py-3 pl-3 pr-4 text-right"><button type="button" onClick={() => onOpen(call)} className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[10px] font-semibold text-teal-700 hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-teal-950/40">Review<ChevronRight className="h-3 w-3" /></button></td>
    </tr>
  );
}

export default function RecentCallsTable({ user, uiMode = 'simple', company }) {
  const activeCompanyId = company?.companyId || '';
  const activeCompanyIdRef = useRef(activeCompanyId);
  activeCompanyIdRef.current = activeCompanyId;
  const abortRef = useRef(null);
  const [calls, setCalls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError('');
    try {
      const response = await apiFetch('/api/calls?page=1&limit=6&sortBy=date&sortOrder=desc&channel=telecom', {
        companyId: activeCompanyId || undefined,
        signal: controller.signal
      });
      if (controller.signal.aborted || activeCompanyIdRef.current !== activeCompanyId) return;
      setCalls(response.calls || []);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (activeCompanyIdRef.current === activeCompanyId) setError(err?.message || 'Could not load recent calls.');
    } finally {
      if (!controller.signal.aborted && activeCompanyIdRef.current === activeCompanyId) setLoading(false);
    }
  }, [activeCompanyId]);

  useEffect(() => {
    setCalls([]);
    setSelected(null);
    load();
    return () => abortRef.current?.abort();
  }, [load]);

  return (
    <>
      <Card className="overflow-hidden">
        <CardHeader title="Recent calls" subtitle="The latest incoming and outgoing conversations" action={<button type="button" onClick={load} aria-label="Refresh recent calls" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /></button>} />
        {error ? <div className="m-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200"><div>{error}</div><button type="button" onClick={load} className="mt-2 font-semibold underline">Try again</button></div> : loading ? (
          <div className="space-y-3 p-4" aria-busy="true" aria-label="Loading recent calls">{Array.from({ length: 4 }).map((_, index) => <div key={index} className="flex items-center gap-3"><div className="app-skeleton h-9 w-9 rounded-lg" /><div className="flex-1 space-y-2"><div className="app-skeleton h-3 w-1/3 rounded" /><div className="app-skeleton h-2.5 w-1/2 rounded" /></div><div className="app-skeleton h-6 w-16 rounded-full" /></div>)}</div>
        ) : calls.length === 0 ? <EmptyState title="No calls in this workspace yet" description="Completed and attempted customer calls will appear here." /> : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[760px] border-collapse text-left">
                <thead className="bg-slate-50/70 dark:bg-slate-800/50"><tr className="text-[9px] font-bold uppercase tracking-[0.12em] text-slate-400"><th className="py-2.5 pl-4 pr-3">Contact</th><th className="px-3 py-2.5">Direction</th><th className="px-3 py-2.5">Status</th><th className="px-3 py-2.5">Duration</th><th className="px-3 py-2.5">Outcome</th><th className="px-3 py-2.5">Time</th><th className="px-3 py-2.5 text-right">Action</th></tr></thead>
                <tbody>{calls.map((call) => <CallRow key={call.callId} call={call} onOpen={setSelected} />)}</tbody>
              </table>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 md:hidden">
              {calls.map((call) => {
                const inbound = call.direction === 'inbound';
                const status = String(call.status || 'unknown').toLowerCase();
                return <button key={call.callId} type="button" onClick={() => setSelected(call)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50"><span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${inbound ? 'bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300' : 'bg-violet-50 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300'}`}>{inbound ? <ArrowDownLeft className="h-4 w-4" /> : <ArrowUpRight className="h-4 w-4" />}</span><span className="min-w-0 flex-1"><span className="block truncate text-xs font-semibold text-slate-900 dark:text-white">{call.customerName || call.leadName || call.userPhoneNumber || 'Caller'}</span><span className="mt-0.5 block text-[10px] text-slate-500">{inbound ? 'Incoming' : 'Outgoing'} · {formatDateTime(call.startedAt || call.createdAt)}</span></span><StatusPill tone={STATUS_TONE[status] || 'slate'}>{status.replace(/_/g, ' ').replace(/^\w/, (char) => char.toUpperCase())}</StatusPill></button>;
              })}
            </div>
          </>
        )}
      </Card>
      <CallHistoryDrawer callId={selected?.callId || ''} rowSnapshot={selected} open={Boolean(selected)} onClose={() => setSelected(null)} uiMode={uiMode} user={user} company={company} />
    </>
  );
}
