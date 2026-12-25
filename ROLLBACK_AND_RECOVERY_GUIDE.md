# Rollback & Recovery Guide

> **Golden Rule:** Never automatically restore/overwrite the entire live MongoDB database to roll back a code change or provider glitch. Isolate rollbacks to the failing layer.

## 1. Failed Application Deployment (Railway / Vercel)
- **Railway:** Redeploy the previous healthy commit/release in Railway Deployments. Code changes in Phases 16–19 are additive and backward-compatible.
- **Vercel:** Promote the previous deployment to Production in Vercel.
- **Local checkpoint backups (`0700`/`0600`):**
  - Phase 16: `server/data/backups/phase16-pre-repair-2026-12-24/`
  - Phase 17: `server/data/backups/phase17-pre-repair-2026-12-24/`
  - Phase 18: `server/data/backups/phase18-pre-repair-2026-12-24/`
  - Phase 19: `server/data/backups/phase19-pre-repair-2026-12-24/` (+ `removed-dead-components/`)

## 2. Database Connectivity Failure
- Run `npm run db:diagnose` (read-only).
- Confirm Atlas **Network Access** allowlists the active Railway egress IP(s) and TLS is active.
- APIs fail closed safely instead of serving fake/local fallback records in production; once Atlas reconnects, `/ready` recovers automatically without deleting queued data.
- For accidental document deletion/corruption, restore the specific affected collection from the latest `mongodump` archive into a staging database first, diff, and restore only affected documents.

## 3. Sarvam OAuth Failure
- Transient errors (`429`, `402`, `5xx`, timeouts) preserve stored refresh tokens automatically.
- If `invalid_grant` occurs, unlock **Workspace Admin → Integrations → Sarvam** and click **Connect Sarvam Account** (PKCE flow persists encrypted `sarvam_oauth_tx` in MongoDB).
- Never rotate `PROVIDER_CREDENTIALS_KEY` without decrypting/re-encrypting stored credentials first (use `ALLOW_LEGACY_JWT_CREDENTIAL_KEY=true` only during migration).

## 4. Incoming Call Routing Mismatch
- Open **Workspace Admin → Calling Numbers → Incoming Call Routing**.
- Click **Refresh Routing Status** to read back the live Sarvam deployment and reconcile MongoDB.
- If routing switched unexpectedly, use **Set Incoming** with password confirmation to re-pin the verified prior company (`previousDefaultCompanyId` / `previousAppVersion` stored on `inbound_calling_route`).

## 5. Webhook Processing Failure
- Set `N8N_ENABLED=false` (default) to keep native post-call processing isolated from any dead n8n URL.
- Inspect `callevents` with `status: "retry_pending"` or active sync failures (`syncFailedEventsCount` in authenticated `/api/health`); failed transcript analysis preserves the call record separately.
- If needed, temporarily clear `webhook_config.url` on Sarvam while `60s` read-only reconciliation continues capturing calls.

## 6. Recording Storage Failure
- Verify startup logs show `recording_storage_ready` (not `recording_storage_unwritable`).
- Confirm Railway persistent volume is mounted at `/app/data` and `RECORDINGS_DIR=/app/data/recordings`. Restore missing audio from volume snapshots without touching MongoDB call metadata.
