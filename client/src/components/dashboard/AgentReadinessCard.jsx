import { useEffect, useState } from 'react';
import { AudioLines, CheckCircle2, CircleHelp, Mic2, Settings2, Sparkles, Volume2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Card } from '../UI.jsx';
import { apiFetch } from '../../lib/api.js';

function databaseReady(health) {
  return health?.dbMode === 'mongodb'
    && health?.dbVerified !== false
    && health?.dbPingOk !== false
    && health?.dbWriteReadVerified !== false;
}

export default function AgentReadinessCard({ company, health, telephonyStatus }) {
  const navigate = useNavigate();
  const [scripts, setScripts] = useState(null);
  const [scriptError, setScriptError] = useState(false);
  const accountCalling = telephonyStatus?.providerAccountMode === 'customer_account';

  useEffect(() => {
    let current = true;
    setScripts(null);
    setScriptError(false);
    if (!company?.companyId || accountCalling) return () => { current = false; };
    apiFetch(`/api/companies/${company.companyId}/scripts`)
      .then((data) => { if (current) setScripts(data); })
      .catch(() => { if (current) setScriptError(true); });
    return () => { current = false; };
  }, [company?.companyId, accountCalling]);

  const approved = scripts?.versions?.find((version) => version.versionId === scripts?.approved) || null;
  const current = telephonyStatus?.publishedCompanyScript;
  const publishedVersion = accountCalling ? current?.appVersion : (approved?.sarvamAppVersion || approved?.appVersion);
  const providerReady = Boolean(databaseReady(health) && telephonyStatus?.outboundReady);
  const isLive = Boolean((accountCalling || company?.isLive) && providerReady && publishedVersion);
  const language = current?.language || company?.profile?.preferredLanguage || company?.profile?.voice?.language || 'Not set';
  const voice = current?.voice || company?.profile?.voice?.speaker || company?.profile?.voice?.name || 'Provider default';
  const phone = accountCalling || company?.isLive
    ? telephonyStatus?.agentPhoneNumber || 'Not configured'
    : 'Not on the phone line';
  const scriptLabel = scriptError
    ? 'Status unavailable'
    : isLive
      ? `Published · v${publishedVersion}`
      : publishedVersion
        ? 'Published · not active'
        : approved
          ? 'Approved · not published'
          : scripts || accountCalling
            ? 'Draft only'
            : 'Checking…';

  return (
    <Card className="overflow-hidden">
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-3.5 dark:border-slate-800">
        <div className="flex items-center gap-2.5"><span className="grid h-9 w-9 place-items-center rounded-xl bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300"><AudioLines className="h-4 w-4" /></span><div><h2 className="text-xs font-semibold text-slate-900 dark:text-white">AI voice agent</h2><p className="mt-0.5 max-w-[180px] truncate text-[10px] text-slate-500">{company?.name || 'Company workspace'}</p></div></div>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[9px] font-semibold ${isLive ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300' : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200'}`}><span className={`h-1.5 w-1.5 rounded-full ${isLive ? 'bg-emerald-500' : 'bg-amber-500'}`} />{isLive ? 'Ready' : 'Not ready'}</span>
      </div>

      <div className="space-y-2.5 px-4 py-3.5">
        <div className="flex items-center justify-between gap-2"><span className="text-[11px] text-slate-500">Agent</span><span className="max-w-[65%] truncate text-[11px] font-semibold text-slate-800 dark:text-slate-100">{company?.agentName || 'Not configured'}</span></div>
        <div className="flex items-center justify-between gap-2"><span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500"><Mic2 className="h-3.5 w-3.5" />Voice</span><span className="max-w-[65%] truncate text-[11px] font-medium text-slate-700 dark:text-slate-200">{voice}</span></div>
        <div className="flex items-center justify-between gap-2"><span className="text-[11px] text-slate-500">Language</span><span className="max-w-[65%] truncate text-[11px] font-medium capitalize text-slate-700 dark:text-slate-200">{language}</span></div>
        <div className="flex items-center justify-between gap-2"><span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500"><CheckCircle2 className="h-3.5 w-3.5" />Script</span><span className={`max-w-[65%] truncate text-right text-[10px] font-semibold ${isLive ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-600 dark:text-slate-300'}`}>{scriptLabel}</span></div>
        <div className="flex items-center justify-between gap-2"><span className="text-[11px] text-slate-500">Calling number</span><span className="text-[11px] font-medium text-slate-700 dark:text-slate-200">{phone}</span></div>
        {!providerReady && <div className="flex items-start gap-2 rounded-xl bg-amber-50 px-2.5 py-2 text-[10px] leading-relaxed text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"><CircleHelp className="mt-0.5 h-3.5 w-3.5 shrink-0" />{!databaseReady(health) ? 'Verified database storage is unavailable. Outbound calls are blocked.' : telephonyStatus?.lastError || 'Verify the calling provider before placing live calls.'}</div>}
      </div>

      <div className="grid grid-cols-3 gap-1.5 border-t border-slate-100 px-3 py-3 dark:border-slate-800">
        <button type="button" onClick={() => navigate('/agents?test=1')} className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 px-2 py-2 text-[10px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"><Sparkles className="h-3 w-3" />Test agent</button>
        <button type="button" onClick={() => navigate('/agents?tab=business')} className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 px-2 py-2 text-[10px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"><Settings2 className="h-3 w-3" />Configure</button>
        <button type="button" onClick={() => navigate('/agents?tab=voice')} className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 px-2 py-2 text-[10px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"><Volume2 className="h-3 w-3" />Preview</button>
      </div>
    </Card>
  );
}
