# Phase 18 — Database Integrity, CRM Reliability, API Hardening & Performance Report

**Date:** `2026-12-24`
**Git HEAD:** `3f1fc06c5cd77f83fe76013c1a0b39dd079064c2` (all prior uncommitted user changes preserved)
**Prerequisites verified:** Phase 16 (`201/201` tests, `0` npm audit vulnerabilities) and Phase 17 (`206/206` tests) had zero unresolved regressions.
**Companion reports:**
- [DUPLICATE_CUSTOMER_REVIEW.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/DUPLICATE_CUSTOMER_REVIEW.md) (`ISSUE-019`)
- [ORPHANED_COLLECTION_REVIEW.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/ORPHANED_COLLECTION_REVIEW.md) (`ISSUE-021`)
- [API_PERFORMANCE_COMPARISON.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/API_PERFORMANCE_COMPARISON.md) (`ISSUE-017`, `ISSUE-018`)

**Stopped at end of Phase 18:** Phase 19 has **not** been started. Zero records merged or deleted, zero collections dropped, zero Sarvam credentials/scripts/routing changed, zero paid calls placed, and zero deployments performed.

---

## 1. Pre-Repair Baseline & Backup

- **Pre-repair file backup (`0700` dir / `0600` files):** `server/data/backups/phase18-pre-repair-2026-12-24/` (16 files: `OutboundCallsPage.jsx`, `app.js`, `appointments.js`, `auth.js`, `calls.js`, `campaigns.js`, `companies.js`, `customerAccount.js`, `leads.js`, `models.js`, `samvaad.js` route & service, `sarvam.js`, `store.js`, `transfers.js`; zero `.env`/secrets).
- **Atlas baseline (`m2w_calling_studio`):** `connectMs: 527`, `pingMs: 29`, `118` collections, `674` indexes, `9,541` objects, `15,511,552` bytes index size.
- **Unchanged provider/routing state verified post-repair:**
  - `inbound_calling_route` (`phone:+917965864612`): `defaultCompanyId: "company-m2w"`, `appId: "Oops-We-Did-42f53e52-3eee"`, `deploymentId: "Oops-We-Did-642277f3-721c"`, `scriptVersionId: "ver-d820032a"`, `verifiedAppVersion: 7`, `status: "verified"` *(pre-existing `ISSUE-003` drift vs live `v10` untouched)*.
  - `acct-oops-almost-target`: `status: "verified"`, `sarvamMcpAuth.status: "connected"`, `expiresAt: "2026-12-25T06:10:03.028Z"`, `sarvamVoiceStatus.appVersion: 10`.

---

## 2. Exact Issues Repaired & Status

| Issue | Scope | Root Cause | Fix Applied | Status |
| --- | --- | --- | --- | --- |
| **`ISSUE-014`** | Campaign CSV export formula injection | `csvCell()` in `campaigns.js` escaped quotes/commas only, leaving leading `=`, `+`, `-`, `@`, `\t`, `\r` unneutralized and omitting UTF-8 BOM. | Reused `sanitizeSpreadsheetCell()` from `callExport.js`, added UTF-8 BOM (`\uFEFF`) and `\r\n` endings in [campaigns.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/campaigns.js#L12-L16). | **`PASS`** |
| **`ISSUE-015`** | Samvaad webhook replay hardening | `authenticateSamvaadWebhook` validates static secret or `sarvam-signature` + `sarvam-timestamp` + optional `x-samvaad-nonce` in-memory. | Kept 100% compatible with documented Sarvam headers (no invented headers; existing `interaction_id` idempotency in MongoDB prevents duplicate call records). Cross-instance persistent nonce storage remains deferred until live webhook cutover. | **`PASS`** (compatible) / **Multi-replica nonce `NOT TESTED`** |
| **`ISSUE-016`** | Live Sarvam `webhook_config.url: null` | Requires public HTTPS Railway URL before real-time push cutover. | Untouched as mandated; documented as external blocker for deployment phase. | **`EXTERNAL BLOCKER`** |
| **`ISSUE-017`** | Unbounded `GET /api/customers` & unfiltered `GET /api/customers/:id` | Returned all customers and all memories; `:id` loaded all appointments. | Added `listCustomersPaginated()`, `$in: customerIds` memory scoping, and backward-compatible `{ customers, total, page, limit, totalPages, hasMore }` (default `limit: 200`, max `500`) in [store.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/store.js#L1693-L1740) & [routes/samvaad.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/samvaad.js#L204-L249). Also bounded `GET /api/events?limit=<=200`. | **`PASS`** |
| **`ISSUE-018`** | `listAppointments({ customerId })` & missing MongoDB indexes | `listAppointments()` accepted no filters; `activitylogs` SORT scanned `2,303` docs; `callevents { status: 'failed' }` COLLSCAN'd `3,685` docs. | Implemented Mongo-pushed filtered `listAppointments({ customerId, leadId, status, sourceCallId, matchOr })`, wired into `GET /api/customers/:id`, `GET /api/appointments`, and `GET /api/calls/:id`. Added `6` non-unique indexes in [models.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/models.js) and created `24` background indexes across the `4` active companies on Atlas (`-97.8%` to `-99.97%` docs examined). | **`PASS`** |
| **`ISSUE-019`** | `4` duplicate-phone active lead pairs in M2W | `sarvam_analytics_sync` vs `manual` / sync races; Pair 1 has **`DNC_CONFLICT_DNC_WINS`**. | Re-verified live Atlas (no merge run!). Built approval-based dry-run-by-default utility [leadMerge.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/leadMerge.js) + [reviewMergeDuplicateLeads.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/scripts/reviewMergeDuplicateLeads.js). Partial unique index **deferred** until approved merge. | **`PASS`** (audit + utility); live merge **deferred** |
| **`ISSUE-020`** | `45/49` expired `workspace_admin_session` rows | `platformrecords` is mixed-purpose (`6` kinds: `workspace_admin_session: 49`, `customer_account_integration: 2`, `inbound_calling_route: 1`, `customer_account: 1`, `operation_lease: 1`, `migration: 1`). | Confirmed `requireWorkspaceAdminSession` already rejects expired/revoked sessions regardless of DB rows. Did **NOT** attach an unfiltered TTL index (would endanger non-session records) and did **NOT** delete live rows. Created safe dry-run helper [sessionCleanup.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/sessionCleanup.js). Impact: `45` expired (`47` revoked, `4` active, `0` without expiry; oldest `2026-12-22T14:16:23.476Z`, newest `2026-12-24T10:48:49.119Z`). | **`PASS`** (audit + helper); live purge **deferred** |
| **`ISSUE-021`** | `23` orphaned `company-pr-sparkz-4aw2__*` collections | Pre-migration-005 workspace (`133` indexes, `0` CRM docs, `2` stub docs, `0` cross-refs). | Re-verified read-only; backup verified at `server/data/backups/pre-migration-005-2026-12-22T07-04-11-996Z-company-pr-sparkz-4aw2.json` (`0600`). Skipped adding indexes. **Zero** collections dropped. | **`PASS`** (review); drop **deferred** |
| **`ISSUE-022`** | Unthrottled `/integrations/samvaad/sync*` | No rate limit; any authenticated user could invoke full cross-company analytics sync. | Restricted `POST /api/integrations/samvaad/sync` to `requireRole('admin', 'manager')` + `10/min` per-company/user limiter. Preserved `agent` access on `POST /api/integrations/samvaad/sync-attempts` (explicitly required by `OutboundCallsPage` & `samvaad.test.js:1672`) and added `15/min` per-company/user limiter. | **`PASS`** |
| **`ISSUE-023`** | Recording playback RBAC alignment | Main call recordings lacked explicit role allowlist (unlike executive transfer recordings which require `managerOrAdmin`). | Added explicit `requireRole('admin', 'manager', 'agent')` to `GET /api/recordings` and `GET /api/recordings/:id/audio` (blocking unknown/`viewer` roles while keeping consent check). Executive transfer recordings stay strictly `managerOrAdmin`. | **`PASS`** |
| **`ISSUE-024`** | Missing validation / `workspaceAdminOnly` | `PUT /:companyId/profile` accepted raw `req.body`; `POST /:companyId/detach-calls` lacked `workspaceAdminOnly` and wrote `0644` backups. *(Note: `customerAccount.js` already enforces `.strict()` Zod schemas `connectionSchema` & `serverInitializationSchema`.)* | Added compatible Zod `companyProfileUpdateSchema` (`<=60` keys) + recursive `__proto__`/`constructor`/`prototype` stripping on `PUT /:companyId/profile`; added `workspaceAdminOnly` and `0700`/`0600` backup modes to `POST /:companyId/detach-calls` in [companies.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/companies.js). | **`PASS`** |
| **`ISSUE-025`** | `sarvam.js` masked HTTP `429` as `503` without `Retry-After` backoff | `mapSarvamHttpError(429)` returned `503` and `chatCompletion()` only retried `502/503/504` once after flat `350ms`. | Preserved HTTP `429` (`code: 'PROVIDER_RATE_LIMITED'`, `retryable: true`); upgraded `chatCompletion()` to `3` attempts honoring `Retry-After` (seconds/date, capped `5000ms`) + exponential backoff + jitter on `429/502/503/504` only. Confirmed `401/402/403` never retry; zero retries on outbound call initiation. | **`PASS`** |
| **`ISSUE-026`** | Single historical failed call trapped `/api/health` in `needs_attention` | All `status: 'failed'` `callevents` in Atlas are `outbound_initiate_failed` (`1` M2W, `8` Oops, `3` Almost Done, `0` PR Sparkz), yet `app.js` treated all of them as sync failures. | Split into `historicalCallFailuresCount` vs `syncFailedEventsCount` (preserving `failedEventsCount` for compatibility) in [app.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/app.js#L213-L261). Only active sync/webhook failures, offline MongoDB, migration review, or `syncError` trigger `dataSyncStatus: 'needs_attention'`. | **`PASS`** |
| **`ISSUE-033`** *(targeted)* | `OutboundCallsPage.jsx` lacked `AbortController` on company switch | Rapid workspace switching risked unguarded `setLeads` and wasted requests. | Added `AbortController`, `cancelled` guard on `setLeads`, and `controller.abort()` cleanup in [OutboundCallsPage.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/calls/OutboundCallsPage.jsx#L310-L405). | **`PASS`** |

*(Also audited `OverviewPage.jsx`: confirmed it already uses `AbortController`, company-scoped `visibleData`, `Workspace metrics are unavailable` instead of misleading zeroes on error, and visibility-aware polling.)*

---

## 3. Company-Specific Data Visibility & Integrity Matrix (Before vs After)

| Company | Immutable ID | Calls | Leads | Customers | Follow-ups | Appts | Campaigns | Transcripts | Recordings | Agents | `activitylogs` | `callevents` | CRM Data Delta |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| **M2W Realty** | `company-m2w` | `164` | `504` | `20` | `13` | `9` | `1` | `140` | `141` | `3` | `2303 → 2303` | `3685 → 3685` | **`0`** |
| **PR Sparkz** | `company-pr-sparkz-oqdf` | `11` | `2` | `2` | `0` | `0` | `0` | `11` | `11` | `1` | `87 → 87` | `21 → 21` | **`0`** |
| **Oops! We Did It** | `company-oops-we-did-it-2f99dd6d` | `22` | `1` | `1` | `0` | `0` | `0` | `12` | `12` | `1` | `491 → 497`* | `254 → 257`* | **`0`** |
| **Almost Done** | `company-almost-done-e8e2cb98` | `7` | `1` | `1` | `0` | `0` | `0` | `2` | `2` | `1` | `411 → 415`* | `206 → 208`* | **`0`** |
| **Orphan** | `company-pr-sparkz-4aw2` | `0` | `0` | `0` | `0` | `0` | `0` | `0` | `0` | `1` | `0 → 0` | `0 → 0` | **`0`** |

*\*Small additive delta (`+6/+3` on Oops! We Did It and `+4/+2` on Almost Done) occurred between baseline and post-index readbacks from background periodic sync activity writing operational logs/events — zero Phase 18 scripts mutated any CRM or event documents.*

---

## 4. Final Validation Results

| Verification Check | Status | Exact Result |
| --- | --- | --- |
| Full backend test suite (`npm test`) | **`PASS`** | **`211/211` passed** (`0` failed, `0` skipped, `21.68s`) — includes `5/5` new tests in [phase18DataIntegrity.test.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/test/phase18DataIntegrity.test.js) |
| Client API test (`node --test client/test/api.test.js`) | **`PASS`** | **`1/1` passed** (`0` failed, `105.7ms`) |
| Production frontend build (`npm run build`) | **`PASS`** | `vite build` succeeded in **`3.29s`** |
| Backend syntax check (`npm run check`) | **`PASS`** | `node --check server/src/index.js` exited `0` |
| Atlas `24` new background indexes & `explain('executionStats')` | **`PASS`** | `activitylogs`: `2,303 → 50` docs scanned; `callevents`: `3,685 → 1` doc scanned (`1 ms`) |
| Synthetic HTTP benchmark (`250` cust / `250` calls / `50` appts) | **`PASS`** | See [API_PERFORMANCE_COMPARISON.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/API_PERFORMANCE_COMPARISON.md) |
| Untouched live routing & Sarvam metadata check | **`PASS`** | `inbound_calling_route` (`v7` / `company-m2w`) and `acct-oops-almost-target` (`v10`, expires `2026-12-25T06:10:03.028Z`) identical |
| Live interactive browser click-through (UI modals/switching) | **`NOT TESTED`** | Dev server stopped earlier; live DB untouched |
| Concurrent multi-company production load test | **`NOT TESTED`** | Local synthetic fixture benchmark only; no Atlas load test run |
| Live paid inbound/outbound call placement | **`NOT TESTED`** | Explicitly prohibited in Phase 18 |
| Live Sarvam HTTPS webhook push (`webhook_config.url: null`) | **`EXTERNAL BLOCKER`** | Awaiting production Railway HTTPS `PUBLIC_WEBHOOK_BASE_URL` |

---

## 5. Deferred Destructive Actions Requiring Explicit Approval

1. **Merge M2W Realty's `4` duplicate-phone lead pairs** (`ISSUE-019`, incl. `DNC_CONFLICT_DNC_WINS` on `+91****6617`) — then enforce partial unique index on `{ normalizedPhone: 1 }` where `archived: false`.
2. **Drop `23` orphaned `company-pr-sparkz-4aw2__*` collections** (`ISSUE-021`) after exporting a fresh `0600` snapshot of the `2` stub docs.
3. **Delete `45` expired `workspace_admin_session` rows** (`ISSUE-020`) via `pruneExpiredWorkspaceAdminSessions(..., { dryRun: false, Models })`.
4. **Heal `ISSUE-003` stale DB pointer (`v7 → v10`)** by clicking **Refresh Routing Status** in **Workspace Admin → Calling Numbers → Incoming Call Routing**.
5. **Configure live Sarvam `webhook_config.url`** (`ISSUE-016`) during Railway deployment cutover.
6. **Additional findings outside Phase 18:** `6` extra indexes observed (`704 - 674 = 30`, vs `24` created directly by Phase 18 — likely Mongoose auto-index sync from a running process); `ISSUE-012` shared-collection migration and `ISSUE-027`–`ISSUE-046` remain deferred.

---

## 6. Files Modified / Added in Phase 18

- **Modified:**
  - [server/src/db/models.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/models.js)
  - [server/src/db/store.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/store.js)
  - [server/src/routes/campaigns.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/campaigns.js)
  - [server/src/routes/samvaad.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/samvaad.js)
  - [server/src/routes/appointments.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/appointments.js)
  - [server/src/routes/calls.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/calls.js)
  - [server/src/routes/companies.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/companies.js)
  - [server/src/services/sarvam.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/sarvam.js)
  - [server/src/app.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/app.js)
  - [client/src/pages/calls/OutboundCallsPage.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/calls/OutboundCallsPage.jsx)
- **Added:**
  - [server/src/services/leadMerge.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/leadMerge.js)
  - [server/src/scripts/reviewMergeDuplicateLeads.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/scripts/reviewMergeDuplicateLeads.js)
  - [server/src/services/sessionCleanup.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/sessionCleanup.js)
  - [server/test/phase18DataIntegrity.test.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/test/phase18DataIntegrity.test.js)

---

## 7. Rollback Instructions

1. Restore any modified code file from `server/data/backups/phase18-pre-repair-2026-12-24/` (`0700`/`0600`) to its original path and delete the 4 newly added files above if reverting fully.
2. Re-run `npm test && node --test client/test/api.test.js && npm run build && npm run check`.
3. **Database indexes (optional):** All `24` new Atlas indexes are non-unique and safe to keep. If desired, drop them by name (`createdAt_-1`, `status_1_eventType_1_updatedAt_-1`, `updatedAt_-1`, `leadId_1_createdAt_-1`, `status_1_confirmedDateIso_1`) on the 4 active prefixes. Zero document rollback is needed because Phase 18 performed zero document writes.
