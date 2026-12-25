import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Command,
  Database,
  LogOut,
  Moon,
  PhoneOutgoing,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  UserRound,
  X
} from 'lucide-react';
import CompanySwitcher from './CompanySwitcher.jsx';
import { formatRoleLabel } from '../lib/friendlyErrors.js';

function initials(name = '') {
  return String(name).trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || 'U';
}

function getCallingState({ health, telephonyStatus, company }) {
  const dbReady = health?.dbMode === 'mongodb'
    && health?.dbVerified !== false
    && health?.dbPingOk !== false
    && health?.dbWriteReadVerified !== false;
  if (!health) return { label: 'Checking services', tone: 'slate', dbReady: false };
  if (!dbReady) return { label: 'Database unavailable', tone: 'rose', dbReady: false };
  if (!telephonyStatus?.outboundReady) return { label: 'Calling not ready', tone: 'amber', dbReady: true };
  if (telephonyStatus.providerAccountMode === 'customer_account') {
    return telephonyStatus.publishedCompanyScript
      ? { label: 'Calling ready', tone: 'emerald', dbReady: true }
      : { label: 'Publish a script', tone: 'amber', dbReady: true };
  }
  if (!company?.isLive) return { label: 'Company not live', tone: 'amber', dbReady: true };
  return { label: 'Calling ready', tone: 'emerald', dbReady: true };
}

export default function AppHeader({
  companyInfo,
  user,
  health,
  telephonyStatus,
  notifications = [],
  notificationsUnavailable = false,
  isAdmin = false,
  uiMode = 'simple',
  onChangeUiMode,
  themeMode = 'system',
  onThemeChange,
  onRefreshHealth,
  onRefreshNotifications,
  onMarkNotificationsRead,
  onLogout,
  onOpenMobileMenu,
  pageTitle = 'Dashboard',
  searchItems = []
}) {
  const navigate = useNavigate();
  const rootRef = useRef(null);
  const searchInputRef = useRef(null);
  const [openPanel, setOpenPanel] = useState('');
  const [query, setQuery] = useState('');
  const state = getCallingState({ health, telephonyStatus, company: companyInfo?.active });
  const accountCalling = telephonyStatus?.providerAccountMode === 'customer_account';
  const scriptReady = accountCalling ? Boolean(telephonyStatus.publishedCompanyScript) : Boolean(companyInfo?.active?.isLive);
  const visibleNotifications = useMemo(() => (
    uiMode === 'advanced'
      ? notifications
      : notifications.filter((item) => item.audience === 'business' || !item.audience)
  ), [notifications, uiMode]);
  const unreadNotifications = visibleNotifications.filter((item) => !item.isRead);
  const matches = searchItems.filter((item) => `${item.label} ${item.group || ''}`.toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => {
    const onPointerDown = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) setOpenPanel('');
    };
    const onKeyDown = (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpenPanel('search');
        requestAnimationFrame(() => searchInputRef.current?.focus());
      }
      if (event.key === 'Escape') setOpenPanel('');
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const go = (path) => {
    setOpenPanel('');
    setQuery('');
    navigate(path);
  };
  const submitSearch = (event) => {
    event.preventDefault();
    const clean = query.trim();
    if (!clean) return;
    const first = matches[0];
    if (first) go(first.to);
    else go(`/leads?q=${encodeURIComponent(clean)}`);
  };

  const statusColor = {
    emerald: 'bg-emerald-500',
    amber: 'bg-amber-500',
    rose: 'bg-rose-500',
    slate: 'bg-slate-400'
  }[state.tone];

  return (
    <header ref={rootRef} className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#101626]/92 backdrop-blur-xl">
      <div className="min-h-[68px] px-3 sm:px-5 xl:px-7 flex items-center gap-2.5 sm:gap-4">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          className="lg:hidden shrink-0 w-9 h-9 grid place-items-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
          aria-label="Open navigation"
        >
          <span className="sr-only">Open navigation</span>
          <span className="flex flex-col gap-1" aria-hidden="true"><i className="w-4 h-0.5 bg-current rounded" /><i className="w-4 h-0.5 bg-current rounded" /><i className="w-3 h-0.5 bg-current rounded" /></span>
        </button>

        <div className="hidden lg:flex items-center gap-3 min-w-0 shrink-0">
          <div className="w-[1px] h-8 bg-slate-200 dark:bg-slate-700" />
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[11px] text-slate-400">
              <span>{companyInfo?.active?.name || 'Workspace'}</span>
              <ChevronRight className="w-3 h-3" />
            </div>
            <div className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100 truncate">{pageTitle}</div>
          </div>
        </div>

        <div className="min-w-0 max-w-[min(42vw,220px)] sm:max-w-none">
          <CompanySwitcher
            companies={companyInfo?.companies || []}
            active={companyInfo?.active}
            isAdmin={isAdmin}
            compact
          />
        </div>

        <div className="flex-1" />

        <div className="relative flex items-center gap-2 sm:gap-2.5">
          <form onSubmit={submitSearch} className={`relative ${openPanel === 'search' ? 'w-[min(52vw,330px)]' : 'hidden lg:block lg:w-[min(24vw,260px)]'}`}>
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
            <input
              ref={searchInputRef}
              value={query}
              onFocus={() => setOpenPanel('search')}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search workspace…"
              aria-label="Search pages and customers"
              className="h-9 w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/80 pl-9 pr-12 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:border-teal-400 focus:ring-2 focus:ring-teal-500/15"
            />
            <kbd className="absolute right-2 top-1/2 -translate-y-1/2 hidden sm:inline-flex items-center gap-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-1.5 py-0.5 text-[9px] font-medium text-slate-400"><Command className="w-2.5 h-2.5" /> K</kbd>
          </form>

          <button
            type="button"
            onClick={() => {
              setOpenPanel((panel) => panel === 'search' ? '' : 'search');
              requestAnimationFrame(() => searchInputRef.current?.focus());
            }}
            aria-label="Open search"
            className="lg:hidden w-9 h-9 grid place-items-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
          ><Search className="w-4 h-4" /></button>

          <button
            type="button"
            onClick={() => go('/outbound')}
            className="hidden sm:inline-flex h-9 items-center gap-2 rounded-xl bg-teal-600 px-3.5 text-xs font-semibold text-white shadow-sm hover:bg-teal-700 transition"
          >
            <PhoneOutgoing className="w-3.5 h-3.5" /><span>Make a Call</span>
          </button>
          <button type="button" onClick={() => go('/outbound')} aria-label="Make a call" className="sm:hidden w-9 h-9 grid place-items-center rounded-xl bg-teal-600 text-white"><PhoneOutgoing className="w-4 h-4" /></button>

          <button
            type="button"
            onClick={() => { onRefreshHealth?.(); setOpenPanel((panel) => panel === 'status' ? '' : 'status'); }}
            className={`hidden md:inline-flex h-9 items-center gap-2 rounded-xl border px-2.5 text-[11px] font-semibold transition ${
              state.tone === 'emerald'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
                : state.tone === 'rose'
                  ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300'
                  : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300'
            }`}
            aria-expanded={openPanel === 'status'}
          >
            <span className={`h-2 w-2 rounded-full ${statusColor}`} />
            {state.label}
          </button>

          <button
            type="button"
            onClick={() => { onRefreshNotifications?.(); setOpenPanel((panel) => panel === 'notifications' ? '' : 'notifications'); }}
            aria-label={`Notifications${unreadNotifications.length ? `, ${unreadNotifications.length} unread` : ''}`}
            className="relative w-9 h-9 grid place-items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Bell className="w-4 h-4" />
            {unreadNotifications.length > 0 && <span className="absolute -right-1 -top-1 grid h-[17px] min-w-[17px] place-items-center rounded-full bg-rose-500 px-1 text-[9px] font-bold text-white">{unreadNotifications.length > 9 ? '9+' : unreadNotifications.length}</span>}
          </button>

          <button
            type="button"
            onClick={() => setOpenPanel((panel) => panel === 'profile' ? '' : 'profile')}
            aria-label="Open profile menu"
            aria-expanded={openPanel === 'profile'}
            className="flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-1 pr-1.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-violet-100 text-[10px] font-bold text-violet-700 dark:bg-violet-950 dark:text-violet-300">{initials(user?.name)}</span>
            <span className="hidden xl:block max-w-[110px] truncate text-[11px] font-semibold text-slate-700 dark:text-slate-200">{user?.name}</span>
            <ChevronDown className="hidden xl:block h-3.5 w-3.5 text-slate-400" />
          </button>

          {openPanel === 'search' && (
            <div className="app-popover-enter absolute right-0 top-12 z-50 w-[min(94vw,390px)] rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 shadow-2xl">
              <div className="px-2 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">{query ? 'Matches' : 'Jump to'}</div>
              <div className="max-h-72 overflow-y-auto">
                {(query ? matches : searchItems.slice(0, 6)).slice(0, 7).map((item) => (
                  <button key={item.to} type="button" onClick={() => go(item.to)} className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800">
                    <span className="grid h-8 w-8 place-items-center rounded-lg bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300"><item.icon className="h-4 w-4" /></span>
                    <span className="min-w-0 flex-1"><span className="block text-xs font-semibold text-slate-800 dark:text-slate-100">{item.label}</span><span className="block text-[10px] text-slate-400">{item.group}</span></span>
                    <ChevronRight className="h-3.5 w-3.5 text-slate-300" />
                  </button>
                ))}
                {query.trim() && (
                  <button type="button" onClick={() => go(`/leads?q=${encodeURIComponent(query.trim())}`)} className="mt-1 flex w-full items-center gap-3 rounded-xl border-t border-slate-100 px-2.5 py-2.5 text-left text-xs font-semibold text-teal-700 hover:bg-teal-50 dark:border-slate-800 dark:text-teal-300 dark:hover:bg-teal-950/40">
                    <Search className="h-4 w-4" /> Search customers and leads for “{query.trim()}”
                  </button>
                )}
                {query && matches.length === 0 && <p className="px-3 py-2 text-[11px] text-slate-500">No matching page. Search customers and leads to continue.</p>}
              </div>
              <div className="mt-1 flex items-center justify-between border-t border-slate-100 px-2 pt-2 text-[10px] text-slate-400 dark:border-slate-800"><span>Search pages and customer records</span><button type="button" onClick={() => setOpenPanel('')} className="inline-flex items-center gap-1 hover:text-slate-700 dark:hover:text-slate-200"><X className="h-3 w-3" /> Close</button></div>
            </div>
          )}

          {openPanel === 'status' && (
            <div className="app-popover-enter absolute right-12 top-12 z-50 w-[min(92vw,350px)] rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 shadow-2xl">
              <div className="mb-3 flex items-center justify-between"><div><div className="text-sm font-semibold text-slate-900 dark:text-white">Service status</div><div className="text-[10px] text-slate-500">Current checks from this workspace</div></div><button type="button" onClick={onRefreshHealth} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Refresh service status"><RefreshCw className="h-3.5 w-3.5" /></button></div>
              <div className="space-y-2">
                <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5 dark:bg-slate-800/60"><span className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300"><Database className="h-3.5 w-3.5" />Customer database</span><span className={`text-[11px] font-semibold ${state.dbReady ? 'text-emerald-600' : 'text-rose-600'}`}>{state.dbReady ? 'Connected' : health ? 'Unavailable' : 'Checking'}</span></div>
                <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5 dark:bg-slate-800/60"><span className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300"><ShieldCheck className="h-3.5 w-3.5" />Voice provider</span><span className={`text-[11px] font-semibold ${telephonyStatus?.outboundReady ? 'text-emerald-600' : 'text-amber-600'}`}>{telephonyStatus?.outboundReady ? 'Verified' : 'Not ready'}</span></div>
                <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5 dark:bg-slate-800/60"><span className="text-xs text-slate-600 dark:text-slate-300">{accountCalling ? 'Published CRM script' : 'Company on phone line'}</span><span className={`text-[11px] font-semibold ${scriptReady ? 'text-emerald-600' : 'text-amber-600'}`}>{accountCalling ? (scriptReady ? `Sarvam v${telephonyStatus.publishedCompanyScript.appVersion}` : 'Publication needed') : (scriptReady ? 'Live' : 'Not live')}</span></div>
              </div>
              {(!state.dbReady || !telephonyStatus?.outboundReady || !scriptReady) && <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[11px] leading-relaxed text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{!state.dbReady ? (health?.dbReason || 'Verified database storage is unavailable. Outbound calling is blocked until storage is restored.') : !telephonyStatus?.outboundReady ? (telephonyStatus?.lastError || 'Verify the voice provider and calling line in Integrations.') : 'Publish this company’s script in AI Assistant.'}</div>}
              {isAdmin && <button type="button" onClick={() => go('/integrations')} className="mt-3 w-full rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white dark:bg-slate-100 dark:text-slate-900">Open Integrations</button>}
            </div>
          )}

          {openPanel === 'notifications' && (
            <div className="app-popover-enter absolute right-10 top-12 z-50 w-[min(92vw,390px)] overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl">
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
                <div><div className="text-sm font-semibold text-slate-900 dark:text-white">Tasks & alerts</div><div className="text-[10px] text-slate-500">{unreadNotifications.length} unread · {visibleNotifications.length} total</div></div>
                <div className="flex items-center gap-1">
                  {unreadNotifications.length > 0 && <button type="button" onClick={() => onMarkNotificationsRead?.(unreadNotifications.map((item) => item.id), true)} className="rounded-lg px-2 py-1.5 text-[10px] font-semibold text-teal-700 hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-teal-950/40">Mark all read</button>}
                  <button type="button" onClick={onRefreshNotifications} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Refresh tasks"><RefreshCw className="h-3.5 w-3.5" /></button>
                </div>
              </div>
              {notificationsUnavailable && <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-[10px] leading-relaxed text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">Task data could not be refreshed. Any listed items may be out of date.</div>}
              <div className="max-h-[min(65vh,420px)] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                {visibleNotifications.length === 0 ? <div className="p-7 text-center">{notificationsUnavailable ? <AlertTriangle className="mx-auto mb-2 h-6 w-6 text-amber-500" /> : <CheckCircle2 className="mx-auto mb-2 h-6 w-6 text-emerald-500" />}<div className="text-xs font-semibold text-slate-800 dark:text-slate-200">{notificationsUnavailable ? 'Task data unavailable' : 'All caught up'}</div><p className="mt-1 text-[10px] text-slate-500">{notificationsUnavailable ? 'Refresh the database connection before relying on an empty task list.' : 'No open tasks or alerts.'}</p></div> : visibleNotifications.slice(0, 8).map((item) => (
                  <div key={item.id} className={`flex items-start gap-2 px-3 py-3 ${item.isRead ? 'opacity-70' : ''}`}>
                    <button type="button" onClick={() => { if (!item.isRead) onMarkNotificationsRead?.([item.id], true); go(item.route || '/'); }} className="flex min-w-0 flex-1 items-start gap-3 rounded-lg px-1 py-1 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70">
                      <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${item.severity === 'urgent' ? 'text-rose-600' : item.severity === 'warning' ? 'text-amber-600' : 'text-teal-600'}`} />
                      <span className="min-w-0 flex-1"><span className="block text-xs font-semibold text-slate-900 dark:text-white">{item.title}</span><span className="mt-0.5 block line-clamp-2 text-[10px] text-slate-500">{item.detail}</span><span className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-teal-700 dark:text-teal-300">{item.actionLabel || 'Open'}<ChevronRight className="h-3 w-3" /></span></span>
                    </button>
                    <button type="button" onClick={() => onMarkNotificationsRead?.([item.id], !item.isRead)} className="shrink-0 rounded-lg px-2 py-1 text-[9px] font-semibold text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label={`${item.isRead ? 'Mark unread' : 'Mark read'}: ${item.title}`}>{item.isRead ? 'Read' : 'Mark read'}</button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {openPanel === 'profile' && (
            <div className="app-popover-enter absolute right-0 top-12 z-50 w-[min(90vw,280px)] rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 shadow-2xl">
              <div className="flex items-center gap-3 px-2.5 py-2"><span className="grid h-9 w-9 place-items-center rounded-xl bg-violet-100 text-xs font-bold text-violet-700 dark:bg-violet-950 dark:text-violet-300">{initials(user?.name)}</span><span className="min-w-0"><span className="block truncate text-xs font-semibold text-slate-900 dark:text-white">{user?.name}</span><span className="block truncate text-[10px] text-slate-500">{user?.email}</span></span></div>
              <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
              <label className="flex items-center justify-between gap-2 px-2.5 py-2 text-[11px] text-slate-600 dark:text-slate-300"><span className="inline-flex items-center gap-2">{themeMode === 'dark' ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}Appearance</span><select value={themeMode} onChange={(event) => onThemeChange?.(event.target.value)} className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10px] text-slate-700 outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
              {isAdmin && <button type="button" onClick={() => onChangeUiMode?.(uiMode === 'advanced' ? 'simple' : 'advanced')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-[11px] text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800"><span>Admin interface</span><span className="font-semibold text-violet-700 dark:text-violet-300">{uiMode === 'advanced' ? 'Advanced' : 'Simple'}</span></button>}
              <button type="button" onClick={() => go('/settings')} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[11px] text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800"><Settings className="h-3.5 w-3.5" />Settings</button>
              {isAdmin && user?.userId !== 'usr-local-dev' && user?.userId && <p className="px-2.5 py-1.5 text-[10px] text-slate-500">Account ID <code className="select-all">{user.userId}</code></p>}
              {user?.platformAccess && <button type="button" onClick={() => go('/master-admin')} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[11px] font-semibold text-violet-700 hover:bg-violet-50 dark:text-violet-300 dark:hover:bg-slate-800"><Settings className="h-3.5 w-3.5" />Master Admin</button>}
              <button type="button" onClick={() => { setOpenPanel(''); onLogout?.(); }} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"><LogOut className="h-3.5 w-3.5" />Sign out</button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
