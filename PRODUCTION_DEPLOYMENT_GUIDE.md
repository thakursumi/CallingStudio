# Production Deployment Guide (Controlled Cutover — Railway + Vercel + MongoDB Atlas)

> **Status:** Deployment plan only — **no** infrastructure purchased, **no** deploy executed, **no** live MongoDB network access or Sarvam webhooks modified.

## Architecture (Simplest Compatible Split-Host)
- **Backend API + WebSockets (`/api/*`, `/ws/voice`):** Railway (`railway.toml`, `npm run start -w server`, healthcheck `/health`, readiness `/ready`, graceful `SIGTERM` shutdown, persistent volume mounted at `/app/data` with `RECORDINGS_DIR=/app/data/recordings`).
- **Frontend SPA (`client/dist`):** Vercel (root `client`, `client/vercel.json`, `VITE_API_BASE_URL=https://<railway-domain>`).
- **Database:** MongoDB Atlas (`m2w_calling_studio`, TLS enabled — never disable certificate verification; allowlist Railway egress IP(s) rather than broadly opening `0.0.0.0/0` where static egress IP is available).
- **Post-Call Workflow:** **Native backend** (`N8N_ENABLED=false`) — no n8n Cloud subscription or container required.

## Controlled 16-Step Cutover Sequence
1. Confirm local checks pass (`npm run check`, `npm run check:workflow`, `npm test`, `client/test/api.test.js`, `npm run build`, `npm audit`).
2. Take a fresh `mongodump` backup of `m2w_calling_studio` and verify `RECORDINGS_DIR` backup (`chmod 600`).
3. Confirm clean build & `client/dist/` secret scan.
4. Create approved Railway service + persistent volume (`/app/data`) and Vercel project (`client/` root).
5. Populate all required production environment variables from [PRODUCTION_ENVIRONMENT_CHECKLIST.md](PRODUCTION_ENVIRONMENT_CHECKLIST.md) — **including separate `PROVIDER_CREDENTIALS_KEY` & `MASTER_ADMIN_JWT_SECRET` (or temporary legacy migration flag `ALLOW_LEGACY_JWT_CREDENTIAL_KEY=true` during key transition)**.
6. Deploy Railway backend (`npm run start -w server`).
7. Verify `GET /health` (`200`), `GET /ready` (`200`), and startup log `recording_storage_ready`.
8. Deploy Vercel frontend with `VITE_API_BASE_URL` and add exact Vercel HTTPS origin to Railway `CLIENT_ORIGIN`.
9. Verify login, JWT isolation, Workspace Admin lock, company switching, and SPA refresh across routes.
10. Verify Sarvam OAuth callback origin (`PUBLIC_WEBHOOK_BASE_URL`) matches Railway HTTPS domain; reconnect OAuth only if needed.
11. *(Requires approval)* Update Sarvam deployment `webhook_config.url` (`ISSUE-016`) to `https://<railway-domain>/api/webhooks/samvaad` and `on_start` CRM tool URL to `https://<railway-domain>/api/crm/on-start`.
12. Verify read-only provider status and click **Refresh Routing Status** in **Workspace Admin → Calling Numbers → Incoming Call Routing** (`v7 → v10` sync).
13. Verify all 4 companies independently (`M2W Realty`, `PR Sparkz`, `Oops! We Did It`, `Almost Done`).
14. *(Requires approval + authorized test number)* Place 1 live outbound + 1 live inbound acceptance call.
15. Confirm recording playback, transcript, summary, lead qualification, follow-up/appointment creation, and dashboard KPIs.
16. Monitor structured JSON `api_error` logs, `X-Request-Id` traces, `/api/health`, and MongoDB latency.

## Persistence Safety Verification
- **Call recordings:** `RECORDINGS_DIR=/app/data/recordings` on mounted Railway volume.
- **OAuth PKCE state (`sarvam_oauth_tx`), incoming route (`inbound_calling_route`), distributed lock (`operation_lease`), branding (`installation_branding`), replay guards (`webhook_replay_guard`), follow-ups, call records, and campaign queue:** all stored in MongoDB.
- **Single-replica note:** Without `REDIS_URL`, campaign queue uses in-process fallback (use 1 Railway replica until Redis is provisioned).
