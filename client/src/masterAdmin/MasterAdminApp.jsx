import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, AudioLines, Bell, ChevronRight, Command, DoorOpen, Menu, Moon, Search, ShieldCheck, Sun, X } from 'lucide-react';
import { setToken } from '../lib/api.js';
import { masterApi, masterToken, roleLabels, setMasterToken, useMasterData } from './api.js';
import { masterGroups } from './navigation.js';
import { ActionButton, Empty, Field, Modal, Notice, masterPath } from './ui.jsx';
import { Overview, OperationsHealth } from './pages/Overview.jsx';
import { Companies, CompanyDetail, Onboarding, Roles, UsersPage, SupportSession } from './pages/Companies.jsx';
import { AgentRegistry, CampaignMonitor, LiveCalls, Numbers } from './pages/Operations.jsx';
import { Templates, Usage } from './pages/Business.jsx';
import { Announcements, Audit, Backups, Compliance, Features, PlatformSettings, Tickets } from './pages/Settings.jsx';
import './masterAdmin.css';

function Brand({ name = 'Calling Studio', logoUrl }) {
  return <div className="ma-brand"><span className="ma-logo">{logoUrl ? <img src={logoUrl} alt="" referrerPolicy="no-referrer" /> : <AudioLines size={21} />}</span>
    <span><strong>{name}</strong><small>Master Admin</small></span></div>;
}

function Credentials({ onAuthenticated, invite = false }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [token] = useState(() => invite ? window.location.hash.slice(1) : '');
  const navigate = useNavigate();
  useEffect(() => {
    if (invite && token) window.history.replaceState(window.history.state, '', window.location.pathname);
  }, [invite, token]);
  return <div className="ma-login">
    <div className="ma-login-frame">
      <div className="ma-login-identity">
        <Brand />
        <AudioLines className="ma-login-art" aria-hidden="true" />
        <div><span className="ma-eyebrow">Voice operations</span><h2>Platform control, in one place.</h2>
          <p>Manage independent workspaces, calling infrastructure and support.</p></div>
      </div>
      <main className="ma-login-form">
        <Link className="ma-text-link" to="/"><ArrowLeft size={15} /> Workspace sign-in</Link>
        <div><h1>{invite ? 'Accept invitation' : 'Master Admin sign-in'}</h1>
          <p className="ma-muted">{invite ? 'Set a password to activate your account.' : 'Sign in with an authorized platform account.'}</p></div>
        {invite && !token ? <Notice error="Open the full invitation link from your administrator." /> :
          <form onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            setError('');
            try {
              if (invite) {
                const result = await masterApi('/auth/accept-invite', { method: 'POST', publicRequest: true, body: { token, password } });
                if (result.token) setToken(result.token);
                navigate(result.destination, { replace: true });
              } else {
                const session = await masterApi('/auth/login', { method: 'POST', publicRequest: true, body: { email, password } });
                setMasterToken(session.token);
                await onAuthenticated();
              }
            } catch (failure) { setError(failure.message); }
            finally { setBusy(false); }
          }}>
            {!invite && <Field label="Email address"><input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>}
            <Field label={invite ? 'New password' : 'Password'} hint={invite ? 'Use at least 12 characters.' : ''}>
              <input type="password" autoComplete={invite ? 'new-password' : 'current-password'} required minLength={invite ? 12 : 1}
                value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Notice error={error} />
            <ActionButton type="submit" primary disabled={busy}>{busy ? 'Checking…' : invite ? 'Activate account' : 'Sign in'}</ActionButton>
          </form>}
      </main>
    </div>
  </div>;
}

export function AcceptPlatformInvite() {
  return <Credentials invite />;
}

function CommandPalette({ items, close }) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const navigate = useNavigate();
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const search = useMasterData(debounced.length >= 2 ? `/search?q=${encodeURIComponent(debounced)}` : '');
  const routes = items.filter((item) => item.title.toLowerCase().includes(query.toLowerCase())).slice(0, 12);
  const options = [
    ...routes.map((item) => ({ to: item.path, title: item.title, type: 'Page' })),
    ...(search.data?.results || [])
  ];
  const open = (option) => { if (option) { navigate(masterPath(option.to)); close(); } };
  return <Modal title="Search Master Admin" onClose={close}>
    <div className="ma-command">
      <form className="ma-search-field" onSubmit={(event) => { event.preventDefault(); open(options[0]); }}>
        <Search size={17} /><input autoFocus type="search" aria-label="Search pages and records" value={query}
          onChange={(event) => setQuery(event.target.value)} placeholder="Search pages, companies, users or agents" />
      </form>
      <Notice error={search.error} />
      <div className="ma-command-options">
        {options.map((option) => <button type="button" key={`${option.type}:${option.to}:${option.title}`} onClick={() => open(option)}>
          <span>{option.title}</span><small>{option.type}</small><ChevronRight size={14} />
        </button>)}
        {!options.length && <p className="ma-muted">{search.loading ? 'Searching…' : 'No matching pages or records.'}</p>}
      </div>
    </div>
  </Modal>;
}

function NotificationPopover({ close }) {
  const state = useMasterData('/notifications', { interval: 45_000 });
  const [error, setError] = useState('');
  const entries = state.data?.entries || [];
  const unread = entries.filter((entry) => !entry.read);
  return <section className="ma-notification-popover" aria-label="Platform notifications">
    <header><h2>Notifications</h2><button className="ma-icon-button" aria-label="Close notifications" onClick={close}><X size={17} /></button></header>
    <Notice error={error || state.error} />
    <div className="ma-notification-list">
      {state.loading && !state.data && <p role="status">Loading notifications…</p>}
      {!state.loading && entries.length === 0 && <p className="ma-muted">No operational alerts.</p>}
      {entries.map((entry) => <Link key={entry.id} to={masterPath(entry.to)} onClick={close} className="ma-notification">
        <span className={entry.read ? 'ma-dot-muted' : 'ma-dot'} /><span><strong>{entry.title}</strong><small>{entry.detail}</small></span>
      </Link>)}
    </div>
    {unread.length > 0 && <ActionButton onClick={async () => {
      try { await masterApi('/notifications/read', { method: 'PATCH', body: { ids: unread.map((row) => row.id), revision: state.data.revision } }); state.refresh(); }
      catch (failure) { setError(failure.message); }
    }}>Mark all as read</ActionButton>}
  </section>;
}

const pageComponents = {
  '': Overview,
  'live-calls': LiveCalls,
  companies: Companies, users: UsersPage, roles: Roles, onboarding: Onboarding,
  agents: AgentRegistry, templates: Templates, knowledge: Templates, numbers: Numbers,
  queues: CampaignMonitor, providers: OperationsHealth, usage: Usage,
  campaigns: CampaignMonitor, analytics: Overview,
  system: OperationsHealth, tickets: Tickets, announcements: Announcements, compliance: Compliance,
  audit: Audit, backups: Backups, features: Features, settings: PlatformSettings
};

function AdminShell({ session, logout, refreshSession, dark, toggleTheme }) {
  const location = useLocation();
  const [mobile, setMobile] = useState(false);
  const [palette, setPalette] = useState(false);
  const [notifications, setNotifications] = useState(false);
  const notices = useMasterData('/notifications', { interval: 45_000 });
  const asideRef = useRef(null);
  const permissions = new Set(session.user.permissions);
  const can = (permission) => permissions.has(permission);
  const groups = masterGroups.map((group) => ({ ...group, items: group.items.filter((item) => can(item.permission)) })).filter((group) => group.items.length);
  const items = groups.flatMap((group) => group.items);
  const [, , active = ''] = location.pathname.split('/');
  const label = items.find((item) => item.path === active)?.title || (active === 'support-mode' ? 'Workspace Support' : 'Master Admin');
  useEffect(() => {
    const key = (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPalette((open) => !open);
      }
      if (event.key === 'Escape') { setMobile(false); setNotifications(false); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    if (mobile) asideRef.current?.querySelector('button')?.focus();
  }, [mobile]);
  const icon = session.user.name?.trim().slice(0, 2).toUpperCase() || 'MA';
  const pageProps = { can, refreshSession, user: session.user };
  return <div className="ma-shell">
    <a className="ma-skip" href="#ma-main">Skip to content</a>
    {mobile && <button className="ma-scrim" aria-label="Close navigation" onClick={() => setMobile(false)} />}
    <aside ref={asideRef} className={`ma-sidebar ${mobile ? 'ma-sidebar-open' : ''}`}>
      <div className="ma-sidebar-top"><Brand {...session.platform} />
        <button className="ma-icon-button ma-mobile-only" aria-label="Close navigation" onClick={() => setMobile(false)}><X size={19} /></button>
      </div>
      <nav aria-label="Master Admin navigation" className="ma-nav">
        {groups.map((group) => <section key={group.title}><h2>{group.title}</h2>
          {group.items.map((item) => <NavLink end={!item.path} className={({ isActive }) => isActive ? 'ma-nav-active' : ''} key={item.path}
            to={masterPath(item.path)} onClick={() => setMobile(false)}><item.icon aria-hidden="true" size={17} /><span>{item.title}</span></NavLink>)}</section>)}
      </nav>
      <footer className="ma-sidebar-foot"><Link to="/"><DoorOpen size={17} /> Company CRM</Link></footer>
    </aside>
    <div className="ma-layout">
      <header className="ma-header">
        <div className="ma-header-left">
          <button className="ma-icon-button ma-mobile-only" aria-label="Open navigation" aria-expanded={mobile} onClick={() => setMobile(true)}><Menu size={21} /></button>
          <span className="ma-breadcrumb">Platform <ChevronRight size={14} aria-hidden="true" /> <strong>{label}</strong></span>
        </div>
        <div className="ma-header-controls">
          <button className="ma-command-trigger" onClick={() => setPalette(true)} aria-label="Open search and command palette">
            <Search size={17} /><span>Search anything</span><kbd><Command size={11} /> K</kbd>
          </button>
          <button className="ma-icon-button" aria-label={dark ? 'Enable light mode' : 'Enable dark mode'} onClick={toggleTheme}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button>
          <button className="ma-icon-button ma-bell" aria-label={`Notifications, ${notices.data?.unreadCount || 0} unread`}
            aria-expanded={notifications} onClick={() => { notices.refresh(); setNotifications((open) => !open); }}><Bell size={18} />
            {notices.data?.unreadCount > 0 && <span aria-hidden="true" />}</button>
          <div className="ma-user-chip"><span className="ma-avatar" aria-hidden="true">{icon}</span>
            <span><strong>{session.user.name}</strong><small>{roleLabels[session.user.role]}</small></span></div>
          <button className="ma-icon-button" aria-label="Sign out of Master Admin" title="Sign out" onClick={logout}><DoorOpen size={18} /></button>
        </div>
        {notifications && <NotificationPopover close={() => { setNotifications(false); notices.refresh(); }} />}
      </header>
      <main id="ma-main" className="ma-main" tabIndex={-1}>
        <Routes>
          {items.map((item) => {
            const Page = pageComponents[item.path];
            const element = <Page key={item.path} {...pageProps} mode={item.path} />;
            return item.path ? <Route key={item.path} path={item.path} element={element} /> : <Route key="index" index element={element} />;
          })}
          {can('companies.view') && <Route path="companies/:companyId" element={<CompanyDetail {...pageProps} />} />}
          {can('support.execute') && <Route path="support-mode/:id" element={<SupportSession />} />}
          <Route path="*" element={<Empty icon={ShieldCheck} title="Page unavailable" detail="Your platform role may not have access to this page.">
            <Link className="ma-button" to={masterPath()}>Command Center</Link>
          </Empty>} />
        </Routes>
      </main>
    </div>
    {palette && <CommandPalette items={items} close={() => setPalette(false)} />}
  </div>;
}

export default function MasterAdminApp() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(Boolean(masterToken()));
  const [bootError, setBootError] = useState('');
  const [dark, setDark] = useState(() => {
    const stored = localStorage.getItem('calling_studio_master_theme');
    return stored ? stored === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  const logout = () => { setMasterToken(''); setSession(null); setBootError(''); };
  const refreshSession = async () => {
    try { setSession(await masterApi('/auth/me')); setBootError(''); }
    catch (failure) { if (masterToken()) setBootError(failure.message); }
    finally { setLoading(false); }
  };
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('calling_studio_master_theme', dark ? 'dark' : 'light');
  }, [dark]);
  useEffect(() => {
    const previousTitle = document.title;
    document.title = `Master Admin · ${session?.platform?.name || 'Calling Studio'}`;
    return () => { document.title = previousTitle; };
  }, [session?.platform?.name]);
  useEffect(() => {
    const expired = () => logout();
    window.addEventListener('master-session-expired', expired);
    if (masterToken()) refreshSession();
    return () => window.removeEventListener('master-session-expired', expired);
  }, []);
  if (loading) return <div className="ma-login"><div role="status">Opening Master Admin…</div></div>;
  if (bootError && !session) return <div className="ma-login"><div className="ma-panel ma-boot-error">
    <Notice error={bootError} /><div className="ma-actions"><ActionButton onClick={refreshSession}>Retry</ActionButton><ActionButton onClick={logout}>Sign in again</ActionButton></div>
  </div></div>;
  if (!session) return <Credentials onAuthenticated={refreshSession} />;
  return <AdminShell session={session} logout={logout} refreshSession={refreshSession} dark={dark} toggleTheme={() => setDark((value) => !value)} />;
}
