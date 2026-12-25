import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock3,
  FileText,
  Loader2,
  PhoneIncoming,
  RefreshCw,
  ShieldCheck,
  XCircle
} from 'lucide-react';
import { Button, Card, CardHeader, Modal, StatusNotice, StatusPill } from '../UI.jsx';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { humanizeError } from '../../lib/friendlyErrors.js';

function statusToneFor(code) {
  if (code === 'active_default') return 'emerald';
  if (code === 'publication_required') return 'amber';
  if (code === 'verification_required') return 'rose';
  if (code === 'unauthorized') return 'slate';
  return 'slate';
}

function StepIcon({ status }) {
  if (status === 'ok') return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />;
  if (status === 'failed') return <XCircle className="h-4 w-4 shrink-0 text-rose-600" />;
  if (status === 'warning') return <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />;
  return <Loader2 className="h-4 w-4 shrink-0 animate-spin text-teal-600" />;
}

export default function IncomingCallRoutingCard({ company = null, onCompanyChanged = null }) {
  const activeCompanyId = company?.companyId || '';
  const abortRef = useRef(null);

  const [routing, setRouting] = useState(null);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [activating, setActivating] = useState(false);
  const [authBusyId, setAuthBusyId] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [steps, setSteps] = useState([]);
  const [notice, setNotice] = useState('');
  const [errorObj, setErrorObj] = useState(null);

  const loadStatus = useCallback(async ({ verify = false } = {}) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    if (verify) setRefreshing(true);
    else setLoading(true);
    setErrorObj(null);
    try {
      const data = await apiFetch(`/api/inbound-routing/status${verify ? '?verify=1' : ''}`, {
        signal: controller.signal
      });
      if (controller.signal.aborted) return;
      setRouting(data);
      setSelectedId((prev) => {
        if (prev && data.companies?.some((c) => c.companyId === prev)) return prev;
        return data.activeCompany?.companyId || data.companies?.[0]?.companyId || '';
      });
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      setErrorObj(humanizeError(err));
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    loadStatus({ verify: false });
    const onUpdated = () => loadStatus({ verify: false });
    window.addEventListener('calling-studio:inbound-routing-updated', onUpdated);
    return () => {
      window.removeEventListener('calling-studio:inbound-routing-updated', onUpdated);
      abortRef.current?.abort();
    };
  }, [loadStatus, activeCompanyId]);

  const handleRefreshAndReconcile = async () => {
    setRefreshing(true);
    setNotice('');
    setErrorObj(null);
    try {
      const data = await apiFetch('/api/inbound-routing/reconcile', { method: 'POST' });
      setRouting(data);
      setNotice(
        data.provider?.liveReadback?.reachable
          ? `Provider read-back completed. Live Sarvam deployment reports app v${data.provider.liveReadback.appVersion ?? 'unknown'}.`
          : 'Routing status refreshed from MongoDB.'
      );
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setRefreshing(false);
    }
  };

  const handleToggleAuthorization = async (target, e) => {
    e.stopPropagation();
    if (!target || authBusyId || target.isDefaultIncoming) return;
    setAuthBusyId(target.companyId);
    setErrorObj(null);
    setNotice('');
    try {
      const nextAuthorized = !target.authorized;
      const updated = await apiFetch('/api/inbound-routing/authorization', {
        method: 'PATCH',
        body: JSON.stringify({ companyId: target.companyId, authorized: nextAuthorized })
      });
      setRouting(updated);
      setNotice(`${target.name} ${nextAuthorized ? 'authorized' : 'removed from'} incoming routing on ${provider.callingNumber || 'the shared calling number'}.`);
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setAuthBusyId('');
    }
  };

  const companies = routing?.companies || [];
  const activeCompany = routing?.activeCompany || null;
  const selectedCompany = companies.find((c) => c.companyId === selectedId) || null;
  const provider = routing?.provider || {};
  const route = routing?.route || {};

  const canOpenConfirm = Boolean(
    selectedCompany
    && !selectedCompany.isVerifiedActive
    && selectedCompany.eligibleToActivate
    && !activating
    && !refreshing
  );

  const handleActivate = async () => {
    if (!selectedCompany || activating) return;
    setConfirmOpen(false);
    setActivating(true);
    setNotice('');
    setErrorObj(null);
    setSteps([
      { step: 1, label: 'Verifying administrator permissions and target company…', status: 'running' },
      { step: 2, label: 'Checking MongoDB connectivity…', status: 'running' },
      { step: 3, label: 'Verifying shared Sarvam account and calling number…', status: 'running' },
      { step: 4, label: 'Applying Sarvam live inbound deployment update & reading back…', status: 'running' }
    ]);
    try {
      const result = await apiFetch('/api/inbound-routing/activate', {
        method: 'POST',
        body: JSON.stringify({ companyId: selectedCompany.companyId, confirm: true })
      });
      setSteps(result.steps || []);
      if (result.status) setRouting(result.status);
      window.dispatchEvent(new CustomEvent('calling-studio:inbound-routing-updated', { detail: { companyId: selectedCompany.companyId } }));
      setNotice(
        `${selectedCompany.name} is now verified and Active for Incoming Calls on ${provider.callingNumber || 'the shared calling number'} (app v${result.route?.verifiedAppVersion ?? '—'}). Outbound calls remain independent.`
      );
      await onCompanyChanged?.();
    } catch (err) {
      const payloadSteps = err?.payload?.steps;
      if (Array.isArray(payloadSteps) && payloadSteps.length > 0) setSteps(payloadSteps);
      else setSteps([]);
      setErrorObj(humanizeError(err));
      // Refresh actual DB/provider state honestly after failure
      await loadStatus({ verify: false }).catch(() => {});
    } finally {
      setActivating(false);
    }
  };

  return (
    <Card>
      <CardHeader
        title="Incoming Call Routing"
        subtitle="Select which single company answers new incoming calls on the shared calling number. Outbound calls stay independent."
        action={
          <Button
            type="button"
            disabled={loading || refreshing || activating}
            onClick={handleRefreshAndReconcile}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Checking Sarvam…' : 'Refresh Routing Status'}
          </Button>
        }
      />

      <div className="space-y-5 p-5">
        {errorObj && (
          <StatusNotice type="error" title={errorObj.title || 'Incoming Call Routing Error'}>
            <div>{errorObj.message}</div>
            {errorObj.actionHint && <div className="mt-1 text-[11px] opacity-90">{errorObj.actionHint}</div>}
          </StatusNotice>
        )}
        {notice && <StatusNotice type="success">{notice}</StatusNotice>}

        {/* Current Live Routing Summary */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-700">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              <PhoneIncoming className="h-3.5 w-3.5 text-teal-600" /> Connected Calling Number
            </div>
            <div className="mt-1 font-mono text-sm font-bold text-slate-900 dark:text-white">
              {loading ? 'Loading…' : (provider.callingNumber || 'Not configured')}
            </div>
            <div className="mt-1 text-[11px] text-slate-500">
              {provider.connected
                ? `Shared Sarvam connected${provider.deploymentId ? ` · ${provider.deploymentId}` : ''}`
                : 'Shared Sarvam credentials required'}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-700">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" /> Default Incoming Company
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-slate-900 dark:text-white">
                {loading ? 'Loading…' : (activeCompany?.name || 'Unassigned')}
              </span>
              {activeCompany && (
                <StatusPill tone={statusToneFor(activeCompany.routingStatus)}>
                  {activeCompany.routingStatusLabel}
                </StatusPill>
              )}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 font-mono truncate">
              {route.persisted ? `ID: ${route.defaultCompanyId}` : 'Not yet confirmed via routing activation'}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-700">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              <Bot className="h-3.5 w-3.5 text-indigo-600" /> Active Assistant &amp; Script
            </div>
            <div className="mt-1 text-sm font-bold text-slate-900 dark:text-white truncate">
              {loading ? 'Loading…' : (activeCompany?.assistantName || route.activeAssistantName || 'Not set')}
            </div>
            <div className="mt-1 flex items-center gap-1 text-[11px] text-slate-500">
              <FileText className="h-3 w-3 shrink-0" />
              <span className="truncate">
                {activeCompany?.scriptLabel
                  ? `${activeCompany.scriptLabel}${activeCompany.appVersion ? ` (app v${activeCompany.appVersion})` : ''}`
                  : 'Publication Required'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-[11px] text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 font-semibold">
              <Clock3 className="h-3.5 w-3.5 text-slate-400" />
              Last Verified Activation:
            </span>
            <span>{route.lastVerifiedAt ? formatDateTime(route.lastVerifiedAt) : 'Not verified yet'}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={provider.connected ? 'emerald' : 'amber'}>
              {provider.connected ? 'Sarvam Connected' : 'Sarvam Setup Required'}
            </StatusPill>
            <StatusPill tone={routing?.dbReady ? 'emerald' : 'rose'}>
              {routing?.dbReady ? 'MongoDB Operational' : 'Database Unavailable'}
            </StatusPill>
          </div>
        </div>

        {/* Company Selector + Primary Action */}
        <div className="flex flex-col gap-3 rounded-xl border border-slate-200 p-4 dark:border-slate-700 sm:flex-row sm:items-end">
          <label className="flex-1 text-xs font-semibold text-slate-700 dark:text-slate-200">
            Select Company for Default Incoming Calls
            <select
              value={selectedId}
              disabled={loading || activating || companies.length === 0}
              onChange={(e) => setSelectedId(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-normal text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              {companies.map((c) => (
                <option key={c.companyId} value={c.companyId}>
                  {c.name} — {c.routingStatusLabel}{c.appVersion ? ` (v${c.appVersion})` : ''}
                </option>
              ))}
            </select>
          </label>
          <Button
            type="button"
            variant="primary"
            disabled={!canOpenConfirm}
            onClick={() => setConfirmOpen(true)}
          >
            {activating ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Activating…
              </>
            ) : (
              'Set as Default Incoming Company'
            )}
          </Button>
        </div>

        {selectedCompany?.blockerReason && (
          <StatusNotice type={selectedCompany.routingStatus === 'publication_required' ? 'warning' : 'error'}>
            <strong>{selectedCompany.name}:</strong> {selectedCompany.blockerReason}
          </StatusNotice>
        )}

        {/* Safe Activation Progress Trace */}
        {steps.length > 0 && (
          <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
            <div className="mb-2.5 text-[11px] font-bold uppercase tracking-wide text-slate-500">
              Activation Progress &amp; Verification Trace
            </div>
            <ul className="space-y-2 text-xs">
              {steps.map((s) => (
                <li key={`${s.step}-${s.label}`} className="flex items-start gap-2">
                  <StepIcon status={s.status} />
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-800 dark:text-slate-100">
                      Step {s.step}: {s.label}
                    </div>
                    {s.detail && <div className="text-[11px] text-slate-500">{s.detail}</div>}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Eligible Companies Matrix */}
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
          <table className="w-full min-w-[680px] text-left text-xs">
            <thead className="border-b border-slate-100 bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:bg-slate-950/60">
              <tr>
                <th className="px-4 py-2.5">Company</th>
                <th className="px-4 py-2.5">AI Assistant</th>
                <th className="px-4 py-2.5">Published Script</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Number Access</th>
                <th className="px-4 py-2.5">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {loading && companies.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    Loading eligible company workspaces…
                  </td>
                </tr>
              ) : companies.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    No active company workspaces found.
                  </td>
                </tr>
              ) : (
                companies.map((c) => (
                  <tr
                    key={c.companyId}
                    onClick={() => setSelectedId(c.companyId)}
                    className={`cursor-pointer transition hover:bg-slate-50/70 dark:hover:bg-slate-800/40 ${
                      c.companyId === selectedId ? 'bg-teal-50/40 dark:bg-teal-950/20' : ''
                    }`}
                  >
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900 dark:text-white">{c.name}</div>
                      <div className="font-mono text-[10px] text-slate-400">{c.companyId}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-700 dark:text-slate-200">{c.assistantName || '—'}</td>
                    <td className="px-4 py-3 text-slate-700 dark:text-slate-200">
                      {c.scriptLabel ? (
                        <span>
                          {c.scriptLabel}
                          {c.appVersion ? <span className="ml-1 font-mono text-[10px] text-slate-500">(app v{c.appVersion})</span> : null}
                        </span>
                      ) : (
                        <span className="text-slate-400">No published script</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <StatusPill tone={statusToneFor(c.routingStatus)}>{c.routingStatusLabel}</StatusPill>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        disabled={c.isDefaultIncoming || authBusyId === c.companyId}
                        onClick={(e) => handleToggleAuthorization(c, e)}
                        title={c.isDefaultIncoming ? 'Change Default Incoming Company before revoking access' : 'Toggle shared calling number authorization'}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-50 ${
                          c.authorized
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                        }`}
                      >
                        {authBusyId === c.companyId ? 'Updating…' : (c.authorized ? 'Authorized' : 'Assign Number')}
                      </button>
                    </td>
                    <td className="px-4 py-3 text-[11px] text-slate-500 max-w-[260px]">
                      {c.blockerReason || (c.isVerifiedActive ? 'Handles all new incoming calls.' : 'Ready to activate.')}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Provider Limitations & Outbound Independence Note */}
        {Array.isArray(routing?.limitations) && routing.limitations.length > 0 && (
          <StatusNotice type="info" title="Shared Sarvam Routing Architecture">
            <ul className="list-disc space-y-1 pl-4 text-[11px]">
              {routing.limitations.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </StatusNotice>
        )}
      </div>

      {/* Confirmation Dialog */}
      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="Confirm Default Incoming Company"
      >
        <div className="space-y-4 text-xs">
          <p className="text-slate-600 dark:text-slate-300">
            This will switch live incoming calls on <strong>{provider.callingNumber || 'the connected number'}</strong> to the selected company after verifying MongoDB, calling number ownership, and Sarvam read-back.
          </p>
          <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Current Default</div>
              <div className="mt-0.5 font-semibold text-slate-900 dark:text-white">{activeCompany?.name || 'Unassigned'}</div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">New Default</div>
              <div className="mt-0.5 font-semibold text-teal-700 dark:text-teal-300">{selectedCompany?.name}</div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">AI Assistant</div>
              <div className="mt-0.5 font-semibold text-slate-900 dark:text-white">{selectedCompany?.assistantName || '—'}</div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Published Script</div>
              <div className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                {selectedCompany?.scriptLabel} (app v{selectedCompany?.appVersion})
              </div>
            </div>
          </div>
          <p className="text-[11px] text-slate-500">
            Existing/in-progress calls retain their original company context, and outbound calls from other companies remain independent. If Sarvam verification fails, the previous working inbound configuration is preserved.
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => setConfirmOpen(false)}>Cancel</Button>
            <Button type="button" variant="primary" onClick={handleActivate}>
              Confirm &amp; Activate
            </Button>
          </div>
        </div>
      </Modal>
    </Card>
  );
}
