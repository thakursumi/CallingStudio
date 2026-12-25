import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AudioLines, CheckCircle2, KeyRound, Mail } from 'lucide-react';
import { apiFetch, getToken, setActiveCompanyId, setToken } from '../lib/api.js';

function takeLinkToken() {
  const token = decodeURIComponent(window.location.hash.slice(1));
  if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  return token;
}

function Shell({ title, detail, children }) {
  return <main className="min-h-screen bg-slate-50 px-4 py-10 dark:bg-slate-950">
    <section className="mx-auto w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-8">
      <div className="mb-7 flex items-center gap-3"><span className="grid h-11 w-11 place-items-center rounded-2xl bg-teal-600 text-white"><AudioLines className="h-5 w-5" /></span>
        <div><div className="font-display text-lg font-bold text-slate-900 dark:text-white">Calling Studio</div><div className="text-[11px] uppercase tracking-wide text-teal-600">Secure account access</div></div></div>
      <h1 className="text-xl font-bold text-slate-900 dark:text-white">{title}</h1><p className="mb-5 mt-1 text-sm leading-relaxed text-slate-500 dark:text-slate-400">{detail}</p>
      {children}
    </section>
  </main>;
}

function Notice({ error, children }) {
  if (!error && !children) return null;
  return <div className={`rounded-xl border px-3 py-2.5 text-xs leading-relaxed ${error ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200' : 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'}`}>{error || children}</div>;
}

export function VerifyEmailPage() {
  const navigate = useNavigate();
  const [token] = useState(takeLinkToken);
  const [state, setState] = useState({ busy: true, error: '' });
  useEffect(() => {
    if (!token) { setState({ busy: false, error: 'This verification link is incomplete.' }); return; }
    let current = true;
    apiFetch('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ token }), retryOnNetworkError: false })
      .then((result) => {
        if (!current) return;
        setToken(result.token);
        setState({ busy: false, error: '' });
        window.setTimeout(() => navigate('/companies', { replace: true }), 700);
      })
      .catch((error) => current && setState({ busy: false, error: error.message }));
    return () => { current = false; };
  }, [navigate, token]);
  return <Shell title={state.busy ? 'Verifying your email…' : state.error ? 'Verification link unavailable' : 'Email verified'} detail={state.busy ? 'Checking the one-time link and activating your account.' : state.error ? 'Request a new verification link or sign in to continue.' : 'Your account is active. Opening your company workspaces now.'}>
    {state.busy ? <div className="flex items-center gap-2 text-sm text-slate-500"><Mail className="h-4 w-4 animate-pulse" /> Verifying account</div>
      : state.error ? <><Notice error={state.error} /><a className="mt-4 inline-block text-sm font-semibold text-teal-700 dark:text-teal-300" href="/">Return to sign in</a></>
        : <div className="flex items-center gap-2 text-sm font-semibold text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="h-5 w-5" /> Account active</div>}
  </Shell>;
}

export function ResetPasswordPage() {
  const navigate = useNavigate();
  const [token] = useState(takeLinkToken);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  return <Shell title="Set a new password" detail="Use a long password you do not use for another account. Reset links work once and expire after 30 minutes.">
    <form className="space-y-4" onSubmit={async (event) => {
      event.preventDefault(); setBusy(true); setError('');
      try { await apiFetch('/api/auth/reset-password', { method: 'POST', body: JSON.stringify({ token, password }), retryOnNetworkError: false }); setDone(true); }
      catch (err) { setError(err.message); }
      finally { setBusy(false); }
    }}>
      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">New password<input required minLength={12} maxLength={72} type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-950" /></label>
      <Notice error={error}>{done ? 'Password updated. All prior sessions have been revoked.' : ''}</Notice>
      {done ? <button type="button" onClick={() => navigate('/', { replace: true })} className="w-full rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white">Return to sign in</button>
        : <button disabled={busy || !token} className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"><KeyRound className="h-4 w-4" />{busy ? 'Saving…' : 'Update password'}</button>}
    </form>
  </Shell>;
}

export function AcceptWorkspaceInvitePage() {
  const navigate = useNavigate();
  const [token] = useState(takeLinkToken);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const accept = async (authToken = '') => {
    if (authToken) setToken(authToken);
    const result = await apiFetch('/api/auth/accept-workspace-invite', { method: 'POST', body: JSON.stringify({ token }), retryOnNetworkError: false });
    setActiveCompanyId(result.company.companyId);
    navigate('/', { replace: true });
  };
  useEffect(() => {
    if (!token || !getToken()) return;
    let current = true;
    apiFetch('/api/auth/accept-workspace-invite', { method: 'POST', body: JSON.stringify({ token }), retryOnNetworkError: false })
      .then((result) => { if (current) { setActiveCompanyId(result.company.companyId); navigate('/', { replace: true }); } })
      .catch((err) => current && setError(err.message));
    return () => { current = false; };
  }, [navigate, token]);
  return <Shell title="Join a workspace" detail="Sign in with the email address that received the invitation. This will add only that company to your account.">
    <form className="space-y-4" onSubmit={async (event) => {
      event.preventDefault(); setBusy(true); setError('');
      try {
        const login = await apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }), retryOnNetworkError: false });
        setToken(login.token);
        await accept();
      } catch (err) { setError(err.message); }
      finally { setBusy(false); }
    }}>
      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Email<input required type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-950" /></label>
      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Password<input required type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-950" /></label>
      <Notice error={error} />
      <button disabled={busy || !token} className="w-full rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Accepting invitation…' : 'Sign in and join workspace'}</button>
    </form>
    <a className="mt-4 inline-block text-xs font-semibold text-teal-700 dark:text-teal-300" href="/">Create an account or recover a password</a>
  </Shell>;
}
