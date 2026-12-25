# Phase 16 — Critical Security Repair Report

**Date:** `2026-12-24`
**Scope:** Strictly **`ISSUE-001`** (`POST /api/webhooks/n8n/callback` security), **`ISSUE-002`** (`mongoose` High advisory), and **`ISSUE-013`** (`mongodb` Moderate advisory). No P1/P2/P3/P4 changes, no database cleanups, no Sarvam changes, no paid calls, no deployment.

---

## 1. Pre-Repair System Baseline

- **Git HEAD:** `3f1fc06c5cd77f83fe76013c1a0b39dd079064c2` (all existing uncommitted user changes preserved untouched).
- **Pre-repair file backup (`mode 0700` dir, `0600` files):** `server/data/backups/phase16-pre-repair-2026-12-24/` (copies of `integrations.js`, `n8n.js`, `schemas.js`, `server/package.json`, `package-lock.json`, `platform.test.js` — no `.env`/secrets).
- **Baseline checks:** `npm test` → **`200/200` passed** (`0` failed, `0` skipped); `node --test client/test/api.test.js` → **`1/1` passed**; `npm run build` → passed (`3.06s`); `npm run check` → passed.
- **Baseline `npm audit`:** `2` vulnerabilities (`1` **High**: `mongoose@9.12.1`, `1` **Moderate**: `mongodb@7.8.0`).
- **Active n8n status in `server/.env`:** `N8N_ENABLED=false` (native backend workflows handle all post-call processing; legacy `N8N_WEBHOOK_URL` / `N8N_WEBHOOK_SECRET` values remain set in `.env` and were NOT modified).
- **Baseline MongoDB Atlas (`m2w_calling_studio`, `118` collections):**
  - `company-m2w`: `164` calls, `504` leads, `20` customers, `13` follow-ups, `9` appointments, `1` campaign, `140` transcripts, `141` recordings, `3` agents, `34` KB items (`ver-35bc00ff` `v10`, `8bc99282cc9d7f49`; legacy inactive agent `ver-agent-98b5a207-v40`).
  - `company-pr-sparkz-oqdf`: `11` calls, `2` leads, `2` customers, `0` follow-ups, `0` appointments, `0` campaigns, `11` transcripts, `11` recordings, `1` agent, `0` KB items (`ver-73162c5a` `v8`, `6d36691f5743e6b9`).
  - `company-oops-we-did-it-2f99dd6d`: `22` calls, `1` lead, `1` customer, `0` follow-ups, `0` appointments, `0` campaigns, `12` transcripts, `12` recordings, `1` agent, `16` KB items (`ver-a7400d25` `v3`, `3684728c5714b392`).
  - `company-almost-done-e8e2cb98`: `7` calls, `1` lead, `1` customer, `0` follow-ups, `0` appointments, `0` campaigns, `2` transcripts, `2` recordings, `1` agent, `1` KB item (`ver-7a97aff3` `v4`, `f27830f5babed08c`).
  - `inbound_calling_route`: `phone:+917965864612` → `company-m2w` (`ver-d820032a`, `verifiedAppVersion: 7`, pre-existing drift `ISSUE-003` untouched).
  - `acct-oops-almost-target`: `status: "verified"`, `oauthStatus: "connected"`, `oauthExpiresAt: 2026-12-25T06:10:03.028Z`, `voiceAppVersion: 10`, `billingState: "available"`.

---

## 2. Exact Issues Repaired & Root Causes

### A. `ISSUE-001` — Fail-Open `POST /api/webhooks/n8n/callback` (P0)
- **Dependency investigation:** `N8N_ENABLED=false` in live `server/.env`; native backend (`nativeWorkflows.js`) handles post-call processing. None of `workflows/*.json` currently defines an active HTTP callback node pointing back to `/api/webhooks/n8n/callback` (only a documentation note in `Calling-Studio-Campaign-Analytics.json`).
- **Root causes:**
  1. `integrations.js:1718` skipped signature verification when `N8N_WEBHOOK_SECRET` was unset, and `verifyWebhookSignature()` (`n8n.js:71`) itself returned `true` when `!secret`.
  2. `integrations.js:1721` skipped timestamp checking when `x-m2w-timestamp` was omitted, and `verifyWebhookTimestamp()` (`n8n.js:81`) returned `true` when empty.
  3. No rate limit, no callback payload size cap (`256 KB`), no persistent replay protection, and no company-scope validation against spoofed `X-Company-Id` headers.
- **Changes made:**
  - [server/src/services/n8n.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/n8n.js):
    - `signWebhookPayload(rawBody, secret, timestamp = '')` supports preferred timestamp-bound HMAC `${timestamp}.${rawBody}` while preserving legacy raw-body HMAC when `timestamp` is omitted (so outbound `dispatchN8nWebhook` stays compatible).
    - `verifyWebhookSignature()` now **fails closed** (`false` when `!secret` or missing `sha256=` prefix), uses `crypto.timingSafeEqual`, and verifies `${ts}.${rawBody}` or legacy `rawBody` (paired with persistent signature-level replay blocking below so timestamp swapping is defeated).
    - `verifyWebhookTimestamp()` now **fails closed** (`false` when empty/invalid/outside window) and supports ISO or Unix epoch seconds/ms.
  - [server/src/validation/schemas.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/validation/schemas.js): Added optional trimmed `event_id` and `company_id` to `n8nCallbackPayloadSchema` (non-breaking).
  - [server/src/routes/integrations.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/integrations.js):
    - Added `n8nCallbackLimiter` (`60 req/min`).
    - Returns **`503 N8N_DISABLED`** when `config.n8nEnabled === false` (recommended posture while native backend is active).
    - Returns **`503 N8N_WEBHOOK_SECRET_MISSING`** when `N8N_WEBHOOK_SECRET` is unset.
    - Enforces **`256 KB`** body cap (**`413 PAYLOAD_TOO_LARGE`**).
    - Requires valid **`X-M2W-Timestamp`** (**`401 INVALID_WEBHOOK_TIMESTAMP`**) and valid **`X-M2W-Signature`** (**`401 INVALID_WEBHOOK_SIGNATURE`**).
    - Prevents unauthorized cross-company writes (**`403 COMPANY_SCOPE_MISMATCH`** if `X-Company-Id` is sent without matching signed `company_id`, or if `company_id !== req.companyId`).
    - Adds persistent replay protection via `platformrecords` (`kind: "webhook_replay_guard"`, `24h` TTL, SHA-256 digest only — zero secrets/PII stored) on both `sig:${sig}` and optional `evt:${eventId}` (**`409 REPLAY_DETECTED`**). Legitimate idempotent retries of the same `call_id` signed with a fresh timestamp/event ID still return `200 { duplicate: true }`.
  - [server/test/platform.test.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/test/platform.test.js): Updated HMAC/callback tests and added comprehensive negative security tests.
- **External sender migration note (if n8n is ever re-enabled):** External workflows calling `POST /api/webhooks/n8n/callback` must send `X-M2W-Timestamp` (ISO-8601 or Unix epoch), prefer signing `${timestamp}.${rawBody}` with `X-M2W-Signature: sha256=<hex>`, include `company_id` when targeting a non-default company via `X-Company-Id`, and supply a unique `event_id` per dispatch. *Recommendation: keep `N8N_ENABLED=false` while using native backend workflows.*

### B. `ISSUE-002` & `ISSUE-013` — `mongoose` (High) & `mongodb` (Moderate) (P0/P2)
- **Root causes:**
  - `mongoose@9.12.1` affected by `GHSA-25v4-hrwm-qj9f` (Moderate), `GHSA-xfcm-rmv3-crmq` (High), `GHSA-5554-xpxf-j3jr` (Moderate) — patched in `9.12.2+`.
  - `mongodb@7.8.0` affected by `GHSA-c5cf-gf4q-92vj` (Moderate, OIDC `ENVIRONMENT` confusion) — patched in `7.9.0+`.
  - Note: `mongoose@9.12.2` and `9.12.3` still depended on `mongodb@~7.8`; **`mongoose@9.13.0`** is the smallest compatible minor release within `9.x` requiring `mongodb@~7.9`.
- **Change made:** Updated `server/package.json` `"mongoose": "^9.12.1"` → `"^9.13.0"` via `npm install -w server mongoose@9.13.0 --save-exact=false` (no `--force`, no major upgrade).
- **Resolved versions:** `mongoose: 9.12.1 → 9.13.0`, `mongodb: 7.8.0 → 7.9.1` (`8` packages updated in `package-lock.json`; both require `node >= 20.19.0`, matching local `v20.20.2`).

---

## 3. Before vs After Security Audit (`npm audit`)

| Severity | Before | After |
| --- | ---: | ---: |
| Critical | `0` | `0` |
| High | `1` (`mongoose`) | **`0`** |
| Moderate | `1` (`mongodb`) | **`0`** |
| Low / Info | `0` | `0` |
| **Total** | **`2`** | **`0`** |

Secret-hygiene check on Phase 16 diff: **`CLEAN`** (zero keys/tokens/secrets in code or tests).

---

## 4. Final Validation Results

| Check | Status | Actual Result |
| --- | --- | --- |
| Targeted webhook security & regression tests (`platform`, `samvaad`, `auditRepairRegressions`) | **`PASS`** | `40/40` passed (`2.33s`) |
| Complete backend test suite (`npm test`) | **`PASS`** | **`201/201` passed** (`+1` new test; `0` failed, `0` skipped) |
| Existing frontend test (`node --test client/test/api.test.js`) | **`PASS`** | **`1/1` passed** (`0` failed) |
| Production frontend build (`npm run build`) | **`PASS`** | `vite build` succeeded in **`2.98s`** |
| Backend syntax check (`npm run check`) | **`PASS`** | Exit `0` |
| `npm audit` | **`PASS`** | **`0` vulnerabilities** |
| Read-only MongoDB Atlas smoke check (`mongoose@9.13.0` / `mongodb@7.9.1`) | **`PASS`** | `118` collections accessible, valid `ObjectId` checks (`users` + all 4 companies), `callrecords` aggregation OK, `18` indexes intact on all 4 `callrecords` collections, `sampleCompanyMatches: true` on all 4 |
| Live interactive browser click-through (UI buttons/modals) | **`NOT TESTED`** | Dev server stopped earlier; mutation tests kept isolated from live DB |
| Live paid outbound/inbound call placement | **`NOT TESTED`** | Explicitly prohibited in Phase 16 |

---

## 5. Per-Company Verification Matrix (Post-Repair vs Baseline)

| Company | Status | Calls | Leads | Customers | Follow-ups | Appts | Campaigns | Transcripts | Recordings | Active Live Version | Inbound Route | Delta vs Baseline |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| **M2W Realty** (`company-m2w`) | **`PASS`** | `164` | `504` | `20` | `13` | `9` | `1` | `140` | `141` | `ver-35bc00ff` (`v10`, `8bc99282cc9d7f49`) | `company-m2w` (`v7` pre-existing drift) | **`0`** |
| **PR Sparkz** (`company-pr-sparkz-oqdf`) | **`PASS`** | `11` | `2` | `2` | `0` | `0` | `0` | `11` | `11` | `ver-73162c5a` (`v8`, `6d36691f5743e6b9`) | Not default | **`0`** |
| **Oops! We Did It** (`company-oops-we-did-it-2f99dd6d`) | **`PASS`** | `22` | `1` | `1` | `0` | `0` | `0` | `12` | `12` | `ver-a7400d25` (`v3`, `3684728c5714b392`) | Not default | **`0`** |
| **Almost Done** (`company-almost-done-e8e2cb98`) | **`PASS`** | `7` | `1` | `1` | `0` | `0` | `0` | `2` | `2` | `ver-7a97aff3` (`v4`, `f27830f5babed08c`) | Not default | **`0`** |

*(Modules 1–30: backend API/DB/auth/RBAC/isolation/post-call/export/privacy logic verified via `201/201` server tests + `1/1` client test + Atlas smoke check; live interactive browser click-through and live paid calls remain `NOT TESTED`.)*

---

## 6. Explicit Answers to Required Questions

1. **Is existing functionality preserved?** **Yes** — all `201/201` backend tests, `1/1` frontend test, `vite build`, `npm run check`, and read-only Atlas model/aggregation/index checks passed with zero regressions. *(Live browser click-through was not re-run.)*
2. **Are all four companies still accessible?** **Yes** — verified across isolated multi-company tests and live Atlas read-only checks for all four company IDs.
3. **Is historical CRM data unchanged?** **Yes** — every single collection count matches the pre-repair baseline exactly (`delta: 0`), `118` total collections unchanged.
4. **Are published Sarvam configurations unchanged?** **Yes** — `ver-35bc00ff` (`v10`), `ver-73162c5a` (`v8`), `ver-a7400d25` (`v3`), `ver-7a97aff3` (`v4`) checksums, `acct-oops-almost-target` status/expiry/voice status/billing state are all identical to baseline.
5. **Is incoming routing unchanged?** **Yes** — `phone:+917965864612` remains pinned to `company-m2w` (`inbound_calling_route` record untouched).
6. **Are critical vulnerabilities resolved?** **Yes** — `ISSUE-001` (fail-open n8n callback + missing replay protection), `ISSUE-002` (`mongoose` High), and `ISSUE-013` (`mongodb` Moderate) are resolved; `npm audit` reports **`0` vulnerabilities**.
7. **Did any new regression appear?** **No.**

---

## 7. Remaining Unresolved Vulnerabilities & Next Steps (Outside Phase 16)

- **P1 items intentionally deferred:** `ISSUE-003` (`inbound_calling_route` stale at `v7` vs Sarvam `v10`), `ISSUE-004` & `ISSUE-005` (Sarvam OAuth 24h refresh mutex / proactive refresh / persistent PKCE state), `ISSUE-006` (`requireWorkspaceAdminSession` omitting `customerAccountId`), `ISSUE-007` (`sharedLineLease` 30-min lock), `ISSUE-008` (fatal prod env validation + secret separation), `ISSUE-009` (ephemeral Railway disk), `ISSUE-010` (`0644` plaintext JSON mirrors/backups), `ISSUE-011` (`railway.toml` API-only build), `ISSUE-012` (collection-per-company scaling).
- **P2/P3/P4 items deferred:** `ISSUE-014`–`ISSUE-046` (Campaign CSV escaping, Sarvam webhook replay timestamp, `webhook_config.url: null`, unbounded `/api/customers`, missing indexes, duplicate M2W leads, expired sessions, orphaned `4aw2` collections, etc.).
- **Files modified in Phase 16:** `server/src/services/n8n.js`, `server/src/validation/schemas.js`, `server/src/routes/integrations.js`, `server/test/platform.test.js`, `server/package.json`, `package-lock.json`.
- **Rollback instructions:** Restore individual files from `server/data/backups/phase16-pre-repair-2026-12-24/` (e.g., copy back `integrations.js`, `n8n.js`, `schemas.js`, `platform.test.js`, or revert `server/package.json` + `package-lock.json` and run `npm ci`). No database rollback is needed because zero database writes occurred.
- **Recommended next step:** Phase 17 — fix `ISSUE-003` + `ISSUE-007` (atomic `inbound_calling_route` sync + short heartbeated lease), `ISSUE-004` + `ISSUE-005` (Sarvam OAuth 24h reliability), and `ISSUE-006` (`requireWorkspaceAdminSession` customer-account owner fix).

**Stopped cleanly after Phase 16 — awaiting approval before starting Phase 17.**
