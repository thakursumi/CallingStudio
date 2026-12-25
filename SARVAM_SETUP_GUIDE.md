# Sarvam Setup Guide

AI Calling Studio connects to **one client-owned Sarvam account** per installation (Model API + Voice Agents/Samvaad + MCP OAuth PKCE).

## 1. Environment Variables
| Variable | Purpose |
| --- | --- |
| `SARVAM_API_KEY` | Sarvam Model API key (transcript analysis, chat testing, STT/TTS) |
| `SAMVAAD_API_KEY` | Sarvam Voice Agents workspace API key (separate from `SARVAM_API_KEY`) |
| `SARVAM_ORG_ID` / `SARVAM_WORKSPACE_ID` | Sarvam organisation & workspace IDs |
| `SARVAM_SAMVAAD_APP_ID` / `SARVAM_SAMVAAD_DEPLOYMENT_ID` | Authorized shared Sarvam Voice app & deployment |
| `SARVAM_CONNECTION_ID` / `SAMVAAD_PHONE_NUMBER` | Verified SIP/telephony connection ID & E.164 calling number |
| `SAMVAAD_WEBHOOK_SECRET` / `CRM_LOOKUP_TOKEN` | Authenticates `POST /api/webhooks/samvaad` & `/api/crm/on-start` |
| `SARVAM_MCP_URL` | Defaults to `https://mcp.sarvam.ai/voice-agents` |
| `SARVAM_OAUTH_REFRESH_THRESHOLD_MINUTES` | Proactive token refresh lead window (default `120` min) |

## 2. Connecting OAuth (Authoring & Publishing)
1. Unlock **Workspace Admin** and open **Integrations → Sarvam**.
2. Click **Connect Sarvam Account** to run PKCE OAuth (`sarvam_oauth_tx` stored encrypted in MongoDB `platformrecords` with atomic one-time consumption).
3. Access/refresh tokens are encrypted at rest with `PROVIDER_CREDENTIALS_KEY` (AES-256-GCM).
4. Proactive background refresh runs before expiry with an in-process mutex + distributed MongoDB lease. Transient errors (`429`, `402`, `5xx`, timeouts) preserve stored refresh tokens instead of wiping them; only definitive `invalid_grant`/revocation requires re-login.

## 3. Shared Calling Line & Routing Independence
- **Incoming calls** route via the verified shared deployment pinned to the selected **Default Incoming Company** (`inbound_calling_route` in MongoDB, protected by `sharedLineLease`).
- **Outbound calls** use the currently selected company's verified published script (`instant_outbound` scope where supported) without altering the default incoming company.
- After publishing a live deployment update or if the DB pointer ever drifts, open **Workspace Admin → Calling Numbers → Incoming Call Routing** and click **Refresh Routing Status** (`reconcileInboundRouting()`).

## 4. Production Webhooks
Only after deploying the backend to a public HTTPS `PUBLIC_WEBHOOK_BASE_URL`, configure on Sarvam:
- **Call End Webhook:** `https://<api-domain>/api/webhooks/samvaad` (authenticated via `SAMVAAD_WEBHOOK_SECRET` / `sarvam-signature` + `sarvam-timestamp`)
- **Returning Caller CRM Tool (`on_start`):** `https://<api-domain>/api/crm/on-start` (authenticated via `CRM_LOOKUP_TOKEN`)

## 5. Error Categories (No Fake Readiness)
- `HTTP 401`: Invalid/expired API key or OAuth session
- `HTTP 402`: Billing/credits restriction reported by Sarvam (never auto-retried or bypassed)
- `HTTP 403`: Insufficient permissions for organisation/workspace/number
- `HTTP 429`: Rate limit (`Retry-After` + bounded backoff on idempotent model calls; never retries outbound call initiation)
- `HTTP 5xx` / timeout: Transient provider outage
