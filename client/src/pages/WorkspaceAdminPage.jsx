import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity, ArrowLeft, ArrowUpRight, Bot, Building2, CheckCircle2, Circle, Clock3,
  Eye, EyeOff, FileText, KeyRound, LockKeyhole, LogOut, PhoneCall, RefreshCw,
  Settings2, ShieldCheck, Users, XCircle
} from 'lucide-react';
import CompanySwitcher from '../components/CompanySwitcher.jsx';
import IncomingCallRoutingCard from '../components/admin/IncomingCallRoutingCard.jsx';
import { Button, Card, CardHeader, LoadingState, PageHeader, StatusNotice, StatusPill } from '../components/UI.jsx';
import { apiFetch, setWorkspaceAdminToken } from '../lib/api.js';

const CompanyPage = lazy(() => import('./operations/CompanyPage.jsx'));
const AgentsPage = lazy(() => import('./AgentsPage.jsx'));
const SettingsPage = lazy(() => import('./operations/SettingsPage.jsx'));
const IntegrationsPage = lazy(() => import('./operations/IntegrationsPage.jsx'));

const ADMIN_SECTIONS = [
  { id: 'overview', label: 'Overview', icon: Activity },
  { id: 'profile', label: 'Company Profile', icon: Building2 },
  { id: 'integrations', label: 'Integrations', icon: KeyRound },
  { id: 'numbers', label: 'Calling Numbers', icon: PhoneCall },
  { id: 'assistant', label: 'AI Assistant', icon: Bot },
  { id: 'scripts', label: 'Scripts & Knowledge Base', icon: FileText },
  { id: 'team', label: 'Team & Permissions', icon: Users },
  { id: 'activity', label: 'Activity Logs', icon: Clock3 },
  { id: 'privacy', label: 'Security & Privacy', icon: ShieldCheck },
  { id: 'settings', label: 'Workspace Settings', icon: Settings2 }
];

const ADMIN_ROLES = new Set(['owner', 'company_admin', 'platform_admin']);
const SUPPORTS_REAUTH = (user) => Boolean(user?.passwordEnabled !== false);

function Panel({ company, section, onCompanyChanged, user, health, telephonyStatus, onActivateCompany, darkMode, onToggleDarkMode }) {
  const [overview, setOverview] = useState(null);
  const [activity, setActivity] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!company?.companyId) return;
    setBusy(true);
    setError('');
    try {
      const [readiness, numberStatus, events] = await Promise.all([
        apiFetch(`/api/companies/${company.companyId}/readiness`),
        apiFetch('/api/telephony/status'),
        apiFetch(`/api/companies/${company.companyId}/activity`).catch(() => ({ activity: [] }))
      ]);
      setOverview({ readiness, numberStatus });
      setActivity(events.activity || []);
    } catch (failure) {
      setError(failure?.message || 'Workspace readiness could not be loaded.');
    } finally {
      setBusy(false);
    }
  }, [company?.companyId]);

  useEffect(() => { refresh(); }, [refresh]);

  if (section === 'profile') return <CompanyPage user={user} company={company} onCompanyChanged={onCompanyChanged} />;
  if (section === 'team') return <CompanyPage user={user} company={company} onCompanyChanged={onCompanyChanged} />;
  if (section === 'numbers') return (
    <div className="space-y-5">
      {user?.role === 'admin' && (
        <IncomingCallRoutingCard company={company} onCompanyChanged={onCompanyChanged} />
      )}
      <CompanyPage user={user} company={company} onCompanyChanged={onCompanyChanged} />
    </div>
  );
  if (section === 'assistant' || section === 'scripts') {
    return <AgentsPage user={user} uiMode="simple" company={company} telephonyStatus={telephonyStatus} health={health} initialTab={section === 'scripts' ? 'conversation' : 'overview'} />;
  }
  if (section === 'settings') return <SettingsPage user={user} company={company} darkMode={darkMode} onToggleDarkMode={onToggleDarkMode} telephonyStatus={telephonyStatus} />;

  if (section === 'integrations') {
    const readiness = overview?.readiness;
    const number = overview?.numberStatus;
    const ready = Boolean(number?.providerVerified && number?.databaseReady);
    return <div className="space-y-5">
      <PageHeader eyebrow="Account administration" title="Sarvam Integration" subtitle="This customer account uses its own encrypted Sarvam connection and authorized number." actions={<Button disabled={busy} onClick={refresh}><RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} /> Refresh status</Button>} />
      {error && <StatusNotice type="error">{error}</StatusNotice>}
      <SarvamAccountConnectionPanel company={company} currentStatus={number} ready={ready} onVerified={refresh} />
      <Card>
        <CardHeader title="Ready to call" subtitle="Each item is based on saved workspace and provider state; no call is simulated here." />
        <div className="grid gap-2 p-5 sm:grid-cols-2">{[
          ['Company profile', readiness?.profile?.complete],
          ['Provider configuration', number?.providerVerified],
          ['Authorized calling number', Boolean(number?.agentPhoneNumber && (number?.providerAccountMode === 'customer_account' || company?.isLive))],
          ['Approved current script', Boolean(readiness?.approvedScript && !readiness.approvedScript.stale)]
        ].map(([label, done]) => <div key={label} className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2.5 text-xs dark:border-slate-700"><span>{label}</span><StatusPill tone={done ? 'emerald' : 'amber'}>{done ? 'Ready' : 'Needs setup'}</StatusPill></div>)}</div>
      </Card>
      <Card><CardHeader title="Customer call route" subtitle={company?.name || 'Current company'} /><div className="p-5"><StatusNotice type="info" title="Calling uses this customer account’s verified Sarvam deployment">The selected number and encrypted Sarvam credentials belong to this customer account. A company switch never changes the provider route. Live calls also require this company’s complete profile and current approved script.</StatusNotice></div><div className="px-5 pb-5"><Link to="/workspace-admin?section=scripts&tab=conversation" className="inline-flex rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold dark:border-slate-700">Review assistant script</Link></div></Card>
    </div>;
  }

  if (section === 'activity') return <div className="space-y-5"><PageHeader eyebrow="Workspace administration" title="Activity Logs" subtitle="Recent company activity recorded by the application." actions={<Button disabled={busy} onClick={refresh}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>} />{error && <StatusNotice type="error">{error}</StatusNotice>}<Card><CardHeader title="Recent activity" subtitle={activity.length ? `${activity.length} recent records` : 'Only recorded events appear here.'} />{activity.length ? <div className="divide-y divide-slate-100 dark:divide-slate-800">{activity.map((event, index) => <div key={`${event.createdAt}-${index}`} className="flex flex-wrap items-start justify-between gap-2 px-5 py-3"><div><div className="text-xs font-semibold">{event.title || event.type}</div>{event.detail && <div className="mt-1 text-[11px] text-slate-500">{event.detail}</div>}</div><time className="text-[10px] text-slate-500">{event.createdAt ? new Date(event.createdAt).toLocaleString() : 'Time unavailable'}</time></div>)}</div> : <div className="px-5 pb-5 text-xs text-slate-500">No recent activity is recorded for this workspace.</div>}</Card></div>;

  if (section === 'privacy') return <PrivacyPanel company={company} />;

  return <div className="space-y-5">
    <PageHeader eyebrow="Workspace administration" title="Workspace overview" subtitle={`Configuration and readiness for ${company?.name || 'this company'}.`} actions={<Button disabled={busy} onClick={refresh}><RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} /> Refresh checks</Button>} />
    {error && <StatusNotice type="error">{error}</StatusNotice>}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <StatusCard label="Company profile" value={overview?.readiness?.profile?.complete ? 'Complete' : 'In progress'} good={Boolean(overview?.readiness?.profile?.complete)} />
      <StatusCard label="Provider status" value={overview?.numberStatus?.providerVerified ? 'Verified' : 'Needs attention'} good={Boolean(overview?.numberStatus?.providerVerified)} />
      <StatusCard label="Calling number" value={overview?.numberStatus?.agentPhoneNumber || 'Not configured'} good={Boolean(overview?.numberStatus?.agentPhoneNumber)} />
      <StatusCard label="Published script" value={overview?.readiness?.approvedScript ? `v${overview.readiness.approvedScript.number}` : 'Not approved'} good={Boolean(overview?.readiness?.approvedScript && !overview.readiness.approvedScript.stale)} />
    </div>
    <Card><CardHeader title="Setup progress" subtitle="Status is derived from the current workspace configuration." /><div className="space-y-2 p-5">{[
      ['Complete company profile', Boolean(overview?.readiness?.profile?.complete)],
      ['Review the assistant', Boolean((overview?.readiness?.profile?.complete))],
      ['Verify this customer account’s Sarvam deployment and number', Boolean(overview?.numberStatus?.providerVerified && overview?.numberStatus?.agentPhoneNumber)],
      ['Publish an approved script', Boolean(overview?.readiness?.approvedScript && !overview.readiness.approvedScript.stale)]
    ].map(([label, done]) => <div key={label} className="flex items-center gap-2 text-xs">{done ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <Circle className="h-4 w-4 text-slate-300" />}<span className={done ? 'text-slate-700 dark:text-slate-200' : 'text-slate-500'}>{label}</span></div>)}</div></Card>
    <Card><CardHeader title="Company activity" subtitle="The latest activity available for this workspace." />{activity.length ? <div className="divide-y divide-slate-100 dark:divide-slate-800">{activity.slice(0, 5).map((event, index) => <div key={`${event.createdAt}-${index}`} className="flex items-center justify-between gap-2 px-5 py-3 text-xs"><span className="font-medium">{event.title || event.type}</span><span className="text-[10px] text-slate-500">{event.createdAt ? new Date(event.createdAt).toLocaleString() : ''}</span></div>)}</div> : <p className="px-5 pb-5 text-xs text-slate-500">No activity has been recorded.</p>}</Card>
  </div>;
}

function SarvamAccountConnectionPanel({ company, currentStatus, ready, onVerified }) {
  const [integration, setIntegration] = useState(null);
  const [serverConfiguration, setServerConfiguration] = useState(null);
  const [apiKey, setApiKey] = useState('');
  const [modelApiKey, setModelApiKey] = useState('');
  const [orgId, setOrgId] = useState('');
  const [workspaceId, setWorkspaceId] = useState('');
  const [deploymentId, setDeploymentId] = useState('');
  const [callingNumber, setCallingNumber] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [initializing, setInitializing] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const result = await apiFetch('/api/account/integrations/sarvam');
      const record = result.integration || {};
      setIntegration(record);
      setServerConfiguration(result.serverConfiguration || null);
      setOrgId(record.voiceConfiguration?.orgId || result.serverConfiguration?.orgId || '');
      setWorkspaceId(record.voiceConfiguration?.workspaceId || result.serverConfiguration?.workspaceId || '');
      setDeploymentId(record.voiceConfiguration?.deploymentId || result.serverConfiguration?.deploymentId || '');
      setCallingNumber(record.voiceConfiguration?.callingNumber || result.serverConfiguration?.callingNumber || '');
    } catch (failure) {
      setError(failure?.message || 'Account integration status could not be loaded.');
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load, company?.companyId]);
  const save = async (event) => {
    event.preventDefault();
    if (!confirm || !apiKey || saving) return;
    setSaving(true); setError(''); setNotice('');
    try {
      const result = await apiFetch('/api/account/integrations/sarvam', {
        method: 'PUT', body: JSON.stringify({ apiKey, ...(modelApiKey ? { modelApiKey } : {}), orgId, workspaceId, deploymentId, callingNumber, confirmSharedImpact: true })
      });
      setIntegration(result.integration || null); setApiKey(''); setModelApiKey(''); setConfirm(false);
      setNotice('Sarvam deployment and calling number verified. Supplied API keys were stored encrypted for this account.');
    } catch (failure) { setError(failure?.message || 'Sarvam integration could not be verified.'); }
    finally { setSaving(false); }
  };
  const initializeFromServer = async () => {
    if (!serverConfiguration?.available || initializing || configured) return;
    const approved = window.confirm(
      `Import the verified server-side Sarvam configuration into the encrypted customer-account record for ${company?.name || 'this company'}? The connection will be shared with every company in this customer account.`
    );
    if (!approved) return;
    setInitializing(true); setError(''); setNotice('');
    try {
      const result = await apiFetch('/api/account/integrations/sarvam/initialize-from-server', {
        method: 'POST',
        body: JSON.stringify({ confirmSharedImpact: true })
      });
      setIntegration(result.integration || null);
      setApiKey(''); setModelApiKey(''); setConfirm(false);
      const voice = result.voiceVerification || {};
      const model = result.modelVerification || {};
      const voiceText = voice.outboundReady
        ? `Sarvam Voice Agents verified for ${result.integration?.voiceConfiguration?.callingNumber || 'the account calling number'}.`
        : `Credentials were encrypted, but live calling still needs attention: ${voice.error || 'provider verification is incomplete.'}`;
      const modelText = model.configured
        ? (model.ok ? ` Model API verified (${model.model || 'Sarvam'}).` : ` Model API needs attention: ${model.error || 'verification failed.'}`)
        : ' No Model API key is configured.';
      setNotice(`${voiceText}${modelText}`);
      await load();
      await onVerified?.();
    } catch (failure) {
      setError(failure?.message || 'Server-side Sarvam configuration could not be initialized.');
    } finally { setInitializing(false); }
  };
  const verify = async () => {
    if (verifying || !integration?.voiceApiConfigured) return;
    setVerifying(true); setError(''); setNotice('');
    try {
      const result = await apiFetch('/api/integrations/verify-sarvam-voice', { method: 'POST' });
      const status = result.telephony || {};
      setNotice(status.outboundReady
        ? `Sarvam verified for ${status.agentPhoneNumber}. Live outbound calling is ready for this customer account.`
        : status.lastError || 'Sarvam credentials were checked, but outbound calling is not ready yet.');
      await load();
      await onVerified?.();
    } catch (failure) { setError(failure?.message || 'Sarvam provider verification failed.'); }
    finally { setVerifying(false); }
  };
  const configured = Boolean(integration?.voiceApiConfigured);
  const tone = ready ? 'emerald' : (configured ? 'amber' : 'slate');
  return <Card>
    <CardHeader title="Sarvam Voice Agents" subtitle="Account level connection inherited by this account’s company workspaces." action={<StatusPill tone={tone}>{loading ? 'Checking' : ready ? 'Provider verified' : configured ? 'Connection saved' : 'Not connected'}</StatusPill>} />
    {error && <div className="px-5 pt-4"><StatusNotice type="error">{error}</StatusNotice></div>}
    {notice && <div className="px-5 pt-4"><StatusNotice type="success">{notice}</StatusNotice></div>}
    <div className="grid gap-3 p-5 sm:grid-cols-2">
      <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Customer account</div><div className="mt-1 text-sm font-semibold">{integration?.status === 'legacy_environment' ? 'Existing owner account' : 'This account'} · private to this customer</div><p className="mt-1 text-xs text-slate-500">A company switch never reconnects Sarvam or changes a phone route.</p></div>
      <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Connection record</div><div className="mt-1 text-sm font-semibold">{integration?.authStatus === 'connected' ? 'Sarvam MCP connected' : integration?.voiceApiConfigured ? 'Voice Agents API configured' : 'Connect a Sarvam account'}</div><p className="mt-1 text-xs text-slate-500">{integration?.lastVerifiedAt ? `Last verified ${new Date(integration.lastVerifiedAt).toLocaleString()}` : integration?.lastError || 'No provider verification has been recorded.'}</p></div>
      {integration?.voiceConfiguration?.callingNumber && <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Authorized account calling number</div><div className="mt-1 text-sm font-semibold">{integration.voiceConfiguration.callingNumber}</div><p className="mt-1 text-xs text-slate-500">Selected from the numbers reported by this account’s verified Sarvam deployment.</p></div>}
      <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Credential storage</div><div className="mt-1 text-sm font-semibold">{integration?.hasVoiceApiKey || integration?.hasModelApiKey ? 'Supplied keys encrypted on server' : serverConfiguration?.available ? 'Backend keys configured; account record not initialized' : 'No API key stored'}</div><p className="mt-1 text-xs text-slate-500">Keys are never returned to this page. {integration?.hasModelApiKey ? (integration.modelApiVerified ? 'Model API verified.' : integration.modelApiLastError || 'Model API verification is pending.') : ''}</p></div>
    </div>
    {serverConfiguration?.available && !configured && <div className="mx-5 mb-5 rounded-xl border border-teal-200 bg-teal-50/60 p-4 text-xs text-teal-950 dark:border-teal-900 dark:bg-teal-950/20 dark:text-teal-100">
      <div className="font-semibold">Verified server configuration is available</div>
      <p className="mt-1">The backend has a workspace key and matching non-secret account identifiers. Importing stores the key encrypted for this customer account; all companies in the account will use this same verified workspace.</p>
      <Button type="button" variant="primary" disabled={loading || saving || initializing || verifying} onClick={initializeFromServer} className="mt-3">
        {initializing ? 'Verifying and encrypting server configuration…' : 'Verify and securely initialize from server'}
      </Button>
    </div>}
    <form onSubmit={save} className="space-y-3 border-t border-slate-100 p-5 dark:border-slate-800">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-semibold">Sarvam API key<input type="password" autoComplete="new-password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={integration?.hasVoiceApiKey ? 'Enter a new key to replace the saved one' : 'Paste your Voice Agents workspace API key'} className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs font-normal dark:border-slate-700 dark:bg-slate-950" /></label>
        <label className="text-xs font-semibold">Sarvam model API key <span className="font-normal text-slate-500">(optional)</span><input type="password" autoComplete="new-password" value={modelApiKey} onChange={(event) => setModelApiKey(event.target.value)} placeholder={integration?.hasModelApiKey ? 'Leave blank to keep the saved key' : 'For company scoped chat and speech features'} className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs font-normal dark:border-slate-700 dark:bg-slate-950" /></label>
        <label className="text-xs font-semibold">Organisation ID<input value={orgId} onChange={(event) => setOrgId(event.target.value)} className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs font-normal dark:border-slate-700 dark:bg-slate-950" /></label>
        <label className="text-xs font-semibold">Workspace ID<input value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)} className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs font-normal dark:border-slate-700 dark:bg-slate-950" /></label>
        <label className="text-xs font-semibold">Deployment ID<input value={deploymentId} onChange={(event) => setDeploymentId(event.target.value)} className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs font-normal dark:border-slate-700 dark:bg-slate-950" /></label>
        <label className="text-xs font-semibold">Authorized calling number<input inputMode="tel" autoComplete="tel" value={callingNumber} onChange={(event) => setCallingNumber(event.target.value)} placeholder="+14155552671" className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs font-normal dark:border-slate-700 dark:bg-slate-950" /><span className="mt-1 block text-[10px] font-normal text-slate-500">Use the E.164 number shown under this deployment in your Sarvam account.</span></label>
      </div>
      <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/60 p-3 text-xs text-amber-950 dark:border-amber-900 dark:bg-amber-950/20 dark:text-amber-100"><input type="checkbox" checked={confirm} onChange={(event) => setConfirm(event.target.checked)} className="mt-0.5" /><span>I confirm this credential belongs to my Sarvam account and understand this connection is shared by every company in this customer account.</span></label>
      <div className="flex flex-wrap items-center gap-2"><Button type="submit" variant="primary" disabled={loading || saving || !apiKey || !orgId || !workspaceId || !deploymentId || !callingNumber || !confirm}>{saving ? 'Verifying with Sarvam…' : 'Verify and save account connection'}</Button><Button type="button" disabled={loading || saving || verifying || !configured} onClick={verify}>{verifying ? 'Checking live deployment…' : 'Verify live calling readiness'}</Button><Button type="button" disabled={loading || saving || verifying} onClick={load}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button></div>
      <p className="text-[11px] text-slate-500">Saving requires the unlocked Workspace Admin session. The backend checks that Sarvam reports this number on the selected deployment and stores the connection encrypted. Saving does not place a call or change another customer account’s routing.</p>
    </form>
  </Card>;
}

function StatusCard({ label, value, good }) {
  return <Card className="p-4"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{label}</div><div className="mt-2 flex items-center gap-2 text-sm font-semibold">{good ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <XCircle className="h-4 w-4 text-amber-600" />}<span className="truncate">{value}</span></div></Card>;
}

function PrivacyPanel({ company, title = 'Security & privacy' }) {
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let live = true;
    apiFetch('/api/settings').then((result) => { if (live) setSettings(result.settings || result); })
      .catch((failure) => { if (live) setError(failure?.message || 'Privacy settings could not be loaded.'); });
    return () => { live = false; };
  }, [company?.companyId]);
  const save = async (event) => {
    event.preventDefault();
    if (!settings || saving) return;
    setSaving(true); setError(''); setNotice('');
    try {
      const updated = await apiFetch('/api/settings', { method: 'PATCH', body: JSON.stringify({
        retentionDays: Number(settings.retentionDays || 90),
        recordingEnabledByDefault: Boolean(settings.recordingEnabledByDefault),
        requireExplicitRecordingConsent: true,
        privacyNotice: settings.privacyNotice || '',
        callingHours: settings.callingHours || {}
      }) });
      setSettings(updated.settings || updated);
      setNotice('Workspace privacy settings saved.');
    } catch (failure) { setError(failure?.message || 'Settings could not be saved.'); }
    finally { setSaving(false); }
  };
  return <div className="space-y-5"><PageHeader eyebrow="Workspace administration" title={title} subtitle="Workspace-scoped recording, retention and calling-hour settings." />{error && <StatusNotice type="error">{error}</StatusNotice>}{notice && <StatusNotice type="success">{notice}</StatusNotice>}<Card><CardHeader title="Data handling" subtitle={company?.name || 'Current workspace'} />{!settings ? <div className="p-5"><LoadingState label="Loading workspace privacy settings…" /></div> : <form onSubmit={save} className="space-y-4 p-5"><div className="grid gap-3 sm:grid-cols-2">
    <label className="rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-700"><span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Recording by default</span><select className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950" value={settings.recordingEnabledByDefault ? 'yes' : 'no'} onChange={(event) => setSettings((current) => ({ ...current, recordingEnabledByDefault: event.target.value === 'yes' }))}><option value="no">Disabled</option><option value="yes">Enabled when consent policy permits</option></select></label>
    <label className="rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-700"><span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Retention period (days)</span><input type="number" min="1" max="3650" className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950" value={settings.retentionDays || 90} onChange={(event) => setSettings((current) => ({ ...current, retentionDays: Number(event.target.value) }))} /></label>
    <div className="rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-700"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Explicit recording consent</div><div className="mt-2 font-semibold">Required</div></div>
    <div className="rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-700"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Calling timezone</div><div className="mt-2 font-semibold">{settings.callingHours?.timezone || company?.profile?.timezone || 'Unavailable'}</div></div>
    <label className="sm:col-span-2"><span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Privacy notice</span><textarea maxLength={1500} rows={3} className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950" value={settings.privacyNotice || ''} onChange={(event) => setSettings((current) => ({ ...current, privacyNotice: event.target.value }))} /></label>
    </div><StatusNotice type="info">Recording consent is enforced separately from call consent. Retention values may be limited by assigned plan and platform policy.</StatusNotice><Button type="submit" variant="primary" disabled={saving}>{saving ? 'Saving…' : 'Save workspace settings'}</Button></form>}</Card></div>;
}

function UnlockScreen({ user, company, busy, error, onUnlock, onBack }) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  return <div className="mx-auto grid min-h-[72vh] max-w-5xl place-items-center py-8">
    <div className="grid w-full gap-6 lg:grid-cols-[1fr_420px] lg:items-center">
      <div className="hidden lg:block"><div className="mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300"><ShieldCheck className="h-6 w-6" /></div><div className="text-xs font-semibold uppercase tracking-[0.15em] text-teal-700 dark:text-teal-300">Protected workspace area</div><h1 className="mt-3 text-3xl font-bold tracking-tight text-slate-900 dark:text-white">Company controls stay behind your account security.</h1><p className="mt-3 max-w-lg text-sm leading-6 text-slate-500 dark:text-slate-400">Confirm the same password you use to sign in. This unlock applies only to {company?.name || 'the selected workspace'} and this signed-in account.</p></div>
      <Card className="overflow-hidden"><div className="border-b border-slate-100 px-6 py-5 dark:border-slate-800"><div className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-2xl bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300"><LockKeyhole className="h-5 w-5" /></div><h2 className="text-center text-lg font-bold text-slate-900 dark:text-white">Unlock Workspace Admin</h2><p className="mt-1 text-center text-xs text-slate-500">Confirm your account password to access sensitive company settings.</p></div>
        <form className="space-y-4 p-6" onSubmit={(event) => { event.preventDefault(); onUnlock(password); }}>
          <div className="rounded-xl bg-slate-50 px-3 py-2.5 dark:bg-slate-800/60"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Signed in as</div><div className="mt-0.5 truncate text-xs font-semibold">{user?.name || user?.email}</div><div className="truncate text-[11px] text-slate-500">{user?.email}</div></div>
          <label className="block text-xs font-semibold">Account password<div className="relative mt-1.5"><input autoFocus required autoComplete="current-password" type={showPassword ? 'text' : 'password'} value={password} onChange={(event) => setPassword(event.target.value)} className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 pr-11 text-sm outline-none focus:border-teal-500 dark:border-slate-700 dark:bg-slate-950" /><button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword((value) => !value)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">{showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button></div></label>
          {error && <StatusNotice type="error">{error}</StatusNotice>}
          <Button type="submit" variant="primary" disabled={busy || !password} className="w-full justify-center">{busy ? 'Verifying…' : 'Unlock Admin Panel'}</Button>
          <Button type="button" disabled={busy} onClick={onBack} className="w-full justify-center"><ArrowLeft className="h-3.5 w-3.5" /> Back to workspace</Button>
          {!SUPPORTS_REAUTH(user) && <p className="text-center text-[11px] text-slate-500">This account uses external sign-in; use that provider’s reauthentication flow.</p>}
        </form>
      </Card>
    </div>
  </div>;
}

export default function WorkspaceAdminPage({ user, company, companies = [], onCompanyChanged, onLogout, health, telephonyStatus, onActivateCompany, darkMode, onToggleDarkMode }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const section = ADMIN_SECTIONS.some((item) => item.id === searchParams.get('section')) ? searchParams.get('section') : 'overview';
  const [unlocked, setUnlocked] = useState(false);
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [toast, setToast] = useState('');
  const idleAt = useRef(Date.now());
  const companyId = company?.companyId || '';
  const allowed = ADMIN_ROLES.has(company?.accessRole || '');
  const activeSection = useMemo(() => ADMIN_SECTIONS.find((item) => item.id === section) || ADMIN_SECTIONS[0], [section]);

  const lock = useCallback(async (reason = '') => {
    if (unlocked) await apiFetch('/api/auth/workspace-admin/lock', { method: 'POST', retryOnNetworkError: false }).catch(() => {});
    setWorkspaceAdminToken('');
    setUnlocked(false);
    setUnlockError('');
    if (reason) setToast(reason);
  }, [unlocked]);

  useEffect(() => {
    setWorkspaceAdminToken('');
    setUnlocked(false);
    setUnlockError('');
  }, [companyId]);

  useEffect(() => {
    const resetIdle = () => { idleAt.current = Date.now(); };
    const onServerLock = (event) => {
      setWorkspaceAdminToken('');
      setUnlocked(false);
      setUnlockError(event?.detail?.error || 'Workspace Admin authorization expired. Unlock it again.');
    };
    window.addEventListener('pointerdown', resetIdle, { passive: true });
    window.addEventListener('keydown', resetIdle, { passive: true });
    window.addEventListener('workspace-admin-locked', onServerLock);
    let lastHeartbeat = Date.now();
    const timer = window.setInterval(async () => {
      if (!unlocked) return;
      if (Date.now() - idleAt.current >= 15 * 60_000) {
        await lock('Workspace Admin locked after 15 minutes of inactivity.');
        return;
      }
      if (Date.now() - lastHeartbeat >= 60_000 && idleAt.current > lastHeartbeat) {
        lastHeartbeat = Date.now();
        try { await apiFetch('/api/auth/workspace-admin/heartbeat', { method: 'POST', retryOnNetworkError: false, body: JSON.stringify({ companyId }) }); }
        catch { /* 401 dispatches the lock event with a safe status message. */ }
      }
    }, 30_000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pointerdown', resetIdle);
      window.removeEventListener('keydown', resetIdle);
      window.removeEventListener('workspace-admin-locked', onServerLock);
    };
  }, [unlocked, lock, companyId]);

  useEffect(() => {
    const onNav = () => {
      if (!window.location.pathname.startsWith('/workspace-admin')) {
        if (unlocked) apiFetch('/api/auth/workspace-admin/lock', { method: 'POST', retryOnNetworkError: false }).catch(() => {});
        setWorkspaceAdminToken('');
      }
    };
    window.addEventListener('popstate', onNav);
    return () => window.removeEventListener('popstate', onNav);
  }, [unlocked]);

  const unlock = async (password) => {
    if (!companyId || unlockBusy) return;
    setUnlockBusy(true);
    setUnlockError('');
    setToast('');
    try {
      const result = await apiFetch('/api/auth/workspace-admin/unlock', {
        method: 'POST', retryOnNetworkError: false,
        body: JSON.stringify({ companyId, password })
      });
      setWorkspaceAdminToken(result.workspaceAdminToken);
      idleAt.current = Date.now();
      setUnlocked(true);
    } catch (failure) {
      setUnlockError(failure?.message || 'Could not unlock Workspace Admin.');
    } finally {
      setUnlockBusy(false);
    }
  };

  const selectSection = (nextSection) => setSearchParams((current) => {
    const next = new URLSearchParams(current);
    next.set('section', nextSection);
    const tab = { team: 'access', numbers: 'calling', usage: 'usage', scripts: 'conversation' }[nextSection];
    if (tab) next.set('tab', tab); else next.delete('tab');
    return next;
  });

  const exitAdmin = async () => {
    await lock();
    navigate('/', { replace: true });
  };

  if (!allowed) return <div className="mx-auto max-w-3xl py-10"><StatusNotice type="error" title="Workspace Admin access required">Your role in this workspace does not include administration access.</StatusNotice><div className="mt-4"><Link to="/" className="text-sm font-semibold text-teal-700 hover:underline">Back to workspace</Link></div></div>;
  if (!companyId) return <LoadingState label="Loading the selected workspace…" />;
  if (!unlocked) return <UnlockScreen user={user} company={company} busy={unlockBusy} error={unlockError || toast} onUnlock={unlock} onBack={() => navigate('/')} />;

  return <div className="space-y-5">
    <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3"><div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300"><ShieldCheck className="h-5 w-5" /></div><div className="min-w-0"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Workspace Admin</div><div className="truncate text-base font-bold">{company.name}</div></div><div className="hidden min-w-[180px] sm:block"><CompanySwitcher companies={companies} active={company} isAdmin={user?.role === 'admin'} /></div></div>
      <div className="flex flex-wrap gap-2"><Button onClick={exitAdmin}><ArrowLeft className="h-3.5 w-3.5" /> Back to Workspace</Button><Button variant="primary" onClick={() => lock('Workspace Admin locked.')}><LockKeyhole className="h-3.5 w-3.5" /> Lock Admin</Button></div>
    </div>
    {toast && <StatusNotice type="info">{toast}</StatusNotice>}
    <div className="grid gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
      <aside className="h-fit rounded-2xl border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-slate-900" aria-label="Workspace administration navigation">
        <div className="px-3 pb-2 pt-2 text-[10px] font-bold uppercase tracking-[0.13em] text-slate-400">Administration</div>
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-1">{ADMIN_SECTIONS.map((item) => { const Icon = item.icon; const selected = item.id === section; return <button key={item.id} type="button" onClick={() => selectSection(item.id)} aria-current={selected ? 'page' : undefined} className={`flex min-w-0 items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[11px] font-semibold transition ${selected ? 'bg-teal-50 text-teal-800 dark:bg-teal-950/50 dark:text-teal-200' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800'}`}><item.icon className="h-4 w-4 shrink-0" /><span className="truncate">{item.label}</span></button>; })}</div>
        <div className="mt-2 border-t border-slate-100 pt-2 dark:border-slate-800"><button type="button" onClick={async () => { await lock(); onLogout?.(); }} className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[11px] font-semibold text-slate-500 hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/30"><LogOut className="h-4 w-4" /> Sign out</button></div>
      </aside>
      <div className="min-w-0"><Suspense fallback={<div className="grid min-h-[30vh] place-items-center"><LoadingState label={`Opening ${activeSection.label.toLowerCase()}…`} /></div>}><Panel key={section} company={company} section={section} onCompanyChanged={onCompanyChanged} user={user} health={health} telephonyStatus={telephonyStatus} onActivateCompany={onActivateCompany} darkMode={darkMode} onToggleDarkMode={onToggleDarkMode} /></Suspense></div>
    </div>
    <p className="text-center text-[10px] text-slate-400">Administrative authorization is limited to this account and workspace. It expires after inactivity and has a one-hour maximum lifetime.</p>
  </div>;
}
