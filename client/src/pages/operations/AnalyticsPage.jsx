import { useCallback, useEffect, useRef, useState } from 'react';
import { BarChart3, Download, Info, RefreshCw } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import {
  Card,
  CardHeader,
  DateRangeBar,
  EmptyState,
  FriendlyErrorNotice,
  KpiCard,
  LoadingState,
  PageHeader,
  StatusNotice
} from '../../components/UI.jsx';
import { apiFetch, apiRawFetch } from '../../lib/api.js';
import { formatHumanDuration, formatLeadStatusLabel, humanizeError } from '../../lib/friendlyErrors.js';

export default function AnalyticsPage({ uiMode = 'simple', user, company = null }) {
  const role = user?.role || 'agent';
  const canExport = role === 'admin' || role === 'manager' || ['owner', 'company_admin', 'manager'].includes(company?.accessRole);
  const activeCompanyId = company?.companyId || '';
  const activeCompanyIdRef = useRef(activeCompanyId);
  activeCompanyIdRef.current = activeCompanyId;
  const previousCompanyIdRef = useRef(activeCompanyId);

  const [data, setData] = useState(null);
  const [usage, setUsage] = useState(null);
  const [reportTab, setReportTab] = useState('overview');
  const [reportFilters, setReportFilters] = useState({ direction: '', agentId: '', campaignId: '' });
  const [dateFilter, setDateFilter] = useState({ preset: 'all', dateFrom: '', dateTo: '' });
  const [busy, setBusy] = useState(true);
  const [errorObj, setErrorObj] = useState(null);

  const abortRef = useRef(null);

  const load = useCallback(async (range = dateFilter) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setErrorObj(null);
    try {
      const qs = new URLSearchParams();
      if (range.preset && range.preset !== 'all') qs.set('preset', range.preset);
      if (range.dateFrom) qs.set('dateFrom', range.dateFrom);
      if (range.dateTo) qs.set('dateTo', range.dateTo);
      if (reportFilters.direction) qs.set('direction', reportFilters.direction);
      if (reportFilters.agentId) qs.set('agentId', reportFilters.agentId);
      if (reportFilters.campaignId) qs.set('campaignId', reportFilters.campaignId);
      const [res, usageRes] = await Promise.all([
        apiFetch(`/api/analytics/overview?${qs.toString()}`, {
          companyId: activeCompanyId || undefined,
          signal: controller.signal
        }),
        activeCompanyId
          ? apiFetch(`/api/companies/${activeCompanyId}/usage`, { companyId: activeCompanyId, signal: controller.signal }).catch(() => null)
          : Promise.resolve(null)
      ]);
      if (controller.signal.aborted || activeCompanyIdRef.current !== activeCompanyId) return;
      setData(res);
      setUsage(usageRes?.usage || null);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (activeCompanyIdRef.current === activeCompanyId) setErrorObj(humanizeError(err));
    } finally {
      if (!controller.signal.aborted && activeCompanyIdRef.current === activeCompanyId) setBusy(false);
    }
  }, [dateFilter, reportFilters, activeCompanyId]);

  useEffect(() => {
    if (previousCompanyIdRef.current !== activeCompanyId) {
      previousCompanyIdRef.current = activeCompanyId;
      setData(null);
      setUsage(null);
      setReportFilters((current) => ({ ...current, agentId: '', campaignId: '' }));
    }
    load(dateFilter);
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      load(dateFilter);
    }, 25_000);
    const onFocus = () => load(dateFilter);
    window.addEventListener('focus', onFocus);
    return () => {
      abortRef.current?.abort();
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [dateFilter, load, activeCompanyId]);

  const handleExportLeadsCsv = async () => {
    try {
      const qs = new URLSearchParams();
      if (dateFilter.preset && dateFilter.preset !== 'all') qs.set('preset', dateFilter.preset);
      if (dateFilter.dateFrom) qs.set('dateFrom', dateFilter.dateFrom);
      if (dateFilter.dateTo) qs.set('dateTo', dateFilter.dateTo);
      if (reportFilters.direction) qs.set('direction', reportFilters.direction);
      const query = qs.toString() ? `?${qs.toString()}` : '';
      const res = await apiRawFetch(`/api/leads/export${query}`, { companyId: activeCompanyId || undefined });
      if (!res.ok) throw new Error('Permission required or export failed.');
      const csv = await res.text();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `report-${dateFilter.preset || 'all'}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorObj(humanizeError(err));
    }
  };

  if (busy && !data) return <LoadingState label="Generating Calling Studio performance report..." />;

  const m = data?.combined || {};
  const interestData = (data?.contactedInterestBreakdown?.length
    ? data.contactedInterestBreakdown
    : (data?.leadInterestBreakdown || [])
  ).map((r) => ({
    label: r.label || formatLeadStatusLabel(r.name),
    Customers: r.count ?? r.value ?? 0
  }));
  const volumeData = (data?.dailyCallVolume || []).map((r) => ({
    date: r.date,
    Incoming: r.inbound,
    Outgoing: r.outbound
  }));
  const campaignData = (data?.campaignPerformance || []).map((c) => ({
    name: c.name,
    Completed: c.completed,
    Interested: c.hotLeads
  }));
  const callOutcomes = [
    ['Connected', m.aiConversationsCompleted ?? 0],
    ['Missed / no answer', m.noAnswerCalls ?? 0],
    ['Busy', m.busyCalls ?? 0],
    ['Failed', m.failedCalls ?? 0]
  ];
  const reportTabs = [
    ['overview', 'Overview'],
    ['calls', 'Call Analytics'],
    ['leads', 'Lead Analytics'],
    ['campaigns', 'Campaign Analytics'],
    ['agents', 'Agent Performance'],
    ['usage', 'Usage Analytics']
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Performance & Conversion"
        title="Reports & Performance"
        subtitle="Consistent phone call metrics, customer interest breakdown, and campaign outcomes."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <DateRangeBar
              preset={dateFilter.preset}
              dateFrom={dateFilter.dateFrom}
              dateTo={dateFilter.dateTo}
              onChange={setDateFilter}
            />
            <button
              type="button"
              onClick={() => load(dateFilter)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} /> Refresh
            </button>
            {canExport && (
              <button
                type="button"
                onClick={handleExportLeadsCsv}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold"
              >
                <Download className="w-3.5 h-3.5" /> Export Leads CSV
              </button>
            )}
          </div>
        }
      />

      <div className="flex flex-col gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Report sections">
          {reportTabs.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={reportTab === id} onClick={() => setReportTab(id)} className={`rounded-xl px-3 py-2 text-xs font-semibold transition ${reportTab === id ? 'bg-teal-600 text-white' : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}>
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Filters</span>
          <select aria-label="Filter by call direction" className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11px] dark:border-slate-700 dark:bg-slate-900" value={reportFilters.direction} onChange={(event) => setReportFilters((f) => ({ ...f, direction: event.target.value }))}>
            <option value="">All directions</option><option value="inbound">Inbound</option><option value="outbound">Outbound</option>
          </select>
          <select aria-label="Filter by agent" className="max-w-48 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11px] dark:border-slate-700 dark:bg-slate-900" value={reportFilters.agentId} onChange={(event) => setReportFilters((f) => ({ ...f, agentId: event.target.value }))}>
            <option value="">All agents</option>{(data?.agentOptions || []).map((agent) => <option key={agent.agentId} value={agent.agentId}>{agent.name}</option>)}
          </select>
          <select aria-label="Filter by campaign" className="max-w-52 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11px] dark:border-slate-700 dark:bg-slate-900" value={reportFilters.campaignId} onChange={(event) => setReportFilters((f) => ({ ...f, campaignId: event.target.value }))}>
            <option value="">All campaigns</option>{(data?.campaignOptions || []).map((campaign) => <option key={campaign.campaignId} value={campaign.campaignId}>{campaign.name}</option>)}
          </select>
          {Object.values(reportFilters).some(Boolean) && <button type="button" onClick={() => setReportFilters({ direction: '', agentId: '', campaignId: '' })} className="rounded-lg px-2.5 py-2 text-[11px] font-semibold text-teal-700 hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-teal-950/40">Clear filters</button>}
        </div>
      </div>

      {errorObj && <FriendlyErrorNotice error={errorObj} showAdvanced={uiMode === 'advanced'} onDismiss={() => setErrorObj(null)} />}

      <StatusNotice type="info" title="How These Numbers Are Calculated">
        Phone KPIs use recorded incoming and outgoing calls in this workspace. Average conversation duration includes only calls with a recorded audio duration greater than zero.
      </StatusNotice>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard label="Total Phone Calls" value={m.totalCalls ?? 0} hint={`${m.totalInboundCalls ?? 0} Incoming · ${m.totalOutboundCalls ?? 0} Outgoing`} />
        <KpiCard label="Call Completion Rate" value={`${m.callSuccessRatePct ?? 0}%`} hint={`${m.aiConversationsCompleted ?? 0} completed · ${m.unsuccessfulCalls ?? 0} unsuccessful`} />
        <KpiCard label="Avg Conversation Length" value={formatHumanDuration(m.avgCallDurationSeconds ?? 0)} hint={`${m.answeredCallsWithDurationCount ?? 0} connected calls with duration`} />
        {uiMode === 'advanced' ? (
          <KpiCard
            label="Estimated AI Cost"
            value={`$${m.estimatedApiUsageUsd ?? 0} (Estimated)`}
            hint="Estimate only — check Sarvam bill"
            tooltip="Estimated model token cost from local logs. Not an official telecom/Sarvam invoice."
            icon={Info}
          />
        ) : (
          <KpiCard
            label="Interested Customers"
            value={m.interestedCustomers ?? 0}
            hint={`${m.hotLeads ?? 0} Hot Leads · ${m.siteVisitsConfirmed ?? 0} confirmed appointments`}
          />
        )}
      </div>

      {(reportTab === 'overview' || reportTab === 'calls') && <Card>
          <CardHeader title="Daily Call Volume (IST)" subtitle="Incoming vs Outgoing calls on the configured number" />
          <div className="p-4 h-72">
            {volumeData.length === 0 ? (
              <EmptyState icon={BarChart3} title="No phone calls in selected range" description="Adjust the date filter above to inspect earlier calling activity." />
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={volumeData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="Incoming" fill="#0d9488" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Outgoing" fill="#0284c7" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </Card>}

      {(reportTab === 'overview' || reportTab === 'leads') && <Card>
          <CardHeader title="Customer Interest Stages" subtitle="Qualified leads across Calling Studio pipeline" />
          <div className="p-4 h-72">
            {interestData.length === 0 ? (
              <EmptyState icon={BarChart3} title="No lead data in selected range" description="No qualified leads were created in this period." />
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={interestData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="Customers" fill="#14b8a6" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </Card>}

      {(reportTab === 'overview' || reportTab === 'calls') && (
        <Card>
          <CardHeader title="Call outcomes" subtitle="Counts use real phone calls in the selected range and filters." />
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-4">
            {callOutcomes.map(([label, count]) => <div key={label} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800"><div className="text-[10px] font-medium text-slate-500">{label}</div><div className="mt-1 text-xl font-bold">{count}</div></div>)}
          </div>
        </Card>
      )}

      {(reportTab === 'overview' || reportTab === 'leads') && (
        <Card>
          <CardHeader title="Lead and appointment conversion" subtitle="Unique, real records attributed to this company workspace." />
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-4">
            {[
              ['Interested leads', m.interestedCustomers ?? 0],
              ['Hot leads', m.hotLeads ?? 0],
              ['Qualified leads', (m.hotLeads ?? 0) + (m.warmLeads ?? 0)],
              ['Appointments confirmed', m.siteVisitsConfirmed ?? 0]
            ].map(([label, count]) => <div key={label} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800"><div className="text-[10px] font-medium text-slate-500">{label}</div><div className="mt-1 text-xl font-bold">{count}</div></div>)}
          </div>
        </Card>
      )}

      {(reportTab === 'overview' || reportTab === 'campaigns') && <Card>
        <CardHeader title="Campaign Results Overview" subtitle="Completed outreach vs interested customers generated" />
        <div className="p-4 h-64">
          {campaignData.length === 0 ? (
            <EmptyState title="No campaigns created yet" description="Launch a campaign from the Campaigns tab to see conversion metrics here." />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={campaignData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="Completed" fill="#0284c7" radius={[4, 4, 0, 0]} />
                <Bar dataKey="Interested" fill="#e11d48" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </Card>}

      {(reportTab === 'overview' || reportTab === 'agents') && (
        <Card>
          <CardHeader title="Agent performance" subtitle="Connected calls, completed calls, duration and qualified leads from stored call records." />
          {(data?.agentPerformance || []).length === 0 ? (
            <EmptyState title="No agent call data in this range" description="Agent performance appears after real calls are attributed to an agent." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500 dark:bg-slate-800/60"><tr><th className="px-4 py-3">Agent</th><th className="px-3 py-3">Calls</th><th className="px-3 py-3">Connected</th><th className="px-3 py-3">Completed</th><th className="px-3 py-3">Failed</th><th className="px-3 py-3">Avg duration</th><th className="px-3 py-3">Qualified leads</th></tr></thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{data.agentPerformance.map((agent) => <tr key={agent.agentId}><td className="px-4 py-3 font-semibold">{agent.agentName}</td><td className="px-3 py-3">{agent.calls}</td><td className="px-3 py-3">{agent.connected}</td><td className="px-3 py-3">{agent.completed}</td><td className="px-3 py-3">{agent.failed}</td><td className="px-3 py-3">{formatHumanDuration(agent.averageDurationSeconds)}</td><td className="px-3 py-3">{agent.qualifiedLeads}</td></tr>)}</tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {(reportTab === 'overview' || reportTab === 'usage') && (
        <Card>
          <CardHeader title="Workspace usage" subtitle="Usage values come from the selected company's persisted records." />
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-4">
            {[
              ['Calls this month', usage?.calls?.period ?? 0],
              ['Minutes this month', usage?.calls?.minutesThisPeriod ?? 0],
              ['Customers', usage?.customers ?? 0],
              ['Campaigns', usage?.campaigns ?? 0]
            ].map(([label, count]) => <div key={label} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800"><div className="text-[10px] font-medium text-slate-500">{label}</div><div className="mt-1 text-xl font-bold">{count}</div></div>)}
          </div>
        </Card>
      )}
    </div>
  );
}

