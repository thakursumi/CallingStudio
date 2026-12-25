import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronUp, Phone, PhoneCall, X } from 'lucide-react';
import { apiFetch, getActiveCompanyId, setActiveCompanyId } from '../lib/api.js';
import { ACTIVE_CALL_EVENT, readActiveCallMeta, saveActiveCallMeta } from '../lib/activeCall.js';
import { callStatusStep } from '../lib/outboundForm.js';
import { formatHumanDuration, maskPhoneDisplay } from '../lib/friendlyErrors.js';

const TERMINAL_STEPS = new Set(['completed', 'busy', 'no_answer', 'failed']);
const STEP_LABELS = {
  starting: 'Starting', connecting: 'Connecting', ringing: 'Ringing', connected: 'Connected',
  in_progress: 'In progress', transferring: 'Transferring', completed: 'Completed',
  busy: 'Busy', no_answer: 'No answer', failed: 'Failed'
};

export default function FloatingCallPanel({ company, user }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [meta, setMeta] = useState(() => readActiveCallMeta());
  const metaRef = useRef(meta);
  metaRef.current = meta;
  const [call, setCall] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const [elapsed, setElapsed] = useState(null);
  const [pollError, setPollError] = useState('');
  const isSalesExec = user?.role === 'agent';
  const sameCompany = !meta?.companyId || !company?.companyId || meta.companyId === company.companyId;
  const onCallPage = location.pathname === '/outbound' && sameCompany;
  const step = meta?.step || '';
  const connectedAt = call?.answeredAt || call?.connectedAt || '';
  const isConnected = ['connected', 'in_progress', 'transferring'].includes(step);

  useEffect(() => {
    const onChange = (event) => {
      if (event.detail?.callId !== metaRef.current?.callId) setCall(null);
      setMeta(event.detail || null);
      setPollError('');
    };
    window.addEventListener(ACTIVE_CALL_EVENT, onChange);
    return () => window.removeEventListener(ACTIVE_CALL_EVENT, onChange);
  }, []);

  useEffect(() => {
    if (!meta?.callId || onCallPage || TERMINAL_STEPS.has(meta.step)) return undefined;
    let cancelled = false;
    const poll = async () => {
      try {
        const result = await apiFetch(`/api/calls/${encodeURIComponent(meta.callId)}`, {
          companyId: meta.companyId || undefined,
          retryOnNetworkError: false
        });
        if (cancelled || !result?.call) return;
        const nextStep = callStatusStep(result.call.status, result.call.transferStatus || result.transfer?.transferStatus);
        const next = {
          ...meta,
          step: nextStep,
          customerName: result.lead?.name || result.customer?.name || meta.customerName || '',
          phone: result.call.userPhoneNumber || meta.phone || '',
          startedAt: result.call.startedAt || meta.startedAt || ''
        };
        setCall(result.call);
        setPollError('');
        saveActiveCallMeta(next);
      } catch (error) {
        if (!cancelled) setPollError(error?.status === 403 || error?.status === 404
          ? 'This workspace can no longer access the call record.'
          : 'Call status will retry automatically.');
      }
    };
    poll();
    const timer = setInterval(poll, 5000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [meta?.callId, meta?.companyId, meta?.step, onCallPage]);

  useEffect(() => {
    if (!isConnected || !connectedAt) {
      setElapsed(null);
      return undefined;
    }
    const started = new Date(connectedAt).getTime();
    if (!Number.isFinite(started)) return undefined;
    const update = () => setElapsed(Math.max(0, Math.floor((Date.now() - started) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [isConnected, connectedAt]);

  const label = useMemo(() => STEP_LABELS[step] || 'Call in progress', [step]);
  if (!meta?.callId || onCallPage) return null;

  const phone = meta.phone ? (isSalesExec ? maskPhoneDisplay(meta.phone) : meta.phone) : '';
  const openOriginalCall = () => {
    if (meta.companyId && meta.companyId !== getActiveCompanyId()) {
      setActiveCompanyId(meta.companyId);
      window.location.assign('/outbound');
      return;
    }
    navigate('/outbound');
  };
  const dismiss = () => {
    saveActiveCallMeta(null);
    setCall(null);
  };

  return (
    <aside className="fixed bottom-3 right-3 z-40 w-[min(94vw,360px)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900 sm:bottom-5 sm:right-5" aria-live="polite" aria-label="Ongoing call">
      <div className="flex items-center gap-2.5 px-3.5 py-3">
        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${TERMINAL_STEPS.has(step) ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-200' : 'bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300'}`}><PhoneCall className="h-4 w-4" /></span>
        <button type="button" onClick={openOriginalCall} className="min-w-0 flex-1 text-left" aria-label={`Open call for ${meta.customerName || 'customer'} in ${meta.companyName || 'original company'}`}>
          <span className="block truncate text-xs font-semibold text-slate-900 dark:text-white">{meta.customerName || 'Customer call'}</span>
          <span className="mt-0.5 block truncate text-[10px] text-slate-500">{meta.companyName || 'Company'} · {label}{phone ? ` · ${phone}` : ''}</span>
        </button>
        <button type="button" onClick={() => setExpanded((value) => !value)} aria-label={expanded ? 'Minimize call panel' : 'Expand call panel'} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">{expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}</button>
        {TERMINAL_STEPS.has(step) && <button type="button" onClick={dismiss} aria-label="Dismiss completed call" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>}
      </div>
      {expanded && <div className="border-t border-slate-100 px-3.5 pb-3.5 pt-3 dark:border-slate-800">
        <div className="grid grid-cols-2 gap-2 text-[10px]">
          <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-800/70"><span className="block text-slate-500">AI agent</span><span className="mt-0.5 block truncate font-semibold text-slate-800 dark:text-slate-100">{meta.agentName || 'Company agent'}</span></div>
          <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-800/70"><span className="block text-slate-500">Duration</span><span className="mt-0.5 block font-semibold text-slate-800 dark:text-slate-100">{elapsed == null ? '—' : formatHumanDuration(elapsed)}</span></div>
        </div>
        {pollError && <p className="mt-2 text-[10px] text-amber-700 dark:text-amber-300">{pollError}</p>}
        <button type="button" onClick={openOriginalCall} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-teal-600 px-3 py-2 text-xs font-semibold text-white hover:bg-teal-700"><Phone className="h-3.5 w-3.5" />{TERMINAL_STEPS.has(step) ? 'Review call' : 'Open call workspace'}</button>
        {call?.transcriptText && <p className="mt-2 line-clamp-2 text-[10px] text-slate-500">Live transcript is available in the call workspace.</p>}
      </div>}
    </aside>
  );
}
