import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Activity, Archive, BarChart3, Ban, CalendarClock, CheckCircle2, Clock3, Download,
  FileUp, FilterX, Gauge, Headphones, History, Layers3, ListFilter, Megaphone,
  Pause, Play, Plus, RefreshCw, Search, ShieldCheck, Sparkles, Timer, TrendingUp,
  Users, XCircle
} from 'lucide-react';
import {
  Card, CardHeader, ConfirmActionModal, EmptyState, FriendlyErrorNotice, LoadingState,
  Modal, PageHeader, StatusNotice, StatusPill
} from '../components/UI.jsx';
import { apiFetch, apiRawFetch } from '../lib/api.js';
import { analyzeSheetMatrix, buildImportRows, parseDelimitedMatrix } from '../lib/sheetImport.js';
import { formatCampaignStatus, formatQueueItemStatus, humanizeError } from '../lib/friendlyErrors.js';

const INPUT = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs text-slate-800 outline-none transition focus:border-teal-500 focus:ring-2 focus:ring-teal-500/10 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';
const LABEL = 'mb-1.5 block text-[11px] font-semibold text-slate-700 dark:text-slate-300';
const STEPS = ['Campaign', 'Audience', 'Agent & script', 'Schedule', 'Review'];
const DETAIL_TABS = ['Overview', 'Contacts', 'Call Queue', 'Results', 'Analytics', 'Activity', 'Settings'];

function statusTone(status) {
  if (status === 'running') return 'emerald';
  if (status === 'scheduled') return 'sky';
  if (status === 'paused') return 'amber';
  if (status === 'completed') return 'teal';
  if (status === 'failed' || status === 'cancelled') return 'rose';
  return 'slate';
}

function displayStatus(status) {
  return status === 'cancelled' ? 'Stopped' : formatCampaignStatus(status || 'draft');
}

function queueTone(status) {
  if (status === 'completed') return 'emerald';
  if (status === 'in_progress') return 'indigo';
  if (status === 'queued') return 'teal';
  if (String(status).startsWith('blocked') || status === 'cancelled' || status === 'failed') return 'rose';
  return 'slate';
}

function fmtDate(value, timeZone = 'Asia/Kolkata') {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(date);
}

function fmtDuration(seconds) {
  const value = Number(seconds || 0);
  if (!value) return '—';
  const mins = Math.floor(value / 60);
  return mins ? `${mins}m ${Math.round(value % 60)}s` : `${Math.round(value)}s`;
}

function scheduleToIso(localValue, timeZone) {
  if (!localValue) return '';
  const [datePart, timePart] = localValue.split('T');
  if (!datePart || !timePart) return '';
  const [year, month, day] = datePart.split('-').map(Number);
  const [hour, minute] = timePart.split(':').map(Number);
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wanted;
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  });
  for (let i = 0; i < 3; i += 1) {
    const parts = Object.fromEntries(format.formatToParts(new Date(guess)).map((part) => [part.type, part.value]));
    const rendered = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute));
    guess += wanted - rendered;
  }
  return new Date(guess).toISOString();
}

function MetricCard({ icon: Icon, label, value, detail, tone = 'teal' }) {
  const colors = {
    teal: 'bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300',
    emerald: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300',
    sky: 'bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300',
    amber: 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300',
    indigo: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300'
  };
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</p>
          <p className="mt-2 text-2xl font-bold tracking-tight text-slate-900 dark:text-white">{value}</p>
          {detail && <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{detail}</p>}
        </div>
        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${colors[tone] || colors.teal}`}><Icon className="h-4 w-4" /></span>
      </div>
    </Card>
  );
}

function ProgressBar({ value = 0 }) {
  const safe = Math.max(0, Math.min(100, Number(value) || 0));
  return (
    <div className="min-w-24">
      <div className="mb-1 flex justify-between text-[10px] text-slate-500"><span>{safe}%</span></div>
      <div className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full bg-teal-500 transition-all" style={{ width: `${safe}%` }} /></div>
    </div>
  );
}

function ChartBars({ rows = [], labelKey = 'label', valueKey = 'value' }) {
  if (!rows.length) return <div className="py-8 text-center text-xs text-slate-400">No recorded activity yet.</div>;
  const max = Math.max(1, ...rows.map((row) => Number(row[valueKey] || 0)));
  return (
    <div className="space-y-3">
      {rows.map((row) => (
        <div key={row[labelKey]} className="grid grid-cols-[minmax(80px,1fr)_3fr_32px] items-center gap-2 text-[11px]">
          <span className="truncate text-slate-600 dark:text-slate-300">{row[labelKey]}</span>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full bg-teal-500" style={{ width: `${Math.max(2, (Number(row[valueKey] || 0) / max) * 100)}%` }} /></div>
          <span className="text-right font-semibold text-slate-700 dark:text-slate-200">{row[valueKey]}</span>
        </div>
      ))}
    </div>
  );
}

export default function CampaignsPage({ uiMode = 'simple', user, company = null }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeCompanyId = company?.companyId || '';
  const companyIdRef = useRef(activeCompanyId);
  const previousCompanyIdRef = useRef(activeCompanyId);
  const loadRequestRef = useRef(0);
  const detailRequestRef = useRef(0);
  const eligibilityRequestRef = useRef(0);
  const loadAbortRef = useRef(null);
  const detailAbortRef = useRef(null);
  companyIdRef.current = activeCompanyId;
  const role = user?.role || 'agent';
  const canManage = role === 'admin' || role === 'manager' || ['owner', 'company_admin', 'manager'].includes(company?.accessRole);

  const [campaigns, setCampaigns] = useState([]);
  const [leads, setLeads] = useState([]);
  const [config, setConfig] = useState(null);
  const [selectedCampaignId, setSelectedCampaignId] = useState('');
  const [detailData, setDetailData] = useState(null);
  const [queueItems, setQueueItems] = useState([]);
  const [results, setResults] = useState([]);
  const [analytics, setAnalytics] = useState(null);
  const [activity, setActivity] = useState([]);
  const [detailTab, setDetailTab] = useState('Overview');
  const [resultSearch, setResultSearch] = useState('');
  const [resultStatus, setResultStatus] = useState('');
  const [resultSummary, setResultSummary] = useState(null);
  const [busy, setBusy] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const [errorObj, setErrorObj] = useState(null);

  const [filters, setFilters] = useState({ search: '', status: '', agentId: '', dateFrom: '', dateTo: '', includeArchived: false });
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState(1);
  const [segment, setSegment] = useState('all');
  const [leadSearch, setLeadSearch] = useState('');
  const [eligibility, setEligibility] = useState(null);
  const [eligibilityBusy, setEligibilityBusy] = useState(false);
  const [csvUploading, setCsvUploading] = useState(false);
  const [csvMessage, setCsvMessage] = useState('');
  const [launchConfirmed, setLaunchConfirmed] = useState(false);
  const [pendingWizardAction, setPendingWizardAction] = useState('');
  const [launchTarget, setLaunchTarget] = useState(null);
  const [stopTarget, setStopTarget] = useState(null);
  const [archiveTarget, setArchiveTarget] = useState(null);
  const [form, setForm] = useState({
    name: '', objective: '', purpose: '', serviceName: '', templateId: '', agentId: '', scriptVersionId: '',
    language: 'hi-IN', leadIds: [], callingHoursStart: '09:30', callingHoursEnd: '19:00',
    timezone: company?.profile?.timezone || 'Asia/Kolkata', maxConcurrentCalls: 2, maxRetries: 2,
    retryDelayMinutes: 30, requireExplicitConsent: true, respectDnd: true, scheduledAt: ''
  });

  const loadDetails = async (campaignId, tab = detailTab) => {
    if (!campaignId) return;
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;
    const requestId = ++detailRequestRef.current;
    const requestCompanyId = companyIdRef.current;
    try {
      if (tab === 'Results') { setResults([]); setResultSummary(null); }
      if (tab === 'Analytics') setAnalytics(null);
      if (tab === 'Activity') setActivity([]);
      const detail = await apiFetch(`/api/campaigns/${campaignId}`, { companyId: requestCompanyId || undefined, signal: controller.signal });
      if (controller.signal.aborted || companyIdRef.current !== requestCompanyId || detailRequestRef.current !== requestId) return;
      setDetailData(detail);
      setQueueItems(detail.items || []);
      if (tab === 'Results') {
        const res = await apiFetch(`/api/campaigns/${campaignId}/results?limit=200&q=${encodeURIComponent(resultSearch)}&status=${encodeURIComponent(resultStatus)}`, { companyId: requestCompanyId || undefined, signal: controller.signal });
        if (!controller.signal.aborted && companyIdRef.current === requestCompanyId && detailRequestRef.current === requestId) { setResults(res.rows || []); setResultSummary(res.summary || null); }
      } else if (tab === 'Analytics') {
        const res = await apiFetch(`/api/campaigns/${campaignId}/analytics`, { companyId: requestCompanyId || undefined, signal: controller.signal });
        if (!controller.signal.aborted && companyIdRef.current === requestCompanyId && detailRequestRef.current === requestId) setAnalytics(res);
      } else if (tab === 'Activity') {
        const res = await apiFetch(`/api/campaigns/${campaignId}/activity`, { companyId: requestCompanyId || undefined, signal: controller.signal });
        if (!controller.signal.aborted && companyIdRef.current === requestCompanyId && detailRequestRef.current === requestId) setActivity(res.activity || []);
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (companyIdRef.current === requestCompanyId && detailRequestRef.current === requestId) setErrorObj(humanizeError(err));
    }
  };

  const loadAll = async ({ resetSelection = false, showLoader = false } = {}) => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const requestId = ++loadRequestRef.current;
    const requestCompanyId = activeCompanyId;
    if (showLoader) setBusy(true);
    setErrorObj(null);
    try {
      const [campaignRes, leadRes, configRes] = await Promise.all([
        apiFetch(`/api/campaigns${filters.includeArchived ? '?includeArchived=true' : ''}`, { companyId: requestCompanyId || undefined, signal: controller.signal }),
        apiFetch('/api/leads', { companyId: requestCompanyId || undefined, signal: controller.signal }),
        apiFetch('/api/campaigns/config', { companyId: requestCompanyId || undefined, signal: controller.signal })
      ]);
      if (controller.signal.aborted || companyIdRef.current !== requestCompanyId || loadRequestRef.current !== requestId) return;
      const list = campaignRes.campaigns || [];
      setCampaigns(list);
      setLeads(leadRes.leads || []);
      setConfig(configRes);
      setForm((prev) => ({
        ...prev,
        agentId: prev.agentId && configRes.agents?.some((agent) => agent.agentId === prev.agentId) ? prev.agentId : (configRes.agents?.find((agent) => agent.isDefault) || configRes.agents?.[0])?.agentId || '',
        scriptVersionId: configRes.approvedScript?.versionId || '',
        timezone: company?.profile?.timezone || 'Asia/Kolkata'
      }));
      const targetId = !resetSelection && list.some((item) => item.campaignId === selectedCampaignId)
        ? selectedCampaignId
        : list[0]?.campaignId || '';
      setSelectedCampaignId(targetId);
      if (targetId) await loadDetails(targetId, detailTab);
      else { setDetailData(null); setQueueItems([]); setResults([]); }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (companyIdRef.current === requestCompanyId && loadRequestRef.current === requestId) setErrorObj(humanizeError(err));
    } finally {
      if (showLoader && !controller.signal.aborted && companyIdRef.current === requestCompanyId && loadRequestRef.current === requestId) setBusy(false);
    }
  };

  useEffect(() => {
    const changed = previousCompanyIdRef.current !== activeCompanyId;
    previousCompanyIdRef.current = activeCompanyId;
    if (changed) {
      loadAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      loadRequestRef.current += 1;
      detailRequestRef.current += 1;
      eligibilityRequestRef.current += 1;
      setCampaigns([]); setLeads([]); setConfig(null); setSelectedCampaignId(''); setDetailData(null);
      setQueueItems([]); setResults([]); setAnalytics(null); setActivity([]); setWizardOpen(false);
      setForm((prev) => ({ ...prev, leadIds: [], agentId: '', scriptVersionId: '' }));
      setFilters((prev) => ({ ...prev, agentId: '' }));
    }
    loadAll({ resetSelection: changed, showLoader: true });
    return () => {
      loadAbortRef.current?.abort();
      detailAbortRef.current?.abort();
    };
    // Company ID is the tenant boundary for every page dataset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCompanyId]);

  useEffect(() => {
    if (searchParams.get('action') !== 'new' || !canManage) return;
    setWizardStep(1); setWizardOpen(true);
    const next = new URLSearchParams(searchParams); next.delete('action'); setSearchParams(next, { replace: true });
  }, [canManage, searchParams, setSearchParams]);

  const hasRunningCampaign = campaigns.some((campaign) => campaign.status === 'running');
  useEffect(() => {
    if (!hasRunningCampaign) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') loadAll({ showLoader: false });
    }, 8000);
    return () => clearInterval(timer);
    // Poll only while there is genuine running queue state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasRunningCampaign, activeCompanyId, selectedCampaignId, detailTab, filters.includeArchived]);

  useEffect(() => {
    if (!wizardOpen || wizardStep < 2 || !form.name.trim() || !form.agentId || form.leadIds.length === 0) {
      eligibilityRequestRef.current += 1;
      setEligibility(null);
      setEligibilityBusy(false);
      return undefined;
    }
    const requestId = ++eligibilityRequestRef.current;
    const requestCompanyId = companyIdRef.current;
    const timer = setTimeout(async () => {
      setEligibilityBusy(true);
      try {
        const preview = await apiFetch('/api/campaigns/eligibility', { method: 'POST', body: JSON.stringify(form) });
        if (companyIdRef.current === requestCompanyId && eligibilityRequestRef.current === requestId) setEligibility(preview);
      } catch (err) {
        if (companyIdRef.current === requestCompanyId && eligibilityRequestRef.current === requestId) setErrorObj(humanizeError(err));
      } finally {
        if (companyIdRef.current === requestCompanyId && eligibilityRequestRef.current === requestId) setEligibilityBusy(false);
      }
    }, 250);
    return () => { clearTimeout(timer); eligibilityRequestRef.current += 1; };
  }, [wizardOpen, wizardStep, form]);

  useEffect(() => {
    if (!busy) loadAll({ resetSelection: true, showLoader: false });
    // Archived campaigns are loaded from the company scoped campaign endpoint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.includeArchived]);

  const selectedCampaign = campaigns.find((campaign) => campaign.campaignId === selectedCampaignId) || null;
  const agents = config?.agents || [];
  const approvedServices = config?.services || [];
  const campaignTemplates = config?.templates || [];

  const filteredCampaigns = useMemo(() => campaigns.filter((campaign) => {
    const query = filters.search.trim().toLowerCase();
    if (query && ![campaign.name, campaign.objective, campaign.purpose, campaign.agentName, campaign.serviceName].join(' ').toLowerCase().includes(query)) return false;
    if (filters.status && campaign.status !== filters.status) return false;
    if (filters.agentId && campaign.agentId !== filters.agentId) return false;
    const created = String(campaign.createdAt || '').slice(0, 10);
    if (filters.dateFrom && created < filters.dateFrom) return false;
    if (filters.dateTo && created > filters.dateTo) return false;
    return true;
  }), [campaigns, filters]);

  const dashboard = useMemo(() => ({
    total: campaigns.filter((campaign) => !campaign.isArchived).length,
    active: campaigns.filter((campaign) => campaign.status === 'running' && !campaign.isArchived).length,
    scheduled: campaigns.filter((campaign) => campaign.status === 'scheduled' && !campaign.isArchived).length,
    completedCalls: campaigns.reduce((sum, campaign) => sum + Number(campaign.metrics?.completed ?? campaign.stats?.completed ?? 0), 0),
    qualified: campaigns.reduce((sum, campaign) => sum + Number(campaign.metrics?.qualifiedLeads ?? campaign.stats?.qualifiedLeads ?? campaign.stats?.hotLeads ?? 0), 0)
  }), [campaigns]);

  const audienceLeads = useMemo(() => {
    const query = leadSearch.trim().toLowerCase();
    return leads.filter((lead) => {
      if (segment === 'hot' && lead.classification !== 'HOT') return false;
      if (segment === 'warm' && lead.classification !== 'WARM') return false;
      if (segment === 'new' && !['NEW', 'COLD', 'UNKNOWN', ''].includes(String(lead.classification || '').toUpperCase())) return false;
      if (segment === 'imported' && !String(lead.leadSource || '').toLowerCase().includes('csv')) return false;
      if (query && ![lead.name, lead.phone, lead.city, lead.project].join(' ').toLowerCase().includes(query)) return false;
      return true;
    });
  }, [leads, leadSearch, segment]);

  const eligibilityByLeadId = useMemo(() => new Map((eligibility?.rows || []).map((row) => [row.leadId, row])), [eligibility]);
  const selectedEligibleCount = eligibility?.summary?.eligible ?? 0;
  const selectedBlockedCount = eligibility?.summary?.blocked ?? 0;
  const detailSummary = detailData?.summary || selectedCampaign?.metrics || {};
  const queueQueued = queueItems.filter((item) => item.status === 'queued').length;
  const queueActive = queueItems.filter((item) => item.status === 'in_progress').length;
  const queueFailed = queueItems.filter((item) => item.status === 'failed' || String(item.status).startsWith('blocked_')).length;
  const queueCompleted = queueItems.filter((item) => item.status === 'completed').length;

  const startNewCampaign = () => {
    setWizardStep(1); setWizardOpen(true); setErrorObj(null); setNotice(null); setCsvMessage('');
    setForm((prev) => ({
      ...prev, name: '', objective: '', purpose: '', serviceName: '', templateId: '', leadIds: [],
      scriptVersionId: config?.approvedScript?.versionId || '', scheduledAt: '', language: 'hi-IN',
      agentId: (agents.find((agent) => agent.isDefault) || agents[0])?.agentId || ''
    }));
  };

  const handleCsvUpload = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setCsvUploading(true); setCsvMessage(''); setErrorObj(null);
    try {
      let matrix = [];
      if (/\.xlsx?$/i.test(file.name)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const parsed = await apiFetch('/api/leads/parse-sheet', { method: 'POST', body: JSON.stringify({ filename: file.name, fileBase64: btoa(binary) }) });
        matrix = parsed.matrix || [];
      } else matrix = parseDelimitedMatrix(await file.text());
      const analyzed = analyzeSheetMatrix(matrix);
      if (!analyzed.dataRows.length) throw new Error('The uploaded audience has no contact rows.');
      const built = buildImportRows({ dataRows: analyzed.dataRows, columns: analyzed.columns, importConsentChecked: false });
      if (!built.hasRequiredMapping) throw new Error('Could not detect both a Name column and a Phone column.');
      if (!built.readyRows.length) throw new Error('No rows have both a valid name and phone number.');
      const contacts = built.readyRows.map((row) => ({
        name: row.name, phone: row.normalizedPhone, email: row.email, project: row.project, city: row.city,
        budget: row.budget, propertyType: row.propertyType, requirementSummary: row.requirementSummary,
        leadSource: row.leadSource || 'csv_import', assignedAgent: row.assignedAgent || undefined, customFields: row.customFields
      }));
      const result = await apiFetch('/api/leads/import', { method: 'POST', body: JSON.stringify({ leads: contacts }) });
      const leadRes = await apiFetch('/api/leads');
      setLeads(leadRes.leads || []);
      const importedIds = new Set((result.importedLeads || result.leads || []).map((lead) => lead.leadId));
      if (importedIds.size) setForm((prev) => ({ ...prev, leadIds: [...new Set([...prev.leadIds, ...importedIds])] }));
      setCsvMessage(`Imported ${result.count ?? result.imported ?? 0} contact(s). Duplicate rows and invalid names or phones were skipped. Consent was left unverified.`);
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setCsvUploading(false);
      event.target.value = '';
    }
  };

  const toggleLead = (leadId) => setForm((prev) => ({
    ...prev,
    leadIds: prev.leadIds.includes(leadId) ? prev.leadIds.filter((id) => id !== leadId) : [...prev.leadIds, leadId]
  }));

  const selectAudienceSegment = () => setForm((prev) => ({ ...prev, leadIds: [...new Set(audienceLeads.map((lead) => lead.leadId))] }));

  const persistNewCampaign = async (action) => {
    setActionBusy(true); setErrorObj(null); setNotice(null);
    try {
      const campaignPayload = {
        ...form,
        purpose: form.objective || form.purpose || 'Customer outreach',
        objective: form.objective || form.purpose || '',
        leadIds: [...new Set(form.leadIds)],
        scriptVersionId: form.scriptVersionId || ''
      };
      const created = await apiFetch('/api/campaigns', { method: 'POST', body: JSON.stringify(campaignPayload) });
      const campaign = created.campaign;
      if (action === 'schedule') {
        await apiFetch(`/api/campaigns/${campaign.campaignId}/schedule`, {
          method: 'POST', body: JSON.stringify({ scheduledAt: scheduleToIso(form.scheduledAt, form.timezone), confirmScheduledExecution: true })
        });
        setNotice(`“${campaign.name}” is scheduled for ${fmtDate(scheduleToIso(form.scheduledAt, form.timezone), form.timezone)}. No calls were placed now.`);
      } else if (action === 'launch') {
        const started = await apiFetch(`/api/campaigns/${campaign.campaignId}/start`, {
          method: 'POST', body: JSON.stringify({ confirmLiveExecution: true })
        });
        setNotice(started.summary?.queued
          ? `${started.summary.queued} eligible contact(s) entered the persistent queue. Provider readiness: ${started.telephonyReady ? 'verified' : 'not verified'}.`
          : 'Campaign saved. No contacts entered the call queue; review the eligibility and provider blockers before launch.');
      } else setNotice(`“${campaign.name}” saved as a draft.`);
      setWizardOpen(false); setPendingWizardAction(''); setWizardStep(1); setLaunchConfirmed(false);
      setSelectedCampaignId(campaign.campaignId);
      await loadAll({ showLoader: false });
      await loadDetails(campaign.campaignId, 'Overview');
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setActionBusy(false);
    }
  };

  const runCampaignAction = async (campaignId, action) => {
    setActionBusy(true); setErrorObj(null); setNotice(null);
    try {
      const body = action === 'start' || action === 'resume' ? { confirmLiveExecution: true } : undefined;
      const result = await apiFetch(`/api/campaigns/${campaignId}/${action}`, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) });
      if (action === 'start') setNotice(`${result.summary?.queued || 0} contact(s) queued after server-side eligibility checks. Provider readiness: ${result.telephonyReady ? 'verified' : 'not verified'}.`);
      if (action === 'pause') setNotice('Campaign paused. No additional contacts will be started. A provider call already in flight may still finish.');
      if (action === 'resume') setNotice(result.resumed ? 'Campaign resumed with its existing queue.' : 'Campaign remains paused because its queue or provider is not ready.');
      if (action === 'cancel') { setStopTarget(null); setNotice('Campaign stopped. Pending queued calls were cancelled; a provider call already in flight may still finish.'); }
      if (action === 'archive') { setArchiveTarget(null); setNotice('Campaign archived. Historical call results remain available.'); }
      await loadAll({ showLoader: false });
      await loadDetails(campaignId, detailTab);
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setActionBusy(false);
      setLaunchTarget(null);
    }
  };

  const exportResults = async (campaign) => {
    try {
      const response = await apiRawFetch(`/api/campaigns/${campaign.campaignId}/export`);
      if (!response.ok) throw new Error('Unable to export campaign results.');
      const blob = new Blob([await response.text()], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a'); anchor.href = url;
      anchor.download = `${campaign.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-results.csv`;
      anchor.click(); URL.revokeObjectURL(url);
    } catch (err) { setErrorObj(humanizeError(err)); }
  };

  const selectCampaign = async (campaignId) => {
    setSelectedCampaignId(campaignId); setDetailTab('Overview');
    await loadDetails(campaignId, 'Overview');
  };

  const selectDetailTab = async (tab) => {
    setDetailTab(tab);
    await loadDetails(selectedCampaignId, tab);
  };

  if (busy && campaigns.length === 0) return <LoadingState label="Loading company campaigns…" />;

  const wizardCanContinue = wizardStep === 1
    ? Boolean(form.name.trim().length >= 2 && (!approvedServices.length || form.serviceName))
    : wizardStep === 2 ? form.leadIds.length > 0
      : wizardStep === 3 ? Boolean(form.agentId)
        : wizardStep === 4 ? Boolean(form.callingHoursStart && form.callingHoursEnd)
          : true;
  const providerReady = Boolean(config?.provider?.outboundReady);
  const approvedScriptReady = Boolean(config?.approvedScript?.versionId && config.approvedScript.versionId === form.scriptVersionId);

  return (
    <div className="space-y-5 pb-10">
      <PageHeader
        eyebrow={company?.name || 'Company workspace'}
        title="Campaigns"
        subtitle="Plan, schedule, and monitor AI calling campaigns using company scoped CRM and call data."
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={providerReady ? 'emerald' : 'amber'}><ShieldCheck className="h-3.5 w-3.5" />{providerReady ? 'Provider verified' : 'Provider not verified'}</StatusPill>
            <StatusPill tone="slate"><Layers3 className="h-3.5 w-3.5" />{config?.queueEngine?.mode === 'mongodb-persistent' ? 'Mongo persistent queue' : 'Local persistent queue'}</StatusPill>
            <button type="button" onClick={() => loadAll({ showLoader: true })} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"><RefreshCw className="h-3.5 w-3.5" />Refresh</button>
            {canManage && <button type="button" onClick={startNewCampaign} className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-teal-700"><Plus className="h-4 w-4" />Create Campaign</button>}
          </div>
        )}
      />

      {errorObj && <FriendlyErrorNotice error={errorObj} showAdvanced={uiMode === 'advanced'} onDismiss={() => setErrorObj(null)} />}
      {notice && <StatusNotice type="success">{notice}</StatusNotice>}
      {!canManage && <StatusNotice type="info" title="View only access">Campaign creation, scheduling, launch, pause, resume, stop, archive, and export actions require a manager or administrator.</StatusNotice>}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <MetricCard icon={Megaphone} label="Total Campaigns" value={dashboard.total} detail="Current company workspace" />
        <MetricCard icon={Activity} label="Active Campaigns" value={dashboard.active} detail="Provider queue is running" tone="emerald" />
        <MetricCard icon={CalendarClock} label="Scheduled" value={dashboard.scheduled} detail="Waiting for scheduled time" tone="sky" />
        <MetricCard icon={Headphones} label="Completed Calls" value={dashboard.completedCalls} detail="Provider completed queue items" tone="indigo" />
        <MetricCard icon={TrendingUp} label="Qualified Leads" value={dashboard.qualified} detail="Recorded HOT, WARM, or qualified flag" tone="amber" />
      </div>

      <Card>
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 dark:border-slate-800 xl:flex-row xl:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input className={`${INPUT} pl-9`} value={filters.search} onChange={(event) => setFilters((prev) => ({ ...prev, search: event.target.value }))} placeholder="Search campaigns, objectives, services, or agents" />
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:flex">
            <select className={INPUT} value={filters.status} onChange={(event) => setFilters((prev) => ({ ...prev, status: event.target.value }))} aria-label="Filter by status">
              <option value="">All statuses</option>{['draft', 'scheduled', 'running', 'paused', 'completed', 'cancelled', 'failed'].map((status) => <option key={status} value={status}>{displayStatus(status)}</option>)}
            </select>
            <select className={INPUT} value={filters.agentId} onChange={(event) => setFilters((prev) => ({ ...prev, agentId: event.target.value }))} aria-label="Filter by AI agent">
              <option value="">All agents</option>{agents.map((agent) => <option key={agent.agentId} value={agent.agentId}>{agent.name}</option>)}
            </select>
            <input type="date" className={INPUT} value={filters.dateFrom} onChange={(event) => setFilters((prev) => ({ ...prev, dateFrom: event.target.value }))} aria-label="Campaign date from" />
            <input type="date" className={INPUT} value={filters.dateTo} onChange={(event) => setFilters((prev) => ({ ...prev, dateTo: event.target.value }))} aria-label="Campaign date to" />
            <label className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:text-slate-300">
              <input type="checkbox" checked={filters.includeArchived} onChange={(event) => setFilters((prev) => ({ ...prev, includeArchived: event.target.checked }))} />Archived
            </label>
          </div>
        </div>

        {filteredCampaigns.length === 0 ? (
          <EmptyState icon={Megaphone} title={campaigns.length ? 'No campaigns match these filters' : 'No campaigns in this workspace'} description={campaigns.length ? 'Clear a filter or change the search to see campaigns.' : 'Create a draft campaign for this company’s approved services and contacts.'} action={canManage && !campaigns.length ? <button type="button" onClick={startNewCampaign} className="rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-white">Create first campaign</button> : <button type="button" onClick={() => setFilters({ search: '', status: '', agentId: '', dateFrom: '', dateTo: '', includeArchived: false })} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold"><FilterX className="h-3.5 w-3.5" />Clear filters</button>} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1180px] text-left">
              <thead className="bg-slate-50/80 text-[10px] uppercase tracking-wide text-slate-500 dark:bg-slate-950/50 dark:text-slate-400">
                <tr>{['Campaign', 'Objective', 'Agent', 'Eligible', 'Completed calls', 'Connection', 'Qualified', 'Progress', 'Status', 'Schedule', 'Actions'].map((heading) => <th key={heading} className="px-3 py-3 font-bold first:pl-5 last:pr-5">{heading}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredCampaigns.map((campaign) => {
                  const metrics = campaign.metrics || {};
                  const total = Math.max(0, Number(campaign.leadIds?.length || campaign.stats?.total || 0));
                  const terminal = Number(metrics.completed ?? campaign.stats?.completed ?? 0) + Number(metrics.failed ?? campaign.stats?.failed ?? 0);
                  const progress = total ? Math.round((terminal / total) * 100) : 0;
                  return (
                    <tr key={campaign.campaignId} onClick={() => selectCampaign(campaign.campaignId)} className={`cursor-pointer transition hover:bg-teal-50/40 dark:hover:bg-teal-950/20 ${selectedCampaignId === campaign.campaignId ? 'bg-teal-50/60 dark:bg-teal-950/25' : ''}`}>
                      <td className="px-3 py-3.5 pl-5"><div className="flex items-center gap-2"><div className="grid h-8 w-8 place-items-center rounded-lg bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"><Megaphone className="h-4 w-4" /></div><div><div className="font-semibold text-xs text-slate-900 dark:text-white">{campaign.name}</div><div className="mt-0.5 text-[10px] text-slate-500">{campaign.serviceName || 'No service set'}{campaign.isArchived ? ' · Archived' : ''}</div></div></div></td>
                      <td className="max-w-48 truncate px-3 py-3.5 text-[11px] text-slate-600 dark:text-slate-300">{campaign.objective || campaign.purpose || '—'}</td>
                      <td className="px-3 py-3.5 text-[11px] text-slate-600 dark:text-slate-300">{campaign.agentName || agents.find((agent) => agent.agentId === campaign.agentId)?.name || '—'}</td>
                      <td className="px-3 py-3.5 text-xs font-semibold">{metrics.eligible ?? campaign.leadIds?.length ?? 0}</td>
                      <td className="px-3 py-3.5 text-xs font-semibold">{metrics.completed ?? campaign.stats?.completed ?? 0}</td>
                      <td className="px-3 py-3.5 text-xs">{Number(metrics.connectionRate || 0).toFixed(1)}%</td>
                      <td className="px-3 py-3.5 text-xs">{metrics.qualifiedLeads ?? campaign.stats?.qualifiedLeads ?? campaign.stats?.hotLeads ?? 0}</td>
                      <td className="px-3 py-3.5"><ProgressBar value={progress} /></td>
                      <td className="px-3 py-3.5"><StatusPill tone={statusTone(campaign.status)}>{campaign.isArchived ? 'Archived' : displayStatus(campaign.status)}</StatusPill></td>
                      <td className="px-3 py-3.5 text-[10px] text-slate-500">{campaign.status === 'scheduled' ? fmtDate(campaign.scheduledAt, campaign.timezone) : `${campaign.callingHoursStart || '—'}–${campaign.callingHoursEnd || '—'} ${campaign.timezone || ''}`}</td>
                      <td className="px-3 py-3.5 pr-5"><div className="flex items-center gap-1" onClick={(event) => event.stopPropagation()}>
                        <button type="button" title="Open campaign" onClick={() => selectCampaign(campaign.campaignId)} className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-white dark:border-slate-700 dark:text-slate-300"><ListFilter className="h-3.5 w-3.5" /></button>
                        {canManage && !campaign.isArchived && campaign.status === 'running' && <button type="button" title="Pause" onClick={() => runCampaignAction(campaign.campaignId, 'pause')} className="rounded-lg border border-amber-200 p-1.5 text-amber-700 hover:bg-amber-50"><Pause className="h-3.5 w-3.5" /></button>}
                        {canManage && !campaign.isArchived && campaign.status === 'paused' && <button type="button" title="Resume with confirmation" onClick={() => setLaunchTarget({ campaign, action: 'resume' })} className="rounded-lg border border-teal-200 p-1.5 text-teal-700 hover:bg-teal-50"><Play className="h-3.5 w-3.5" /></button>}
                        {canManage && !campaign.isArchived && !['completed', 'cancelled', 'failed'].includes(campaign.status) && <button type="button" title="Stop campaign" onClick={() => setStopTarget(campaign)} className="rounded-lg border border-rose-200 p-1.5 text-rose-700 hover:bg-rose-50"><XCircle className="h-3.5 w-3.5" /></button>}
                        {canManage && !campaign.isArchived && <button type="button" title="Archive campaign" onClick={() => setArchiveTarget(campaign)} className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-white dark:border-slate-700 dark:text-slate-300"><Archive className="h-3.5 w-3.5" /></button>}
                      </div></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {selectedCampaign && (
        <Card>
          <CardHeader
            title={selectedCampaign.name}
            subtitle={`${selectedCampaign.objective || selectedCampaign.purpose || 'Campaign outreach'} · ${selectedCampaign.serviceName || 'No service'} · ${selectedCampaign.timezone || 'Timezone not set'}`}
            action={<div className="flex flex-wrap gap-1.5">
              {canManage && !selectedCampaign.isArchived && ['draft', 'scheduled'].includes(selectedCampaign.status) && <button type="button" disabled={actionBusy} onClick={() => setLaunchTarget({ campaign: selectedCampaign, action: 'start' })} className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"><Play className="h-3.5 w-3.5" />Launch</button>}
              {canManage && selectedCampaign.status === 'running' && <button type="button" disabled={actionBusy} onClick={() => runCampaignAction(selectedCampaign.campaignId, 'pause')} className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-[11px] font-semibold text-white"><Pause className="h-3.5 w-3.5" />Pause</button>}
              {canManage && selectedCampaign.status === 'paused' && !selectedCampaign.isArchived && <button type="button" disabled={actionBusy} onClick={() => setLaunchTarget({ campaign: selectedCampaign, action: 'resume' })} className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-3 py-1.5 text-[11px] font-semibold text-white"><Play className="h-3.5 w-3.5" />Resume</button>}
              {canManage && <button type="button" onClick={() => exportResults(selectedCampaign)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-[11px] font-semibold dark:border-slate-700"><Download className="h-3.5 w-3.5" />Export</button>}
            </div>}
          />
          <div className="flex gap-1 overflow-x-auto border-b border-slate-100 px-3 dark:border-slate-800">
            {DETAIL_TABS.map((tab) => <button key={tab} type="button" onClick={() => selectDetailTab(tab)} className={`whitespace-nowrap border-b-2 px-3 py-3 text-[11px] font-semibold transition ${detailTab === tab ? 'border-teal-600 text-teal-700 dark:text-teal-300' : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}>{tab}</button>)}
          </div>

          <div className="p-4 sm:p-5">
            {detailTab === 'Overview' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
                  {[
                    ['Selected', detailSummary.selected ?? selectedCampaign.leadIds?.length ?? 0],
                    ['Eligible', detailSummary.eligible ?? '—'],
                    ['Queued', queueQueued], ['Attempted', detailSummary.attempted ?? 0],
                    ['Active calls', queueActive], ['Connected', detailSummary.connected ?? 0],
                    ['Completed', queueCompleted], ['Failed / blocked', queueFailed]
                  ].map(([label, value]) => <div key={label} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/40"><div className="text-[10px] text-slate-500">{label}</div><div className="mt-1 text-lg font-bold text-slate-900 dark:text-white">{value}</div></div>)}
                </div>
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                  <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800"><div className="mb-3 flex items-center gap-2 text-xs font-semibold"><Gauge className="h-4 w-4 text-teal-600" />Live queue monitor</div><div className="space-y-2 text-[11px] text-slate-600 dark:text-slate-300"><div className="flex justify-between"><span>Queue length</span><strong>{queueQueued}</strong></div><div className="flex justify-between"><span>Remaining contacts</span><strong>{queueQueued + queueActive}</strong></div><div className="flex justify-between"><span>Failed attempts</span><strong>{queueFailed}</strong></div><div className="flex justify-between"><span>Worker health</span><StatusPill tone={config?.queueEngine?.autoDialerActive ? 'emerald' : 'amber'}>{config?.queueEngine?.autoDialerActive ? 'Worker active' : 'Worker inactive'}</StatusPill></div><div className="flex justify-between"><span>Provider status</span><StatusPill tone={providerReady ? 'emerald' : 'amber'}>{providerReady ? 'Verified' : 'Not verified'}</StatusPill></div></div>{config?.queueEngine?.lastDialError && <p className="mt-3 rounded-lg bg-amber-50 p-2 text-[10px] text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">Latest worker error: {config.queueEngine.lastDialError}</p>}</div>
                  <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800"><div className="mb-3 flex items-center gap-2 text-xs font-semibold"><ShieldCheck className="h-4 w-4 text-teal-600" />Execution readiness</div><div className="space-y-2 text-[11px]"><div className="flex justify-between"><span className="text-slate-500">Approved script</span><span className="font-medium">{selectedCampaign.scriptVersionId ? `Version ${config?.approvedScript?.number || 'selected'}` : 'Missing'}</span></div><div className="flex justify-between"><span className="text-slate-500">Calling window</span><span className="font-medium">{selectedCampaign.callingHoursStart}–{selectedCampaign.callingHoursEnd}</span></div><div className="flex justify-between"><span className="text-slate-500">Timezone</span><span className="font-medium">{selectedCampaign.timezone}</span></div><div className="flex justify-between"><span className="text-slate-500">Provider</span><span className="font-medium">{config?.provider?.provider || 'Unavailable'}</span></div></div></div>
                  <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800"><div className="mb-3 flex items-center gap-2 text-xs font-semibold"><History className="h-4 w-4 text-teal-600" />Recent queue events</div>{queueItems.slice(0, 5).length ? <div className="space-y-2">{queueItems.slice(0, 5).map((item) => <div key={item.itemId} className="flex items-center justify-between gap-2 text-[10px]"><span className="truncate text-slate-600 dark:text-slate-300">{item.leadName || item.leadId}</span><StatusPill tone={queueTone(item.status)}>{formatQueueItemStatus(item.status)}</StatusPill></div>)}</div> : <p className="text-[11px] text-slate-500">Queue events appear after validation or launch.</p>}</div>
                </div>
                <p className="text-[10px] text-slate-500">Connection rate is calculated from linked provider calls among unique attempted contacts. The monitor shows stored queue and provider state; no activity is simulated.</p>
              </div>
            )}

            {detailTab === 'Contacts' && (
              queueItems.length ? <div className="overflow-x-auto"><table className="w-full min-w-[650px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-500"><tr>{['Contact', 'Phone', 'Eligibility / queue status', 'Attempts', 'Reason'].map((heading) => <th key={heading} className="px-3 py-2">{heading}</th>)}</tr></thead><tbody className="divide-y divide-slate-100 dark:divide-slate-800">{queueItems.map((item) => <tr key={item.itemId}><td className="px-3 py-3 font-semibold">{item.leadName || item.leadId}</td><td className="px-3 py-3 font-mono">{item.leadPhone || '—'}</td><td className="px-3 py-3"><StatusPill tone={queueTone(item.status)}>{formatQueueItemStatus(item.status)}</StatusPill></td><td className="px-3 py-3">{item.attempts || 0}</td><td className="px-3 py-3 text-slate-500">{item.errorReason || '—'}</td></tr>)}</tbody></table></div> : <EmptyState icon={Users} title="Contacts not prepared" description="Selected company contacts and eligibility results appear after a campaign is validated or launched." />
            )}

            {detailTab === 'Call Queue' && (
              queueItems.length ? <div className="overflow-x-auto"><table className="w-full min-w-[680px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-500"><tr>{['Customer', 'Queue status', 'Attempts', 'Next attempt', 'Call record', 'Details'].map((heading) => <th key={heading} className="px-3 py-2">{heading}</th>)}</tr></thead><tbody className="divide-y divide-slate-100 dark:divide-slate-800">{queueItems.map((item) => <tr key={item.itemId}><td className="px-3 py-3 font-semibold">{item.leadName || item.leadId}</td><td className="px-3 py-3"><StatusPill tone={queueTone(item.status)}>{formatQueueItemStatus(item.status)}</StatusPill></td><td className="px-3 py-3">{item.attempts || 0}</td><td className="px-3 py-3">{fmtDate(item.nextAttemptAt, selectedCampaign.timezone)}</td><td className="px-3 py-3">{item.callId ? <Link to={`/calls/${item.callId}`} className="font-semibold text-teal-700 hover:underline dark:text-teal-300">View call</Link> : '—'}</td><td className="px-3 py-3 text-slate-500">{item.errorReason || '—'}</td></tr>)}</tbody></table></div> : <EmptyState icon={Activity} title="No queue items yet" description="Queue items are created by server-side validation when a manager confirms launch." />
            )}

            {detailTab === 'Results' && (
              <div className="space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row"><div className="relative flex-1"><Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" /><input value={resultSearch} onChange={(event) => setResultSearch(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && loadDetails(selectedCampaignId, 'Results')} className={`${INPUT} pl-9`} placeholder="Search customer, phone, intent, outcome" /></div><select value={resultStatus} onChange={(event) => { setResultStatus(event.target.value); }} className={`${INPUT} sm:w-52`}><option value="">All result statuses</option>{['queued', 'in_progress', 'completed', 'failed', 'blocked_dnc', 'blocked_no_consent', 'blocked_invalid_phone', 'cancelled'].map((status) => <option key={status} value={status}>{formatQueueItemStatus(status)}</option>)}</select><button type="button" onClick={() => loadDetails(selectedCampaignId, 'Results')} className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold dark:border-slate-700">Search</button></div>
                <div className="overflow-x-auto"><table className="w-full min-w-[1000px] text-left text-xs"><thead className="bg-slate-50 text-[10px] uppercase text-slate-500 dark:bg-slate-950/60"><tr>{['Customer', 'Phone', 'Attempts', 'Status', 'Duration', 'Intent', 'AI outcome', 'Lead status', 'Follow-up', 'Actions'].map((heading) => <th key={heading} className="px-3 py-2.5">{heading}</th>)}</tr></thead><tbody className="divide-y divide-slate-100 dark:divide-slate-800">{results.map((row) => <tr key={row.itemId}><td className="px-3 py-3 font-semibold">{row.customer}</td><td className="px-3 py-3 font-mono">{row.phone || '—'}</td><td className="px-3 py-3">{row.attempts}</td><td className="px-3 py-3"><StatusPill tone={queueTone(row.status)}>{formatQueueItemStatus(row.status)}</StatusPill></td><td className="px-3 py-3">{fmtDuration(row.durationSeconds)}</td><td className="px-3 py-3">{row.intent || '—'}</td><td className="max-w-48 truncate px-3 py-3 text-slate-500">{row.aiOutcome || row.errorReason || '—'}</td><td className="px-3 py-3">{row.leadStatus || '—'}</td><td className="px-3 py-3">{row.followUp ? 'Scheduled' : row.appointment ? 'Appointment' : '—'}</td><td className="px-3 py-3">{row.call?.callId ? <Link to={`/calls/${row.call.callId}`} className="font-semibold text-teal-700 hover:underline dark:text-teal-300">Call details</Link> : '—'}</td></tr>)}</tbody></table>{!results.length && <EmptyState icon={History} title="No matching results" description="Results use linked provider calls and stored CRM records." />}</div>
                <p className="text-[10px] text-slate-500">{resultSummary?.attempted || 0} recorded attempts · {resultSummary?.connected || 0} contacts connected · {resultSummary?.qualifiedLeads || 0} qualified leads</p>
              </div>
            )}

            {detailTab === 'Analytics' && (
              analytics ? <div className="space-y-4"><div className="grid grid-cols-2 gap-2 sm:grid-cols-5">{[['Connection rate', `${analytics.summary?.connectionRate || 0}%`], ['Lead conversion', `${analytics.summary?.leadConversionRate || 0}%`], ['Appointment conversion', `${analytics.summary?.appointmentConversionRate || 0}%`], ['Qualified leads', analytics.summary?.qualifiedLeads || 0], ['Appointments', analytics.summary?.appointments || 0]].map(([label, value]) => <div key={label} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800"><div className="text-[10px] text-slate-500">{label}</div><div className="mt-1 text-xl font-bold">{value}</div></div>)}</div><div className="grid grid-cols-1 gap-4 xl:grid-cols-3"><div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800"><h3 className="mb-4 text-xs font-semibold">Campaign progress</h3><ChartBars rows={analytics.progress || []} /></div><div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800"><h3 className="mb-4 text-xs font-semibold">Call outcomes</h3><ChartBars rows={analytics.outcomes || []} /></div><div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800"><h3 className="mb-4 text-xs font-semibold">Daily calling trend</h3><ChartBars rows={(analytics.daily || []).map((row) => ({ label: row.date, value: row.calls }))} /></div></div><div className="rounded-xl bg-slate-50 p-3 text-[10px] text-slate-500 dark:bg-slate-950/50">Metrics come from stored queue rows, provider call status, explicit call qualification, and linked appointments. Lead and appointment conversion use connected contacts as their denominator. No estimated data is added.</div></div> : <LoadingState label="Loading recorded analytics…" />
            )}

            {detailTab === 'Activity' && (
              activity.length ? (
                <div className="space-y-2">{activity.map((entry) => <div key={entry.activityId} className="flex gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-800"><span className="mt-0.5 h-2 w-2 rounded-full bg-teal-500" /><div className="min-w-0"><div className="text-xs font-semibold">{entry.title}</div>{entry.detail && <div className="mt-0.5 text-[10px] text-slate-500">{entry.detail}</div>}<div className="mt-1 text-[10px] text-slate-400">{fmtDate(entry.createdAt, selectedCampaign.timezone)}</div></div></div>)}</div>
              ) : <EmptyState icon={History} title="No campaign activity yet" description="Creation, schedule, launch, pause, resume, stop, and archive actions are recorded here." />
            )}

            {detailTab === 'Settings' && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{[
                ['Objective', selectedCampaign.objective || selectedCampaign.purpose || '—'], ['Company service', selectedCampaign.serviceName || '—'],
                ['AI agent', selectedCampaign.agentName || '—'], ['Approved script version', selectedCampaign.scriptVersionId || 'Missing'],
                ['Language', selectedCampaign.language || '—'], ['Calling window', `${selectedCampaign.callingHoursStart}–${selectedCampaign.callingHoursEnd}`],
                ['Timezone', selectedCampaign.timezone || '—'], ['Max attempts', 1 + Number(selectedCampaign.maxRetries || 0)],
                ['Retry delay', `${selectedCampaign.retryDelayMinutes || 0} minutes`], ['Require documented consent', selectedCampaign.requireExplicitConsent ? 'Yes' : 'Policy based'],
                ['Respect Do Not Call', 'Always enforced'], ['Scheduled at', fmtDate(selectedCampaign.scheduledAt, selectedCampaign.timezone)]
              ].map(([label, value]) => <div key={label} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800"><div className="text-[10px] text-slate-500">{label}</div><div className="mt-1 break-words text-xs font-semibold">{value}</div></div>)}</div>
            )}
          </div>
        </Card>
      )}

      <Modal
        open={wizardOpen}
        onClose={() => { setWizardOpen(false); setPendingWizardAction(''); setLaunchConfirmed(false); }}
        title={`Create campaign · Step ${wizardStep} of ${STEPS.length}`}
        subtitle={`${company?.name || config?.company?.name || 'This company'} workspace · Draft data is saved inside this workspace.`}
        maxWidth="max-w-5xl"
        footer={<div className="flex w-full items-center justify-between gap-2"><button type="button" disabled={wizardStep === 1 || actionBusy} onClick={() => setWizardStep((step) => Math.max(1, step - 1))} className="rounded-xl border border-slate-200 px-3.5 py-2 text-xs font-semibold disabled:opacity-40 dark:border-slate-700">Back</button><div className="flex flex-wrap justify-end gap-2">{wizardStep < 5 ? <button type="button" disabled={!wizardCanContinue} onClick={() => setWizardStep((step) => Math.min(5, step + 1))} className="rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-40">Continue</button> : <><button type="button" disabled={actionBusy} onClick={() => persistNewCampaign('draft')} className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold dark:border-slate-700">Save Draft</button><button type="button" disabled={actionBusy || !form.scheduledAt || !launchConfirmed || !approvedScriptReady || !form.serviceName} onClick={() => setPendingWizardAction('schedule')} className="rounded-xl border border-sky-300 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800 disabled:opacity-40 dark:bg-sky-950/40 dark:text-sky-300">Schedule</button><button type="button" disabled={actionBusy || !launchConfirmed || !approvedScriptReady || !providerReady || !selectedEligibleCount || !form.serviceName} onClick={() => setPendingWizardAction('launch')} className="rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-40">Launch campaign</button></>}</div></div>}
      >
        <div className="space-y-5">
          <div className="grid grid-cols-5 gap-1.5">{STEPS.map((step, index) => <button key={step} type="button" onClick={() => index + 1 < wizardStep && setWizardStep(index + 1)} className={`rounded-xl border px-2 py-2 text-left ${wizardStep === index + 1 ? 'border-teal-300 bg-teal-50 text-teal-800 dark:border-teal-700 dark:bg-teal-950/50 dark:text-teal-200' : wizardStep > index + 1 ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300' : 'border-slate-200 bg-slate-50 text-slate-400 dark:border-slate-800 dark:bg-slate-950/40'}`}><div className="text-[9px] font-bold uppercase tracking-wide">0{index + 1}</div><div className="mt-0.5 truncate text-[10px] font-semibold">{step}</div></button>)}</div>
          {errorObj && <FriendlyErrorNotice error={errorObj} onDismiss={() => setErrorObj(null)} />}

          {wizardStep === 1 && <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.15fr_.85fr]">
            <div className="space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-800"><div><label className={LABEL}>Campaign name</label><input className={INPUT} value={form.name} onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))} placeholder="e.g. Website discovery calls — December" /></div><div><label className={LABEL}>Objective</label><textarea className={`${INPUT} min-h-20 resize-y`} value={form.objective} onChange={(event) => setForm((prev) => ({ ...prev, objective: event.target.value, purpose: event.target.value }))} placeholder="What should the agent learn or help the customer do?" /></div><div><label className={LABEL}>Approved company service</label><select className={INPUT} value={form.serviceName} onChange={(event) => setForm((prev) => ({ ...prev, serviceName: event.target.value, templateId: '' }))}><option value="">Select a confirmed service</option>{approvedServices.map((service) => <option key={service} value={service}>{service}</option>)}</select>{!approvedServices.length && <p className="mt-1.5 text-[10px] text-amber-700 dark:text-amber-300">No confirmed services are configured. A draft can be saved, but scheduling and live launch stay disabled until the company service catalog is approved.</p>}</div></div>
            <div className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-950/30"><div className="mb-3 flex items-center gap-2 text-xs font-semibold"><Sparkles className="h-4 w-4 text-teal-600" />Company templates</div>{campaignTemplates.length ? <div className="space-y-2">{campaignTemplates.map((item) => { const key = item.templateId || item.name; return <button key={key} type="button" onClick={() => setForm((prev) => ({ ...prev, templateId: key, name: prev.name || item.name, objective: item.objective || prev.objective, purpose: item.objective || prev.purpose, serviceName: item.serviceName || prev.serviceName }))} className={`w-full rounded-xl border p-3 text-left transition ${form.templateId === key ? 'border-teal-300 bg-white dark:border-teal-700 dark:bg-slate-900' : 'border-slate-200 bg-white/70 hover:border-teal-200 dark:border-slate-800 dark:bg-slate-900/70'}`}><div className="text-[11px] font-semibold text-slate-900 dark:text-white">{item.name}</div><div className="mt-1 line-clamp-2 text-[10px] text-slate-500">{item.objective}</div>{item.serviceName && <div className="mt-1.5 text-[9px] font-semibold uppercase tracking-wide text-teal-700 dark:text-teal-300">{item.serviceName}</div>}</button>; })}</div> : <p className="text-[11px] text-slate-500">Templates appear from this company’s industry profile and confirmed services.</p>}</div>
          </div>}

          {wizardStep === 2 && <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_auto]"><div><label className={LABEL}>Contact segment</label><select className={INPUT} value={segment} onChange={(event) => setSegment(event.target.value)}><option value="all">All company contacts</option><option value="hot">HOT leads</option><option value="warm">WARM leads</option><option value="new">New / unqualified leads</option><option value="imported">Imported audience</option></select></div><div className="flex items-end gap-2"><button type="button" onClick={selectAudienceSegment} className="rounded-xl border border-teal-200 bg-teal-50 px-3 py-2.5 text-[11px] font-semibold text-teal-800 dark:bg-teal-950/40 dark:text-teal-300">Select filtered audience ({audienceLeads.length})</button><button type="button" onClick={() => setForm((prev) => ({ ...prev, leadIds: [] }))} className="rounded-xl border border-slate-200 px-3 py-2.5 text-[11px] font-semibold dark:border-slate-700">Clear</button></div></div>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-3 dark:border-slate-700 dark:bg-slate-950/30"><div><div className="text-[11px] font-semibold">Import audience into this company CRM</div><div className="mt-0.5 text-[10px] text-slate-500">Imported records remain unverified for calling permission until your team records consent.</div></div><label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-teal-300 bg-white px-3 py-2 text-[11px] font-semibold text-teal-700 dark:bg-slate-900 dark:text-teal-300"><FileUp className="h-3.5 w-3.5" />{csvUploading ? 'Importing…' : 'Upload CSV / Excel'}<input type="file" accept=".xlsx,.csv,.tsv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={handleCsvUpload} className="hidden" /></label></div>
            {csvMessage && <StatusNotice type="success">{csvMessage}</StatusNotice>}
            <div className="flex flex-wrap items-center justify-between gap-2"><div className="text-[11px] text-slate-600 dark:text-slate-300"><strong>{form.leadIds.length}</strong> selected · {eligibilityBusy ? 'Checking permission and phone data…' : <><strong>{selectedEligibleCount}</strong> eligible · <strong>{selectedBlockedCount}</strong> blocked</>}</div><div className="relative min-w-48 flex-1 sm:max-w-xs"><Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" /><input className={`${INPUT} py-2 pl-9`} value={leadSearch} onChange={(event) => setLeadSearch(event.target.value)} placeholder="Search contacts" /></div></div>
            <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">{audienceLeads.slice(0, 500).map((lead) => { const checked = form.leadIds.includes(lead.leadId); const result = eligibilityByLeadId.get(lead.leadId); return <label key={lead.leadId} className="flex cursor-pointer items-center justify-between gap-3 border-b border-slate-100 px-3 py-2.5 last:border-b-0 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40"><div className="flex min-w-0 items-center gap-2.5"><input type="checkbox" checked={checked} onChange={() => toggleLead(lead.leadId)} /><div className="min-w-0"><div className="truncate text-[11px] font-semibold">{lead.name}</div><div className="text-[10px] text-slate-500">{lead.phone || 'No phone'} · {lead.classification || 'Unclassified'}</div></div></div><StatusPill tone={result ? (result.eligible ? 'emerald' : 'amber') : 'slate'}>{result ? (result.eligible ? 'Eligible' : result.reason || formatQueueItemStatus(result.status)) : checked ? 'Validating' : 'Not checked'}</StatusPill></label>; })}{audienceLeads.length > 500 && <div className="p-3 text-center text-[10px] text-slate-500">Showing first 500 contacts. Search to narrow the audience.</div>}{!audienceLeads.length && <EmptyState icon={Users} title="No contacts in this segment" description="Import an audience or choose another company segment." />}</div>
            <StatusNotice type="info" title="Server revalidates every attempt">The preview checks phone format, duplicate numbers, company Do Not Call records, recorded permission, and contact eligibility. The dialer checks permission again immediately before each call.</StatusNotice>
          </div>}

          {wizardStep === 3 && <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-800"><div><label className={LABEL}>Company AI agent</label><select className={INPUT} value={form.agentId} onChange={(event) => setForm((prev) => ({ ...prev, agentId: event.target.value }))}><option value="">Select agent</option>{agents.map((agent) => <option key={agent.agentId} value={agent.agentId}>{agent.name}</option>)}</select></div><div><label className={LABEL}>Approved calling script</label><div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/50">{config?.approvedScript ? <><div className="flex items-center gap-2 text-xs font-semibold"><CheckCircle2 className="h-4 w-4 text-emerald-600" />{config.approvedScript.name || `Approved script v${config.approvedScript.number}`}</div><p className="mt-1 text-[10px] text-slate-500">Version {config.approvedScript.number} · approved {fmtDate(config.approvedScript.approvedAt, form.timezone)}</p><input type="hidden" value={form.scriptVersionId} readOnly /></> : <><div className="flex items-center gap-2 text-xs font-semibold text-amber-700 dark:text-amber-300"><Ban className="h-4 w-4" />No approved script is available</div><p className="mt-1 text-[10px] text-slate-500">A draft can be saved. Scheduling and live calls remain disabled until this company approves a current script.</p></>}</div></div></div>
            <div className="space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-800"><div><label className={LABEL}>Call language</label><select className={INPUT} value={form.language} onChange={(event) => setForm((prev) => ({ ...prev, language: event.target.value }))}><option value="hi-IN">Hindi</option><option value="en-IN">English</option><option value="hinglish">Hinglish</option><option value="auto">Match customer language</option></select></div><div className="rounded-xl bg-teal-50/70 p-3 text-[10px] leading-relaxed text-teal-900 dark:bg-teal-950/30 dark:text-teal-200"><strong>Script boundary:</strong> This campaign saves the approved version ID. Calls still use the company’s verified provider deployment; switching a workspace does not change live phone routing.</div><div className="flex items-center justify-between rounded-xl border border-slate-200 p-3 text-[10px] dark:border-slate-800"><span>Provider status</span><StatusPill tone={providerReady ? 'emerald' : 'amber'}>{providerReady ? 'Verified outbound' : 'Not verified'}</StatusPill></div></div>
          </div>}

          {wizardStep === 4 && <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-800"><div className="grid grid-cols-2 gap-3"><div><label className={LABEL}>Calling starts</label><input type="time" className={INPUT} value={form.callingHoursStart} onChange={(event) => setForm((prev) => ({ ...prev, callingHoursStart: event.target.value }))} /></div><div><label className={LABEL}>Calling ends</label><input type="time" className={INPUT} value={form.callingHoursEnd} onChange={(event) => setForm((prev) => ({ ...prev, callingHoursEnd: event.target.value }))} /></div></div><div><label className={LABEL}>Company timezone</label><input className={INPUT} value={form.timezone} onChange={(event) => setForm((prev) => ({ ...prev, timezone: event.target.value }))} placeholder="Asia/Kolkata" /></div><div className="grid grid-cols-2 gap-3"><div><label className={LABEL}>Max retries</label><input type="number" min="0" max="5" className={INPUT} value={form.maxRetries} onChange={(event) => setForm((prev) => ({ ...prev, maxRetries: Number(event.target.value) || 0 }))} /></div><div><label className={LABEL}>Retry delay (min)</label><input type="number" min="1" max="1440" className={INPUT} value={form.retryDelayMinutes} onChange={(event) => setForm((prev) => ({ ...prev, retryDelayMinutes: Number(event.target.value) || 1 }))} /></div></div><div><label className={LABEL}>Max concurrent calls</label><input type="number" min="1" max="10" className={INPUT} value={form.maxConcurrentCalls} onChange={(event) => setForm((prev) => ({ ...prev, maxConcurrentCalls: Number(event.target.value) || 1 }))} /></div></div>
            <div className="space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-800"><div><label className={LABEL}>Optional schedule time ({form.timezone})</label><input type="datetime-local" className={INPUT} value={form.scheduledAt} onChange={(event) => setForm((prev) => ({ ...prev, scheduledAt: event.target.value }))} /></div><p className="text-[10px] text-slate-500">Scheduled campaigns stay idle until the selected time. Worker checks the campaign calling window before every attempt. Leave empty for a manager-confirmed launch.</p><div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-[10px] leading-relaxed text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200"><strong>Consent and opt-outs are enforced.</strong> DNC requests are always blocked. Contacts imported here remain consent-pending unless your team records company-specific permission in CRM.</div><div className="rounded-xl border border-slate-200 p-3 text-[10px] text-slate-500 dark:border-slate-800">Attempts per contact: at most {1 + Number(form.maxRetries || 0)} · Calling hours: {form.callingHoursStart}–{form.callingHoursEnd} {form.timezone}</div></div>
          </div>}

          {wizardStep === 5 && <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{[['Selected', form.leadIds.length], ['Eligible now', selectedEligibleCount], ['Blocked', selectedBlockedCount], ['Max attempts', form.leadIds.length * (1 + Number(form.maxRetries || 0))]].map(([label, value]) => <div key={label} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800"><div className="text-[10px] text-slate-500">{label}</div><div className="mt-1 text-xl font-bold">{value}</div></div>)}</div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2"><div className="rounded-2xl border border-slate-200 p-4 text-[11px] dark:border-slate-800"><div className="mb-2 font-semibold">Campaign configuration</div><div className="space-y-1.5 text-slate-600 dark:text-slate-300"><div>Company: <strong>{company?.name || config?.company?.name || 'Current workspace'}</strong></div><div>Name: <strong>{form.name}</strong></div><div>Service: <strong>{form.serviceName || 'Not selected'}</strong></div><div>Agent: <strong>{agents.find((agent) => agent.agentId === form.agentId)?.name || 'Not selected'}</strong></div><div>Script: <strong>{config?.approvedScript ? `Approved v${config.approvedScript.number}` : 'Missing approval'}</strong></div><div>Schedule: <strong>{form.scheduledAt ? fmtDate(scheduleToIso(form.scheduledAt, form.timezone), form.timezone) : 'Launch after confirmation'}</strong></div></div></div><div className="rounded-2xl border border-slate-200 p-4 text-[11px] dark:border-slate-800"><div className="mb-2 font-semibold">Live readiness checks</div><div className="space-y-2"><div className="flex items-center justify-between"><span>Calling provider</span><StatusPill tone={providerReady ? 'emerald' : 'amber'}>{providerReady ? 'Verified' : 'Unavailable / unverified'}</StatusPill></div><div className="flex items-center justify-between"><span>Approved script version</span><StatusPill tone={approvedScriptReady ? 'emerald' : 'rose'}>{approvedScriptReady ? `v${config?.approvedScript?.number}` : 'Required'}</StatusPill></div><div className="flex items-center justify-between"><span>Eligible contacts</span><StatusPill tone={selectedEligibleCount ? 'emerald' : 'amber'}>{selectedEligibleCount}</StatusPill></div><div className="flex items-center justify-between"><span>Persistent queue worker</span><StatusPill tone={config?.queueEngine?.autoDialerActive ? 'emerald' : 'amber'}>{config?.queueEngine?.autoDialerActive ? 'Active' : 'Inactive'}</StatusPill></div></div></div></div>
            <label className="flex items-start gap-2.5 rounded-xl border border-teal-200 bg-teal-50/60 p-3 text-[11px] dark:border-teal-800 dark:bg-teal-950/30"><input type="checkbox" checked={launchConfirmed} onChange={(event) => setLaunchConfirmed(event.target.checked)} className="mt-0.5" /><span>I reviewed the company, approved service, script, audience, schedule, consent preview, and provider state. I authorize this campaign to place calls only after the server’s final checks pass.</span></label>
            {!providerReady && <StatusNotice type="warning" title="Live calls are not verified">Saving a draft or schedule is available. Live launch remains disabled until provider verification succeeds.</StatusNotice>}
            {eligibility && <div className="text-[10px] text-slate-500">Server preview last checked {fmtDate(eligibility.checkedAt || new Date().toISOString(), form.timezone)}. Consent and opt-out status will be checked again immediately before each attempt.</div>}
          </div>}
        </div>
      </Modal>

      <ConfirmActionModal open={Boolean(pendingWizardAction)} onClose={() => setPendingWizardAction('')} onConfirm={() => persistNewCampaign(pendingWizardAction)} busy={actionBusy} title={pendingWizardAction === 'schedule' ? 'Confirm Campaign Schedule' : 'Confirm Live Campaign Launch'} confirmLabel={pendingWizardAction === 'schedule' ? 'Schedule Campaign' : 'Create and Launch'} confirmTone="primary" message={pendingWizardAction === 'schedule' ? `Schedule “${form.name}” for ${fmtDate(scheduleToIso(form.scheduledAt, form.timezone), form.timezone)}? The queue will wait until then and recheck provider, consent, and calling hours.` : `Authorize “${form.name}” to queue up to ${selectedEligibleCount} currently eligible contacts. Each call will recheck consent, opt-outs, provider status, and the calling window.`} />
      <ConfirmActionModal open={Boolean(launchTarget)} onClose={() => setLaunchTarget(null)} onConfirm={() => launchTarget && runCampaignAction(launchTarget.campaign.campaignId, launchTarget.action)} busy={actionBusy} title={launchTarget?.action === 'resume' ? 'Confirm Campaign Resume' : 'Confirm Live Campaign Launch'} confirmLabel={launchTarget?.action === 'resume' ? 'Resume campaign' : 'Launch campaign'} confirmTone="primary" message={`Confirm ${launchTarget?.action === 'resume' ? 'resume of' : 'launch of'} “${launchTarget?.campaign?.name || ''}”. Server-side tenant, script, service, consent, opt-out, provider, and calling-window checks run before any call.`} />
      <ConfirmActionModal open={Boolean(stopTarget)} onClose={() => setStopTarget(null)} onConfirm={() => stopTarget && runCampaignAction(stopTarget.campaignId, 'cancel')} busy={actionBusy} title="Stop this campaign?" confirmLabel="Stop campaign" message={`Pending queued calls in “${stopTarget?.name || ''}” will be cancelled. A provider call already in flight may finish; historical call records stay unchanged.`} />
      <ConfirmActionModal open={Boolean(archiveTarget)} onClose={() => setArchiveTarget(null)} onConfirm={() => archiveTarget && runCampaignAction(archiveTarget.campaignId, 'archive')} busy={actionBusy} title="Archive this campaign?" confirmLabel="Archive campaign" message={`“${archiveTarget?.name || ''}” will be hidden from the active campaign list and can never be resumed. Existing queue and call history remain available.`} />
    </div>
  );
}
