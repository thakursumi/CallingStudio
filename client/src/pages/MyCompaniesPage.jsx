import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, ArrowUpRight, Building2, Check, Plus, Settings2, ShieldCheck, Users } from 'lucide-react';
import AddCompanyWizard from '../components/AddCompanyWizard.jsx';
import { Button, Card, KpiCard, LoadingState, PageHeader, StatusNotice, StatusPill } from '../components/UI.jsx';
import { apiFetch, formatDateTime, setActiveCompanyId } from '../lib/api.js';

function Logo({ company }) {
  const [broken, setBroken] = useState(false);
  const label = String(company?.name || 'Company').replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]).join('').toUpperCase() || 'CO';
  return <span className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-2xl border border-slate-200 bg-white text-sm font-bold text-teal-700 dark:border-slate-700 dark:bg-slate-800 dark:text-teal-300">
    {company?.profile?.logoUrl && !broken ? <img src={company.profile.logoUrl} alt={`${company.name} logo`} className="h-full w-full object-cover" referrerPolicy="no-referrer" onError={() => setBroken(true)} /> : label}
  </span>;
}

function roleLabel(value = '') {
  return String(value || 'member').replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function CompanyCard({ company, recent, isDefault, onOpen, onDefault, onNavigate, onArchive, busy }) {
  const pending = company.platformStatus === 'pending_approval';
  const archived = company.platformStatus === 'archived' || company.archived;
  const hasSharedAccountRoute = Boolean(company.customerAccountId && company.customerAccountId !== 'acct-legacy-owner');
  const companyRole = company.accessRole || 'member';
  const canAdmin = ['owner', 'company_admin', 'platform_admin'].includes(companyRole);
  const canArchive = companyRole === 'owner' && !company.isDefault && !archived && !company.isLive;
  return <Card className="group overflow-hidden transition hover:-translate-y-0.5 hover:shadow-md">
    <div className="p-4 sm:p-5">
      <div className="flex items-start gap-3"><Logo company={company} />
        <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><h2 className="truncate text-base font-bold text-slate-900 dark:text-white">{company.name}</h2>
          {isDefault && <StatusPill tone="teal">Default</StatusPill>}
          <StatusPill tone={pending ? 'amber' : archived ? 'slate' : 'emerald'}>{pending ? 'Pending approval' : archived ? 'Archived' : company.platformStatus || 'Active'}</StatusPill>
        </div><p className="mt-1 truncate text-xs text-slate-500 dark:text-slate-400">{company.profile?.industry || 'Industry not set'}</p>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-slate-500"><span>{roleLabel(companyRole)}</span><span>Agent · {company.agentName || 'AI Assistant'}</span></div>
        </div>
      </div>
      {pending && <div className="mt-4"><StatusNotice type="warning">A platform administrator must approve this workspace before its CRM can be opened.</StatusNotice></div>}
      {archived && <div className="mt-4"><StatusNotice type="info">This workspace is archived. Its historical data is retained and read-only.</StatusNotice></div>}
      <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50">
        <div><div className="text-[10px] font-medium text-slate-500">Setup</div><div className="mt-0.5 text-xs font-semibold text-slate-800 dark:text-slate-200">{company.profileCompleteness?.complete ? 'Profile complete' : 'Setup in progress'}</div></div>
        <div><div className="text-[10px] font-medium text-slate-500">Calling route</div><div className="mt-0.5 truncate text-xs font-semibold text-slate-800 dark:text-slate-200">{company.isLive ? 'Default incoming + shared outbound' : hasSharedAccountRoute ? 'Shared account outbound' : 'Not assigned'}</div></div>
      </div>
      <div className="mt-4 min-h-12 border-t border-slate-100 pt-3 dark:border-slate-800"><div className="mb-1.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400"><Activity className="h-3 w-3" />Recent activity</div>
        <p className="line-clamp-2 text-xs text-slate-600 dark:text-slate-300">{pending ? 'Workspace request submitted for review.' : recent?.title || (company.createdAt ? `Workspace created ${formatDateTime(company.createdAt)}` : 'No recent activity recorded.')}</p>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        <Button variant="primary" disabled={pending || archived || busy} onClick={() => onOpen(company)}><ArrowUpRight className="h-3.5 w-3.5" />Open workspace</Button>
        {canAdmin && !pending && !archived && <Button onClick={() => onNavigate(company, '/company')}><Settings2 className="h-3.5 w-3.5" />Edit</Button>}
        {canAdmin && !pending && !archived && <Button onClick={() => onNavigate(company, '/company?tab=access')}><Users className="h-3.5 w-3.5" />Team</Button>}
        {canAdmin && !pending && !archived && <Button onClick={() => onNavigate(company, '/company?tab=calling')}><ShieldCheck className="h-3.5 w-3.5" />Calling</Button>}
        {!pending && !archived && !isDefault && <Button onClick={() => onDefault(company)}><Check className="h-3.5 w-3.5" />Default</Button>}
        {canArchive && <Button variant="subtle" disabled={busy} onClick={() => onArchive(company)}>Archive</Button>}
      </div>
    </div>
  </Card>;
}

function OnboardingChecklist({ company, usage, onNavigate }) {
  if (!company) return null;
  const hasSharedAccountRoute = Boolean(company.customerAccountId && company.customerAccountId !== 'acct-legacy-owner');
  const confirmedServices = [...(company.profile?.services || []), ...(company.profile?.products || [])]
    .filter((item) => (typeof item === 'string' ? true : item?.status === 'confirmed')).length;
  const steps = [
    { label: 'Complete company profile', done: company.profileCompleteness?.complete === true, action: 'Edit profile', route: '/company' },
    { label: 'Confirm at least one service', done: confirmedServices > 0, detail: confirmedServices ? `${confirmedServices} confirmed` : 'AI scripts only mention confirmed services', action: 'Review services', route: '/company' },
    {
      label: 'Create the AI agent draft',
      done: Number(company.scriptStatus?.versions) > 0
        || Number(company.scriptStatus?.approvedNumber) > 0
        || Boolean(company.scriptStatus?.approvedVersionId)
        || company.isLive === true
        || Number(usage?.scripts) > 0
        || Number(usage?.scriptVersions) > 0
        || Number(usage?.publishedScriptVersions) > 0,
      detail: company.isLive
        ? 'Verified live script published'
        : Number(usage?.publishedScriptVersions) > 0
          ? `${usage.publishedScriptVersions} published script ${usage.publishedScriptVersions === 1 ? 'version' : 'versions'} available (${usage.scriptVersions || usage.publishedScriptVersions} total)`
          : (Number(company.scriptStatus?.versions) > 0 || Number(usage?.scriptVersions) > 0 || Number(company.scriptStatus?.approvedNumber) > 0)
            ? 'Script draft available'
            : '',
      action: 'Open Agent Studio',
      route: '/agents'
    },
    { label: 'Test the assistant before calling', done: false, detail: 'Run a text test in Agent Studio; no call is placed', action: 'Test assistant', route: '/agents' },
    { label: 'Check the shared calling route', done: company.isLive === true || hasSharedAccountRoute, detail: company.isLive ? 'Default incoming and shared outbound route are assigned; provider readiness still applies' : hasSharedAccountRoute ? 'Shared account outbound number is available; provider readiness still applies' : 'No shared account number is configured for this workspace', action: 'Calling setup', route: '/company?tab=calling' },
    { label: 'Review CRM contacts and consent', done: Number(usage?.leads) > 0, detail: usage?.leads ? `${usage.leads} CRM contact records; consent is checked before attempts` : 'No contacts in this workspace yet', action: 'Open CRM', route: '/leads' }
  ];
  const completed = steps.filter((step) => step.done).length;
  return <Card className="overflow-hidden">
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 p-4 dark:border-slate-800 sm:p-5">
      <div><div className="text-[10px] font-semibold uppercase tracking-wide text-teal-700 dark:text-teal-300">Getting started · {company.name}</div><h2 className="mt-1 text-sm font-bold text-slate-900 dark:text-white">Workspace setup checklist</h2><p className="mt-1 text-xs text-slate-500">Status uses this workspace’s saved profile and CRM data. A shared route assignment does not verify provider readiness.</p></div>
      <StatusPill tone={completed === steps.length ? 'emerald' : 'teal'}>{completed} of {steps.length} complete</StatusPill>
    </div>
    <div className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-2 sm:p-4 xl:grid-cols-3">
      {steps.map((step) => <div key={step.label} className="flex min-w-0 items-start gap-2.5 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
        <span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full ${step.done ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-slate-100 text-slate-400 dark:bg-slate-800'}`}><Check className="h-3 w-3" /></span>
        <div className="min-w-0 flex-1"><div className="text-xs font-semibold text-slate-800 dark:text-slate-100">{step.label}</div><div className="mt-0.5 text-[10px] leading-relaxed text-slate-500">{step.detail || (step.done ? 'Complete' : 'Needs review')}</div></div>
        <button type="button" onClick={() => onNavigate(company, step.route)} className="shrink-0 text-[10px] font-semibold text-teal-700 hover:underline dark:text-teal-300">{step.action}</button>
      </div>)}
    </div>
  </Card>;
}

export default function MyCompaniesPage({ user, onCompanyCreated, onDefaultChanged }) {
  const [companies, setCompanies] = useState([]);
  const [defaultCompanyId, setDefaultCompanyId] = useState('');
  const [activities, setActivities] = useState({});
  const [usageByCompany, setUsageByCompany] = useState({});
  const [policy, setPolicy] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [wizardOpen, setWizardOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [directory, options] = await Promise.all([
        apiFetch('/api/companies'), apiFetch('/api/companies/onboarding-options')
      ]);
      const rows = directory.companies || [];
      setCompanies(rows); setDefaultCompanyId(directory.defaultCompanyId || ''); setPolicy(options.policy || null);
      const active = rows.filter((company) => company.platformStatus === 'active');
      const workspaceRows = await Promise.all(active.map(async (company) => {
        const [activity, usage] = await Promise.all([
          apiFetch(`/api/companies/${company.companyId}/activity`).catch(() => ({ activity: [] })),
          apiFetch(`/api/companies/${company.companyId}/usage`).catch(() => ({ usage: null }))
        ]);
        return [company.companyId, activity.activity?.[0] || null, usage.usage || null];
      }));
      setActivities(Object.fromEntries(workspaceRows.map(([id, activity]) => [id, activity])));
      setUsageByCompany(Object.fromEntries(workspaceRows.map(([id, _activity, usage]) => [id, usage])));
    } catch (err) { setError(err?.message || 'Could not load your company workspaces.'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => companies.filter((company) => `${company.name} ${company.profile?.industry || ''} ${company.agentName || ''}`.toLowerCase().includes(query.trim().toLowerCase())), [companies, query]);
  const activeCount = companies.filter((company) => company.platformStatus === 'active').length;
  const pendingCount = companies.filter((company) => company.platformStatus === 'pending_approval').length;
  const ownerCount = companies.filter((company) => company.accessRole === 'owner').length;
  const checklistCompany = companies.find((company) => company.companyId === defaultCompanyId && company.platformStatus === 'active')
    || companies.find((company) => company.platformStatus === 'active');

  const openWorkspace = (company) => {
    setActiveCompanyId(company.companyId);
    window.location.assign('/');
  };
  const setDefault = async (company) => {
    setBusyId(company.companyId); setError('');
    try {
      await apiFetch('/api/auth/me/default-workspace', { method: 'PATCH', body: JSON.stringify({ companyId: company.companyId }) });
      setDefaultCompanyId(company.companyId); setActiveCompanyId(company.companyId); onDefaultChanged?.();
      window.location.assign('/');
    } catch (err) { setError(err?.message || 'Could not change the default workspace.'); }
    finally { setBusyId(''); }
  };
  const navigateCompany = (company, route) => {
    setActiveCompanyId(company.companyId);
    window.location.assign(route);
  };
  const archiveCompany = async (company) => {
    if (!window.confirm(`Archive ${company.name}? The workspace will become read-only and its records will remain preserved.`)) return;
    setBusyId(company.companyId); setError('');
    try { await apiFetch(`/api/companies/${company.companyId}/archive`, { method: 'POST', body: JSON.stringify({ confirm: true }), retryOnNetworkError: false }); await load(); }
    catch (err) { setError(err?.message || 'Could not archive this workspace.'); }
    finally { setBusyId(''); }
  };
  const created = async (company) => {
    setWizardOpen(false);
    await load();
    onCompanyCreated?.();
    if (company?.platformStatus === 'active') openWorkspace(company);
  };

  return <div className="space-y-5">
    <PageHeader eyebrow={user?.email || 'Company workspaces'} title="My Companies" subtitle="Each company has its own CRM records, agent drafts, team access and settings. Switching workspaces does not change the phone route."
      actions={<Button variant="primary" onClick={() => setWizardOpen(true)}><Plus className="h-4 w-4" />Add company</Button>} />
    {error && <StatusNotice type="error">{error}</StatusNotice>}
    {policy?.selfServiceEnabled === false && <StatusNotice type="warning">New workspace creation is disabled by the platform owner.</StatusNotice>}
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <KpiCard label="Companies" value={companies.length} hint="Workspaces available to your account" icon={Building2} tone="teal" />
      <KpiCard label="Active workspaces" value={activeCount} hint="Ready to open" icon={Check} tone="emerald" />
      <KpiCard label="Pending approval" value={pendingCount} hint="Awaiting platform review" icon={ShieldCheck} tone="amber" />
      <KpiCard label="Owned by you" value={ownerCount} hint={`Maximum ${policy?.maxCompaniesPerAccount ?? '—'} under current policy`} icon={Users} tone="violet" />
    </div>
    {!loading && <OnboardingChecklist company={checklistCompany} usage={usageByCompany[checklistCompany?.companyId]} onNavigate={navigateCompany} />}
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <label className="relative block w-full sm:max-w-sm"><span className="sr-only">Search companies</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search companies, industry or agent…" className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-900" /></label>
      <span className="text-xs text-slate-500">Default workspace: {companies.find((company) => company.companyId === defaultCompanyId)?.name || 'Not selected'}</span>
    </div>
    {loading ? <div className="grid min-h-40 place-items-center"><LoadingState label="Loading company workspaces…" /></div>
      : filtered.length ? <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">{filtered.map((company) => <CompanyCard key={company.companyId} company={company}
        recent={activities[company.companyId]} isDefault={company.companyId === defaultCompanyId} busy={busyId === company.companyId}
        onOpen={openWorkspace} onDefault={setDefault} onNavigate={navigateCompany} onArchive={archiveCompany} />)}</div>
        : <Card className="p-8 text-center"><Building2 className="mx-auto h-8 w-8 text-slate-400" /><h2 className="mt-3 text-sm font-semibold text-slate-900 dark:text-white">{query ? 'No companies match this search' : 'Create your first company workspace'}</h2><p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500">Your workspaces start with an empty CRM, a private AI agent draft and industry-specific pipeline settings. Existing company contacts are never copied.</p><Button variant="primary" className="mt-4" onClick={() => setWizardOpen(true)}><Plus className="h-4 w-4" />Add company</Button></Card>}
    <AddCompanyWizard open={wizardOpen} onClose={() => setWizardOpen(false)} onCreated={created} />
  </div>;
}
