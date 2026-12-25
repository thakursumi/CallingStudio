const TOKEN_KEY = 'm2w_auth_token';
let workspaceAdminToken = '';
const ENV_API_BASE = typeof import.meta !== 'undefined' && import.meta.env
  ? String(import.meta.env.VITE_API_BASE_URL || '').trim()
  : '';

export function normalizeApiBaseUrl(raw = ENV_API_BASE) {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return trimmed.replace(/\/api$/i, '');
}

export function buildApiUrl(path = '', baseUrl = ENV_API_BASE) {
  const value = String(path || '').trim();
  if (!value) return normalizeApiBaseUrl(baseUrl) || '/';
  if (/^https?:\/\//i.test(value)) return value;
  const normalizedPath = value.startsWith('/') ? value : `/${value}`;
  const base = normalizeApiBaseUrl(baseUrl);
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function buildWsUrl(
  path = '/ws/voice',
  baseUrl = ENV_API_BASE,
  locationLike = typeof window !== 'undefined' ? window.location : null
) {
  const normalizedPath = String(path || '/ws/voice').startsWith('/')
    ? String(path || '/ws/voice')
    : `/${String(path || '/ws/voice')}`;
  const base = normalizeApiBaseUrl(baseUrl);
  if (base) {
    try {
      const parsed = new URL(base);
      const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProtocol}//${parsed.host}${normalizedPath}`;
    } catch {
      // Fall back to current location when VITE_API_BASE_URL is malformed
    }
  }
  const protocol = locationLike?.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = locationLike?.host || 'localhost:5173';
  return `${protocol}//${host}${normalizedPath}`;
}

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setToken(token) {
  if (token) {
    if (getToken() !== token && workspaceAdminToken) {
      void apiRawFetch('/api/auth/workspace-admin/lock', { method: 'POST', retryOnNetworkError: false }).catch(() => {});
      workspaceAdminToken = '';
    }
    localStorage.setItem(TOKEN_KEY, token);
  }
  else {
    localStorage.removeItem(TOKEN_KEY);
    workspaceAdminToken = '';
  }
}

/** Stored only in this JavaScript runtime; Workspace Admin grants never enter browser storage. */
export function setWorkspaceAdminToken(token = '') {
  workspaceAdminToken = String(token || '');
}

export function getWorkspaceAdminToken() {
  return workspaceAdminToken;
}

const COMPANY_KEY = 'm2w_company_id';
export function getActiveCompanyId() {
  return localStorage.getItem(COMPANY_KEY) || '';
}

export function setActiveCompanyId(id) {
  if (id && id !== getActiveCompanyId() && workspaceAdminToken) {
    void apiRawFetch('/api/auth/workspace-admin/lock', { method: 'POST', retryOnNetworkError: false }).catch(() => {});
    workspaceAdminToken = '';
  }
  if (id) localStorage.setItem(COMPANY_KEY, id);
  else localStorage.removeItem(COMPANY_KEY);
}

let onUnauthorizedHandler = null;
export function setUnauthorizedHandler(fn) {
  onUnauthorizedHandler = fn;
}

function buildAuthHeaders(options = {}) {
  const token = getToken();
  const companyId = options.ignoreCompany ? '' : (options.companyId || getActiveCompanyId());
  return {
    ...(companyId ? { 'X-Company-Id': companyId } : {}),
    ...(options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(workspaceAdminToken ? { 'X-Workspace-Admin-Token': workspaceAdminToken } : {}),
    ...(options.headers || {})
  };
}

export async function apiRawFetch(path, options = {}) {
  const { companyId, ...requestOptions } = options;
  const url = buildApiUrl(path);
  const route = String(path || '').split('?')[0];
  const method = String(requestOptions.method || 'GET').toUpperCase();
  const companyListEndpoint = /^\/api\/companies\/?$/.test(route);
  const companyAgnostic = /^\/api\/auth(?:\/|$)/.test(route)
    || (companyListEndpoint && !['GET', 'HEAD'].includes(method))
    || /^\/api\/companies\/(?:industries|onboarding-options|onboarding-draft|preview-assistant)\/?$/.test(route);
  const headers = buildAuthHeaders({ ...requestOptions, companyId, ignoreCompany: companyAgnostic });
  const response = await fetch(url, { ...requestOptions, headers });
  if (response.status === 401 && !String(path || '').startsWith('/api/auth/login')) {
    const failure = await response.clone().json().catch(() => ({}));
    if (String(failure?.code || '').startsWith('WORKSPACE_ADMIN_')) {
      setWorkspaceAdminToken('');
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('workspace-admin-locked', { detail: failure }));
    } else {
      setToken('');
      if (onUnauthorizedHandler) onUnauthorizedHandler();
    }
  }
  return response;
}

export async function apiFetch(path, options = {}) {
  const { retryOnNetworkError = true, companyId, ...fetchOptions } = options;
  const maxAttempts = retryOnNetworkError ? 3 : 1;
  let response = null;
  let lastErr = null;
  let parsedData = null;
  let hasParsedData = false;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      response = await apiRawFetch(path, { ...fetchOptions, ...(companyId ? { companyId } : {}) });
      lastErr = null;

      // If Vite dev proxy returns 500/502/503/504 with empty/non-JSON body during a 1s backend restart, retry transparently
      if ([500, 502, 503, 504].includes(response.status)) {
        const contentType = response.headers.get('content-type') || '';
        const text = await response.text().catch(() => '');
        let json = {};
        try {
          json = text ? JSON.parse(text) : {};
        } catch {
          json = {};
        }
        const isProxyConnectionDrop =
          !contentType.includes('application/json') ||
          (!json?.error && !json?.code && !json?.ok);
        if (isProxyConnectionDrop && attempt + 1 < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
          continue;
        }
        parsedData = json;
        hasParsedData = true;
      }
      break;
    } catch (err) {
      if (err?.name === 'AbortError' || fetchOptions.signal?.aborted) {
        throw err;
      }
      lastErr = err;
      if (attempt + 1 < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
      }
    }
  }
  if (lastErr) {
    lastErr.isBackendUnreachable = true;
    lastErr.code = lastErr.code || 'BACKEND_UNREACHABLE';
    throw lastErr;
  }

  const contentType = response.headers.get('content-type') || '';

  if (contentType.includes('text/csv')) {
    const text = await response.text();
    if (!response.ok) throw new Error(text || 'Export failed.');
    return text;
  }

  const data = hasParsedData ? parsedData : await response.json().catch(() => ({}));
  if (!response.ok) {
    const isEmptyProxyFailure =
      [500, 502, 503, 504].includes(response.status) &&
      !data?.error &&
      !data?.code;
    const err = new Error(
      data?.error ||
        (isEmptyProxyFailure
          ? 'Unable to reach Calling Studio server.'
          : `Request failed (${response.status})`)
    );
    err.status = response.status;
    err.code = data?.code || (isEmptyProxyFailure ? 'BACKEND_UNREACHABLE' : '');
    err.isBackendUnreachable = Boolean(isEmptyProxyFailure);
    err.payload = data;
    throw err;
  }
  return data;
}

export const CLASSIFICATION_BADGES = {
  HOT: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
  WARM: 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800',
  FOLLOW_UP: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
  NEEDS_HUMAN: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
  COLD: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  NOT_INTERESTED: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  NOT_CONTACTED: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800',
  DO_NOT_CALL: 'bg-red-100 text-red-800 border-red-300 dark:bg-red-950/70 dark:text-red-300 dark:border-red-800',
  UNKNOWN: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
};

export function formatDuration(seconds = 0) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

const NAIVE_ISO_DATETIME_RE = /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?)$/;

export function normalizeUtcIsoTimestamp(iso) {
  if (!iso) return '';
  if (iso instanceof Date) {
    return Number.isNaN(iso.getTime()) ? '' : iso.toISOString();
  }
  const str = String(iso).trim();
  if (!str) return '';
  const naiveMatch = str.match(NAIVE_ISO_DATETIME_RE);
  if (naiveMatch) {
    const candidate = `${naiveMatch[1]}T${naiveMatch[2]}Z`;
    const parsed = new Date(candidate);
    return Number.isNaN(parsed.getTime()) ? str : parsed.toISOString();
  }
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? str : parsed.toISOString();
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  const normalized = normalizeUtcIsoTimestamp(iso);
  const d = new Date(normalized || iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

export function formatDateOnly(iso) {
  if (!iso) return '—';
  const str = String(iso).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const dOnly = new Date(`${str}T00:00:00+05:30`);
    if (!Number.isNaN(dOnly.getTime())) {
      return dOnly.toLocaleDateString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      });
    }
  }
  const normalized = normalizeUtcIsoTimestamp(iso);
  const d = new Date(normalized || iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

