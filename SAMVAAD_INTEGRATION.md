# Sarvam Model API and Voice Agents Setup

This guide configures Calling Studio for a Sarvam account. Use identifiers and credentials from the target account only. Keep API keys in `server/.env`; do not send them in chat, issue reports, screenshots, or Git.

## 1. Model API

Create a Model API key in Sarvam Indus after the account has sufficient credits. Put the key in `server/.env` as `SARVAM_API_KEY`. The Model API key is separate from the Voice Agents workspace key.

Recommended defaults are:

```env
SARVAM_CHAT_MODEL=sarvam-105b-conversations
SARVAM_ANALYSIS_MODEL=sarvam-105b-conversations
SARVAM_STT_MODEL=saaras:v4
SARVAM_TTS_MODEL=bulbul:v4-flash
SARVAM_TTS_SPEAKER=simran_enhi_customer
```

Chat requests use `POST https://api.sarvam.ai/v2/chat/completions`. Speech and audio features use the model endpoints configured in the environment. Check current availability and credits in the target account before enabling paid features.

## 2. Voice Agents Workspace

In the target Sarvam account, select the organization and workspace that will own Calling Studio. Create a dedicated Voice Agents workspace API key and configure the real values in `server/.env`:

```env
SAMVAAD_API_KEY=<Voice Agents workspace API key>
SARVAM_ORG_ID=<organization ID>
SARVAM_WORKSPACE_ID=<workspace ID>
SARVAM_SAMVAAD_APP_ID=<voice agent app ID>
SARVAM_SAMVAAD_DEPLOYMENT_ID=<deployment ID>
SARVAM_SAMVAAD_APP_VERSION=<verified app version>
SARVAM_CONNECTION_ID=<verified connection ID>
SAMVAAD_PHONE_NUMBER=<verified E.164 phone number>
SAMVAAD_PHONE_NUMBER=<same verified E.164 phone number>
```

Do not copy identifiers or phone numbers from an older workspace. Leave the number unset until the target account reports that it is active on the selected deployment. Calling readiness is determined by a live authenticated verification of the deployment and configured number.

## 3. Public webhooks

Sarvam cannot reach a laptop loopback address. For cloud delivery, expose the backend through HTTPS and set:

```env
PUBLIC_WEBHOOK_BASE_URL=https://<your-backend-domain>
SAMVAAD_WEBHOOK_SECRET=<signing_secret returned once by Sarvam>
CRM_LOOKUP_TOKEN=<separate random secret stored in your password manager>
```

Configure the Voice Agents webhook to `POST https://<your-backend-domain>/api/webhooks/samvaad`. Store the `signing_secret` Sarvam returns when you create a saved webhook; it is shown once. Sarvam sends `Sarvam-Signature` and `Sarvam-Timestamp`; the signature is HMAC-SHA256 over `<timestamp>.<raw body>` using the full signing secret. The server verifies the raw request body and enforces a replay window. Inline unsigned webhook URLs require a separate authenticated header configured in Sarvam.

For an on-start CRM lookup, configure an authenticated `POST` to `https://<your-backend-domain>/api/crm/on-start`. Send the caller phone, interaction ID, and deployment ID. Use `CRM_LOOKUP_TOKEN` in the provider’s supported authentication header. Do not include this token in the agent prompt.

## 4. Verify the setup

From **Integrations**, run **Verify Sarvam Voice Agents**. Review the separate API connection, voice agent, configured number, deployment, and OAuth authoring states. A populated environment variable alone does not establish that an integration is connected.

The verification flow is read-only. Script publishing, deployment changes, paid evaluation runs, and calls are separate operations. Obtain explicit authorization and a verified destination before a live test call.

## 5. n8n workflows

The workflow files in `workflows/` use these paths:

- `calling-studio-call-ended`
- `calling-studio-lead-followup`
- `calling-studio-appointment-request`
- `calling-studio-campaign-outcome`

Set the corresponding `N8N_*_WEBHOOK_URL` values only after importing and activating the workflows. Use `N8N_WEBHOOK_SECRET` to authenticate CRM callbacks. The included appointment workflow leaves appointment confirmation pending for a human coordinator.

## 6. Local security

Keep `server/.env` excluded from Git and restricted to the current user (`chmod 600 server/.env`). Do not expose MongoDB, Redis, or n8n ports publicly. For local development, the backend and frontend URLs are `http://localhost:4000` and `http://localhost:5173`; those loopback URLs are not usable as Sarvam cloud webhook targets.
