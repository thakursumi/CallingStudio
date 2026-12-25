# Final Issue Register (`ISSUE-001` – `ISSUE-046` + Phase 16–19 Discoveries)

**Audit Date:** `2026-12-24` | **Scope:** Independent Phase 20 verification across Phases 15–19.

| Classification | Count |
| --- | ---: |
| **Resolved and verified** *(automated + evidence)* | **`25`** |
| **Partially resolved** *(safe backward-compat / polish remaining)* | **`4`** |
| **External dependency** | **`1`** |
| **Deferred with justification** | **`12`** |
| **Requires explicit user approval** | **`4`** |
| **Unresolved critical (`P0`)** | **`0`** |

*(Total original findings: `46` + `3` additional bugs caught & fixed in Phases 17–19 listed at bottom.)*

---

## Full Register (`ISSUE-001` – `ISSUE-046`)

| ID | Sev | Classification | Evidence / Current State |
| --- | --- | --- | --- |
| **ISSUE-001** | P0 | **Resolved and verified** | `POST /api/webhooks/n8n/callback` fails closed (`503` when `N8N_ENABLED=false` or secret unset, `401` missing/bad HMAC or timestamp, `403` company mismatch, `409` persistent replay digest, `413` >256 KB, `60/min`). Verified in `platform.test.js`. |
| **ISSUE-002** | P0 | **Resolved and verified** | `mongoose` upgraded `9.12.1 → 9.13.0`. `npm audit` = `0` vulnerabilities. |
| **ISSUE-003** | P1 | **Partially resolved** *(code fixed; DB sync pending click)* | `syncInboundRouteAfterDeploymentUpdate()` + `reconcileInboundRouting()` verified in `phase17Reliability.test.js`. Live DB `inbound_calling_route` still records `v7` (`ver-d820032a`) vs live `v10` (`ver-35bc00ff`) pending user clicking **Refresh Routing Status**. |
| **ISSUE-004** | P1 | **Resolved and verified** *(live 24h wall-clock `NOT TESTED`)* | Refresh mutex + distributed lease + proactive refresh scheduler + `rejectedAccessToken` bypass + `force: true` manual refresh + transient error token preservation (`sarvamMcpOAuth.js`, `sarvamMcp.js`, `integrations.js`). Verified in `phase17Reliability.test.js` & `scriptLifecycle.test.js`. |
| **ISSUE-005** | P1 | **Resolved and verified** | Encrypted persistent `sarvam_oauth_tx` PKCE transactions in `platformrecords` (atomic CAS one-time consume). Verified in `phase17Reliability.test.js`. |
| **ISSUE-006** | P1 | **Resolved and verified** | `requireWorkspaceAdminSession` and `POST /api/auth/workspace-admin/unlock` pass `customerAccountId` & `isPlatformAdmin`. Verified in `phase17Reliability.test.js`. |
| **ISSUE-007** | P1 | **Resolved and verified** | `sharedLineLease.js` scoped per account/line, `180s` TTL, `30s` heartbeat, stale recovery, holder-checked release; wired in `inboundRouting.js` & `agents.js`. |
| **ISSUE-008** | P1 | **Resolved and verified** | `validateEnvironment()` fails closed in `NODE_ENV=production` on missing `MONGODB_URI`, invalid/HTTP `CLIENT_ORIGIN` or `PUBLIC_WEBHOOK_BASE_URL`, or shared `PROVIDER_CREDENTIALS_KEY`/`MASTER_ADMIN_JWT_SECRET`. *(Local `server/.env` lacks separate `PROVIDER_CREDENTIALS_KEY` & `MASTER_ADMIN_JWT_SECRET`; must be set for prod cutover.)* |
| **ISSUE-009** | P1 | **Partially resolved** *(local volume boot check done; cloud volume pending deploy)* | Boot check logs `recording_storage_ready`/`recording_storage_unwritable` in `index.js`; Railway persistent volume `/app/data/recordings` documented in `railway.toml`. |
| **ISSUE-010** | P1 | **Resolved and verified** | `0700` dirs / `0600` JSON files enforced in `store.js` & `detach-calls`; existing `server/data` chmodded; `ENABLE_LOCAL_MONGO_MIRROR` defaults `false` in prod. |
| **ISSUE-011** | P1 | **Resolved and verified** | Split Railway API + Vercel UI documented in `railway.toml` & `DEPLOYMENT_RAILWAY_VERCEL.md`. |
| **ISSUE-012** | P1 | **Deferred with justification** | Collection-per-company (`23` cols / `~140` indexes per company; currently `118` cols, `704` indexes). Safe to ~15–20 companies on Atlas shared tiers (`500` col limit); migrate to shared multi-tenant collections before scaling past ~20 companies. |
| **ISSUE-013** | P2 | **Resolved and verified** | `mongodb` driver upgraded `7.8.0 → 7.9.1` via `mongoose@9.13.0`; `npm audit` = `0`. |
| **ISSUE-014** | P2 | **Resolved and verified** | `campaigns.js` CSV export uses `sanitizeSpreadsheetCell()` + UTF-8 BOM (`\uFEFF`) + `\r\n`. Verified in `phase18DataIntegrity.test.js`. |
| **ISSUE-015** | P2 | **Partially resolved** | Compatible with documented `sarvam-signature`/`sarvam-timestamp` + static secret + Mongo `interaction_id` idempotency; cross-replica persistent nonce store deferred alongside multi-replica scale. |
| **ISSUE-016** | P2 | **External dependency** | Live Sarvam `webhook_config.url` is `null`; awaits public HTTPS Railway URL before cutover. |
| **ISSUE-017** | P2 | **Resolved and verified** | Paginated `GET /api/customers` (`default limit 200`, `max 500`, `$in` memory scoping), bounded `GET /api/events`. Verified in `phase18DataIntegrity.test.js`. |
| **ISSUE-018** | P2 | **Resolved and verified** | Filtered `listAppointments({ customerId, leadId, status, sourceCallId, matchOr })` + `24` new background indexes on Atlas (`-97.8%` to `-99.97%` docs scanned). |
| **ISSUE-019** | P2 | **Requires explicit user approval** | `4` active duplicate-phone lead pairs in M2W (`0` in other 3 companies); Pair 1 `+91****6617` has `DNC_CONFLICT_DNC_WINS`. Approval-based utility `leadMerge.js` / `reviewMergeDuplicateLeads.js` ready; partial unique index deferred until merge. |
| **ISSUE-020** | P2 | **Requires explicit user approval** | `45/49` expired `workspace_admin_session` rows in mixed-purpose `platformrecords` (already rejected at auth time; NO TTL index added). Safe helper `sessionCleanup.js` ready. |
| **ISSUE-021** | P2 | **Requires explicit user approval** | `23` orphaned `company-pr-sparkz-4aw2__*` collections (`0` CRM docs, `2` stub docs, `133` indexes; `0600` pre-migration-005 backup exists). |
| **ISSUE-022** | P2 | **Resolved and verified** | `POST /integrations/samvaad/sync` restricted to `admin`/`manager` + `10/min`; `/sync-attempts` rate-limited `15/min` (intentionally preserved for `agent` calling UX per `samvaad.test.js:1672`). |
| **ISSUE-023** | P2 | **Resolved and verified** | Explicit `requireRole('admin', 'manager', 'agent')` on `/api/recordings` & `/:id/audio` (consent-gated); transfer recordings remain `managerOrAdmin`. |
| **ISSUE-024** | P2 | **Resolved and verified** | Zod `companyProfileUpdateSchema` + prototype-key stripping on `PUT /:companyId/profile`; `workspaceAdminOnly` + `0700`/`0600` backups on `detach-calls`; `.strict()` schemas already verified on `customerAccount.js`. |
| **ISSUE-025** | P2 | **Resolved and verified** | `sarvam.js` preserves HTTP `429` (`retryable: true`), `Retry-After` backoff + jitter (3 attempts on `429/502/503/504`, never retries `401/402/403` or outbound call initiation). |
| **ISSUE-026** | P2 | **Resolved and verified** | `/api/health` separates `historicalCallFailuresCount` from `syncFailedEventsCount` so old `outbound_initiate_failed` events do not permanently hold `dataSyncStatus` in `needs_attention`. |
| **ISSUE-027** | P3 | **Resolved and verified** | Error handler defaults to HTTP `500`, masks non-operational messages in prod, redacts DB URIs/Bearer tokens, returns `X-Request-Id`. |
| **ISSUE-028** | P3 | **Resolved and verified** | Public `/api/health` hides `sarvamAccountScope`, `sarvamNumber`, `queueMode`, and `dbLatencyMs` from unauthenticated callers. |
| **ISSUE-029** | P3 | **Resolved and verified** | `GET /` uses `config.publicAppUrl` instead of hardcoded `localhost:5173` in prod. |
| **ISSUE-030** | P3 | **Resolved and verified** | `.env.example` updated covering all `68` env vars used in code (zero real secrets). |
| **ISSUE-031** | P3 | **Partially resolved** | Removed `"e.g. Sumit Thakur"` (`AuthGate.jsx`) & `/m2w\|bambora/i` script filter (`OutboundCallsPage.jsx`). Legacy compatibility identifiers (`company-m2w`, `X-M2W-*`, `m2w_auth_token`, `m2w-local-db.json`, `scriptEngine.js:78`) kept intentionally for Model A stability. |
| **ISSUE-032** | P3 | **Deferred with justification** | Critical errors visible on `OverviewPage` & `AgentsPage`; remaining secondary `.catch(() => null)` polish deferred. |
| **ISSUE-033** | P3 | **Resolved and verified** | `AbortController` + unmount cleanup added to `OutboundCallsPage.jsx` & `AgentsPage.jsx` (`OverviewPage.jsx` already had it). |
| **ISSUE-034** | P3 | **Deferred with justification** | Legacy root `platformsettings.sarvamMcpAuth` (`status: error`, expired `2026-11-29`) retained; active OAuth lives on `acct-oops-almost-target`. |
| **ISSUE-035** | P3 | **Resolved and verified** | `/api/admin/database/*` protected by `requireAuth` + `requireRole('admin')` + `12 req/min` rate limiter. |
| **ISSUE-036** | P3 | **Requires explicit user approval** | Legacy user `usr-ef80ad2d` (`t***@gmail.com`, `role: "agent"`) has `undefined` `companyAccess`/`companyRoles`/`accountIds`/`sessionVersion`; assign explicit membership manually. |
| **ISSUE-037** | P3 | **Deferred with justification** | Pre-tracking historical outbound calls (`72` M2W, `3` PR Sparkz, `2` Oops) lack `scriptVersionId`; do not fabricate. |
| **ISSUE-038** | P4 | **Resolved and verified** | Backed up (`0600`) and removed `7` zero-ref dead agent components (`4,320` lines). |
| **ISSUE-039** | P4 | **Deferred with justification** | Duplicate greeting-mismatch regex between `CallingScriptTab.jsx` and `companyAgentIdentity.js`. |
| **ISSUE-040** | P4 | **Deferred with justification** | `isTest` branches remain in production modules (gradual DI refactor). |
| **ISSUE-041** | P4 | **Deferred with justification** | Large lazy chunks (`BarChart ~430 KB`, `index ~424 KB`, `CrmPages ~252 KB`, `CallsChannelsPages ~209 KB`). |
| **ISSUE-042** | P4 | **Deferred with justification** | Client `setInterval` pollers (future shared visibility-aware hook/WS push). |
| **ISSUE-043** | P4 | **Resolved and verified** | MongoDB pool/timeouts configurable via `MONGO_*` env vars (`maxPoolSize: 12`, `socketTimeoutMS: 30000`). |
| **ISSUE-044** | P4 | **Deferred with justification** | Native MongoDB `$jsonSchema` validators (`0/118`); relies on Mongoose layer. |
| **ISSUE-045** | P4 | **Deferred with justification** | PR Sparkz, Oops! We Did It, Almost Done lack `transferPhone` (`humanTransferConfig.enabled: false`; non-blocking). |
| **ISSUE-046** | P4 | **Deferred with justification** | Legacy `workflows/*.json` / `docker-compose.yml` n8n defaults retained while `N8N_ENABLED=false`. |

---

## Additional Bugs Discovered & Fixed During Phases 17–19
1. **Early `401` OAuth refresh short-circuit (`sarvamMcpOAuth.js` + `sarvamMcp.js`):** Fixed via `rejectedAccessToken` (`scriptLifecycle.test.js:1321`).
2. **Manual OAuth refresh short-circuit (`routes/integrations.js`):** Fixed by passing `force: true` (`scriptLifecycle.test.js:1344`).
3. **Non-prod bootstrap token bypass (`routes/auth.js`):** `POST /api/auth/setup` previously checked `ADMIN_SETUP_TOKEN` only when `isProd === true`; fixed to enforce `ADMIN_SETUP_TOKEN` unconditionally whenever configured (`phase19WhiteLabel.test.js`).
