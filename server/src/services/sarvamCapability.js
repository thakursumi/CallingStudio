import {
  fetchSarvamDeployments,
  verifySarvamVoiceAgentsSetup,
  authorizedSarvamPhone
} from './samvaad.js';
import { callSarvamMcpTool, verifySarvamMcpWorkspaceAndAgent } from './sarvamMcp.js';
import { buildPublicSarvamMcpAuthState } from './sarvamMcpOAuth.js';
import { getTelephonyStatus } from './telephony.js';
import { assessWebhookTarget, classifyWebhookEndpoint } from './n8n.js';

function extractEndpointsFromConnectionResult(res) {
  const result = res?.result || {};
  const list =
    result.endpoints ||
    result.connection?.endpoints ||
    result.phone_numbers ||
    result.connection?.phone_numbers ||
    result.items ||
    [];
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => {
      if (typeof item === 'string') return item;
      return item?.phone_number || item?.number || item?.endpoint || '';
    })
    .filter(Boolean);
}

/**
 * Granular server-side Sarvam Voice Agents + MCP Workspace verification.
 * Never invents success: tests actual X-API-Key REST endpoints and (when OAuth connected)
 * read-only MCP workspace/agent/telephony endpoints without modifying live deployments.
 */
export async function runGranularSarvamVerification({ config, store }) {
  if (typeof store?.resolveProviderConfig === 'function') config = await store.resolveProviderConfig(config);
  let companyLabel = 'Company';
  try {
    const cid = typeof store?.activeCompanyId === 'function' ? store.activeCompanyId() : null;
    const rec = cid && store?.registry?.getRecord ? store.registry.getRecord(cid) : null;
    if (rec?.name) companyLabel = rec.name;
  } catch { /* plain store: keep generic label */ }
  const checkedAt = new Date().toISOString();
  const prevSettings = store ? await store.getSettings() : {};
  const prevLastSuccess =
    prevSettings?.sarvamVoiceStatus?.lastSuccessfulVerificationAt ||
    prevSettings?.sarvamVoiceStatus?.verifiedAt ||
    '';

  const verification = await verifySarvamVoiceAgentsSetup({ config, store });
  const latestSettings = store ? await store.getSettings() : prevSettings;
  const telephony = getTelephonyStatus(config, latestSettings);
  const mcpAuth = await buildPublicSarvamMcpAuthState({ config, store });

  // Independently check REST API key reachability when deployments list succeeds or detail check passed
  let apiKeyCheckOk = Boolean(telephony.apiKeyConfigured && (verification.connected || verification.httpStatus === 200));
  let apiKeyHttpStatus = verification.httpStatus || null;
  let apiKeyDetail = '';

  if (telephony.apiKeyConfigured && !apiKeyCheckOk && config.sarvamOrgId && config.sarvamWorkspaceId) {
    try {
      await fetchSarvamDeployments({
        apiKey: config.samvaadApiKey || config.sarvamAnalyticsApiKey,
        orgId: config.sarvamOrgId,
        workspaceId: config.sarvamWorkspaceId
      });
      apiKeyCheckOk = true;
      apiKeyHttpStatus = 200;
    } catch (err) {
      apiKeyHttpStatus = err?.httpStatus || null;
      apiKeyDetail = err?.message || 'Sarvam API key check failed.';
    }
  }

  // Safe read-only MCP verification for Agent + Phone Endpoint (when Admin SSO OAuth is connected)
  let mcpAgentCheck = null;
  let mcpPhoneFound = null;
  let mcpConnectionEndpoints = [];
  if (mcpAuth.connected) {
    try {
      mcpAgentCheck = await verifySarvamMcpWorkspaceAndAgent({
        config,
        store,
        appId: telephony.appId || config.samvaadExpectedAppId
      });
      const connId = telephony.connectionId || config.sarvamConnectionId;
      if (connId) {
        const connRes = await callSarvamMcpTool({
          config,
          store,
          toolName: 'telephony',
          args: {
            operation: 'get_connection',
            id: connId,
            params: { include: ['endpoints'] }
          }
        }).catch(() => null);
        if (connRes?.ok) {
          mcpConnectionEndpoints = extractEndpointsFromConnectionResult(connRes);
          const expectedPhone = authorizedSarvamPhone(config);
          mcpPhoneFound = Boolean(expectedPhone && mcpConnectionEndpoints.some((phone) => String(phone).replace(/\D/g, '').endsWith(expectedPhone.replace(/\D/g, ''))));
        }
      }
    } catch {
      mcpAgentCheck = null;
    }
  }

  const agentVerified = Boolean(mcpAgentCheck?.ok || (verification.connected && Boolean(telephony.appId)));
  const phoneVerified = Boolean(telephony.isPhoneMatched && (mcpPhoneFound === null || mcpPhoneFound));
  const deploymentVerified = Boolean(verification.connected && telephony.deploymentStatus === 'active');
  const oauthVerified = Boolean(mcpAuth.connected && (mcpAgentCheck ? mcpAgentCheck.ok : true));

  const checks = {
    apiConnection: {
      ok: apiKeyCheckOk,
      status: !telephony.apiKeyConfigured ? 'missing' : apiKeyCheckOk ? 'verified' : 'failed',
      label: 'API Connection (X-API-Key)',
      httpStatus: apiKeyHttpStatus,
      detail: apiKeyCheckOk
        ? `Authenticated against Org ${config.sarvamOrgId} · Workspace ${config.sarvamWorkspaceId}`
        : (apiKeyDetail || verification.error || `Missing or rejected ${telephony.apiKeyVar}`),
      checkedAt
    },
    agent: {
      ok: agentVerified,
      status: mcpAgentCheck?.ok
        ? 'verified'
        : (verification.connected && telephony.appId)
          ? 'verified_deployment_only'
          : 'unverified',
      label: 'Existing Voice Agent',
      appId: telephony.appId || config.samvaadExpectedAppId || '',
      agentName: mcpAgentCheck?.existingSummary?.name || telephony.agentName || `${companyLabel} AI Agent`,
      draftVersionNumber: mcpAgentCheck?.liveState?.draftVersionNumber ?? null,
      liveVersionNumber: telephony.appVersion ?? mcpAgentCheck?.liveState?.liveVersionNumber ?? null,
      detail: mcpAgentCheck?.ok
        ? `Verified "${mcpAgentCheck.existingSummary?.name || telephony.agentName}" (${telephony.appId}) via Sarvam Workspace`
        : verification.connected && telephony.appId
          ? `Linked on active deployment (${telephony.appId}). Connect Admin SSO to inspect full script draft.`
          : (mcpAgentCheck?.error || verification.error || `Could not confirm ${companyLabel} AI Agent.`),
      checkedAt
    },
    phoneNumber: {
      ok: phoneVerified,
      status: !telephony.agentPhoneNumber ? 'missing' : phoneVerified ? 'verified' : 'mismatch',
      label: 'Configured Calling Number',
      phoneNumber: telephony.agentPhoneNumber || '',
      connectionId: telephony.connectionId || config.sarvamConnectionId || '',
      provider: telephony.agentPhoneNumber ? 'sarvam-managed' : 'unconfigured',
      endpointVerifiedViaMcp: mcpPhoneFound,
      detail: phoneVerified
        ? `Configured number active on connection ${telephony.connectionId || 'verified'}`
        : telephony.agentPhoneNumber
          ? 'Deployment does not currently report the configured calling number.'
          : 'Configure an authorized Sarvam calling number to verify telephony.',
      checkedAt
    },
    deployment: {
      ok: deploymentVerified,
      status: deploymentVerified ? 'active' : (telephony.deploymentStatus || 'unverified'),
      label: 'Live Deployment',
      deploymentId: telephony.deploymentId || config.samvaadExpectedDeploymentId || '',
      deploymentName: telephony.deploymentName || `${companyLabel} - Inbound AI`,
      deploymentStatus: telephony.deploymentStatus || 'unverified',
      appVersion: telephony.appVersion ?? null,
      detail: deploymentVerified
        ? `${telephony.deploymentName} (${telephony.deploymentId}) active at v${telephony.appVersion ?? '?'}`
        : (verification.error || `Deployment status is ${telephony.deploymentStatus || 'unverified'}.`),
      checkedAt
    },
    oauthAuthoring: {
      ok: oauthVerified,
      status: mcpAuth.connected
        ? (mcpAgentCheck && !mcpAgentCheck.ok ? 'attention' : 'connected')
        : (mcpAuth.expired ? 'expired' : 'not_connected'),
      label: 'Admin Script Publishing (Sarvam OAuth)',
      expiresAt: mcpAuth.expiresAt || '',
      requiresSarvamSso: !mcpAuth.connected,
      detail: mcpAuth.connected
        ? `OAuth 2.1 session connected${mcpAuth.expiresAt ? ` (valid until ${mcpAuth.expiresAt})` : ''}`
        : mcpAuth.expired
          ? 'Sarvam SSO session expired. Click Reconnect Sarvam Account.'
          : 'Not connected yet. Required only when syncing scripts, KB or committing new versions.',
      checkedAt
    }
  };

  const allCoreHealthy = Boolean(
    checks.apiConnection.ok &&
    checks.agent.ok &&
    checks.phoneNumber.ok &&
    checks.deployment.ok
  );

  const connectionHealth = allCoreHealthy && checks.oauthAuthoring.ok
    ? 'healthy'
    : allCoreHealthy
      ? 'ready_for_calls'
      : checks.apiConnection.ok
        ? 'degraded'
        : 'disconnected';

  const lastSuccessfulVerificationAt = allCoreHealthy ? checkedAt : prevLastSuccess;

  if (store) {
    const refreshed = await store.getSettings();
    await store.updateSettings({
      sarvamVoiceStatus: {
        ...(refreshed?.sarvamVoiceStatus || {}),
        checks,
        connectionHealth,
        lastSuccessfulVerificationAt
      }
    });
  }

  return {
    ...verification,
    checks,
    connectionHealth,
    lastSuccessfulVerificationAt,
    checkedAt,
    mcpAuth
  };
}

/**
 * Dynamic, honest capability matrix reflecting real verified API/MCP endpoints and external constraints.
 */
export function buildCapabilityMatrix({
  config,
  settings = {},
  db = {},
  telephony = {},
  mcpAuth = {}
}) {
  const voiceStatus = settings?.sarvamVoiceStatus || {};
  const apiKeyReady = Boolean(config.samvaadApiKey || config.sarvamAnalyticsApiKey);
  const webhookUrlToCheck = config.n8nWebhookUrl || config.n8nFollowupWebhookUrl;
  const webhookAssessment = assessWebhookTarget(webhookUrlToCheck, config.isProd);
  const n8nWebhookReady = Boolean(webhookAssessment.usable);
  const n8nApiReady = Boolean(config.n8nApiUrl && config.n8nApiKey);

  return [
    {
      id: 'sarvam_deployments',
      category: 'Sarvam Voice Agents',
      feature: 'Deployment Verification, Version Switch & Rollback',
      endpointOrTool: 'GET / PATCH .../deployments/{deployment_id}',
      auth: 'X-API-Key',
      supported: true,
      implemented: true,
      ready: Boolean(apiKeyReady && telephony.verified),
      status: telephony.verified ? 'Ready' : apiKeyReady ? 'Needs Verify' : 'Missing Key',
      limitation: ''
    },
    {
      id: 'sarvam_outbound',
      category: 'Sarvam Voice Agents',
      feature: 'Single Customer Outbound Call',
      endpointOrTool: 'POST /api/outbounds/v1/orgs/.../deployments/.../call',
      auth: 'X-API-Key',
      supported: true,
      implemented: true,
      ready: Boolean(telephony.outboundReady),
      status: telephony.outboundReady ? 'Ready' : 'Not Verified',
      limitation: ''
    },
    {
      id: 'sarvam_analytics',
      category: 'Sarvam Voice Agents',
      feature: 'Call History, Attempts, Transcripts, Recordings & Traces',
      endpointOrTool: 'GET .../analytics/interactions, /attempts, /transcript, /recording',
      auth: 'X-API-Key',
      supported: true,
      implemented: true,
      ready: Boolean(apiKeyReady && config.sarvamOrgId && config.sarvamWorkspaceId),
      status: apiKeyReady ? 'Ready' : 'Missing Key',
      limitation: ''
    },
    {
      id: 'sarvam_authoring',
      category: 'Sarvam MCP OAuth',
      feature: 'Script Authoring, Diff Inspection, Commit & Voice/Language Sync',
      endpointOrTool: 'MCP tools: agents, configure_agent, configure_voicemail, agents:commit',
      auth: 'MCP OAuth 2.1 PKCE',
      supported: true,
      implemented: true,
      ready: Boolean(mcpAuth.connected),
      status: mcpAuth.connected ? 'Ready' : 'Needs Admin SSO',
      limitation: 'REST GET/PATCH .../apps/{app_id} returns HTTP 404 upstream; handled via official MCP OAuth.'
    },
    {
      id: 'sarvam_transfer',
      category: 'Sarvam MCP OAuth',
      feature: 'Human Call Transfer Config & Destination Sync',
      endpointOrTool: 'MCP configure_agent (call_transfer_config) + Sarvam Call Webhooks',
      auth: 'MCP OAuth + Webhook',
      supported: true,
      implemented: true,
      ready: Boolean(mcpAuth.connected),
      status: mcpAuth.connected ? 'Ready' : 'Needs Admin SSO',
      limitation: 'Blind/warm call forwarding must also remain enabled on your Sarvam app telephony settings.'
    },
    {
      id: 'sarvam_kb',
      category: 'Sarvam MCP OAuth',
      feature: 'Verified Knowledge Base Sync to Sarvam',
      endpointOrTool: 'MCP tools: knowledge_base, configure_kb, kb_file_upload_begin, kb_file_upload_commit',
      auth: 'MCP OAuth 2.1 PKCE',
      supported: true,
      implemented: true,
      ready: Boolean(mcpAuth.connected),
      status: mcpAuth.connected ? 'Ready' : 'Needs Admin SSO',
      limitation: 'Only Manager-approved Verified facts are synced; unverified claims stay blocked locally.'
    },
    {
      id: 'sarvam_evals',
      category: 'Sarvam Evals',
      feature: 'AI Quality Scenarios & Live Eval Suite Execution',
      endpointOrTool: 'POST /eval/test-suites/... + MCP tool: evals',
      auth: 'X-API-Key + MCP OAuth',
      supported: true,
      implemented: true,
      ready: Boolean(apiKeyReady),
      status: apiKeyReady ? 'On Demand' : 'Missing Key',
      limitation: 'Uses paid Sarvam evaluation credits — runs only when explicitly triggered by Admin.'
    },
    {
      id: 'sarvam_telephony_campaigns',
      category: 'Sarvam Telephony & Campaigns',
      feature: 'Workspace Connections, Deployments & DND Inspection + Local Campaign Queue',
      endpointOrTool: 'MCP tools: telephony, campaigns, dnd + Queue Engine',
      auth: 'MCP OAuth 2.1 PKCE',
      supported: true,
      implemented: true,
      ready: Boolean(mcpAuth.connected && telephony.outboundReady),
      status: mcpAuth.connected ? 'Ready' : 'Local Queue Only',
      limitation: 'Live campaign dialing enforces consent, DND & calling hours safeguards.'
    },
    {
      id: 'mongodb_atlas',
      category: 'Storage',
      feature: 'MongoDB Atlas Primary Cloud Persistence',
      endpointOrTool: 'MONGODB_URI TLS Driver + Local JSON Failover',
      auth: 'Atlas Credentials & Network Access',
      supported: true,
      implemented: true,
      ready: db.mode === 'mongodb' && db.verified !== false,
      status: db.mode === 'mongodb' && db.verified !== false ? 'Connected' : 'Local Backup Active',
      limitation: db.mode === 'mongodb' && db.verified !== false
        ? ''
        : [db.summary || db.mongoError || 'MongoDB connection is not verified.', db.actionHint].filter(Boolean).join(' ')
    },
    {
      id: 'n8n_automation',
      category: 'Automations',
      feature: 'n8n Follow-Up Workflows & Execution Control',
      endpointOrTool: n8nApiReady
        ? 'Webhook Dispatch + n8n REST API (/api/v1/workflows, /executions)'
        : `Webhook Dispatch (${classifyWebhookEndpoint(webhookUrlToCheck)})`,
      auth: n8nApiReady ? 'HMAC Secret + X-N8N-API-KEY' : 'HMAC Webhook Secret',
      supported: true,
      implemented: true,
      ready: n8nApiReady || n8nWebhookReady,
      status: n8nApiReady
        ? 'Full API Control'
        : (n8nWebhookReady ? 'Webhook Mode' : (webhookAssessment.configured ? 'Setup Required' : 'Unconfigured')),
      limitation: !n8nApiReady
        ? (webhookAssessment.reason || 'Set N8N_API_URL & N8N_API_KEY in server env to inspect/toggle workflows directly.')
        : ''
    }
  ];
}

