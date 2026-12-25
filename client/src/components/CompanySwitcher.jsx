import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  Loader2,
  LockKeyhole,
  PhoneIncoming,
  Plus,
  Search,
  Settings2
} from 'lucide-react';
import {
  apiFetch,
  getWorkspaceAdminToken,
  setActiveCompanyId,
  setWorkspaceAdminToken
} from '../lib/api.js';
import { humanizeError } from '../lib/friendlyErrors.js';
import { Button, Modal, StatusNotice } from './UI.jsx';
import AddCompanyWizard from './AddCompanyWizard.jsx';

export const INBOUND_ROUTING_EVENT = 'calling-studio:inbound-routing-updated';

export async function switchCompany(companyId) {
  await apiFetch('/api/auth/workspace-admin/lock', { method: 'POST', retryOnNetworkError: false }).catch(() => {});
  setWorkspaceAdminToken('');
  setActiveCompanyId(companyId);
  window.location.reload();
}

function companyMark(company) {
  const name = company?.name || 'Company';
  const parts = name.replace(/[^\p{L}\p{N}\s]/gu, '').trim().split(/\s+/).slice(0, 2);
  return parts.map((part) => part[0]?.toUpperCase()).join('') || 'CO';
}

function CompanyLogo({ company, compact = false }) {
  const [failed, setFailed] = useState(false);
  const url = company?.profile?.logoUrl;
  return (
    <span className={`grid shrink-0 place-items-center overflow-hidden border border-slate-200 bg-white font-bold text-violet-700 dark:border-slate-700 dark:bg-slate-800 dark:text-violet-300 ${compact ? 'h-8 w-8 rounded-lg text-[10px]' : 'h-9 w-9 rounded-xl text-[10px]'}`}>
      {url && !failed ? <img src={url} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" onError={() => setFailed(true)} /> : companyMark(company)}
    </span>
  );
}

export default function CompanySwitcher({ companies = [], active, isAdmin = false, compact = false }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [query, setQuery] = useState('');
  const ref = useRef(null);

  // Live incoming routing summary loaded from backend (never hardcoded)
  const [routingSummary, setRoutingSummary] = useState(null);
  const [routingLoading, setRoutingLoading] = useState(false);
  const [routingError, setRoutingError] = useState('');
  const [dropdownNotice, setDropdownNotice] = useState('');
  const routingAbortRef = useRef(null);

  // Independent confirmation + password re-verification dialog for Set Incoming
  const [confirmTarget, setConfirmTarget] = useState(null);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [needsReauth, setNeedsReauth] = useState(false);
  const [activating, setActivating] = useState(false);
  const [modalError, setModalError] = useState(null);

  const loadRoutingSummary = useCallback(async () => {
    if (!isAdmin) return;
    routingAbortRef.current?.abort();
    const controller = new AbortController();
    routingAbortRef.current = controller;
    setRoutingLoading(true);
    setRoutingError('');
    try {
      const data = await apiFetch('/api/inbound-routing/summary', {
        signal: controller.signal,
        retryOnNetworkError: false
      });
      if (controller.signal.aborted) return;
      setRoutingSummary(data);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      setRoutingError(err?.message || 'Could not load incoming routing status.');
    } finally {
      if (!controller.signal.aborted) setRoutingLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (open && isAdmin) {
      setDropdownNotice('');
      loadRoutingSummary();
    }
    return () => {
      if (!open) routingAbortRef.current?.abort();
    };
  }, [open, isAdmin, loadRoutingSummary]);

  useEffect(() => {
    const onRoutingChanged = () => {
      if (isAdmin) loadRoutingSummary();
    };
    window.addEventListener(INBOUND_ROUTING_EVENT, onRoutingChanged);
    return () => window.removeEventListener(INBOUND_ROUTING_EVENT, onRoutingChanged);
  }, [isAdmin, loadRoutingSummary]);

  useEffect(() => {
    const onOutside = (event) => {
      if (ref.current && !ref.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onOutside);
    return () => document.removeEventListener('pointerdown', onOutside);
  }, []);

  const routeByCompanyId = useMemo(() => {
    const map = new Map();
    for (const entry of (routingSummary?.companies || [])) {
      map.set(entry.companyId, entry);
    }
    return map;
  }, [routingSummary]);

  const activeIncomingCompanyId = routingSummary?.defaultCompanyId
    || companies.find((c) => c.isLive)?.companyId
    || '';

  const activeIncomingName = routingSummary?.defaultCompanyName
    || companies.find((c) => c.companyId === activeIncomingCompanyId)?.name
    || '';

  const filtered = useMemo(() => companies.filter((company) => (
    `${company.name || ''} ${company.profile?.industry || ''} ${company.agentName || ''}`.toLowerCase().includes(query.trim().toLowerCase())
  )), [companies, query]);

  const selectCompany = (companyId) => {
    if (companyId === active?.companyId) {
      setOpen(false);
      return;
    }
    switchCompany(companyId);
  };

  const openSetIncomingModal = (event, company) => {
    event.stopPropagation();
    const meta = routeByCompanyId.get(company.companyId) || null;
    setModalError(null);
    setPassword('');
    setShowPassword(false);
    setNeedsReauth(!getWorkspaceAdminToken());
    setConfirmTarget({
      company,
      meta
    });
    setOpen(false);
  };

  const closeModal = () => {
    if (activating) return;
    setConfirmTarget(null);
    setPassword('');
    setModalError(null);
  };

  const handleConfirmSetIncoming = async (event) => {
    event.preventDefault();
    if (!confirmTarget || activating) return;
    const targetId = confirmTarget.company.companyId;
    setActivating(true);
    setModalError(null);
    try {
      // Request Workspace Admin password re-verification whenever unlocked token is missing or expired
      if (needsReauth || !getWorkspaceAdminToken()) {
        if (!password) {
          setNeedsReauth(true);
          setModalError({
            title: 'Administrator confirmation required',
            message: 'Enter your account password to confirm changing live incoming call routing.'
          });
          setActivating(false);
          return;
        }
        const unlockCompanyId = active?.companyId || targetId;
        const unlockRes = await apiFetch('/api/auth/workspace-admin/unlock', {
          method: 'POST',
          retryOnNetworkError: false,
          companyId: unlockCompanyId,
          body: JSON.stringify({ companyId: unlockCompanyId, password })
        });
        setWorkspaceAdminToken(unlockRes.workspaceAdminToken);
        setNeedsReauth(false);
      }

      const activateRes = await apiFetch('/api/inbound-routing/activate', {
        method: 'POST',
        retryOnNetworkError: false,
        companyId: active?.companyId || targetId,
        body: JSON.stringify({ companyId: targetId, confirm: true })
      });

      const nextStatus = activateRes?.status;
      if (nextStatus) {
        setRoutingSummary({
          ok: true,
          dbReady: nextStatus.dbReady,
          callingNumber: nextStatus.provider?.callingNumber || '',
          providerConnected: Boolean(nextStatus.provider?.connected),
          deploymentId: nextStatus.provider?.deploymentId || '',
          lastVerifiedAt: nextStatus.route?.lastVerifiedAt || '',
          defaultCompanyId: nextStatus.activeCompany?.companyId || nextStatus.route?.defaultCompanyId || targetId,
          defaultCompanyName: nextStatus.activeCompany?.name || nextStatus.route?.defaultCompanyName || confirmTarget.company.name,
          routePersisted: Boolean(nextStatus.route?.persisted),
          companies: (nextStatus.companies || []).map((c) => ({
            companyId: c.companyId,
            name: c.name,
            authorized: Boolean(c.authorized),
            isDefaultIncoming: Boolean(c.isDefaultIncoming),
            isVerifiedActive: Boolean(c.isVerifiedActive),
            routingStatus: c.routingStatus,
            routingStatusLabel: c.routingStatusLabel,
            eligibleToActivate: Boolean(c.eligibleToActivate),
            assistantName: c.assistantName || '',
            scriptLabel: c.scriptLabel || '',
            appVersion: c.appVersion ?? null,
            blockerReason: c.blockerReason || ''
          }))
        });
      } else {
        await loadRoutingSummary();
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(INBOUND_ROUTING_EVENT, { detail: { companyId: targetId } }));
      }
      setDropdownNotice(`${confirmTarget.company.name} is now verified as Incoming Active.`);
      setConfirmTarget(null);
      setPassword('');
      setOpen(true);
    } catch (err) {
      const code = String(err?.code || err?.payload?.code || '');
      if (code.startsWith('WORKSPACE_ADMIN_') || err?.status === 423) {
        setWorkspaceAdminToken('');
        setNeedsReauth(true);
        setModalError({
          title: 'Password re-verification required',
          message: err?.message || 'Enter your account password to unlock incoming call routing.'
        });
      } else {
        setModalError(humanizeError(err));
        await loadRoutingSummary().catch(() => {});
      }
    } finally {
      setActivating(false);
    }
  };

  return (
    <div ref={ref} className={`relative ${compact ? 'w-10 sm:w-[min(42vw,220px)]' : 'w-full'}`}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className={`flex w-full items-center gap-2.5 rounded-xl text-left transition hover:bg-slate-100 dark:hover:bg-slate-800 ${compact ? 'px-1 py-1.5 sm:px-2' : 'px-2 py-2'}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Current company: ${active?.name || 'select company'}. Switch company.`}
      >
        <CompanyLogo company={active} compact />
        <span className={`min-w-0 flex-1 ${compact ? 'hidden sm:block' : ''}`}>
          <span className="block truncate text-xs font-semibold text-slate-900 dark:text-white">{active?.name || 'Select company'}</span>
          <span className="block truncate text-[10px] text-slate-500 dark:text-slate-400">{active?.agentName ? `Agent · ${active.agentName}` : active?.profile?.industry || 'Company workspace'}</span>
        </span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''} ${compact ? 'hidden sm:block' : ''}`} />
      </button>

      {open && (
        <div className="app-popover-enter absolute left-0 top-full z-50 mt-2 w-[min(94vw,380px)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
          {/* Compact Incoming Calling Number Section */}
          <div className="border-b border-slate-100 bg-slate-50/80 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  <PhoneIncoming className="h-3 w-3 shrink-0 text-emerald-600" />
                  Incoming Calling Number
                </div>
                <div className="mt-0.5 font-mono text-xs font-semibold text-slate-900 dark:text-white">
                  {isAdmin
                    ? (routingLoading && !routingSummary ? 'Checking…' : (routingSummary?.callingNumber || 'Not configured'))
                    : (activeIncomingName ? 'Shared calling line' : 'Not configured')}
                </div>
                <div className="mt-0.5 truncate text-[10px] text-slate-500 dark:text-slate-400">
                  {activeIncomingName
                    ? <>Answering as <strong className="text-slate-700 dark:text-slate-200">{activeIncomingName}</strong>{isAdmin && routingSummary && !routingSummary.routePersisted ? ' · Verification pending' : ''}</>
                    : 'No default incoming company active'}
                </div>
              </div>
              {isAdmin && (
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-semibold ${
                  routingSummary?.providerConnected
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                    : 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                }`}>
                  {routingSummary?.providerConnected ? 'Connected' : (routingLoading ? 'Checking' : 'Setup required')}
                </span>
              )}
            </div>
            {routingError && (
              <div className="mt-1.5 rounded-lg bg-rose-50 px-2 py-1 text-[10px] text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
                {routingError}
              </div>
            )}
            {dropdownNotice && (
              <div className="mt-1.5 rounded-lg bg-emerald-50 px-2 py-1 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
                {dropdownNotice}
              </div>
            )}
          </div>

          <div className="border-b border-slate-100 p-3 dark:border-slate-800">
            <div className="mb-2 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-slate-900 dark:text-white">Your workspaces</div>
                <div className="text-[10px] text-slate-500">Click a name to switch CRM. Use Set Incoming for live routing.</div>
              </div>
              <span className="rounded-lg bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-300">{companies.length}</span>
            </div>
            <label className="relative block">
              <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Find a company…"
                className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 text-[11px] text-slate-900 outline-none focus:border-teal-400 focus:ring-2 focus:ring-teal-500/15 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </label>
          </div>

          <div className="max-h-72 overflow-y-auto p-1.5" role="listbox" aria-label="Available company workspaces">
            {filtered.length === 0 ? (
              <div className="px-3 py-7 text-center text-xs text-slate-500">No matching company.</div>
            ) : filtered.map((company) => {
              const routeMeta = routeByCompanyId.get(company.companyId);
              const isIncomingActive = routeMeta
                ? routeMeta.isDefaultIncoming && (routeMeta.isVerifiedActive || company.companyId === activeIncomingCompanyId)
                : Boolean(company.companyId === activeIncomingCompanyId || company.isLive);
              const canShowSetIncoming = isAdmin
                && !company.archived
                && company.platformStatus !== 'pending_approval'
                && !isIncomingActive;

              return (
                <div
                  key={company.companyId}
                  className="flex w-full items-center gap-2 rounded-xl px-2 py-2 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  {/* Action 1: Switch CRM Workspace Only */}
                  <button
                    type="button"
                    role="option"
                    aria-selected={company.companyId === active?.companyId}
                    disabled={company.platformStatus === 'pending_approval'}
                    onClick={() => selectCompany(company.companyId)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <CompanyLogo company={company} />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-slate-900 dark:text-white">{company.name}</span>
                        {isIncomingActive && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                            <PhoneIncoming className="h-2.5 w-2.5" />
                            Incoming Active
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] text-slate-500 dark:text-slate-400">
                        {company.platformStatus === 'pending_approval'
                          ? 'Pending platform approval'
                          : company.archived
                            ? 'Historical records · Read-only'
                            : `${company.profile?.industry || 'Industry not set'}${company.agentName ? ` · Agent ${company.agentName}` : ''}`}
                      </span>
                    </span>
                    {company.companyId === active?.companyId && <Check className="h-4 w-4 shrink-0 text-teal-600" />}
                  </button>

                  {/* Action 2: Independent Set Incoming Button (Admin Only) */}
                  {canShowSetIncoming && (
                    <button
                      type="button"
                      onClick={(event) => openSetIncomingModal(event, company)}
                      title={routeMeta?.blockerReason || `Set ${company.name} as Default Incoming Company`}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold transition ${
                        routeMeta?.eligibleToActivate === false
                          ? 'border-amber-200 bg-amber-50/70 text-amber-800 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-emerald-700 dark:hover:bg-emerald-950/40 dark:hover:text-emerald-300'
                      }`}
                    >
                      <PhoneIncoming className="h-3 w-3" />
                      <span>Set Incoming</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex gap-1 border-t border-slate-100 p-1.5 dark:border-slate-800">
            <button type="button" onClick={() => { setOpen(false); navigate('/companies'); }} className="flex flex-1 items-center justify-center gap-2 rounded-xl px-2 py-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800"><Settings2 className="h-3.5 w-3.5" />Manage companies</button>
            <button type="button" onClick={() => { setOpen(false); setWizardOpen(true); }} className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-teal-50 px-2 py-2 text-[11px] font-semibold text-teal-700 hover:bg-teal-100 dark:bg-teal-950/40 dark:text-teal-300 dark:hover:bg-teal-950/70"><Plus className="h-3.5 w-3.5" />Add company</button>
          </div>
        </div>
      )}

      {/* Confirmation + Optional Password Re-Verification Modal */}
      <Modal
        open={Boolean(confirmTarget)}
        onClose={closeModal}
        title="Set Default Incoming Company"
      >
        {confirmTarget && (
          <form onSubmit={handleConfirmSetIncoming} className="space-y-4 text-xs">
            <p className="text-slate-600 dark:text-slate-300">
              Change live incoming calls on <strong>{routingSummary?.callingNumber || 'the connected calling number'}</strong> to <strong>{confirmTarget.company.name}</strong>? Your current CRM workspace will not switch.
            </p>

            <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Current Incoming</div>
                <div className="mt-0.5 font-semibold text-slate-900 dark:text-white">{activeIncomingName || 'Unassigned'}</div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">New Incoming</div>
                <div className="mt-0.5 font-semibold text-emerald-700 dark:text-emerald-300">{confirmTarget.company.name}</div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">AI Assistant</div>
                <div className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                  {confirmTarget.meta?.assistantName || confirmTarget.company.agentName || '—'}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Published Script</div>
                <div className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                  {confirmTarget.meta?.scriptLabel
                    ? `${confirmTarget.meta.scriptLabel}${confirmTarget.meta.appVersion ? ` (v${confirmTarget.meta.appVersion})` : ''}`
                    : 'Not published'}
                </div>
              </div>
            </div>

            {confirmTarget.meta?.blockerReason && (
              <StatusNotice type="warning" title={confirmTarget.meta.routingStatusLabel || 'Action Required'}>
                {confirmTarget.meta.blockerReason}
              </StatusNotice>
            )}

            {needsReauth && (
              <label className="block space-y-1.5 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                <span className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                  <LockKeyhole className="h-3.5 w-3.5 text-teal-600" />
                  Confirm account password to change live routing
                </span>
                <div className="relative">
                  <input
                    autoFocus
                    required
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="Enter your account password"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 pr-10 text-xs outline-none focus:border-teal-500 dark:border-slate-700 dark:bg-slate-950"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((value) => !value)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </label>
            )}

            {modalError && (
              <StatusNotice type="error" title={modalError.title || 'Activation Failed'}>
                <div>{modalError.message}</div>
                {modalError.actionHint && <div className="mt-1 text-[11px] opacity-90">{modalError.actionHint}</div>}
              </StatusNotice>
            )}

            <p className="text-[11px] text-slate-500">
              Outbound calling scripts and historical CRM records stay unchanged. If Sarvam verification fails, the previous working inbound configuration is preserved.
            </p>

            <div className="flex justify-end gap-2">
              <Button type="button" disabled={activating} onClick={closeModal}>Cancel</Button>
              <Button
                type="submit"
                variant="primary"
                disabled={activating || confirmTarget.meta?.eligibleToActivate === false || (needsReauth && !password)}
              >
                {activating ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Verifying &amp; Activating…
                  </>
                ) : (
                  'Confirm & Set Incoming'
                )}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      <AddCompanyWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onCreated={(company) => {
          setWizardOpen(false);
          if (company?.companyId && company.platformStatus === 'active') switchCompany(company.companyId);
          else if (company?.companyId) window.location.assign('/companies');
        }}
      />
    </div>
  );
}
