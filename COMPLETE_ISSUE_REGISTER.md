# Complete Issue Register (`46` Findings: P0–P4)

Every finding is evidence-based with exact `file:line`, measured data, or read-only Atlas output. **Zero** changes were applied during this audit.

Summary: **`P0: 2` | `P1: 10` | `P2: 14` | `P3: 11` | `P4: 9`**

---

## P0 — Critical (`2`)

### ISSUE-001 — Fail-open unauthenticated `POST /api/webhooks/n8n/callback` & optional replay timestamp
- **Module:** Backend Webhooks / Security (`n8n`) | **Companies:** All (defaults to `company-m2w` unless `X-Company-Id` supplied)
- **Location:** [server/src/routes/integrations.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/integrations.js#L1714-L1722)
- **Root Cause:** `if (config.n8nWebhookSecret && !verifyWebhookSignature(...))` skips authentication completely when `N8N_WEBHOOK_SECRET` is empty (native-backend default). `if (ts && !verifyWebhookTimestamp(ts))` skips replay checking if `x-m2w-timestamp` is omitted.
- **Repro:** `POST /api/webhooks/n8n/callback` with `{ "call_id": "...", ... }` and no signature/timestamp when `N8N_WEBHOOK_SECRET` is unset.
- **Impact:** Arbitrary unauthenticated write of call summaries, transcripts, leads, DNC flags, and CRM mutations into any company workspace via `X-Company-Id`.
- **Recommended Fix:** Fail closed (`503` when `N8N_WEBHOOK_SECRET` unset, `401` when signature or timestamp missing/invalid, and add nonce replay cache). **Complexity:** Small (1–2h). **Dependencies:** None.

### ISSUE-002 — High-severity `mongoose` query/projection sanitization bypass (`npm audit`)
- **Module:** Database / Security Dependencies | **Companies:** All
- **Location:** [server/package.json](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/package.json) (`mongoose: ^9.12.1`), `package-lock.json`
- **Evidence:** `npm audit` reports **High** — `sanitizeFilter` bypass via internal top-level operators (`$_internalSchemaXor`), `sanitizeProjection` bypass revealing `select: false` fields and projection expressions. Fix available.
- **Impact:** Risk of unauthorized field exposure or filter manipulation on Mongoose queries if user input ever reaches filter/projection objects.
- **Recommended Fix:** Upgrade `mongoose` (and `mongodb` driver — see `ISSUE-013`) to patched versions and re-run `npm test` + Atlas read-only smoke test. **Complexity:** Small–Medium (2–4h). **Dependencies:** Regression test suite.

---

## P1 — High (`10`)

### ISSUE-003 — `inbound_calling_route` silently goes stale when active inbound owner publishes a new version
- **Module:** Incoming Call Routing / Script Lifecycle | **Companies:** All (currently `company-m2w`)
- **Location:** [server/src/services/scriptLifecycle.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/scriptLifecycle.js#L2585-L2665), [server/src/routes/agents.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/agents.js#L820)
- **Evidence:** Live Sarvam deployment `Oops-We-Did-642277f3-721c` and `sarvamVoiceStatus.appVersion` are at **`10`** (`ver-35bc00ff`, `deploy_live` at `09:49:48Z`), while MongoDB `platformrecords` `inbound_calling_route` (`phone:+917965864612`) still records `scriptVersionId: "ver-d820032a"`, `verifiedAppVersion: 7` (from `09:42:49Z`).
- **Root Cause:** `deployApprovedVersion()` updates Sarvam deployment + `sarvamVoiceStatus` when `deploymentUpdated === true`, but never updates `inbound_calling_route`.
- **Impact:** Incoming Call Routing UI, `inbound_call_context` captured on `on_start`, and audit metadata report the wrong active script/version (`v7` instead of `v10`).
- **Recommended Fix:** Update `inbound_calling_route` atomically (inside `withSharedLineLease`) whenever `deploymentUpdated === true` and provider readback confirms the new `appVersion`. **Complexity:** Small (2h). **Dependencies:** `ISSUE-007`.

### ISSUE-004 — Sarvam OAuth 24-hour reconnection failure: transient errors wipe tokens, no proactive refresh, no refresh mutex
- **Module:** Sarvam OAuth Integration | **Companies:** All (shared `acct-oops-almost-target`)
- **Location:** [server/src/services/sarvamMcpOAuth.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/sarvamMcpOAuth.js#L526-L608)
- **Evidence:** Both `acct-oops-almost-target` and `acct-legacy-owner` tokens have `24.00h` TTL (`obtainedAt: 06:10:05Z`, `expiresAt: 2026-12-25T06:10:03Z`). Code only refreshes lazily inside `resolveValidSarvamMcpToken` / `callSarvamMcpTool`; no background refresh timer exists; no promise mutex prevents concurrent calls from racing rotating refresh tokens; lines `571–578` and `599–606` wipe `accessToken: ''` (and `refreshToken: ''` on any non-200) on transient timeouts/429/5xx.
- **Impact:** Recurring forced manual reconnects every ~24 hours or during brief network/provider blips.
- **Recommended Fix:** Add per-account in-flight refresh mutex (plus Mongo lease for multi-instance), add proactive refresh timer (e.g. when `< 2h` to expiry), and only clear `refreshToken` on definitive `invalid_grant` / `400` / `401` token-revocation responses — never on timeouts/`429`/`5xx`. **Complexity:** Medium (4–6h). **Dependencies:** `ISSUE-005`.

### ISSUE-005 — In-memory `pendingOAuthTransactions` breaks OAuth on restart or multi-instance deploy
- **Module:** Sarvam OAuth / Deployment | **Companies:** All
- **Location:** [server/src/services/sarvamMcpOAuth.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/sarvamMcpOAuth.js#L11)
- **Root Cause:** PKCE `state` + `codeVerifier` live only in a process-local `Map`.
- **Impact:** Any Railway redeploy, crash, or horizontal scale-out during the OAuth popup causes callback `400 OAuth sign-in state expired`.
- **Recommended Fix:** Persist PKCE transactions in MongoDB `platformrecords` (or TTL collection) with sealed `codeVerifier` and atomic one-time consume. **Complexity:** Small (2–3h).

### ISSUE-006 — `requireWorkspaceAdminSession` omits `customerAccountId`, locking out non-global-admin account owners
- **Module:** Auth / Multi-Company RBAC | **Companies:** Any customer-account `owner` whose global `role !== 'admin'`
- **Location:** [server/src/middleware/auth.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/middleware/auth.js#L63)
- **Root Cause:** Calls `companyRoleForUser(userRecord, ..., companyId)` without passing `customerAccountId` or `isPlatformAdmin`. Lines `227–232` are skipped when `customerAccountId` is `''`, downgrading `accountRoles[acctId] === 'owner'` users with global `role: 'manager'` to `'manager'` → `403 WORKSPACE_ADMIN_REQUIRED`.
- **Recommended Fix:** Resolve `customerAccountId` from company registry (or `req.companyRole` already computed in `app.js:421`) and pass `isPlatformAdmin`. **Complexity:** Small (1h).

### ISSUE-007 — `sharedLineLease` holds a 30-minute lock with no heartbeat or crash recovery
- **Module:** Inbound Routing / Publish Concurrency | **Companies:** All sharing `+917965864612`
- **Location:** [server/src/services/sharedLineLease.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/sharedLineLease.js#L15-L27)
- **Root Cause:** `expiresAt = Date.now() + 30 * 60_000`. If the process restarts mid-publish or crashes, `finally` never runs and all publishes/`Set Incoming` activations return `409 SHARED_LINE_BUSY` for 30 minutes. Release does not check `holder` ownership.
- **Recommended Fix:** Use short TTL (`90–120s`) with background heartbeat extension and verify `holder` on release; expose admin diagnostic/force-clear after verifying no live process holds it. **Complexity:** Small (2h).

### ISSUE-008 — Production env validation treats missing critical secrets/origins as warnings, not fatal errors
- **Module:** Config / Security / Deployment | **Companies:** All
- **Location:** [server/src/config/env.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/config/env.js#L130-L189), [server/src/middleware/auth.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/middleware/auth.js#L126)
- **Details:** In `NODE_ENV=production`: missing `MONGODB_URI`, `CLIENT_ORIGIN`, `PROVIDER_CREDENTIALS_KEY` (silently falls back to `JWT_SECRET` — rotating JWT bricks encrypted provider tokens!), `MASTER_ADMIN_JWT_SECRET` (falls back to `JWT_SECRET`!), `SAMVAAD_WEBHOOK_SECRET`, `CRM_LOOKUP_TOKEN`, and `PUBLIC_WEBHOOK_BASE_URL` only emit console warnings.
- **Recommended Fix:** Enforce explicit required production invariants (especially `MONGODB_URI`, `CLIENT_ORIGIN`, separate `PROVIDER_CREDENTIALS_KEY`, separate `MASTER_ADMIN_JWT_SECRET`, and warn/fail per enabled feature). **Complexity:** Small (2h).

### ISSUE-009 — Ephemeral local filesystem storage (`recordingsDir` & `server/data/`) risks permanent data loss on Railway
- **Module:** Deployment / Storage | **Companies:** All
- **Location:** [server/src/config/env.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/config/env.js#L123), [server/src/db/store.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/store.js#L143), [railway.toml](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/railway.toml)
- **Details:** Recorded audio files (`server/data/recordings`), detached-call backups, and JSON snapshots reside on local disk. Every Railway redeploy wipes non-volume container filesystems.
- **Recommended Fix:** Store recordings in S3-compatible object storage (or require a Railway persistent volume and verify mount writable on startup). **Complexity:** Large (1–2d for S3; Small for volume config).

### ISSUE-010 — Plaintext `0644` local JSON mirrors and `217 MB` of unencrypted backups containing PII
- **Module:** Security / Privacy / Storage | **Companies:** All
- **Location:** [server/src/db/store.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/store.js#L221), [server/src/db/store.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/store.js#L408-L413)
- **Evidence:** `server/data/` totals `247 MB` (`217 MB` in `56` entries under `backups/`). `ls -la` confirms `-rw-r--r--` (`0644`) permissions on `m2w-local-db*.json` and backup files. Also `m2w-local-db--shreyash55661-db-user-vbf8uljrtamnfvvx--m2w-calling-studio.json` remains from the old cluster!
- **Recommended Fix:** Write all snapshots/backups with `mode: 0o600` inside `mode: 0o700` dirs, add retention pruning (keep last N), stop writing full PII JSON mirrors when running in `mongodb` mode unless explicitly opted in, and archive/secure old-cluster mirror. **Complexity:** Small–Medium (3–4h).

### ISSUE-011 — `railway.toml` never builds or serves `client/dist` (split-host assumption undocumented in config)
- **Module:** Deployment | **Companies:** All
- **Location:** [railway.toml](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/railway.toml), [server/src/app.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/app.js#L117-L137)
- **Details:** `railway.toml` runs `npm ci --omit=dev` and `npm run start -w server`; `app.js` only serves API JSON (`GET /` returns JSON with hardcoded `frontendUrl: 'http://localhost:5173'`). Works only if frontend is deployed separately on Vercel with `VITE_API_BASE_URL` and matching `CLIENT_ORIGIN` — otherwise deploying the repo to Railway produces an API-only service with no UI.
- **Recommended Fix:** Document explicitly in `railway.toml` / README (or add optional static `client/dist` serving when present + remove hardcoded localhost URL). **Complexity:** Small (1–2h).

### ISSUE-012 — Collection-per-company Atlas architecture hits scaling wall at ~50–100+ companies
- **Module:** Database Architecture / Scalability | **Companies:** All (future growth)
- **Location:** [server/src/db/companies.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/companies.js#L103-L112)
- **Evidence:** `23` collections + `~134` indexes per company. Atlas already has `118` collections and `674` indexes for just `4` active + `1` orphaned company (`company-pr-sparkz-4aw2`). Isolated benchmark projected **`1,153` collections at `N=50`** (`185 MB` RSS) and **`2,303` collections at `N=100`** (`347 MB` RSS, `2,094 ms` batch create). MongoDB Atlas M0/M2/M5 free/shared tiers cap total collections at `500`!
- **Recommended Fix:** Plan migration to shared multi-tenant collections indexed by `{ companyId, ... }` if scaling beyond ~15–20 companies on Atlas shared tiers; short term, document collection ceiling and drop orphaned `company-pr-sparkz-4aw2__*` collections after administrator approval/backup. **Complexity:** Large (1–2 weeks for schema migration).

---

## P2 — Medium (`14`)

| ID | Title | Location | Evidence / Root Cause | Recommended Fix |
| --- | --- | --- | --- | --- |
| **ISSUE-013** | Moderate `mongodb` driver advisory (`npm audit`) | `package-lock.json` | OIDC `ENVIRONMENT` confusion bypassing `ALLOWED_HOSTS`. Fix available. | Upgrade `mongoose` + `mongodb` together. |
| **ISSUE-014** | CSV formula injection in Campaign results export | [campaigns.js:12-15](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/campaigns.js#L12-L15) | `csvCell()` escapes quotes/commas only; does NOT neutralize leading `=`, `+`, `-`, `@`, `\t`, `\r` (unlike `callExport.js`/`leadExport.js`/`followUpService.js`). | Reuse shared formula-safe CSV helper. |
| **ISSUE-015** | Optional timestamp replay check on `POST /api/webhooks/samvaad` | [samvaad.js:126](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/samvaad.js#L126) | Replay window skipped when static secret header is used without timestamp header. | Require timestamp header when supported; persist nonce dedup. |
| **ISSUE-016** | `webhook_config.url` on live Sarvam deployment is `null` | Sarvam `Oops-We-Did-642277f3-721c` | Real-time push webhooks inactive; system relies solely on `60s` polling sync. | Configure HTTPS Railway webhook URL + secret on cutover. |
| **ISSUE-017** | Unbounded `GET /api/customers` & `GET /api/customers/:id` loads | [samvaad.js:204-245](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/samvaad.js#L204-L245) | Loads all customers + all memories; `:id` calls unfiltered `store.listAppointments()`. | Add server-side pagination + filtered `customerId` query. |
| **ISSUE-018** | Missing MongoDB indexes on `activitylogs.createdAt` & `callevents.status` | [models.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/models.js) | `explain('executionStats')`: `activitylogs` SORT examines `2,303` docs for limit `50`; `callevents {status:'failed'}` does `COLLSCAN` of `3,685` docs. | Add `{ createdAt: -1 }` and `{ status: 1, updatedAt: -1 }` indexes. |
| **ISSUE-019** | `4` active duplicate-phone lead pairs in M2W (`8` docs) & non-unique `LeadSchema.normalizedPhone` | Atlas `leads` + [models.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/models.js) | Confirmed `4` pairs (`sarvam_analytics_sync` vs `manual` & dual sync race). | Add partial unique index `{ normalizedPhone: 1 }` where `archived: false` after manual merge review. |
| **ISSUE-020** | `45/49` expired `workspace_admin_session` rows accumulate with no TTL/cleanup | Atlas `platformrecords` | `49` rows total, `45` expired; no purge job or TTL index. | Add scheduled cleanup or dedicated TTL collection. |
| **ISSUE-021** | `23` orphaned collections for `company-pr-sparkz-4aw2` remain in Atlas | Atlas DB | `platformsettings: 1`, `agents: 1`, `0` CRM records. Wastes collection quota. | Export backup, then approve removal. |
| **ISSUE-022** | Any `agent` role can trigger full Sarvam syncs with no rate limit | [samvaad.js:415,429](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/samvaad.js#L415-L429) | `POST /integrations/samvaad/sync` & `/sync-attempts` require only `auth` (no `requireRole`, no `rateLimit`). | Gate to `manager`/`admin` + rate limit (`1/min` per company). |
| **ISSUE-023** | Recording access RBAC inconsistency | [samvaad.js:360](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/samvaad.js#L360) vs [transfers.js:176](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/transfers.js#L176) | Main call recordings allow any authenticated role (`agent`/`viewer`), while transfer recordings require `managerOrAdmin`. | Align to explicit permission policy. |
| **ISSUE-024** | Missing Zod validation on `PUT /companies/:companyId/profile`, `customerAccount` integration writes, & `detach-calls` missing `workspaceAdminOnly` | [companies.js:366,758](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/companies.js#L366), [customerAccount.js:147,287](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/customerAccount.js#L147) | Raw body accepted on profile & Sarvam credential routes; `detach-calls` bypasses `workspaceAdminOnly`. | Add strict Zod schemas and `workspaceAdminOnly`. |
| **ISSUE-025** | `sarvam.js` maps HTTP `429` to `503` without backoff / `Retry-After` | [sarvam.js:203-210](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/sarvam.js#L203-L210) | Masks `429` status code; `chatCompletion` retries immediately once with no exponential backoff. | Preserve `429` metadata + honor `Retry-After` with jitter. |
| **ISSUE-026** | `failedEventsCount: 1` permanently holds `/api/health` in `Needs Attention` | Atlas `callevents` (`evt-b95d97ef`) + [app.js:206](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/app.js#L206) | Single historical `outbound_initiate_failed` (`404 Not Found`, `08:52:15Z`) keeps `dataSyncStatus: "needs_attention"` indefinitely. | Separate historical call-attempt failures from active sync-queue retry failures. |

---

## P3 — Low (`11`)

| ID | Title | Location | Evidence |
| --- | --- | --- | --- |
| **ISSUE-027** | Error handler returns HTTP `400` and raw `err.message` for unexpected errors | [app.js:480](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/app.js#L480) | Should default to `500` and mask non-operational messages in prod. |
| **ISSUE-028** | `GET /api/health` unauthenticated info disclosure | [app.js:226-256](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/app.js#L226-L256) | Publicly returns `sarvamAccountScope`, `sarvamNumber`, `failedEventsCount`, `queueMode`, `dbLatencyMs`. |
| **ISSUE-029** | `GET /` hardcodes `frontendUrl: 'http://localhost:5173'` in prod | [app.js:129](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/app.js#L129) | Should read `config.publicAppUrl` or omit. |
| **ISSUE-030** | `15` env vars used in code are missing from `.env.example` | [.env.example](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/.env.example) | `DATA_RETENTION_DAYS`, `HOST`, `MASTER_ADMIN_JWT_SECRET`, `MASTER_ADMIN_USER_IDS`, `MONGODB_URI` (commented), `N8N_ENABLED`, `NODE_ENV`, `PLATFORM_AUDIT_KEY`, `PORT`, `RECORDINGS_DIR`, `RECORDING_CONSENT_REQUIRED`, `REDIS_URL`, `SAMVAAD_AUTO_SYNC_ENABLED`, `SAMVAAD_SYNC_INTERVAL_SECONDS`, `VITE_API_BASE_URL`. |
| **ISSUE-031** | White-label leaks in UI & naming | [OutboundCallsPage.jsx:339,360](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/calls/OutboundCallsPage.jsx#L339), [AuthGate.jsx:96](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/components/AuthGate.jsx#L96), [MyCompaniesPage.jsx:22](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/MyCompaniesPage.jsx#L22), [AgentsPage.jsx:133](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/AgentsPage.jsx#L133) | Hardcoded `/m2w|bambora/i` script filter, `"e.g. Sumit Thakur"` placeholder, `'acct-legacy-owner'`, `'Priya'` default, `m2w_*` storage/event/header keys. |
| **ISSUE-032** | `44` silent `.catch(() => {})` / `.catch(() => null)` handlers in `client/src` | e.g. [OutboundCallsPage.jsx:312,411,570,1190](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/calls/OutboundCallsPage.jsx#L312), [App.jsx:187,282](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/App.jsx#L187) | Masks API failures as empty arrays/nulls instead of showing degraded/error state. |
| **ISSUE-033** | `OutboundCallsPage.jsx` (`1,676` lines) & `AgentsPage.jsx` (`1,140` lines) lack `AbortController` | [OutboundCallsPage.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/calls/OutboundCallsPage.jsx) | Rapid company switching relies on sequence ref only in `AgentsPage`, not even request abort in `OutboundCallsPage` (wasted traffic + race risk). |
| **ISSUE-034** | Legacy `platformsettings.sarvamMcpAuth` holds expired `2026-11-29` tokens with `status: 'error'` | Atlas `platformsettings` | Confuses diagnostics when auditing active OAuth state. |
| **ISSUE-035** | `GET /api/admin/database/diagnostics` & `POST /reconnect` lack `workspaceAdminOnly` & rate limit | [app.js:264-298](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/app.js#L264-L298) | Admin JWT alone can spam reconnect probes. |
| **ISSUE-036** | Legacy user `usr-ef80ad2d` has `status`/`companyAccess`/`companyRoles`/`accountIds`/`sessionVersion` all `undefined` | Atlas `users` | Relies on implicit default `'company-m2w'` access ([auth.js:239](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/middleware/auth.js#L239)). |
| **ISSUE-037** | `72` historical M2W outbound calls (`3` PR Sparkz, `2` Oops) lack `scriptVersionId` | Atlas `callrecords` | Pre-fix historical calls cannot be traced to their exact published script version (historical, do not fabricate). |

---

## P4 — Improvements (`9`)

| ID | Title | Location | Notes |
| --- | --- | --- | --- |
| **ISSUE-038** | `7` unused dead client components (`3,500+` lines incl. `TestPublishTab.jsx` `1,545L`, `SalesScriptTab.jsx` `1,422L`) | `client/src/components/agents/` | Zero references outside their own declarations; remove after confirming no planned reuse. |
| **ISSUE-039** | Duplicate greeting-mismatch regex across frontend & backend | `CallingScriptTab.jsx:29` vs `companyAgentIdentity.js` | Risk of drift between UI warnings and server gates. |
| **ISSUE-040** | `41` `isTest`/`nodeEnv === 'test'` branches inside production `server/src` | `app.js`, `auth.js`, `samvaad.js`, `scriptLifecycle.js`, `telephony.js`, etc. | Replace with explicit dependency injection where possible (especially auth/persistence guards). |
| **ISSUE-041** | Large frontend bundle chunks (`BarChart` `420K`, `index` `413K`, `CrmPages` `246K`, `CallsChannelsPages` `204K`, `AgentsPage` `142K`) | `client/dist/assets/` | Add route/tab-level code splitting & lazy-load `recharts`. |
| **ISSUE-042** | `13` client `setInterval` timers (some poll every `5s`) | `FloatingCallPanel`, `OutboundCallsPage`, `OverviewPage`, `CampaignsPage`, etc. | Consolidate to visibility-aware shared polling or WebSocket push. |
| **ISSUE-043** | `maxPoolSize: 8` and `socketTimeoutMS: 8000` in Mongoose connect | [store.js:561-569](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/store.js#L561-L569) | Make configurable via env; `8s` socket timeout can drop heavy sync queries. |
| **ISSUE-044** | Zero MongoDB `$jsonSchema` validators across all `118` collections | Atlas DB | Relies entirely on Mongoose app layer. |
| **ISSUE-045** | `PR Sparkz`, `Oops! We Did It`, and `Almost Done` lack configured `transferPhone` | Company agents | Non-blocking for calling, required before enabling live human transfer. |
| **ISSUE-046** | `workflows/*.json` still contain legacy `http://server:4000` / `docker-compose.yml` n8n defaults (`336` `n8n` refs in `server/src`) | `workflows/`, `docker-compose.yml`, `server/src/` | Document native-only vs optional n8n clearly and isolate optional n8n adapter behind one module. |
