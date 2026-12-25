import { createHash, randomBytes } from 'node:crypto';

export const digestAccountToken = (token) => createHash('sha256').update(String(token || '')).digest('hex');

export function createAccountToken() {
  const token = randomBytes(32).toString('hex');
  return { token, hash: digestAccountToken(token) };
}

function publicAppOrigin(config) {
  const configured = String(config.publicAppUrl || config.clientOrigin || '').split(',')[0].trim().replace(/\/+$/, '');
  return configured || (config.isProd ? '' : 'http://localhost:5173');
}

export function accountActionUrl(config, pathname, token) {
  const origin = publicAppOrigin(config);
  if (!origin) throw Object.assign(new Error('PUBLIC_APP_URL is required to send account links.'), { code: 'ACCOUNT_LINK_ORIGIN_MISSING', statusCode: 503 });
  let parsed;
  try { parsed = new URL(origin); } catch {
    throw Object.assign(new Error('PUBLIC_APP_URL is invalid.'), { code: 'ACCOUNT_LINK_ORIGIN_INVALID', statusCode: 503 });
  }
  if (config.isProd && parsed.protocol !== 'https:') {
    throw Object.assign(new Error('Production account links require an HTTPS PUBLIC_APP_URL.'), { code: 'ACCOUNT_LINK_ORIGIN_INVALID', statusCode: 503 });
  }
  return `${origin}${pathname}#${encodeURIComponent(token)}`;
}

export async function deliverAccountEmail(config, { type, email, name, url, expiresAt }) {
  const endpoint = String(config.authEmailWebhookUrl || '').trim();
  if (!endpoint) {
    if (config.isProd) throw Object.assign(new Error('Account email delivery is not configured.'), { code: 'ACCOUNT_EMAIL_UNAVAILABLE', statusCode: 503 });
    return { delivered: false, developmentUrl: url };
  }
  let parsed;
  try { parsed = new URL(endpoint); } catch {
    throw Object.assign(new Error('Account email delivery URL is invalid.'), { code: 'ACCOUNT_EMAIL_UNAVAILABLE', statusCode: 503 });
  }
  if (config.isProd && (parsed.protocol !== 'https:' || !config.authEmailWebhookToken)) {
    throw Object.assign(new Error('Production account email delivery requires HTTPS and an authentication token.'), { code: 'ACCOUNT_EMAIL_UNAVAILABLE', statusCode: 503 });
  }
  const subject = type === 'verify_email' ? 'Verify your Calling Studio account'
    : type === 'password_reset' ? 'Reset your Calling Studio password'
      : 'You have been invited to a Calling Studio workspace';
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.authEmailWebhookToken ? { Authorization: `Bearer ${config.authEmailWebhookToken}` } : {})
      },
      body: JSON.stringify({ type, to: email, name: name || '', subject, actionUrl: url, expiresAt }),
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw Object.assign(new Error('Account email delivery could not reach the configured mail service.'), { code: 'ACCOUNT_EMAIL_DELIVERY_FAILED', statusCode: 503 });
  }
  if (!response.ok) throw Object.assign(new Error('The configured mail service rejected the account email.'), { code: 'ACCOUNT_EMAIL_DELIVERY_FAILED', statusCode: 503 });
  return { delivered: true, developmentUrl: '' };
}
