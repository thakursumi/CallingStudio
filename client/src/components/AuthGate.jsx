import { useState } from 'react';
import { AudioLines, KeyRound } from 'lucide-react';
import { apiFetch, setToken } from '../lib/api.js';
import { StatusNotice } from './UI.jsx';

export default function AuthGate({ authStatus, onAuthenticated, branding = null }) {
  const brandName = branding?.appName || 'Calling Studio';
  const brandTagline = branding?.tagline || 'AI Calling Studio';
  const brandColor = branding?.brandPrimaryColor || '#0f766e';
  const hasUsers = authStatus?.identityStoreAvailable === false || Boolean(authStatus?.hasUsers);
  const allowPublicSetup = authStatus?.allowPublicSetup !== false;
  const setupRequiresToken = Boolean(authStatus?.setupRequiresToken);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [mode, setMode] = useState('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [notice, setNotice] = useState('');
  const [actionUrl, setActionUrl] = useState('');

  const isSetupFlow = mode === 'login' && !hasUsers && allowPublicSetup;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setErrorCode('');
    setNotice('');
    setActionUrl('');
    try {
      if (mode === 'register') {
        const result = await apiFetch('/api/auth/register', { method: 'POST', body: JSON.stringify({ name, email, password }) });
        setNotice(result.message || 'Check your inbox to verify your account.');
        setActionUrl(result.verificationUrl || '');
        return;
      }
      if (mode === 'forgot') {
        const result = await apiFetch('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) });
        setNotice(result.message || 'If the account exists, a password reset link has been sent.');
        setActionUrl(result.resetUrl || '');
        return;
      }
      const path = isSetupFlow ? '/api/auth/setup' : '/api/auth/login';
      const body = isSetupFlow ? { name, email, password, ...(setupRequiresToken ? { setupToken } : {}) } : { email, password };
      const res = await apiFetch(path, { method: 'POST', body: JSON.stringify(body) });
      setToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err.message);
      setErrorCode(err.code || '');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-lg p-6 sm:p-8">
        <div className="flex items-center gap-3 mb-6">
          {branding?.logoUrl ? (
            <img src={branding.logoUrl} alt={brandName} className="w-10 h-10 rounded-xl object-contain border border-slate-200 dark:border-slate-700 bg-white" />
          ) : (
            <div className="w-10 h-10 rounded-xl text-white grid place-items-center shadow-sm" style={{ backgroundColor: brandColor }}>
              <AudioLines className="w-5 h-5" />
            </div>
          )}
          <div>
            <div className="font-display font-bold text-lg text-slate-900 dark:text-white">{brandName}</div>
            <div className="text-[11px] font-semibold tracking-wider uppercase" style={{ color: brandColor }}>
              {brandTagline}
            </div>
          </div>
        </div>

        <h1 className="text-xl font-bold text-slate-900 dark:text-white">
          {mode === 'register' ? 'Create your account' : mode === 'forgot' ? 'Recover your password' : isSetupFlow ? 'Create initial admin account' : 'Sign in to Studio'}
        </h1>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-5">
          {mode === 'register' ? 'Verify your email to activate this account. New accounts start without workspace or platform privileges.'
            : mode === 'forgot' ? 'We will send a one-time reset link if this email has an active account.'
            : isSetupFlow
            ? 'No hardcoded passwords exist. Create your administrator login below.'
            : 'Private APIs, CRM leads, and call transcripts are protected by JWT authentication.'}
        </p>
        {mode === 'register' && <p className="-mt-3 mb-5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">Free registration. No payment details required.</p>}

        {error && <div className="mb-4"><StatusNotice type="error">{error}</StatusNotice></div>}
        {authStatus?.identityStoreAvailable === false && <div className="mb-4"><StatusNotice type="warning">Account storage is unavailable. Sign-in and account changes resume after the primary database reconnects.</StatusNotice></div>}
        {notice && <div className="mb-4"><StatusNotice type="success">{notice}{actionUrl && <a className="ml-2 font-semibold underline" href={actionUrl}>Open link</a>}</StatusNotice></div>}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {(isSetupFlow || mode === 'register') && (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Full Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Full Name"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>
          )}
          {isSetupFlow && setupRequiresToken && (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Administrator Setup Token</label>
              <input
                type="password"
                required
                value={setupToken}
                onChange={(e) => setSetupToken(e.target.value)}
                placeholder="Provided by ADMIN_SETUP_TOKEN env var"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@yourcompany.com"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
          </div>
          {mode !== 'forgot' && <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Password</label>
            <input
              type="password"
              required
                minLength={mode === 'register' ? 12 : isSetupFlow ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? 'Minimum 12 characters' : isSetupFlow ? 'Minimum 8 characters' : 'Enter password'}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
          </div>}
          <button
            type="submit"
            disabled={busy}
            className="w-full flex items-center justify-center gap-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold text-sm py-2.5 transition disabled:opacity-50"
          >
            <KeyRound className="w-4 h-4" />
            {busy ? 'Please wait…' : mode === 'register' ? 'Create account' : mode === 'forgot' ? 'Send reset link' : isSetupFlow ? 'Create Admin & Continue' : 'Sign In'}
          </button>
        </form>

        {errorCode === 'EMAIL_UNVERIFIED' && <button type="button" disabled={busy} onClick={async () => {
          setBusy(true); setError(''); setActionUrl('');
          try { const result = await apiFetch('/api/auth/resend-verification', { method: 'POST', body: JSON.stringify({ email }) }); setNotice(result.message); setActionUrl(result.verificationUrl || ''); }
          catch (err) { setError(err.message); }
          finally { setBusy(false); }
        }} className="mt-3 w-full text-xs font-semibold text-teal-700 dark:text-teal-300">Resend verification link</button>}

        {!isSetupFlow && <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
          {mode !== 'login' && <button type="button" onClick={() => { setMode('login'); setError(''); setNotice(''); }} className="text-xs font-semibold text-slate-600 dark:text-slate-300">Back to sign in</button>}
          {mode === 'login' && <>
            <button type="button" onClick={() => { setMode('register'); setError(''); setNotice(''); }} disabled={authStatus?.registrationAvailable === false}
              className="text-xs font-semibold text-teal-700 disabled:cursor-not-allowed disabled:text-slate-400 dark:text-teal-300">Create customer account</button>
            <button type="button" onClick={() => { setMode('forgot'); setError(''); setNotice(''); }} className="text-xs font-semibold text-slate-600 dark:text-slate-300">Forgot password?</button>
          </>}
          {mode === 'register' && authStatus?.invitationOnly && <span className="text-[11px] text-amber-700">Account access is invitation only.</span>}
          {mode === 'register' && authStatus?.registrationAvailable === false && <span className="text-[11px] text-amber-700">Account email delivery is not configured. Contact the platform administrator.</span>}
        </div>}

      </div>
    </div>
  );
}

