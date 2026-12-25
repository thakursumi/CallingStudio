/**
 * Shared classifier for Sarvam Voice Agents / Model API / OAuth errors.
 * Keeps distinct, actionable categories without exposing secrets or bypassing billing.
 */

export const SARVAM_ERROR_CATEGORIES = {
  INSUFFICIENT_CREDITS: 'insufficient_credits',
  VOICE_BILLING_RESTRICTION: 'voice_billing_restriction',
  EXPIRED_OAUTH_TOKEN: 'expired_oauth_token',
  INVALID_CREDENTIALS: 'invalid_credentials',
  MISSING_PERMISSIONS: 'missing_permissions',
  INCORRECT_ORG: 'incorrect_org',
  NETWORK_OR_DEPLOYMENT: 'network_or_deployment_error',
  VALIDATION_ERROR: 'validation_error',
  RATE_LIMITED: 'rate_limited',
  UNKNOWN: 'unknown'
};

export function classifySarvamProviderError({ httpStatus = null, detail = '', code = '', message = '' } = {}) {
  const status = Number(httpStatus || 0) || null;
  const upperCode = String(code || '').toUpperCase().trim();
  const text = [detail, message].filter(Boolean).join(' ').trim();
  const lower = text.toLowerCase();

  if (
    upperCode === 'SARVAM_OAUTH_EXPIRED' ||
    /\b(oauth|sso|refresh[_ ]token|access[_ ]token|jwt|token)\b.*\b(expired|invalid_grant|revoked)\b/.test(lower) ||
    /\bexpired\s+(sarvam\s+)?(oauth|sso|session|token)\b/.test(lower)
  ) {
    return {
      category: SARVAM_ERROR_CATEGORIES.EXPIRED_OAUTH_TOKEN,
      code: 'SARVAM_OAUTH_EXPIRED',
      httpStatus: status || 401,
      label: 'Sarvam OAuth session expired',
      summary: text || 'Your Sarvam OAuth session expired. Reconnect your Sarvam account.',
      actionHint: 'Reconnect Sarvam SSO under Integrations.'
    };
  }

  if (status === 402 || upperCode === 'PROVIDER_PAYMENT_REQUIRED' || /\bhttp\s*402\b/.test(lower)) {
    const isVoiceRestriction = /\b(voice\s+service|voice\s+agent|telephony|outbound|subscription|plan\s+(?:limit|expired|required)|billing\s+(?:disabled|inactive|hold|restricted|not\s+enabled)|account\s+suspended)\b/.test(lower)
      && !/\b(insufficient\s+balance|insufficient\s+credits|no\s+credits|credits?\s+exhausted|balance\s+exhausted)\b/.test(lower);
    if (isVoiceRestriction) {
      return {
        category: SARVAM_ERROR_CATEGORIES.VOICE_BILLING_RESTRICTION,
        code: 'PROVIDER_PAYMENT_REQUIRED',
        httpStatus: 402,
        label: 'Voice service billing restriction',
        summary: text || 'Sarvam restricted voice calling for billing or subscription reasons (HTTP 402).',
        actionHint: 'Check voice/telephony billing status for this Sarvam organisation and workspace.'
      };
    }
    return {
      category: SARVAM_ERROR_CATEGORIES.INSUFFICIENT_CREDITS,
      code: 'PROVIDER_PAYMENT_REQUIRED',
      httpStatus: 402,
      label: 'Insufficient Sarvam credits',
      summary: text || 'Sarvam account has insufficient credits or requires billing activation (HTTP 402).',
      actionHint: 'Confirm the active Sarvam organisation/workspace credit balance, then re-verify calling status.'
    };
  }

  if (status === 401 || upperCode === 'PROVIDER_AUTH_FAILED') {
    return {
      category: SARVAM_ERROR_CATEGORIES.INVALID_CREDENTIALS,
      code: 'PROVIDER_AUTH_FAILED',
      httpStatus: 401,
      label: 'Invalid Sarvam credentials',
      summary: text || 'Sarvam rejected the configured API key or authentication token (HTTP 401).',
      actionHint: 'Verify the Voice Agents API key and account mapping in Integrations or server/.env.'
    };
  }

  if (status === 403 || upperCode === 'PROVIDER_PERMISSION_DENIED' || /\b(forbidden|permission\s+denied|insufficient\s+scope|not\s+authorized\s+for\s+workspace)\b/.test(lower)) {
    return {
      category: SARVAM_ERROR_CATEGORIES.MISSING_PERMISSIONS,
      code: 'PROVIDER_PERMISSION_DENIED',
      httpStatus: 403,
      label: 'Missing Sarvam permissions',
      summary: text || 'The Sarvam API key or account lacks permission for this operation (HTTP 403).',
      actionHint: 'Grant workspace calling/analytics permissions to the connected Sarvam key or reconnect an admin account.'
    };
  }

  if (
    upperCode === 'WORKSPACE_MISMATCH' ||
    upperCode === 'PROVIDER_ORG_MISMATCH' ||
    status === 404 && /\b(org|organis|organiz|workspace|app|agent|deployment)\b/.test(lower) ||
    /\b(wrong\s+(?:org|organis|organiz|workspace)|workspace\s+mismatch|org(?:anization|anisation)?\s+mismatch|not\s+found\s+in\s+this\s+workspace)\b/.test(lower)
  ) {
    return {
      category: SARVAM_ERROR_CATEGORIES.INCORRECT_ORG,
      code: 'PROVIDER_ORG_MISMATCH',
      httpStatus: status || 404,
      label: 'Incorrect Sarvam organisation or workspace',
      summary: text || 'The configured organisation, workspace, app, or deployment was not found under the active Sarvam credentials.',
      actionHint: 'Verify SARVAM_ORG_ID, SARVAM_WORKSPACE_ID, app_id, and deployment_id belong to the connected Sarvam account.'
    };
  }

  if (status === 422 || upperCode === 'PROVIDER_VALIDATION_ERROR') {
    return {
      category: SARVAM_ERROR_CATEGORIES.VALIDATION_ERROR,
      code: 'PROVIDER_VALIDATION_ERROR',
      httpStatus: 422,
      label: 'Invalid request payload',
      summary: text || 'Sarvam rejected the request parameters (HTTP 422).',
      actionHint: 'Verify phone number format, app_version, and connection_id.'
    };
  }

  if (status === 429 || upperCode === 'PROVIDER_RATE_LIMITED') {
    return {
      category: SARVAM_ERROR_CATEGORIES.RATE_LIMITED,
      code: 'PROVIDER_RATE_LIMITED',
      httpStatus: 429,
      label: 'Sarvam rate limit reached',
      summary: text || 'Sarvam rate limit reached (HTTP 429).',
      actionHint: 'Wait briefly and retry.'
    };
  }

  if (
    (status !== null && status >= 500) ||
    status === 404 ||
    upperCode === 'PROVIDER_NETWORK_OR_DEPLOYMENT_ERROR' ||
    /\b(econnrefused|enotfound|etimedout|timeout|timed\s+out|fetch\s+failed|network|unreachable|socket\s+hang\s+up|deployment.*(?:paused|inactive|error|unavailable))\b/.test(lower)
  ) {
    return {
      category: SARVAM_ERROR_CATEGORIES.NETWORK_OR_DEPLOYMENT,
      code: 'PROVIDER_NETWORK_OR_DEPLOYMENT_ERROR',
      httpStatus: status,
      label: 'Sarvam network or deployment error',
      summary: text || `Sarvam network or deployment request failed${status ? ` (HTTP ${status})` : ''}.`,
      actionHint: 'Check Sarvam deployment status and network connectivity, then re-verify.'
    };
  }

  return {
    category: SARVAM_ERROR_CATEGORIES.UNKNOWN,
    code: 'PROVIDER_REQUEST_FAILED',
    httpStatus: status,
    label: 'Sarvam request failed',
    summary: text || `Provider returned${status ? ` HTTP ${status}` : ' an unexpected error'}.`,
    actionHint: 'Inspect provider diagnostics before retrying.'
  };
}
