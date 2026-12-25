import crypto from 'node:crypto';
import { createSeedData } from '../db/seedData.js';
import { openCredential, sealCredential } from '../utils/credentialVault.js';
import { LEGACY_CUSTOMER_ACCOUNT_ID } from './customerAccounts.js';
import { withSharedLineLease } from './sharedLineLease.js';

export const DEFAULT_SARVAM_MCP_URL = 'https://mcp.sarvam.ai/voice-agents';
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const OAUTH_TX_RECORD_KIND = 'sarvam_oauth_tx';
const EXPIRY_REFRESH_BUFFER_MS = 60 * 1000;
const DEFAULT_TOKEN_TTL_SECONDS = 24 * 60 * 60;
const DEFAULT_PROACTIVE_REFRESH_THRESHOLD_MS = 2 * 60 * 60 * 1000;
const DEFINITIVE_REFRESH_ERRORS = new Set([
  'invalid_grant',
  'invalid_client',
  'unauthorized_client',
  'invalid_token',
  'expired_token',
  'revoked_token',
  'access_denied'
]);

// Fallback-only in-memory store for isolated unit stores lacking savePlatformRecord;
// production and MongoDB stores persist encrypted transactions in platformrecords.
const pendingOAuthTransactions = new Map();
// Per-account in-process mutex preventing concurrent rotating refresh-token races.
const inFlightRefreshes = new Map();

function txRecordId(state) {
  return `tx:${crypto.createHash('sha256').update(String(state || ''), 'utf8').digest('hex')}`;
}

function txSecret(config) {
  return String(config?.providerCredentialsKey || config?.jwtSecret || '').trim();
}

function proactiveRefreshThresholdMs(config) {
  const mins = Number(config?.sarvamOAuthRefreshThresholdMinutes || process.env.SARVAM_OAUTH_REFRESH_THRESHOLD_MINUTES || 120);
  if (!Number.isFinite(mins) || mins < 1) return DEFAULT_PROACTIVE_REFRESH_THRESHOLD_MS;
  return Math.min(12 * 60, mins) * 60 * 1000;
}

function hasPersistentTxStore(store) {
  return Boolean(store && typeof store.getPlatformRecord === 'function' && typeof store.savePlatformRecord === 'function');
}

async function cleanupExpiredPersistentTx(store) {
  if (!hasPersistentTxStore(store) || typeof store.listPlatformRecords !== 'function') return;
  const rows = await store.listPlatformRecords(OAUTH_TX_RECORD_KIND).catch(() => []);
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const row of rows) {
    const expMs = Date.parse(row?.value?.expiresAt || '');
    if (Number.isFinite(expMs) && expMs < cutoff && row?.value?.status !== 'purged') {
      await store.savePlatformRecord(OAUTH_TX_RECORD_KIND, row.recordId, row.companyId || '', {
        status: 'purged',
        codeVerifierSealed: '',
        expiresAt: row.value.expiresAt
      }, row.revision).catch(() => {});
    }
  }
}

export function isDefinitiveOAuthRefreshFailure({ httpStatus = 0, oauthError = '' } = {}) {
  const errCode = String(oauthError || '').trim().toLowerCase();
  if (DEFINITIVE_REFRESH_ERRORS.has(errCode)) return true;
  // Never treat rate limits, billing, or server errors as revoked credentials.
  if ([0, 402, 408, 425, 429, 500, 502, 503, 504].includes(Number(httpStatus))) return false;
  return Number(httpStatus) === 401 && Boolean(errCode);
}

async function canUseLegacyEnvironmentToken(store) {
  if (typeof store?.currentAccountId !== 'function') return true;
  try {
    return (await store.currentAccountId()) === LEGACY_CUSTOMER_ACCOUNT_ID;
  } catch {
    return false;
  }
}

function prunePendingTransactions() {
  const now = Date.now();
  for (const [state, entry] of pendingOAuthTransactions.entries()) {
    if (!entry || entry.expiresAt <= now) {
      pendingOAuthTransactions.delete(state);
    }
  }
  if (pendingOAuthTransactions.size > 50) {
    const oldest = [...pendingOAuthTransactions.entries()]
      .sort((a, b) => (a[1]?.createdAt || 0) - (b[1]?.createdAt || 0));
    for (const [state] of oldest.slice(0, pendingOAuthTransactions.size - 50)) {
      pendingOAuthTransactions.delete(state);
    }
  }
}

export function buildAllowedOAuthOrigins(config) {
  const allowed = new Set(
    String(config?.clientOrigin || '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );
  if (!config?.isProd) {
    allowed.add('http://localhost:5173');
    allowed.add('http://127.0.0.1:5173');
    allowed.add('http://localhost:4000');
    allowed.add('http://127.0.0.1:4000');
  }
  return allowed;
}

export function normalizeSafeOrigin(rawOrigin, config) {
  const cleaned = String(rawOrigin || '').trim().replace(/\/+$/, '');
  const allowed = buildAllowedOAuthOrigins(config);
  if (cleaned && allowed.has(cleaned)) {
    return cleaned;
  }
  const fallback = String(config?.clientOrigin || '').split(',')[0]?.trim().replace(/\/+$/, '');
  if (fallback && allowed.has(fallback)) return fallback;
  return config?.isProd ? '' : 'http://localhost:5173';
}

export function normalizeCallbackOrigin(rawOrigin = '', config = {}) {
  const candidates = [rawOrigin, config?.publicWebhookBaseUrl].filter(Boolean);
  for (const candidate of candidates) {
    const cleaned = String(candidate || '').trim().replace(/\/+$/, '');
    if (!cleaned) continue;
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol === 'https:') {
        return parsed.origin;
      }
      if (!config?.isProd && parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname)) {
        return parsed.origin;
      }
    } catch {
      // ignore invalid callback origin
    }
  }
  return '';
}

function generatePkcePair() {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

function decodeJwtExpiryMs(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (Number.isFinite(Number(payload?.exp)) && Number(payload.exp) > 0) {
      return Number(payload.exp) * 1000;
    }
  } catch {
    // Opaque or non-JWT token; ignore
  }
  return null;
}

export function computeTokenExpiryIso(tokenPayload = {}, nowMs = Date.now()) {
  const expiresIn = Number(tokenPayload.expires_in);
  if (Number.isFinite(expiresIn) && expiresIn > 0) {
    return new Date(nowMs + expiresIn * 1000).toISOString();
  }
  const jwtExpMs = decodeJwtExpiryMs(tokenPayload.access_token);
  if (jwtExpMs && jwtExpMs > nowMs) {
    return new Date(jwtExpMs).toISOString();
  }
  return new Date(nowMs + DEFAULT_TOKEN_TTL_SECONDS * 1000).toISOString();
}

export function isIsoExpired(isoString, bufferMs = 0) {
  if (!isoString) return false;
  const ts = Date.parse(isoString);
  if (!Number.isFinite(ts)) return false;
  return ts - bufferMs <= Date.now();
}

function buildWellKnownCandidates(mcpUrl) {
  const u = new URL(mcpUrl || DEFAULT_SARVAM_MCP_URL);
  const pathSuffix = u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '';
  return {
    origin: u.origin,
    pathSuffix,
    protectedResourceUrl: `${u.origin}/.well-known/oauth-protected-resource${pathSuffix}`,
    authServerCandidates: [
      `${u.origin}/.well-known/oauth-authorization-server${pathSuffix}`,
      `${u.origin}${pathSuffix}/.well-known/oauth-authorization-server`
    ]
  };
}

/**
 * Discovers Sarvam MCP OAuth 2.1 endpoints using RFC 9728 Protected Resource Metadata
 * and RFC 8414 Authorization Server Metadata (falls back safely if discovery path varies).
 */
export async function discoverSarvamMcpOAuth({ mcpUrl = DEFAULT_SARVAM_MCP_URL } = {}) {
  const targetUrl = mcpUrl || DEFAULT_SARVAM_MCP_URL;
  const { origin, pathSuffix, protectedResourceUrl, authServerCandidates } = buildWellKnownCandidates(targetUrl);

  let resourceMetadataUrl = protectedResourceUrl;
  let resourceDoc = null;

  // Optional unauth probe header check for RFC 9728 resource_metadata
  try {
    const res = await fetch(resourceMetadataUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000)
    });
    if (res.ok) {
      resourceDoc = await res.json().catch(() => null);
    }
  } catch {
    // Continue with direct AS metadata discovery
  }

  const candidateAsList = [];
  if (Array.isArray(resourceDoc?.authorization_servers)) {
    for (const issuerUrl of resourceDoc.authorization_servers) {
      try {
        const parsed = new URL(issuerUrl);
        const sfx = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '';
        candidateAsList.push(`${parsed.origin}/.well-known/oauth-authorization-server${sfx}`);
        candidateAsList.push(`${parsed.origin}${sfx}/.well-known/oauth-authorization-server`);
      } catch {
        // ignore invalid issuer URI
      }
    }
  }
  candidateAsList.push(...authServerCandidates);

  let authMeta = null;
  for (const url of [...new Set(candidateAsList)]) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000)
      });
      if (res.ok) {
        const json = await res.json().catch(() => null);
        if (json?.authorization_endpoint && json?.token_endpoint) {
          authMeta = json;
          break;
        }
      }
    } catch {
      // try next candidate
    }
  }

  if (!authMeta) {
    return {
      ok: false,
      mcpUrl: targetUrl,
      resource: `${origin}${pathSuffix}`,
      issuer: `${origin}${pathSuffix}`,
      authorization_endpoint: `${origin}${pathSuffix}/authorize`,
      token_endpoint: `${origin}${pathSuffix}/token`,
      registration_endpoint: `${origin}${pathSuffix}/register`,
      discoveryFallback: true
    };
  }

  return {
    ok: true,
    mcpUrl: targetUrl,
    resource: resourceDoc?.resource || targetUrl,
    issuer: authMeta.issuer || `${origin}${pathSuffix}`,
    authorization_endpoint: authMeta.authorization_endpoint,
    token_endpoint: authMeta.token_endpoint,
    registration_endpoint: authMeta.registration_endpoint || '',
    grant_types_supported: authMeta.grant_types_supported || ['authorization_code'],
    code_challenge_methods_supported: authMeta.code_challenge_methods_supported || ['S256'],
    token_endpoint_auth_methods_supported: authMeta.token_endpoint_auth_methods_supported || ['none']
  };
}

/**
 * Registers or reuses an RFC 7591 Dynamic OAuth Public PKCE client for the active callback URI.
 */
export async function ensureSarvamOAuthClient({ config, store, discovery, redirectUri }) {
  const settings = store ? await store.getSettings() : null;
  const cachedClients = settings?.sarvamMcpAuth?.oauthClients || {};
  const cached = cachedClients[redirectUri];
  if (cached?.clientId && Date.now() - Date.parse(cached.registeredAt || 0) < 30 * 86400_000) {
    return { clientId: cached.clientId, cached: true };
  }

  if (!discovery?.registration_endpoint) {
    const err = new Error('Sarvam OAuth server did not publish a Dynamic Client Registration endpoint.');
    err.statusCode = 502;
    err.code = 'SARVAM_OAUTH_NO_DCR';
    throw err;
  }

  const regRes = await fetch(discovery.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'AI Calling Studio',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none'
    }),
    signal: AbortSignal.timeout(15_000)
  });

  const regBody = await regRes.json().catch(() => null);
  if (!regRes.ok || !regBody?.client_id) {
    const err = new Error(
      regBody?.error_description || regBody?.error || `Sarvam OAuth client registration failed (HTTP ${regRes.status}).`
    );
    err.statusCode = 502;
    err.code = 'SARVAM_OAUTH_REGISTRATION_FAILED';
    throw err;
  }

  if (store) {
    await store.updateSettings({
      sarvamMcpAuth: {
        oauthClients: {
          ...cachedClients,
          [redirectUri]: {
            clientId: regBody.client_id,
            registeredAt: new Date().toISOString()
          }
        }
      }
    });
  }

  return { clientId: regBody.client_id, cached: false };
}

/**
 * Starts an Administrator "Connect Sarvam Account" OAuth 2.1 + PKCE transaction.
 * Never requests passwords or scrapes browser cookies/tokens.
 */
export async function startSarvamOAuthFlow({
  config,
  store,
  redirectOrigin = '',
  callbackOrigin = '',
  returnPath = '/agents',
  initiatedBy = 'Admin',
  initiatedByUserId = ''
}) {
  prunePendingTransactions();
  const mcpUrl = config?.sarvamMcpUrl || DEFAULT_SARVAM_MCP_URL;
  const safeOrigin = normalizeSafeOrigin(redirectOrigin, config);
  const safeCallbackOrigin = normalizeCallbackOrigin(callbackOrigin, config) || safeOrigin;
  if (!safeOrigin || !safeCallbackOrigin) {
    throw new Error('Configure CLIENT_ORIGIN and PUBLIC_WEBHOOK_BASE_URL before starting Sarvam OAuth in production.');
  }
  const safeReturnPath = returnPath === '/integrations' ? '/integrations' : '/agents';
  const redirectUri = `${safeCallbackOrigin}/api/integrations/sarvam-oauth/callback`;

  const discovery = await discoverSarvamMcpOAuth({ mcpUrl });
  const { clientId } = await ensureSarvamOAuthClient({ config, store, discovery, redirectUri });

  const state = crypto.randomBytes(24).toString('base64url');
  const { codeVerifier, codeChallenge } = generatePkcePair();
  const createdAt = Date.now();
  const expiresAtMs = createdAt + OAUTH_STATE_TTL_MS;
  const companyId = store?.activeCompanyId?.() || '';
  const accountId = typeof store?.currentAccountId === 'function' ? await store.currentAccountId().catch(() => '') : '';

  const txPayload = {
    status: 'pending',
    clientId,
    redirectUri,
    returnOrigin: safeOrigin,
    returnPath: safeReturnPath,
    companyId,
    accountId,
    tokenEndpoint: discovery.token_endpoint,
    issuer: discovery.issuer,
    resource: discovery.resource || mcpUrl,
    mcpUrl,
    initiatedBy,
    initiatedByUserId,
    createdAt: new Date(createdAt).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString()
  };

  if (hasPersistentTxStore(store)) {
    const secret = txSecret(config);
    const codeVerifierSealed = secret ? sealCredential(codeVerifier, secret) : codeVerifier;
    await store.savePlatformRecord(OAUTH_TX_RECORD_KIND, txRecordId(state), companyId, {
      ...txPayload,
      codeVerifierSealed
    }, 0);
    cleanupExpiredPersistentTx(store).catch(() => {});
  } else {
    pendingOAuthTransactions.set(state, {
      ...txPayload,
      state,
      codeVerifier,
      createdAt,
      expiresAt: expiresAtMs
    });
  }

  const authUrl = new URL(discovery.authorization_endpoint);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('resource', discovery.resource || mcpUrl);

  return {
    ok: true,
    state,
    authorizationUrl: authUrl.toString(),
    redirectUri,
    clientId,
    expiresAt: new Date(expiresAtMs).toISOString(),
    oauthIssuer: discovery.issuer
  };
}

export async function sarvamOAuthCallbackCompany(state, { store = null } = {}) {
  prunePendingTransactions();
  if (state && hasPersistentTxStore(store)) {
    const row = await store.getPlatformRecord(OAUTH_TX_RECORD_KIND, txRecordId(state)).catch(() => null);
    if (row?.value?.status === 'pending' && Date.parse(row.value.expiresAt || '') > Date.now()) {
      return row.value.companyId || '';
    }
  }
  return pendingOAuthTransactions.get(state)?.companyId || '';
}

/**
 * Completes Sarvam OAuth 2.1 callback by atomically consuming the one-time persisted PKCE
 * transaction, verifying account binding, exchanging the code server-side, and encrypting tokens.
 */
export async function completeSarvamOAuthCallback({
  config,
  store,
  code = '',
  state = '',
  error = '',
  errorDescription = '',
  iss = '',
  verifyConnectionFn = null
}) {
  prunePendingTransactions();
  const fallbackOrigin = normalizeSafeOrigin('', config);
  let pending = null;

  if (state && hasPersistentTxStore(store)) {
    const id = txRecordId(state);
    const row = await store.getPlatformRecord(OAUTH_TX_RECORD_KIND, id).catch(() => null);
    if (row?.value?.status === 'pending' && Date.parse(row.value.expiresAt || '') > Date.now()) {
      try {
        await store.savePlatformRecord(OAUTH_TX_RECORD_KIND, id, row.companyId || row.value.companyId || '', {
          status: 'consumed',
          consumedAt: new Date().toISOString(),
          codeVerifierSealed: '',
          expiresAt: row.value.expiresAt
        }, row.revision);
        const secret = txSecret(config);
        const codeVerifier = secret && row.value.codeVerifierSealed
          ? openCredential(row.value.codeVerifierSealed, secret)
          : String(row.value.codeVerifierSealed || '');
        pending = { ...row.value, codeVerifier };
      } catch (consumeErr) {
        if (consumeErr?.code !== 'PLATFORM_RECORD_CONFLICT') {
          return {
            ok: false,
            statusCode: 500,
            returnOrigin: row.value.returnOrigin || fallbackOrigin,
            returnPath: row.value.returnPath || '/agents',
            error: consumeErr?.message || 'Unable to verify OAuth sign-in transaction.'
          };
        }
        pending = null;
      }
    }
  }

  if (!pending && state) {
    pending = pendingOAuthTransactions.get(state) || null;
    pendingOAuthTransactions.delete(state);
  }

  if (!pending) {
    return {
      ok: false,
      statusCode: 400,
      returnOrigin: fallbackOrigin,
      returnPath: '/agents',
      error: 'OAuth sign-in state expired or already used. Please click Connect Sarvam Account again.'
    };
  }

  const currentAccountId = typeof store?.currentAccountId === 'function'
    ? await store.currentAccountId().catch(() => '')
    : '';
  if (pending.accountId && currentAccountId && pending.accountId !== currentAccountId) {
    return {
      ok: false,
      statusCode: 403,
      returnOrigin: pending.returnOrigin,
      returnPath: pending.returnPath,
      error: 'OAuth account mismatch detected. Restart connection from the target account.'
    };
  }

  if (iss && pending.issuer && iss.replace(/\/+$/, '') !== pending.issuer.replace(/\/+$/, '')) {
    return {
      ok: false,
      statusCode: 400,
      returnOrigin: pending.returnOrigin,
      returnPath: pending.returnPath,
      error: 'Sarvam OAuth issuer verification failed.'
    };
  }

  if (error) {
    const cleanErr = errorDescription || error || 'Sarvam authorization was cancelled.';
    await store.updateSettings({
      sarvamMcpAuth: {
        status: 'error',
        lastError: cleanErr
      }
    });
    return {
      ok: false,
      statusCode: 400,
      returnOrigin: pending.returnOrigin,
      returnPath: pending.returnPath,
      error: cleanErr
    };
  }

  if (!code) {
    return {
      ok: false,
      statusCode: 400,
      returnOrigin: pending.returnOrigin,
      returnPath: pending.returnPath,
      error: 'Authorization code was missing in Sarvam callback.'
    };
  }

  try {
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: pending.redirectUri,
      client_id: pending.clientId,
      code_verifier: pending.codeVerifier,
      resource: pending.resource
    });

    const tokenRes = await fetch(pending.tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json'
      },
      body: form.toString(),
      signal: AbortSignal.timeout(20_000)
    });

    const tokenJson = await tokenRes.json().catch(() => null);
    if (!tokenRes.ok || !tokenJson?.access_token) {
      const msg = tokenJson?.error_description || tokenJson?.error || `Sarvam token exchange failed (HTTP ${tokenRes.status}).`;
      await store.updateSettings({
        sarvamMcpAuth: {
          status: 'error',
          lastError: msg
        }
      });
      return {
        ok: false,
        statusCode: 401,
        returnOrigin: pending.returnOrigin,
        returnPath: pending.returnPath,
        error: msg
      };
    }

    const nowIso = new Date().toISOString();
    const expiresAt = computeTokenExpiryIso(tokenJson);

    let verifiedWorkspace = null;
    if (typeof verifyConnectionFn === 'function') {
      verifiedWorkspace = await verifyConnectionFn({
        config,
        accessToken: tokenJson.access_token
      }).catch((err) => ({
        ok: false,
        error: err?.message || 'Workspace check failed after login.'
      }));
    }

    const savedSettings = {
      status: 'connected',
      authMethod: 'sarvam_oauth_pkce',
      mcpUrl: pending.mcpUrl,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token || '',
      tokenType: tokenJson.token_type || 'Bearer',
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      obtainedAt: nowIso,
      expiresAt,
      lastVerifiedAt: nowIso,
      lastError: verifiedWorkspace && verifiedWorkspace.ok === false
        ? (verifiedWorkspace.error || 'Signed in, but could not verify Sarvam workspace.')
        : '',
      verifiedWorkspace: verifiedWorkspace || null
    };

    await store.updateSettings({ sarvamMcpAuth: savedSettings });
    await store.logActivity({
      type: 'sarvam_oauth',
      title: 'Administrator connected Sarvam account via OAuth',
      detail: verifiedWorkspace?.agentFound
        ? `Verified existing agent ${verifiedWorkspace.appId} (${verifiedWorkspace.agentName || 'AI Voice Agent'}).`
        : 'Sarvam SSO OAuth session connected.',
      entityId: config?.samvaadExpectedAppId || ''
    });

    return {
      ok: true,
      statusCode: 200,
      returnOrigin: pending.returnOrigin,
      returnPath: pending.returnPath,
      verifiedWorkspace
    };
  } catch (err) {
    const msg = err?.message || 'Unable to complete Sarvam OAuth token exchange.';
    await store.updateSettings({
      sarvamMcpAuth: { status: 'error', lastError: msg }
    });
    return {
      ok: false,
      statusCode: 502,
      returnOrigin: pending.returnOrigin,
      returnPath: pending.returnPath,
      error: msg
    };
  }
}

/**
 * Refreshes an expiring/expired Sarvam OAuth session safely using:
 * - per-account in-process promise mutex + distributed MongoDB lease (prevents rotating refresh-token races),
 * - fresh-read short-circuit (returns already-rotated token saved by another worker),
 * - bounded exponential backoff with jitter on transient errors,
 * - strict credential preservation on transient failures (timeouts, 429, 402, 5xx).
 * Only clears stored credentials on definitive revocation/invalid_grant or missing refresh_token.
 */
export async function refreshSarvamMcpAccessToken({ config, store, force = false, rejectedAccessToken = '', fetchFn = globalThis.fetch } = {}) {
  if (!store) {
    return { ok: false, expired: true, transient: false, error: 'Store unavailable for OAuth token refresh.' };
  }
  const accountScope = (typeof store.currentAccountId === 'function'
    ? await store.currentAccountId().catch(() => '')
    : '') || config?.sarvamCustomerAccountId || 'default';
  const existingFlight = inFlightRefreshes.get(accountScope);
  if (existingFlight) return existingFlight;

  const task = withSharedLineLease(store, async () => {
    const settings = await store.getSettings();
    const auth = settings?.sarvamMcpAuth || {};

    // Re-check inside lock: another worker/replica may have already rotated this token.
    // Never short-circuit if the current stored token is the exact token Sarvam just rejected with 401/403.
    const sameRejectedToken = Boolean(rejectedAccessToken && auth.accessToken === rejectedAccessToken);
    if (!force && !sameRejectedToken && auth.accessToken && auth.status === 'connected' && !isIsoExpired(auth.expiresAt, EXPIRY_REFRESH_BUFFER_MS)) {
      return {
        ok: true,
        refreshed: false,
        alreadyFresh: true,
        accessToken: auth.accessToken,
        expiresAt: auth.expiresAt,
        authMethod: auth.authMethod || 'sarvam_oauth_pkce'
      };
    }

    if (!auth.refreshToken || !auth.clientId) {
      const msg = 'Your Sarvam SSO session expired and no refresh token is available. Click "Connect Sarvam Account" to sign in again.';
      await store.updateSettings({
        sarvamMcpAuth: {
          status: 'expired',
          accessToken: '',
          lastError: msg
        }
      });
      return { ok: false, expired: true, transient: false, error: msg };
    }

    const discovery = await discoverSarvamMcpOAuth({ mcpUrl: auth.mcpUrl || config?.sarvamMcpUrl || DEFAULT_SARVAM_MCP_URL });
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: auth.refreshToken,
      client_id: auth.clientId,
      resource: discovery.resource || config?.sarvamMcpUrl || DEFAULT_SARVAM_MCP_URL
    });

    const maxAttempts = 3;
    let lastError = '';
    let lastStatus = 0;
    let lastOAuthError = '';

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const res = await fetchFn(discovery.token_endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json'
          },
          body: form.toString(),
          signal: AbortSignal.timeout(15_000)
        });
        lastStatus = res.status;
        const json = await res.json().catch(() => null);
        if (res.ok && json?.access_token) {
          const nowIso = new Date().toISOString();
          const expiresAt = computeTokenExpiryIso(json);
          await store.updateSettings({
            sarvamMcpAuth: {
              status: 'connected',
              accessToken: json.access_token,
              refreshToken: json.refresh_token || auth.refreshToken,
              obtainedAt: nowIso,
              expiresAt,
              lastVerifiedAt: nowIso,
              lastRefreshedAt: nowIso,
              lastRefreshError: '',
              lastError: ''
            }
          });
          return {
            ok: true,
            refreshed: true,
            accessToken: json.access_token,
            expiresAt,
            authMethod: auth.authMethod || 'sarvam_oauth_pkce'
          };
        }

        lastOAuthError = String(json?.error || '');
        lastError = json?.error_description || json?.error || `Sarvam token refresh failed (HTTP ${res.status}).`;

        if (isDefinitiveOAuthRefreshFailure({ httpStatus: res.status, oauthError: lastOAuthError })) {
          await store.updateSettings({
            sarvamMcpAuth: {
              status: 'expired',
              accessToken: '',
              refreshToken: '',
              lastRefreshError: lastError,
              lastError
            }
          });
          return { ok: false, expired: true, transient: false, httpStatus: res.status, error: lastError };
        }

        if (attempt + 1 < maxAttempts) {
          const retryAfterSec = Number(res.headers?.get?.('retry-after') || 0);
          const backoffMs = retryAfterSec > 0
            ? Math.min(5000, retryAfterSec * 1000)
            : Math.min(4000, 400 * (2 ** attempt)) + Math.floor(Math.random() * 250);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
      } catch (err) {
        lastStatus = 0;
        lastError = err?.message || 'Temporary network error while refreshing Sarvam OAuth token.';
        if (attempt + 1 < maxAttempts) {
          const backoffMs = Math.min(4000, 400 * (2 ** attempt)) + Math.floor(Math.random() * 250);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
      }
    }

    // Transient failure: preserve existing refreshToken (and accessToken if still usable) so recovery succeeds automatically.
    const accessStillValid = Boolean(auth.accessToken && !isIsoExpired(auth.expiresAt, 0));
    await store.updateSettings({
      sarvamMcpAuth: {
        status: accessStillValid ? 'connected' : auth.status,
        lastRefreshError: lastError,
        lastRefreshAttemptAt: new Date().toISOString(),
        lastError: accessStillValid ? auth.lastError || '' : lastError
      }
    });
    return {
      ok: false,
      expired: false,
      transient: true,
      httpStatus: lastStatus || 503,
      accessStillValid,
      error: lastError || 'Temporary error refreshing Sarvam session. Stored credentials were preserved.'
    };
  }, { scopeKey: `sarvam_oauth_refresh:${accountScope}`, ttlMs: 45_000, heartbeatMs: 15_000 })
    .finally(() => {
      inFlightRefreshes.delete(accountScope);
    });

  inFlightRefreshes.set(accountScope, task);
  return task;
}

/**
 * Proactive background scheduler that refreshes expiring Sarvam OAuth sessions
 * before the 24-hour expiration window is reached (respects backend shutdown cleanly).
 */
export function startSarvamOAuthRefreshScheduler({ config, store, intervalMs = 15 * 60_000 } = {}) {
  if (!store || config?.isTest || config?.nodeEnv === 'test') {
    return { stop: () => {} };
  }
  const thresholdMs = proactiveRefreshThresholdMs(config);
  let stopped = false;

  const tick = async () => {
    if (stopped) return;
    try {
      await store.waitUntilReady?.().catch(() => {});
      const settings = await store.getSettings?.().catch(() => null);
      const auth = settings?.sarvamMcpAuth || {};
      if (auth.status === 'connected' && auth.refreshToken && auth.expiresAt && isIsoExpired(auth.expiresAt, thresholdMs)) {
        await refreshSarvamMcpAccessToken({ config, store, force: true }).catch(() => {});
      }
    } catch {
      // Never crash background loop; next tick retries cleanly.
    }
  };

  const bootTimer = setTimeout(() => { tick().catch(() => {}); }, 20_000);
  bootTimer.unref?.();
  const interval = setInterval(() => { tick().catch(() => {}); }, Math.max(60_000, Number(intervalMs) || 15 * 60_000));
  interval.unref?.();
  return {
    stop: () => {
      stopped = true;
      clearTimeout(bootTimer);
      clearInterval(interval);
    }
  };
}

export async function markSarvamMcpTokenExpired({ store, error = '' }) {
  if (!store) return;
  await store.updateSettings({
    sarvamMcpAuth: {
      status: 'expired',
      accessToken: '',
      lastError: error || 'Sarvam session expired or revoked (401/403). Click "Connect Sarvam Account" to reconnect.'
    }
  });
}

export async function disconnectSarvamMcpAccount({ store, reason = 'Disconnected by administrator.' }) {
  if (!store) return null;
  const updated = await store.updateSettings({ clearSarvamMcpAuth: true });
  await store.logActivity({
    type: 'sarvam_oauth',
    title: 'Disconnected Sarvam publishing account',
    detail: reason,
    entityId: 'sarvam-mcp-auth'
  });
  return updated?.sarvamMcpAuth || createSeedData().settings.sarvamMcpAuth;
}

/**
 * Resolves the highest-precedence valid MCP Bearer token safely:
 * 1) explicit admin override token (session-only / test)
 * 2) stored OAuth token in PlatformSettings (auto-refreshes if expiring within 60s)
 * 3) optional SARVAM_MCP_ACCESS_TOKEN from server/.env
 */
export async function resolveValidSarvamMcpToken({ config, store = null, overrideAccessToken = '' } = {}) {
  const manualOverride = String(overrideAccessToken || '').trim();
  if (manualOverride) {
    return {
      ok: true,
      accessToken: manualOverride,
      authMethod: 'session_override',
      expired: false,
      requiresSarvamSso: false,
      expiresAt: ''
    };
  }

  const settings = store ? await store.getSettings() : null;
  const auth = settings?.sarvamMcpAuth || {};
  if (auth.accessToken && auth.status === 'connected') {
    if (isIsoExpired(auth.expiresAt, EXPIRY_REFRESH_BUFFER_MS)) {
      const refreshed = await refreshSarvamMcpAccessToken({ config, store });
      if (refreshed.ok) {
        return {
          ok: true,
          accessToken: refreshed.accessToken,
          authMethod: refreshed.authMethod,
          refreshed: true,
          expired: false,
          requiresSarvamSso: false,
          expiresAt: refreshed.expiresAt
        };
      }
      const envFallback = await canUseLegacyEnvironmentToken(store) ? String(config?.sarvamMcpAccessToken || '').trim() : '';
      if (envFallback) {
        return {
          ok: true,
          accessToken: envFallback,
          authMethod: 'env_token',
          expired: false,
          requiresSarvamSso: false,
          expiresAt: ''
        };
      }
      return {
        ok: false,
        accessToken: '',
        authMethod: 'sarvam_oauth_pkce',
        expired: Boolean(refreshed.expired),
        transient: Boolean(refreshed.transient),
        requiresSarvamSso: !refreshed.transient,
        error: refreshed.error
      };
    }

    return {
      ok: true,
      accessToken: auth.accessToken,
      authMethod: auth.authMethod || 'sarvam_oauth_pkce',
      expired: false,
      requiresSarvamSso: false,
      expiresAt: auth.expiresAt || ''
    };
  }

  const envToken = await canUseLegacyEnvironmentToken(store) ? String(config?.sarvamMcpAccessToken || '').trim() : '';
  if (envToken) {
    return {
      ok: true,
      accessToken: envToken,
      authMethod: 'env_token',
      expired: false,
      requiresSarvamSso: false,
      expiresAt: ''
    };
  }

  const isExpiredState = auth.status === 'expired';
  return {
    ok: false,
    accessToken: '',
    authMethod: 'none',
    expired: isExpiredState,
    requiresSarvamSso: true,
    error: isExpiredState
      ? (auth.lastError || 'Your Sarvam login session expired. Click "Connect Sarvam Account" to reconnect.')
      : 'Connect your Sarvam Administrator account to upload and commit drafts safely.'
  };
}

/**
 * Produces strictly secret-free connection metadata safe for UI and API responses.
 */
export async function buildPublicSarvamMcpAuthState({ config, store = null } = {}) {
  const settings = store ? await store.getSettings() : null;
  const auth = settings?.sarvamMcpAuth || {};
  const envTokenPresent = Boolean(await canUseLegacyEnvironmentToken(store) && String(config?.sarvamMcpAccessToken || '').trim());
  const storedConnected = Boolean(auth.accessToken && auth.status === 'connected');
  const expired = storedConnected ? isIsoExpired(auth.expiresAt, 0) : auth.status === 'expired';
  const expiresAtMs = auth.expiresAt ? Date.parse(auth.expiresAt) : NaN;
  const expiresInSeconds = Number.isFinite(expiresAtMs)
    ? Math.max(0, Math.floor((expiresAtMs - Date.now()) / 1000))
    : null;

  let status = 'not_connected';
  if (storedConnected && !expired) status = 'connected';
  else if (envTokenPresent && auth.status !== 'expired') status = 'connected';
  else if (expired || auth.status === 'expired') status = 'expired';
  else if (auth.status === 'error') status = 'error';

  return {
    connected: status === 'connected',
    status,
    authMethod: storedConnected
      ? (auth.authMethod || 'sarvam_oauth_pkce')
      : envTokenPresent
        ? 'env_token'
        : 'none',
    mcpUrl: auth.mcpUrl || config?.sarvamMcpUrl || DEFAULT_SARVAM_MCP_URL,
    oauthSupported: true,
    obtainedAt: auth.obtainedAt || '',
    expiresAt: auth.expiresAt || '',
    expiresInSeconds,
    isExpiringSoon: Boolean(status === 'connected' && expiresInSeconds !== null && expiresInSeconds <= 3600),
    expired: status === 'expired',
    isExpired: status === 'expired',
    hasRefreshToken: Boolean(auth.refreshToken),
    refreshStatus: !auth.refreshToken
      ? 'no_refresh_token'
      : (status === 'expired'
          ? 'reauth_required'
          : (auth.lastRefreshError ? 'transient_error' : 'ready')),
    lastRefreshedAt: auth.lastRefreshedAt || '',
    lastRefreshError: auth.lastRefreshError || '',
    lastVerifiedAt: auth.lastVerifiedAt || '',
    lastError: status === 'not_connected' ? '' : (auth.lastError || ''),
    verifiedWorkspace: auth.verifiedWorkspace || null,
    pendingOAuthTransactions: pendingOAuthTransactions.size
  };
}

