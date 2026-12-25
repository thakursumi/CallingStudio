import { useCallback, useEffect, useState } from 'react';
import { buildApiUrl } from '../lib/api.js';

const KEY = 'calling_studio_master_session';
export const masterToken = () => sessionStorage.getItem(KEY) || '';
export function setMasterToken(token) {
  if (token) sessionStorage.setItem(KEY, token);
  else sessionStorage.removeItem(KEY);
}

export async function masterApi(path, { method = 'GET', body, signal, publicRequest = false } = {}) {
  const token = publicRequest ? '' : masterToken();
  const res = await fetch(buildApiUrl(`/api/master-admin${path}`), {
    method, signal, cache: 'no-store',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    if (!publicRequest && [401, 403].includes(res.status) && ['MASTER_ACCOUNT_UNAVAILABLE', 'MASTER_SESSION_INVALID', 'MASTER_ROLE_REQUIRED', 'MASTER_AUTH_REQUIRED'].includes(data?.code)) {
      setMasterToken('');
      window.dispatchEvent(new Event('master-session-expired'));
    }
    throw Object.assign(new Error(data?.error || 'Master Admin could not connect to the API.'), { status: res.status, code: data?.code });
  }
  return data;
}

export function useMasterData(path, { interval = 0 } = {}) {
  const [state, setState] = useState({ path: '', data: null, error: '', loading: true });
  const [generation, setGeneration] = useState(0);
  const refresh = useCallback(() => setGeneration((value) => value + 1), []);
  useEffect(() => {
    if (!path) return undefined;
    const controller = new AbortController();
    let pending = false;
    const run = async (quiet = false) => {
      if (pending || controller.signal.aborted) return;
      pending = true;
      if (!quiet) setState((current) => ({ path, data: current.path === path ? current.data : null, error: '', loading: true }));
      try {
        const data = await masterApi(path, { signal: controller.signal });
        if (!controller.signal.aborted) setState({ path, data, error: '', loading: false });
      } catch (error) {
        if (!controller.signal.aborted) setState((current) => ({
          path, data: current.path === path ? current.data : null, error: error.message, loading: false
        }));
      } finally {
        pending = false;
      }
    };
    run();
    const timer = interval ? window.setInterval(() => { if (!document.hidden) run(true); }, interval) : 0;
    return () => {
      controller.abort();
      if (timer) window.clearInterval(timer);
    };
  }, [path, generation, interval]);
  return state.path === path ? { ...state, refresh } : { data: null, error: '', loading: Boolean(path), refresh };
}

export const displayNumber = (value) => value === null || value === undefined ? '—' : new Intl.NumberFormat().format(value);
export const displayDate = (value) => {
  const date = new Date(value || '');
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'
  });
};
export const titleCase = (value = '') => String(value).replaceAll('_', ' ').replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
export const workspaceRoles = ['owner', 'company_admin', 'manager', 'sales_executive', 'viewer'];
export const roleLabels = { master_admin: 'Platform Master Admin', platform_support: 'Platform Support', owner: 'Company Owner',
  company_admin: 'Company Admin', manager: 'Manager', sales_executive: 'Sales Executive', viewer: 'Viewer' };
