import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CalendarCheck, CheckCircle2, Clock3, Phone, PhoneIncoming, PhoneOutgoing, Plus, RotateCw, UserRoundCheck } from 'lucide-react';
import {
  Button,
  DateRangeBar,
  FriendlyErrorNotice,
  KpiCard,
  PageHeader,
  SkeletonKpiGrid,
  StatusNotice
} from '../components/UI.jsx';
import AgentReadinessCard from '../components/dashboard/AgentReadinessCard.jsx';
import CallPerformanceCharts from '../components/dashboard/CallPerformanceCharts.jsx';
import NeedsAttentionSection from '../components/dashboard/NeedsAttentionSection.jsx';
import RecentCallsTable from '../components/dashboard/RecentCallsTable.jsx';
import { apiFetch } from '../lib/api.js';
import { formatHumanDuration, humanizeError } from '../lib/friendlyErrors.js';

function MiniMetric({ label, value, icon: Icon, onClick }) {
  const Tag = onClick ? 'button' : 'div';
  return <Tag type={onClick ? 'button' : undefined} onClick={onClick} className={`flex min-w-0 items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-3 py-3 text-left dark:border-slate-800 dark:bg-slate-900/80 ${onClick ? 'transition hover:border-teal-300 hover:bg-teal-50/30 dark:hover:border-teal-800 dark:hover:bg-slate-800' : ''}`}><span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-300"><Icon className="h-4 w-4" /></span><span className="min-w-0"><span className="block truncate text-[10px] font-medium text-slate-500">{label}</span><span className="mt-0.5 block truncate text-sm font-semibold tracking-tight text-slate-900 dark:text-white">{value}</span></span></Tag>;
}

export default function OverviewPage({ health, telephonyStatus, notifications, onRefreshNotifications, uiMode = 'simple', user, company = null }) {
  const navigate = useNavigate();
  const role = user?.role || 'agent';
  const canManage = role === 'admin' || role === 'manager';
  const activeCompanyId = company?.companyId || '';
  const activeCompanyIdRef = useRef(activeCompanyId);
  activeCompanyIdRef.current = activeCompanyId;
  const previousCompanyIdRef = useRef(activeCompanyId);
  const [data, setData] = useState(null);
  const [dataCompanyId, setDataCompanyId] = useState('');
  const [campaigns, setCampaigns] = useState(null);
  const [campaignsCompanyId, setCampaignsCompanyId] = useState('');
  const [requestCompanyId, setRequestCompanyId] = useState(activeCompanyId);
  const [errorCompanyId, setErrorCompanyId] = useState('');
  const [dateFilter, setDateFilter] = useState({ preset: 'all', dateFrom: '', dateTo: '' });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(null);
  const overviewAbortRef = useRef(null);
  const campaignsAbortRef = useRef(null);

  const load = useCallback(async (range = dateFilter) => {
    overviewAbortRef.current?.abort();
    const controller = new AbortController();
    overviewAbortRef.current = controller;
    setBusy(true);
    setError(null);
    setRequestCompanyId(activeCompanyId);
    try {
      const qs = new URLSearchParams();
      if (range.preset && range.preset !== 'all') qs.set('preset', range.preset);
      if (range.dateFrom) qs.set('dateFrom', range.dateFrom);
      if (range.dateTo) qs.set('dateTo', range.dateTo);
      const response = await apiFetch(`/api/analytics/overview?${qs.toString()}`, {
        companyId: activeCompanyId || undefined,
        signal: controller.signal
      });
      if (controller.signal.aborted || activeCompanyIdRef.current !== activeCompanyId) return;
      setData(response);
      setDataCompanyId(activeCompanyId);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (activeCompanyIdRef.current === activeCompanyId) {
        setError(humanizeError(err));
        setErrorCompanyId(activeCompanyId);
      }
    } finally {
      if (!controller.signal.aborted && activeCompanyIdRef.current === activeCompanyId) setBusy(false);
    }
  }, [dateFilter, activeCompanyId]);

  const loadCampaigns = useCallback(async () => {
    campaignsAbortRef.current?.abort();
    const controller = new AbortController();
    campaignsAbortRef.current = controller;
    try {
      const response = await apiFetch('/api/campaigns', {
        companyId: activeCompanyId || undefined,
        signal: controller.signal
      });
      if (controller.signal.aborted || activeCompanyIdRef.current !== activeCompanyId) return;
      setCampaigns(response.campaigns || []);
      setCampaignsCompanyId(activeCompanyId);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (activeCompanyIdRef.current === activeCompanyId) {
        setCampaigns(null);
        setCampaignsCompanyId(activeCompanyId);
      }
    }
  }, [activeCompanyId]);

  useEffect(() => {
    if (previousCompanyIdRef.current !== activeCompanyId) {
      previousCompanyIdRef.current = activeCompanyId;
      setData(null);
      setCampaigns(null);
    }
    load(dateFilter);
    loadCampaigns();
    const interval = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      load(dateFilter);
      loadCampaigns();
    }, 45_000);
    const onFocus = () => { load(dateFilter); loadCampaigns(); };
    window.addEventListener('focus', onFocus);
    return () => {
      overviewAbortRef.current?.abort();
      campaignsAbortRef.current?.abort();
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [dateFilter, load, loadCampaigns, activeCompanyId]);

  const handleAttentionUpdated = async () => {
    await Promise.all([load(dateFilter), loadCampaigns(), onRefreshNotifications?.()]);
  };

  const visibleData = dataCompanyId === activeCompanyId ? data : null;
  const visibleCampaigns = campaignsCompanyId === activeCompanyId ? campaigns : null;
  const visibleError = errorCompanyId === activeCompanyId ? error : null;
  const loadingOverview = busy || requestCompanyId !== activeCompanyId;
  const metrics = visibleData?.liveOnly || visibleData?.combined;
  const totalCalls = metrics?.totalCalls ?? 0;
  const campaignCount = visibleCampaigns?.filter((campaign) => ['running', 'scheduled'].includes(campaign.status)).length;
  const dbOffline = Boolean(health && (health.dbMode !== 'mongodb' || health.dbVerified === false || health.dbPingOk === false || health.dbWriteReadVerified === false));
  const providerUnavailable = Boolean(health && !telephonyStatus?.outboundReady);

  return (
    <div className="space-y-4 sm:space-y-5">
      <PageHeader
        eyebrow={company?.profile?.industry || company?.name || 'Workspace overview'}
        title="Overview"
        subtitle="Calls, customer interest, and the next actions for your team."
        actions={
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <DateRangeBar preset={dateFilter.preset} dateFrom={dateFilter.dateFrom} dateTo={dateFilter.dateTo} onChange={setDateFilter} className="max-w-full" />
            <Button variant="primary" onClick={() => navigate('/outbound')}><Phone className="h-3.5 w-3.5" />Make a Call</Button>
            {canManage && <Button variant="secondary" onClick={() => navigate('/campaigns?action=new')}><Plus className="h-3.5 w-3.5" /><span className="hidden sm:inline">Create Campaign</span><span className="sm:hidden">Campaign</span></Button>}
          </div>
        }
      />

      {visibleError && <FriendlyErrorNotice error={visibleError} showAdvanced={uiMode === 'advanced'} onDismiss={() => setError(null)} />}
      {!loadingOverview && !visibleData && visibleError && <StatusNotice type="error" title="Workspace metrics are unavailable">
        The company-scoped analytics request failed. No zero values are shown as if they were verified.
        <Button variant="secondary" className="ml-3 mt-2" onClick={() => load(dateFilter)}><RotateCw className="h-3.5 w-3.5" />Retry</Button>
      </StatusNotice>}
      {dbOffline && <StatusNotice type="error" title="Verified customer database is unavailable">{health?.dbReason || 'The app is using local fallback storage. Live calling is blocked until MongoDB is verified.'}{health?.dbActionHint ? ` ${health.dbActionHint}` : ''}</StatusNotice>}
      {!dbOffline && providerUnavailable && <StatusNotice type="warning" title="Outbound calling is not ready">{telephonyStatus?.lastError || 'The voice provider has not completed live verification. Check Integrations before placing calls.'}</StatusNotice>}

      {loadingOverview && !visibleData ? <SkeletonKpiGrid count={4} /> : visibleData ? (
        <section aria-label="Primary business metrics" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard label="Total calls" value={totalCalls} hint={`${metrics?.uniqueCustomersCalled ?? 0} unique customers`} tooltip="Incoming and outgoing telecom calls in the selected date range." icon={Phone} tone="violet" onClick={() => navigate('/calls')} />
          <KpiCard label="Connected calls" value={metrics?.answeredCalls ?? 0} hint={`${metrics?.callSuccessRatePct ?? 0}% completion rate`} tooltip="Calls that reached a customer. Completion rate is calculated separately from provider connection status." icon={CheckCircle2} tone="emerald" onClick={() => navigate('/calls?status=completed')} />
          <KpiCard label="Interested leads" value={metrics?.interestedCustomers ?? 0} hint={`${metrics?.hotLeads ?? 0} high-intent leads`} tooltip="Customers classified as interested after a conversation." icon={UserRoundCheck} tone="violet" onClick={() => navigate('/leads?category=interested')} />
          <KpiCard label="Pending follow-ups" value={metrics?.followupsNeeded ?? 0} hint={`${metrics?.overdueFollowupTasks ?? 0} overdue`} tooltip="Open callbacks and follow-up tasks in this workspace." icon={Clock3} tone="amber" onClick={() => navigate('/followups')} />
        </section>
      ) : null}

      {visibleData && <section aria-label="Call and appointment metrics" className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">
        <MiniMetric label="Incoming calls" value={metrics?.totalInboundCalls ?? 0} icon={PhoneIncoming} onClick={() => navigate('/calls?direction=inbound')} />
        <MiniMetric label="Outgoing calls" value={metrics?.totalOutboundCalls ?? 0} icon={PhoneOutgoing} onClick={() => navigate('/calls?direction=outbound')} />
        <MiniMetric label="Completion rate" value={`${metrics?.callSuccessRatePct ?? 0}%`} icon={CheckCircle2} />
        <MiniMetric label="Average duration" value={formatHumanDuration(metrics?.avgCallDurationSeconds ?? 0)} icon={Clock3} />
        <MiniMetric label="Appointments" value={metrics?.siteVisitsConfirmed ?? 0} icon={CalendarCheck} onClick={() => navigate('/appointments?tab=confirmed')} />
        <MiniMetric label="Active campaigns" value={campaignCount == null ? '—' : campaignCount} icon={Plus} onClick={() => navigate('/campaigns')} />
      </section>}

      <section aria-label="Workspace actions and AI agent" className="grid grid-cols-1 items-start gap-3 xl:grid-cols-[minmax(0,1.45fr)_minmax(320px,.85fr)]">
        <NeedsAttentionSection items={notifications?.notifications || []} onActionComplete={handleAttentionUpdated} />
        <AgentReadinessCard company={company} health={health} telephonyStatus={telephonyStatus} />
      </section>

      {visibleData && <CallPerformanceCharts data={visibleData} metrics={metrics} />}
      <RecentCallsTable user={user} uiMode={uiMode} company={company} />

    </div>
  );
}
