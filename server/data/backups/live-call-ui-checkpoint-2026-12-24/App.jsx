import { Component, Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  AudioLines,
  BarChart3,
  Building2,
  CalendarCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  Disc,
  History,
  Headphones,
  LockKeyhole,
  LogOut,
  Megaphone,
  PhoneIncoming,
  PhoneOutgoing,
  RefreshCw,
  Settings,
  Users,
  Workflow,
  X
} from 'lucide-react';
import AuthGate from './components/AuthGate.jsx';
import AppHeader from './components/AppHeader.jsx';
import FloatingCallPanel from './components/FloatingCallPanel.jsx';
import { LoadingState } from './components/UI.jsx';
import { apiFetch, getActiveCompanyId, getToken, getWorkspaceAdminToken, setActiveCompanyId, setToken, setUnauthorizedHandler, setWorkspaceAdminToken } from './lib/api.js';
import { formatRoleLabel } from './lib/friendlyErrors.js';
const lazyNamedPage = (loader, exportName) => lazy(() => loader().then((module) => ({ default: module[exportName] })));
const OverviewPage = lazy(() => import('./pages/OverviewPage.jsx'));
const CallDetailsPage = lazyNamedPage(() => import('./pages/CallsChannelsPages.jsx'), 'CallDetailsPage');
const CallHistoryPage = lazyNamedPage(() => import('./pages/CallsChannelsPages.jsx'), 'CallHistoryPage');
const CallRecordingsPage = lazyNamedPage(() => import('./pages/CallsChannelsPages.jsx'), 'CallRecordingsPage');
const InboundCallsPage = lazyNamedPage(() => import('./pages/CallsChannelsPages.jsx'), 'InboundCallsPage');
const OutboundCallsPage = lazyNamedPage(() => import('./pages/CallsChannelsPages.jsx'), 'OutboundCallsPage');
const AppointmentsPage = lazyNamedPage(() => import('./pages/CrmPages.jsx'), 'AppointmentsPage');
const FollowupsPage = lazyNamedPage(() => import('./pages/CrmPages.jsx'), 'FollowupsPage');
const LeadsPage = lazyNamedPage(() => import('./pages/CrmPages.jsx'), 'LeadsPage');
const CampaignsPage = lazy(() => import('./pages/CampaignsPage.jsx'));
const AnalyticsPage = lazyNamedPage(() => import('./pages/OperationsPages.jsx'), 'AnalyticsPage');
const AutomationsPage = lazyNamedPage(() => import('./pages/OperationsPages.jsx'), 'AutomationsPage');
const AccountPage = lazy(() => import('./pages/AccountPage.jsx'));
const WorkspaceSupportPage = lazy(() => import('./pages/operations/WorkspaceSupportPage.jsx'));
const MyCompaniesPage = lazy(() => import('./pages/MyCompaniesPage.jsx'));
const WorkspaceAdminPage = lazy(() => import('./pages/WorkspaceAdminPage.jsx'));
const VerifyEmailPage = lazyNamedPage(() => import('./components/AccountLinkPage.jsx'), 'VerifyEmailPage');
const ResetPasswordPage = lazyNamedPage(() => import('./components/AccountLinkPage.jsx'), 'ResetPasswordPage');
const AcceptWorkspaceInvitePage = lazyNamedPage(() => import('./components/AccountLinkPage.jsx'), 'AcceptWorkspaceInvitePage');
const MasterAdminApp = lazy(() => import('./masterAdmin/MasterAdminApp.jsx'));
const AcceptPlatformInvite = lazyNamedPage(() => import('./masterAdmin/MasterAdminApp.jsx'), 'AcceptPlatformInvite');

const NAV_GROUPS = [
  {
    label: 'Workspace',
    items: [
      { to: '/', label: 'Overview', icon: Activity, end: true },
      { to: '/companies', label: 'My Companies', icon: Building2, end: true, exactNoQuery: true },
      { to: '/outbound', label: 'Make a Call', icon: PhoneOutgoing },
      { to: '/calls', label: 'Call History', icon: History },
      { to: '/leads', label: 'Customers & Leads', icon: Users },
      { to: '/campaigns', label: 'Campaigns', icon: Megaphone },
      { to: '/followups', label: 'Follow-ups', icon: Clock },
      { to: '/appointments', label: 'Appointments', icon: CalendarCheck },
      { to: '/analytics', label: 'Reports', icon: BarChart3 }
    ]
  },
  {
    label: 'Administration',
    items: [
      { to: '/workspace-admin', label: 'Workspace Admin', icon: LockKeyhole, workspaceAdminOnly: true },
    ]
  },
  {
    label: 'Account',
    items: [
      { to: '/support', label: 'Help & Support', icon: Headphones, companyManagerOnly: true },
      { to: '/settings', label: 'My Profile', icon: Settings }
    ]
  }
];

// Technical tools shown only in Advanced Mode for Administrators
const ADVANCED_ADMIN_NAV = [
  { to: '/automations', label: 'Automations', icon: Workflow },
  { to: '/inbound', label: 'Incoming Log', icon: PhoneIncoming },
  { to: '/recordings', label: 'Audio Archive', icon: Disc }
];

function NavItemRow({ item, onClick, collapsed = false }) {
  const location = useLocation();
  return (
    <NavLink
      to={item.to}
      end={item.end}
      onClick={onClick}
      title={collapsed ? item.label : undefined}
      className={({ isActive }) => {
        const [targetPath, targetQuery] = item.to.split('?');
        const targetParams = new URLSearchParams(targetQuery || '');
        const currentParams = new URLSearchParams(location.search);
        const queryMatches = [...targetParams.entries()].every(([key, value]) => currentParams.get(key) === value);
        const active = item.exactNoQuery
          ? location.pathname === targetPath && !location.search
          : targetQuery
            ? location.pathname === targetPath && queryMatches
            : isActive;
        return `app-nav-item flex items-center ${collapsed ? 'justify-center px-2' : 'gap-2.5 px-3'} py-2.5 rounded-xl text-[12px] font-medium ${
          active
            ? 'bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300 font-semibold'
            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
        }`;
      }}
    >
      <item.icon className="w-4 h-4 shrink-0" />
      {!collapsed && <span className="truncate">{item.label}</span>}
    </NavLink>
  );
}

function AppShell() {
  const navigate = useNavigate();
  const location = useLocation();
  const [themeMode, setThemeMode] = useState(() => {
    const stored = localStorage.getItem('m2w_theme');
    return ['light', 'dark', 'system'].includes(stored) ? stored : 'system';
  });
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches || false);
  const darkMode = themeMode === 'dark' || (themeMode === 'system' && systemDark);
  const [preferredMode, setPreferredMode] = useState(() => (
    localStorage.getItem('m2w_ui_mode') === 'advanced' ? 'advanced' : 'simple'
  ));
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => (
    localStorage.getItem('m2w_sidebar_collapsed') === '1'
  ));
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [authBooting, setAuthBooting] = useState(true);
  const [bootError, setBootError] = useState('');
  const [authStatus, setAuthStatus] = useState(null);
  const [user, setUser] = useState(null);
  const [health, setHealth] = useState(null);
  const [telephonyStatus, setTelephonyStatus] = useState(null);
  const [companyInfo, setCompanyInfo] = useState({ companies: [], active: null });
  const [notificationsData, setNotificationsData] = useState({ notifications: [], unreadCount: 0, businessCount: 0, unavailable: true });
  const [databaseRetryBusy, setDatabaseRetryBusy] = useState(false);
  const [branding, setBranding] = useState(null);

  useEffect(() => {
    let active = true;
    apiFetch('/api/branding', { retryOnNetworkError: false })
      .then((res) => {
        if (!active || !res?.branding) return;
        setBranding(res.branding);
        if (res.branding.appName) document.title = res.branding.appName;
        if (res.branding.brandPrimaryColor) {
          document.documentElement.style.setProperty('--brand-primary', res.branding.brandPrimaryColor);
        }
        if (res.branding.faviconUrl) {
          let link = document.querySelector("link[rel~='icon']");
          if (!link) {
            link = document.createElement('link');
            link.rel = 'icon';
            document.head.appendChild(link);
          }
          link.href = res.branding.faviconUrl;
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const role = user?.role || 'agent';
  const isAdmin = role === 'admin';
  const uiMode = isAdmin && preferredMode === 'advanced' ? 'advanced' : 'simple';
  const databaseUnavailable = Boolean(user && (!health || (health.mongodbConfigured && !health.databaseReady)));

  const handleSetUiMode = (nextMode) => {
    if (!isAdmin && nextMode === 'advanced') return;
    const normalized = nextMode === 'advanced' ? 'advanced' : 'simple';
    setPreferredMode(normalized);
    localStorage.setItem('m2w_ui_mode', normalized);
  };

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem('m2w_sidebar_collapsed', next ? '1' : '0');
      return next;
    });
  };

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!media) return undefined;
    const update = () => setSystemDark(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    localStorage.setItem('m2w_theme', themeMode);
  }, [darkMode, themeMode]);

  const loadHealth = useCallback(async () => {
    try {
      const [h, tel] = await Promise.all([
        apiFetch('/api/health').catch(() => null),
        getToken() ? apiFetch('/api/telephony/status').catch(() => null) : Promise.resolve(null)
      ]);
      if (h) setHealth(h);
      if (tel) setTelephonyStatus(tel);
    } catch {
      setHealth(null);
    }
  }, []);

  const loadCompanies = useCallback(async () => {
    if (!getToken()) return;
    try {
      const data = await apiFetch('/api/companies');
      const stored = getActiveCompanyId();
      if (stored && !data.companies.some((c) => c.companyId === stored)) {
        setActiveCompanyId('');
        window.location.reload();
        return;
      }
      setCompanyInfo({ companies: data.companies || [], active: data.active || null });
      if (!data.active) navigate('/companies', { replace: true });
    } catch {
      // keep last known company
    }
  }, [navigate]);

  const [activating, setActivating] = useState(false);
  const [activateError, setActivateError] = useState('');
  const activateCompany = async () => {
    const active = companyInfo.active;
    if (!active || activating) return;
    const live = companyInfo.companies.find((c) => c.isLive);
    const ok = window.confirm(
      `Put ${active.name}'s published script on the phone line?\n\n`
      + `${live ? `${live.name} will stop being live` : 'The current script will stop being live'}, including for incoming calls, until you switch back.`
    );
    if (!ok) return;
    setActivating(true);
    setActivateError('');
    try {
      await apiFetch(`/api/companies/${active.companyId}/activate`, {
        method: 'POST',
        retryOnNetworkError: false,
        body: JSON.stringify({ confirm: true })
      });
      window.location.reload();
    } catch (err) {
      setActivateError(err?.message || 'Could not switch the phone line.');
      setActivating(false);
    }
  };

  const loadNotifications = useCallback(async () => {
    if (!getToken()) return;
    try {
      const data = await apiFetch('/api/notifications');
      setNotificationsData({
        ...(data || { notifications: [], unreadCount: 0, businessCount: 0 }),
        unavailable: data?.__dataStatus?.verified === false
      });
    } catch {
      setNotificationsData((current) => ({ ...current, unavailable: true }));
    }
  }, []);

  const retryDatabase = async () => {
    setDatabaseRetryBusy(true);
    if (isAdmin) {
      await apiFetch('/api/admin/database/reconnect', { method: 'POST', retryOnNetworkError: false }).catch(() => {});
    }
    await Promise.all([loadHealth(), loadCompanies(), loadNotifications()]);
    setDatabaseRetryBusy(false);
  };

  const markNotificationsRead = useCallback(async (ids, read = true) => {
    const cleanIds = [...new Set((ids || []).filter(Boolean))];
    if (!cleanIds.length) return;
    setNotificationsData((current) => {
      const notifications = (current.notifications || []).map((item) => cleanIds.includes(item.id) ? { ...item, isRead: read } : item);
      return { ...current, notifications, unreadCount: notifications.filter((item) => !item.isRead).length };
    });
    try {
      await apiFetch('/api/notifications/read', { method: 'PATCH', body: JSON.stringify({ ids: cleanIds, read }) });
    } catch {
      loadNotifications();
    }
  }, [loadNotifications]);

  const bootstrap = useCallback(async () => {
    setAuthBooting(true);
    setBootError('');
    try {
      const [statusRes, healthRes] = await Promise.all([
        apiFetch('/api/auth/status', { retryOnNetworkError: true }),
        apiFetch('/api/health', { retryOnNetworkError: true }).catch(() => null)
      ]);
      setAuthStatus(statusRes);
      setHealth(healthRes);

      if (getToken()) {
        try {
          const me = await apiFetch('/api/auth/me');
          setUser(me.user);
          loadCompanies();
          const [tel, notif] = await Promise.all([
            apiFetch('/api/telephony/status').catch(() => null),
            apiFetch('/api/notifications').catch(() => ({ notifications: [], unreadCount: 0, businessCount: 0, unavailable: true }))
          ]);
          if (tel) setTelephonyStatus(tel);
          if (notif) setNotificationsData({ ...notif, unavailable: Boolean(notif.unavailable || notif.__dataStatus?.verified === false) });
        } catch {
          setToken('');
          setUser(null);
        }
      }
    } catch (err) {
      setBootError(err?.message || 'Unable to reach Calling Studio server.');
    } finally {
      setAuthBooting(false);
    }
  }, [loadCompanies]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setTelephonyStatus(null);
      setNotificationsData({ notifications: [], unreadCount: 0, businessCount: 0, unavailable: true });
    });
    bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (location.pathname.startsWith('/workspace-admin') || !getWorkspaceAdminToken()) return;
    apiFetch('/api/auth/workspace-admin/lock', { method: 'POST', retryOnNetworkError: false }).catch(() => {});
    setWorkspaceAdminToken('');
  }, [location.pathname]);

  useEffect(() => {
    if (!user) return undefined;
    const pollMs = health?.dbInitializing
      ? 3_000
      : health?.dbMode === 'mongodb' && health?.dbVerified !== false && health?.dbWriteReadVerified !== false
        ? 45_000
        : 20_000;
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      loadHealth();
      loadNotifications();
    }, pollMs);
    const onFocus = () => {
      loadHealth();
      loadNotifications();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [user, health?.dbInitializing, health?.dbMode, health?.dbVerified, health?.dbWriteReadVerified, loadHealth, loadNotifications]);

  const logout = () => {
    apiFetch('/api/auth/workspace-admin/lock', { method: 'POST', retryOnNetworkError: false }).catch(() => {});
    setWorkspaceAdminToken('');
    setToken('');
    setUser(null);
  };

  const canManageCurrentTeam = isAdmin || ['owner', 'company_admin'].includes(companyInfo.active?.accessRole);
  const canUseWorkspaceAdmin = isAdmin || ['owner', 'company_admin'].includes(companyInfo.active?.accessRole);
  const canUseSupport = isAdmin || ['owner', 'company_admin', 'manager'].includes(companyInfo.active?.accessRole);

  const searchItems = [
    ...NAV_GROUPS.flatMap((group) => group.items
      .filter((item) => (!item.adminOnly || isAdmin) && (!item.companyAdminOnly || canManageCurrentTeam) && (!item.companyManagerOnly || canUseSupport) && (!item.workspaceAdminOnly || canUseWorkspaceAdmin))
      .map((item) => ({ ...item, group: group.label }))),
    ...(isAdmin ? ADVANCED_ADMIN_NAV.map((item) => ({ ...item, group: 'Admin tools' })) : [])
  ];
  const currentNavItem = searchItems
    .filter((item) => item.to !== '/')
    .sort((a, b) => b.to.length - a.to.length)
    .find((item) => {
      const [targetPath, targetQuery] = item.to.split('?');
      const currentParams = new URLSearchParams(location.search);
      const targetParams = new URLSearchParams(targetQuery || '');
      if (location.pathname !== targetPath && !location.pathname.startsWith(`${targetPath}/`)) return false;
      if (item.exactNoQuery) return !location.search;
      return [...targetParams.entries()].every(([key, value]) => currentParams.get(key) === value);
    });
  const pageTitle = location.pathname === '/'
    ? 'Dashboard'
    : location.pathname.startsWith('/calls/')
      ? 'Call details'
      : location.pathname === '/site-visits'
        ? 'Appointments'
        : currentNavItem?.label || 'Workspace';

  if (authBooting) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 grid place-items-center">
        <LoadingState label="Opening the CRM..." />
      </div>
    );
  }

  if (bootError && !authStatus) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-rose-200 dark:border-rose-900 bg-white dark:bg-slate-900 p-6 shadow-sm space-y-4">
          <div className="flex items-center gap-2.5 text-rose-700 dark:text-rose-300 font-bold text-base">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <span>Service temporarily unavailable</span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Could not connect to Calling Studio right now. Please try again in a moment or contact your administrator.
          </p>
          <button
            type="button"
            onClick={bootstrap}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-semibold text-xs py-2.5 transition"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Try Again
          </button>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthGate
        authStatus={authStatus}
        branding={branding}
        onAuthenticated={(u) => {
          setUser(u);
          loadCompanies();
          loadHealth();
          loadNotifications();
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex">
      {/* Mobile Sidebar Overlay */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/50 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Fixed Collapsible Desktop Sidebar + Mobile Drawer */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col transition-all duration-200 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 shrink-0 ${
          sidebarCollapsed ? 'w-64 lg:w-[72px]' : 'w-64'
        } ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div className={`h-[72px] ${sidebarCollapsed ? 'px-3 justify-center' : 'px-4 justify-between'} flex items-center border-b border-slate-100 dark:border-slate-800`}>
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-teal-600 text-white grid place-items-center shadow-sm shrink-0">
              <AudioLines className="w-5 h-5" />
            </div>
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-white">Calling Studio</div>
                <div className="text-[10px] font-medium text-slate-400">AI voice workspace</div>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Close navigation"
          >
            <X className="w-4 h-4" />
          </button>
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={toggleSidebarCollapsed}
              className="hidden lg:inline-flex p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          )}
        </div>

        <nav className="flex-1 overflow-y-auto px-2.5 py-4 space-y-5" aria-label="Primary navigation">
          {NAV_GROUPS.map((group) => {
            const items = group.items.filter((item) => (!item.adminOnly || isAdmin) && (!item.companyAdminOnly || canManageCurrentTeam) && (!item.companyManagerOnly || canUseSupport) && (!item.workspaceAdminOnly || canUseWorkspaceAdmin));
            if (!items.length) return null;
            return (
              <div key={group.label} className="space-y-1">
                {!sidebarCollapsed && <div className="px-3 pb-1 text-[9px] font-bold uppercase tracking-[0.14em] text-slate-400">{group.label}</div>}
                {items.map((item) => <NavItemRow key={item.to} item={item} collapsed={sidebarCollapsed} onClick={() => setMobileMenuOpen(false)} />)}
              </div>
            );
          })}

          {isAdmin && uiMode === 'advanced' && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1">
              {!sidebarCollapsed && <div className="px-3 pb-1 text-[9px] font-bold uppercase tracking-[0.14em] text-slate-400">Admin tools</div>}
              {ADVANCED_ADMIN_NAV.map((item) => (
                <NavItemRow
                  key={item.to}
                  item={item}
                  collapsed={sidebarCollapsed}
                  onClick={() => setMobileMenuOpen(false)}
                />
              ))}
            </div>
          )}
        </nav>

        <div className="p-2.5 border-t border-slate-100 dark:border-slate-800 space-y-2">
          {sidebarCollapsed && (
            <button
              type="button"
              onClick={toggleSidebarCollapsed}
              className="hidden lg:flex w-full items-center justify-center p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Expand sidebar"
              aria-label="Expand sidebar"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          )}

          {!sidebarCollapsed && (
            <div className="px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900 dark:text-white truncate">{user.name}</span>
                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 shrink-0">
                  {formatRoleLabel(role)}
                </span>
              </div>
              <div className="text-[11px] text-slate-500 truncate mt-0.5">{user.email}</div>
            </div>
          )}

          <div className={`flex items-center ${sidebarCollapsed ? 'flex-col gap-1.5' : 'gap-2'}`}>
            <button
              type="button"
              onClick={() => setThemeMode((mode) => ({ system: 'light', light: 'dark', dark: 'system' })[mode])}
              title={`Appearance: ${themeMode}. Click to change.`}
              className={`${sidebarCollapsed ? 'w-full' : 'flex-1'} inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800`}
            >
              <span aria-hidden="true">{themeMode === 'system' ? '◐' : themeMode === 'dark' ? '◑' : '☼'}</span>
              {!sidebarCollapsed && <span>{themeMode === 'system' ? 'System theme' : themeMode === 'dark' ? 'Dark theme' : 'Light theme'}</span>}
            </button>
            <button
              type="button"
              onClick={logout}
              className={`${sidebarCollapsed ? 'w-full' : ''} inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/40`}
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <AppHeader
          companyInfo={companyInfo}
          user={user}
          health={health}
          telephonyStatus={telephonyStatus}
          notifications={notificationsData.notifications || []}
          notificationsUnavailable={Boolean(notificationsData.unavailable)}
          onMarkNotificationsRead={markNotificationsRead}
          isAdmin={isAdmin}
          uiMode={uiMode}
          onChangeUiMode={handleSetUiMode}
          themeMode={themeMode}
          onThemeChange={setThemeMode}
          onRefreshHealth={loadHealth}
          onRefreshNotifications={loadNotifications}
          onLogout={logout}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          pageTitle={pageTitle}
          searchItems={searchItems}
        />

        {!databaseUnavailable && telephonyStatus?.providerAccountMode !== 'customer_account' && companyInfo.active && !companyInfo.active.isLive && (
          <div className="px-4 lg:px-8 py-2 bg-amber-50 border-b border-amber-200 text-[12px] text-amber-900">
            <strong>{companyInfo.active.name}</strong>'s script is not live on the phone line yet
            {companyInfo.companies.find((c) => c.isLive) ? ` (${companyInfo.companies.find((c) => c.isLive).name} is live)` : ''}.
            {isAdmin
              ? <> If it already has a published script, activate it below; otherwise publish it in <strong>AI Assistant</strong>.</>
              : <> Contact your administrator to activate it on the phone line.</>}
            {isAdmin && (
              <button
                type="button"
                disabled={activating}
                onClick={() => navigate('/workspace-admin?section=numbers&tab=calling')}
                className="ml-3 inline-flex items-center rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-semibold px-3 py-1"
              >
                {activating ? 'Switching…' : `Make ${companyInfo.active.name} live on the phone`}
              </button>
            )}
            {activateError && <div className="mt-1 text-rose-700 font-semibold">{activateError}</div>}
          </div>
        )}

        {databaseUnavailable ? (
          <main className="flex-1 px-3.5 sm:px-6 xl:px-8 py-8 max-w-[1100px] w-full mx-auto min-w-0">
            <section className="rounded-2xl border border-rose-200 bg-white p-6 shadow-sm dark:border-rose-900 dark:bg-slate-900 sm:p-8" role="alert">
              <div className="flex items-start gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300"><AlertTriangle className="h-5 w-5" /></span>
                <div className="min-w-0 flex-1">
                  <h1 className="text-lg font-semibold text-slate-900 dark:text-white">Customer database unavailable</h1>
                  <p className="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">Calling Studio cannot verify CRM records against MongoDB Atlas. Workspace data and statistics are hidden until the primary database passes its ping and read/write checks, so an offline snapshot is not shown as live data.</p>
                  {health?.dbReason && <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-200">{health.dbReason}</p>}
                  <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">Database status: {health?.databaseStatus || 'unavailable'}. Detailed connection diagnostics are restricted to administrators.</p>
                  <div className="mt-5 flex flex-wrap items-center gap-3">
                    <button type="button" onClick={retryDatabase} disabled={databaseRetryBusy} className="inline-flex items-center gap-2 rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-teal-700 disabled:opacity-60">
                      <RefreshCw className={`h-4 w-4 ${databaseRetryBusy ? 'animate-spin' : ''}`} />
                      {databaseRetryBusy ? 'Checking connection…' : isAdmin ? 'Retry MongoDB connection' : 'Refresh connection status'}
                    </button>
                    <span className="text-xs text-slate-500">Existing CRM records were not reset.</span>
                  </div>
                </div>
              </div>
            </section>
          </main>
        ) : (
        <main className="app-page-enter flex-1 px-3.5 sm:px-6 xl:px-8 py-5 sm:py-7 max-w-[1680px] w-full mx-auto min-w-0">
          <Suspense fallback={<div className="grid min-h-[45vh] place-items-center"><LoadingState label="Opening workspace…" /></div>}>
          <Routes>
            <Route
              path="/"
              element={
                <OverviewPage
                  health={health}
                  telephonyStatus={telephonyStatus}
                  notifications={notificationsData}
                  onRefreshNotifications={loadNotifications}
                  uiMode={uiMode}
                  user={user}
                  company={companyInfo.active}
                />
              }
            />
            <Route path="/agents" element={<Navigate to={`/workspace-admin?section=assistant${location.search ? `&${location.search.slice(1)}` : ''}`} replace />} />
            <Route path="/inbound" element={<InboundCallsPage health={health} telephonyStatus={telephonyStatus} uiMode={uiMode} user={user} company={companyInfo.active} onRefreshNotifications={loadNotifications} />} />
            <Route path="/outbound" element={<OutboundCallsPage health={health} telephonyStatus={telephonyStatus} uiMode={uiMode} user={user} company={companyInfo.active} onRefreshNotifications={loadNotifications} />} />
            <Route path="/campaigns" element={<CampaignsPage health={health} telephonyStatus={telephonyStatus} uiMode={uiMode} user={user} company={companyInfo.active} />} />
            <Route path="/leads" element={<LeadsPage uiMode={uiMode} user={user} company={companyInfo.active} onRefreshNotifications={loadNotifications} />} />
            <Route path="/followups" element={<FollowupsPage uiMode={uiMode} user={user} company={companyInfo.active} onRefreshNotifications={loadNotifications} />} />
            <Route path="/appointments" element={<AppointmentsPage uiMode={uiMode} user={user} company={companyInfo.active} onRefreshNotifications={loadNotifications} />} />
            <Route path="/site-visits" element={<AppointmentsPage uiMode={uiMode} user={user} company={companyInfo.active} onRefreshNotifications={loadNotifications} />} />
            <Route path="/calls" element={<CallHistoryPage uiMode={uiMode} user={user} company={companyInfo.active} onRefreshNotifications={loadNotifications} />} />
            <Route path="/calls/:id" element={<CallDetailsPage uiMode={uiMode} user={user} company={companyInfo.active} onRefreshNotifications={loadNotifications} />} />
            <Route path="/recordings" element={<CallRecordingsPage uiMode={uiMode} user={user} company={companyInfo.active} />} />
            <Route path="/automations" element={<AutomationsPage health={health} uiMode={uiMode} user={user} company={companyInfo.active} onRefreshNotifications={loadNotifications} />} />
            <Route path="/companies" element={<MyCompaniesPage user={user} onCompanyCreated={loadCompanies} onDefaultChanged={loadCompanies} />} />
            <Route path="/workspace-admin" element={<WorkspaceAdminPage user={user} company={companyInfo.active} companies={companyInfo.companies} onCompanyChanged={loadCompanies} onLogout={logout} health={health} telephonyStatus={telephonyStatus} onActivateCompany={activateCompany} darkMode={darkMode} onToggleDarkMode={() => setThemeMode(darkMode ? 'light' : 'dark')} />} />
            <Route path="/company" element={<Navigate to={`/workspace-admin?section=${({ access: 'team', calling: 'numbers' })[new URLSearchParams(location.search).get('tab')] || 'profile'}${location.search ? `&${location.search.slice(1)}` : ''}`} replace />} />
            <Route path="/analytics" element={<AnalyticsPage uiMode={uiMode} user={user} company={companyInfo.active} />} />
            <Route path="/integrations" element={<Navigate to="/workspace-admin?section=integrations" replace />} />
            <Route path="/support" element={<WorkspaceSupportPage key={companyInfo.active?.companyId || 'tickets'} />} />
            <Route path="/notices" element={<WorkspaceSupportPage notices={notificationsData.notifications.filter((item) => item.category === 'platform')} />} />
            <Route
              path="/settings"
              element={
                <AccountPage
                  darkMode={darkMode}
                  onToggleDarkMode={() => setThemeMode(darkMode ? 'light' : 'dark')}
                  uiMode={uiMode}
                  user={user}
                  company={companyInfo.active}
                  health={health}
                  telephonyStatus={telephonyStatus}
                />
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </Suspense>
        </main>
        )}
        {!databaseUnavailable && <FloatingCallPanel company={companyInfo.active} user={user} />}
      </div>
    </div>
  );
}

class PageErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, message: error?.message || 'Unexpected display error.' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50/80 dark:bg-rose-950/30 p-6 space-y-3 text-sm m-6">
          <h2 className="text-base font-bold text-rose-900 dark:text-rose-200">
            This screen needs a quick refresh
          </h2>
          <p className="text-xs text-rose-800 dark:text-rose-300 leading-relaxed">
            Reload the page to restore your workspace safely without affecting any saved records.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-xl bg-teal-600 hover:bg-teal-700 text-white px-4 py-2 text-xs font-semibold"
          >
            Reload Page
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <BrowserRouter>
      <PageErrorBoundary>
        <Suspense fallback={<div className="grid min-h-screen place-items-center"><LoadingState label="Opening Calling Studio…" /></div>}>
          <Routes>
            <Route path="/master-admin/*" element={<MasterAdminApp />} />
            <Route path="/accept-invite" element={<AcceptPlatformInvite />} />
            <Route path="/verify-email" element={<VerifyEmailPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/accept-workspace-invite" element={<AcceptWorkspaceInvitePage />} />
            <Route path="*" element={<AppShell />} />
          </Routes>
        </Suspense>
      </PageErrorBoundary>
    </BrowserRouter>
  );
}
