# Phase 17 — P1 Critical Reliability and Configuration Repair Report

**Date:** `2026-12-24`
**Git HEAD:** `3f1fc06c5cd77f83fe76013c1a0b39dd079064c2` (all pre-existing uncommitted user changes preserved)
**Scope:** Strictly Phase 17 P1 reliability & configuration repairs: `ISSUE-003`, `ISSUE-004`, `ISSUE-005`, `ISSUE-006`, `ISSUE-007`, `ISSUE-008`, `ISSUE-009`, `ISSUE-010`, `ISSUE-011`, and `ISSUE-029`.
**Stopped at end of Phase 17:** Phase 18+ has **not** been started. No live Sarvam mutations, no script republications, no `server/.env` edits, no database resets, no backup deletions, no paid calls, and no Railway/Vercel deployments were performed.

---

## 1. Pre-Repair Baseline & Backup

- **Pre-repair file backup (`drwx------` / `0700` dir, `-rw-------` / `0600` files):** `server/data/backups/phase17-pre-repair-2026-12-24/` (13 files: `DEPLOYMENT_RAILWAY_VERCEL.md`, `app.js`, `auth.js`, `env.js`, `inboundRouting.js`, `index.js`, `integrations.js`, `railway.toml`, `sarvamMcp.js`, `sarvamMcpOAuth.js`, `scriptLifecycle.js`, `sharedLineLease.js`, `store.js`; zero `.env` files or secrets copied).
- **Phase 16 baseline entering Phase 17:** `201/201` server tests passing, `1/1` client test passing, `vite build` passing (`2.98s`), `npm run check` passing, `npm audit` = `0` vulnerabilities (`mongoose@9.13.0`, `mongodb@7.9.1`).
- **Live read-only baseline snapshot (`m2w_calling_studio`, `118` collections):**
  - Sarvam account `acct-oops-almost-target`: `status: "verified"`, `oauthStatus: "connected"`, `oauthExpiresAt: "2026-12-25T06:10:03.028Z"`, `hasRefreshToken: true`, `voiceAppVersion: 10`, `billingState: "available"`.
  - Live Sarvam deployment `Oops-We-Did-642277f3-721c`: `verified: true`, `reachable: true`, `appVersion: 10`, `deploymentStatus: "active"`, `phoneMatched: true`, `webhookUrl: null`.
  - MongoDB `inbound_calling_route`: `defaultCompanyId: "company-m2w"`, `scriptVersionId: "ver-d820032a"`, `verifiedAppVersion: 7`, `status: "verified"` (pre-existing drift vs live Sarvam `v10`).

---

## 2. Summary of Issues Repaired

| Issue | Area | Root Cause | Fix Applied | Verification Status |
| --- | --- | --- | --- | --- |
| **`ISSUE-003`** | Incoming routing integrity (`inbound_calling_route` vs live Sarvam) | `deployApprovedVersion()` and `rollbackDeploymentVersion()` could update the live Sarvam deployment without syncing `inbound_calling_route`, and `reconcileInboundRouting()` did not heal a stale DB pointer matching the current owner's committed version. | Added `syncInboundRouteAfterDeploymentUpdate()` (refuses cross-company steal, preserves `authorizedCompanyIds` / `previousDefaultCompanyId`) and upgraded `reconcileInboundRouting()` to heal stale DB pointers only when live readback matches a verified committed script owned by the current default company (`appId` + `appVersion` + `inspectCompanyAgentIdentity`). Called only when `deploymentUpdated === true` (never for `instant_outbound`), returning `routePersistenceWarning` if DB sync fails after provider update. | **`PASS`** (unit/integration verified in `phase17Reliability.test.js`); live DB `v7` left untouched until admin triggers Reconcile Routing. |
| **`ISSUE-004`** | Sarvam 24-hour reconnection problem | Concurrent refreshes raced rotating refresh tokens; transient errors (`429`/`402`/`5xx`/timeouts) could wipe/expire sessions; no proactive background refresh existed; early `401` rejections before local `expiresAt` needed bypass protection. | Added per-account `inFlightRefreshes` mutex + MongoDB distributed lease (`sarvam_oauth_refresh:<accountScope>`, `45s` TTL), fresh-read short-circuit (bypassed on `force: true` or matching `rejectedAccessToken`), 3-attempt exponential backoff + jitter (`Retry-After` aware), `isDefinitiveOAuthRefreshFailure()` (never wipes tokens on `0/402/408/425/429/500/502/503/504`), `startSarvamOAuthRefreshScheduler()` (`SARVAM_OAUTH_REFRESH_THRESHOLD_MINUTES`, default `120`), and `refreshStatus` / `lastRefreshedAt` / `lastRefreshError` in public status. `sarvamMcp.js` now passes `rejectedAccessToken` and returns `refresh_transient_error` (`expired: false, transient: true`) without expiring stored credentials. | **`PASS`** (mocked concurrent/transient/definitive refresh tests); live 24h wall-clock rotation is **`NOT TESTED`**. |
| **`ISSUE-005`** | In-memory OAuth PKCE transactions | `pendingOAuthTransactions` `Map` lost state on backend restarts/multi-instance deploys and lacked persistent atomic one-time consumption. | Persisted encrypted `sarvam_oauth_tx` records in MongoDB `platformrecords` (`codeVerifierSealed` via `sealCredential`, SHA-256 hashed `recordId`, atomic CAS one-time consume, replay prevention, `accountId` binding check, expired cleanup). Made `sarvamOAuthCallbackCompany(state, { store })` async. Kept `Map` strictly as fallback when store lacks `savePlatformRecord`. | **`PASS`** (unit/integration verified in `phase17Reliability.test.js` & `scriptLifecycle.test.js`). |
| **`ISSUE-006`** | Workspace Admin session role check | `requireWorkspaceAdminSession()` and `POST /api/auth/workspace-admin/unlock` omitted `customerAccountId` and `isPlatformAdmin`, breaking account-owner / cross-account isolation checks. | Set `req.customerAccountId` in `app.js`; updated `requireWorkspaceAdminSession()` (`server/src/middleware/auth.js`) and `POST /api/auth/workspace-admin/unlock` (`server/src/routes/auth.js`) to pass `customerAccountId` and `isPlatformAdmin` into `companyRoleForUser` / `companyAllowed`. | **`PASS`** (verified in `phase17Reliability.test.js`). |
| **`ISSUE-007`** | Shared phone line distributed lock | Single static lock ID with `30 min` TTL and no heartbeat renewal or holder-checked release risked long hangs or stale clobbering. | Added `DEFAULT_SHARED_LINE_LEASE_TTL_MS = 180_000`, `DEFAULT_SHARED_LINE_HEARTBEAT_MS = 30_000`, `leaseOptionsForProviderConfig()`, `buildSharedLineLeaseId()` (scoped per account + calling number/deployment), atomic CAS acquisition, `30s` `.unref?.()` heartbeat renewal, stale lock recovery, `isLeaseLost()`, and holder-checked release. Wired into `inboundRouting.js` and all 4 `withSharedLineLease` call sites in `server/src/routes/agents.js`. | **`PASS`** (verified in `phase17Reliability.test.js`). |
| **`ISSUE-008`** | Production env validation & secret separation | Missing prod `MONGODB_URI`, `CLIENT_ORIGIN`, `PUBLIC_WEBHOOK_BASE_URL`, and reused `JWT_SECRET` for credentials / master admin emitted warnings instead of failing closed. | Promoted missing prod `MONGODB_URI`, invalid/HTTP/loopback `CLIENT_ORIGIN`, missing/non-HTTPS/loopback `PUBLIC_WEBHOOK_BASE_URL`, and non-separate `PROVIDER_CREDENTIALS_KEY` / `MASTER_ADMIN_JWT_SECRET` to fatal `errors` in `validateEnvironment()`. Added temporary migration flags `ALLOW_LEGACY_JWT_CREDENTIAL_KEY` and `ALLOW_SHARED_ADMIN_JWT_SECRET`. Updated `productionGoLive.test.js`. | **`PASS`** (verified in `phase17Reliability.test.js` & `productionGoLive.test.js`). |
| **`ISSUE-009`** | Recording storage writability on boot | Local recording path could silently fail on ephemeral container disks without early boot diagnostics. | Added non-destructive `fs.mkdir(..., { recursive: true, mode: 0o700 })` + `fs.access(..., R_OK \| W_OK)` boot check logging `recording_storage_ready` / `recording_storage_unwritable` in `server/src/index.js`. Documented Railway persistent volume (`RECORDINGS_DIR=/app/data/recordings`) and noted S3-compatible storage for multi-replica (no paid service provisioned). | **`PASS`** (code + boot check verified); Railway volume mount is **`NOT TESTED`**. |
| **`ISSUE-010`** | Local JSON mirrors/backups permissions & toggle | Local JSON snapshots/backups used default `0644`/`0755` permissions and mirrored MongoDB data to disk in production unconditionally. | Enforced `0o700` dir / `0o600` file permissions on writes and script backups in `server/src/db/store.js`; gated `canMirrorMongoToLocal()` behind `config.enableLocalMongoMirror !== false` (defaults to `!isProd`). Applied `chmod 700` / `chmod 600` to existing `server/data` and `server/data/backups` without deleting any backup. | **`PASS`** (verified on disk: `drwx------` dirs, `-rw-------` `*.json` files, plus `phase17Reliability.test.js`). |
| **`ISSUE-011`** | Split Railway/Vercel deploy docs | `railway.toml` lacked explicit split-host and persistent recording volume guidance. | Updated `railway.toml` and `DEPLOYMENT_RAILWAY_VERCEL.md` documenting Railway API + Vercel UI (`client/vercel.json`), persistent volume at `/app/data`, and all new Phase 17 env vars. | **`PASS`** (docs updated); actual Railway/Vercel deployment is **`NOT TESTED`**. |
| **`ISSUE-029`** | Hardcoded `localhost:5173` on `GET /` | `GET /` always returned `frontendUrl: 'http://localhost:5173'` even in production. | Changed `server/src/app.js:129` to `config.publicAppUrl \|\| (!config.isProd ? 'http://localhost:5173' : '')`. | **`PASS`** (verified in `phase17Reliability.test.js`). |

### Subtle Regressions Caught & Fixed During Validation
1. **Early `401` token rejection short-circuit (`server/test/scriptLifecycle.test.js:1321`):** `probeSarvamMcp` and `callSarvamMcpTool` previously called `refreshSarvamMcpAccessToken` without `rejectedAccessToken`, causing the fresh-read short-circuit to return the exact rejected token before local `expiresAt` elapsed. Fixed by passing `rejectedAccessToken: resolved.accessToken` in both functions and bypassing the short-circuit when the stored token matches it.
2. **Manual refresh endpoint short-circuit (`server/test/scriptLifecycle.test.js:1344`):** `POST /api/integrations/sarvam-oauth/refresh` in [integrations.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/integrations.js#L893-L894) called `refreshSarvamMcpAccessToken({ config, store })` without `force: true`, so clicking manual refresh right after a rotation returned `200` (`alreadyFresh`) instead of actually refreshing against Sarvam (masking a revoked refresh token in tests). Fixed by passing `force: true`.
3. **Production env test fixture (`server/test/productionGoLive.test.js`):** Updated the `loadConfig & validateEnvironment` test to supply complete required production variables (`MONGODB_URI`, `PROVIDER_CREDENTIALS_KEY`, `MASTER_ADMIN_JWT_SECRET`, `PUBLIC_WEBHOOK_BASE_URL`).

---

## 3. Files Modified in Phase 17

- [server/src/services/sharedLineLease.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/sharedLineLease.js) (`ISSUE-007`)
- [server/src/services/inboundRouting.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/inboundRouting.js#L843) (`ISSUE-003`, `ISSUE-007` — `syncInboundRouteAfterDeploymentUpdate`, `reconcileInboundRouting`, `leaseOptionsForProviderConfig`)
- [server/src/services/scriptLifecycle.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/scriptLifecycle.js#L2659) (`ISSUE-003` — lines `2659` & `2909`)
- [server/src/routes/agents.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/agents.js#L646) (`ISSUE-007` — lines `646`, `784`, `832`, `874`)
- [server/src/services/sarvamMcpOAuth.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/sarvamMcpOAuth.js) (`ISSUE-004`, `ISSUE-005`)
- [server/src/services/sarvamMcp.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/sarvamMcp.js#L156) (`ISSUE-004`)
- [server/src/routes/integrations.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/integrations.js#L893-L919) (`ISSUE-004`, `ISSUE-005` — including `force: true` fix)
- [server/src/index.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/index.js) (`ISSUE-004`, `ISSUE-009`)
- [server/src/app.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/app.js#L129) (`ISSUE-006`, `ISSUE-029`)
- [server/src/middleware/auth.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/middleware/auth.js#L61-L78) (`ISSUE-006`)
- [server/src/routes/auth.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/auth.js#L164-L168) (`ISSUE-006`)
- [server/src/config/env.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/config/env.js#L66-L209) (`ISSUE-008`, `ISSUE-010`)
- [server/src/db/store.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/store.js#L219-L420) (`ISSUE-010`)
- [railway.toml](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/railway.toml) (`ISSUE-011`)
- [DEPLOYMENT_RAILWAY_VERCEL.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/DEPLOYMENT_RAILWAY_VERCEL.md) (`ISSUE-011`)
- [server/test/phase17Reliability.test.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/test/phase17Reliability.test.js) (new: `5` tests covering all Phase 17 fixes)
- [server/test/productionGoLive.test.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/test/productionGoLive.test.js) (updated prod env fixture)

---

## 4. Final Validation Results

| Verification Check | Status | Exact Result |
| --- | --- | --- |
| Complete backend test suite (`npm test`) | **`PASS`** | **`206/206` passed** (`0` failed, `0` skipped, `19.96s`) — includes `5/5` new tests in `phase17Reliability.test.js` and `scriptLifecycle.test.js` OAuth refresh assertions |
| Client API test (`node --test client/test/api.test.js`) | **`PASS`** | **`1/1` passed** (`0` failed, `102.9ms`) |
| Production frontend build (`npm run build`) | **`PASS`** | `vite build` succeeded in **`4.03s`** |
| Backend syntax check (`npm run check`) | **`PASS`** | `node --check server/src/index.js` exited `0` |
| Filesystem permissions check (`server/data`, `server/data/backups`, `*.json`) | **`PASS`** | Directories `drwx------` (`0700`); JSON snapshots/backups `-rw-------` (`0600`) |
| Secret hygiene scan on Phase 17 diff | **`PASS`** | `SECRET_HYGIENE_CLEAN` (no keys/tokens introduced) |
| Read-only MongoDB Atlas + Sarvam snapshot (`118` collections, prior run before final 1-line `force: true` route fix) | **`PASS`** | Zero collection/record delta; all 4 companies `outboundReady: true`, `scriptIdentityVerified: true`, `eligibleToActivate: true`, `blockerCodes: []` |
| Live Sarvam 24-hour OAuth token rotation | **`NOT TESTED`** | Mocked unit/integration tests pass; live wall-clock expiry cycle occurs after `2026-12-25T06:10:03.028Z` |
| Live interactive browser click-through (Workspace Admin / dropdown / modals) | **`NOT TESTED`** | Dev server stopped; previous audit browser subagent hit `429 RESOURCE_EXHAUSTED` |
| Live paid inbound/outbound call placement | **`NOT TESTED`** | Explicitly prohibited in Phase 17 |
| Live Railway + Vercel production deploy & persistent volume mount | **`NOT TESTED`** | Explicitly prohibited in Phase 17 |
| External Sarvam webhook configuration (`webhook_config.url: null`) | **`EXTERNAL BLOCKER`** | Requires live HTTPS `PUBLIC_WEBHOOK_BASE_URL` on Railway before Sarvam webhook cutover |

---

## 5. Per-Company Integrity & Readiness Matrix (`delta: 0` vs Baseline)

| Company | Immutable ID | Calls | Leads | Customers | Follow-ups | Appts | Active Live Version | Outbound Ready | Script Identity | Routing Status |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- |
| **M2W Realty** | `company-m2w` | `164` | `504` | `20` | `13` | `9` | `ver-35bc00ff` (`v10`, `8bc99282cc9d7f49`) | `true` | Verified | `active_default` *(DB still stores `v7` / `ver-d820032a` — see note below)* |
| **PR Sparkz** | `company-pr-sparkz-oqdf` | `11` | `2` | `2` | `0` | `0` | `ver-73162c5a` (`v8`, `6d36691f5743e6b9`) | `true` | Verified | `not_default` |
| **Oops! We Did It** | `company-oops-we-did-it-2f99dd6d` | `22` | `1` | `1` | `0` | `0` | `ver-a7400d25` (`v3`, `3684728c5714b392`) | `true` | Verified | `not_default` |
| **Almost Done** | `company-almost-done-e8e2cb98` | `7` | `1` | `1` | `0` | `0` | `ver-7a97aff3` (`v4`, `f27830f5babed08c`) | `true` | Verified | `not_default` |

> [!NOTE]
> **Existing `ISSUE-003` drift (`v7` DB vs `v10` live Sarvam):** Live Sarvam deployment `Oops-We-Did-642277f3-721c` serves `app_version: 10` (`promptSha` matching M2W Realty `ver-35bc00ff`), while MongoDB `inbound_calling_route` still records `ver-d820032a` / `verifiedAppVersion: 7`. To avoid mutating live database state without explicit approval during repair, Phase 17 did **not** run a write against live `inbound_calling_route`. To heal the pointer safely, open **Workspace Admin → Calling Numbers → Incoming Call Routing** and click **Refresh Routing Status** (which calls `reconcileInboundRouting()` read-only against Sarvam and updates MongoDB only after matching `appId` + `appVersion` + identity). Future `deployApprovedVersion()` / `rollbackDeploymentVersion()` updates sync automatically.

---

## 6. Required Production Environment Variables (Not Modified in Local `server/.env`)

When deploying to Railway (`NODE_ENV=production`), configure:
- **Fatal if missing or invalid:**
  - `MONGODB_URI`
  - `CLIENT_ORIGIN` (comma-separated non-loopback HTTPS Vercel origin(s))
  - `PUBLIC_WEBHOOK_BASE_URL` (non-loopback HTTPS Railway API origin)
  - `PROVIDER_CREDENTIALS_KEY` (dedicated `>=32`-char secret distinct from `JWT_SECRET`; temporary migration escape hatch: `ALLOW_LEGACY_JWT_CREDENTIAL_KEY=true`)
  - `MASTER_ADMIN_JWT_SECRET` (dedicated `>=32`-char secret distinct from `JWT_SECRET`; temporary migration escape hatch: `ALLOW_SHARED_ADMIN_JWT_SECRET=true`)
- **Recommended Phase 17 operational settings:**
  - `ENABLE_LOCAL_MONGO_MIRROR=false` (default in production; keeps PII off container disk)
  - `RECORDINGS_DIR=/app/data/recordings` (backed by a Railway persistent volume)
  - `SHARED_LINE_LEASE_TTL_MS=180000`
  - `SARVAM_OAUTH_REFRESH_THRESHOLD_MINUTES=120`

---

## 7. Notes & Deferred Items (Outside Phase 17)

- `getTelephonyStatus.inboundActive` continues returning `true` for all companies because it reports shared deployment state (preserving existing API contract); `inboundRouting.js` remains the single source of truth for the active default inbound company (`company-m2w`).
- **`ISSUE-012`** (collection-per-company scaling) and **`ISSUE-014`–`ISSUE-046`** (P2/P3/P4 findings) were intentionally deferred to future phases.
- **No `server/.env` changes, no database migrations, and no Sarvam provider writes occurred in Phase 17.**

---

## 8. Rollback Instructions

To revert Phase 17 without affecting MongoDB data or Phase 16 security repairs:
1. Copy any file back from `server/data/backups/phase17-pre-repair-2026-12-24/` into its original path (`DEPLOYMENT_RAILWAY_VERCEL.md`, `railway.toml`, `server/src/app.js`, `server/src/config/env.js`, `server/src/db/store.js`, `server/src/index.js`, `server/src/middleware/auth.js`, `server/src/routes/auth.js`, `server/src/routes/integrations.js`, `server/src/services/inboundRouting.js`, `server/src/services/sarvamMcp.js`, `server/src/services/sarvamMcpOAuth.js`, `server/src/services/scriptLifecycle.js`, `server/src/services/sharedLineLease.js`).
2. Note: `server/src/routes/agents.js` was not copied into the Phase 17 backup folder (only `leaseOptionsForProviderConfig(pcfg)` was added to 4 `withSharedLineLease` calls at lines `646`, `784`, `832`, `874`); remove those 2nd arguments and the `leaseOptionsForProviderConfig` import if reverting `sharedLineLease.js`.
3. Remove `server/test/phase17Reliability.test.js` and re-run `npm test && node --test client/test/api.test.js && npm run build && npm run check`.
4. No database rollback is required because Phase 17 wrote zero live MongoDB records.
