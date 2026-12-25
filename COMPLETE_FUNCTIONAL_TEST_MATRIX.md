# Complete Functional Test Matrix (Phase 19)

**Date:** `2026-12-24` | **Scope:** Automated backend/client tests, build, security checks, and clean white-label installation checks. Live browser UI click-through and live paid calls are explicitly marked `NOT TESTED`.

| # | Page / Module / Flow | Automated Test / Evidence | Status |
| --- | --- | --- | --- |
| 1 | Login, logout, JWT session revocation & rate limits | `server/test/*.test.js` auth/security suite | **`PASS`** |
| 2 | First-time installation owner bootstrap (`ADMIN_SETUP_TOKEN`) | `phase19WhiteLabel.test.js` (blocks missing token `403`, allows once `201`, rejects second `409`) | **`PASS`** |
| 3 | Master Admin access & session revocation | `server/test/masterAdmin*.test.js` (incl. in `npm test`) | **`PASS`** |
| 4 | Workspace Admin password lock (`423`), idle timeout & cross-account role fix | `phase17Reliability.test.js` + `companies.test.js` | **`PASS`** |
| 5 | White-label branding (`GET /api/branding`, locked `PUT /api/branding`, URL/hex validation) | `phase19WhiteLabel.test.js` | **`PASS`** |
| 6 | Overview dashboard KPIs, `Data Unavailable` vs `0`, date range | `OverviewPage.jsx` inspection + analytics test | **`PASS`** *(live UI `NOT TESTED`)* |
| 7 | My Companies (create, update, archive guards, company switching) | `companies.test.js` + `multiCompany.test.js` + `phase19WhiteLabel.test.js` | **`PASS`** |
| 8 | Make a Call (`OutboundCallsPage.jsx` `AbortController`, removed `/m2w\|bambora/i` hardcode) | `outboundPage.test.js` + `vite build` | **`PASS`** *(live paid call `NOT TESTED`)* |
| 9 | Call History (pagination, filters, search, IST dates, export, detail view) | `callHistory.test.js` + `phase18DataIntegrity.test.js` | **`PASS`** *(live UI `NOT TESTED`)* |
| 10 | Customers & Leads (`GET /api/customers` pagination, CSV import/export, DNC) | `phase18DataIntegrity.test.js` + `leads` tests | **`PASS`** |
| 11 | Campaigns (queue dedup, consent/DNC blocks, formula-safe CSV + UTF-8 BOM) | `phase18DataIntegrity.test.js` + campaign tests | **`PASS`** |
| 12 | Follow-ups (scheduling, reconciliation, CSV export safety) | `followUp` tests in `npm test` | **`PASS`** |
| 13 | Appointments (`customerId`/`leadId` filtering, exact-date confirmation guard) | `phase18DataIntegrity.test.js` + date-resolution test | **`PASS`** |
| 14 | Reports / Analytics (excludes browser tests, Asia/Kolkata ranges) | Analytics tests in `npm test` | **`PASS`** |
| 15 | Incoming Call Routing (`inboundRouting.js`, `sharedLineLease`, drift reconcile) | `inboundRouting.test.js` + `phase17Reliability.test.js` | **`PASS`** *(DB `v7→v10` click pending)* |
| 16 | AI Assistant & Scripts (`AgentsPage.jsx` `AbortController`, save/publish, identity checks) | `scriptLifecycle.test.js` + `legacyCompanyRepair.test.js` | **`PASS`** |
| 17 | Calling Numbers & Sarvam OAuth (PKCE persistence, refresh mutex, transient preservation) | `phase17Reliability.test.js` + `scriptLifecycle.test.js` | **`PASS`** *(live 24h cycle `NOT TESTED`)* |
| 18 | Recordings & Playback (consent check, HTTP `206` ranges, RBAC allowlist) | `auditRepairRegressions.test.js` + `phase18DataIntegrity.test.js` | **`PASS`** |
| 19 | Post-call processing (native workflows, AI failure preserves call, DNC) | `samvaad.test.js` + `auditRepairRegressions.test.js` | **`PASS`** |
| 20 | Webhook security (`n8n` fail-closed `503`/`401`/`409`/`413`, Samvaad auth) | `platform.test.js` + `samvaad.test.js` | **`PASS`** *(live URL `EXTERNAL BLOCKER`)* |
| 21 | Duplicate lead merge utility (dry-run, DNC wins, `0600` backup, idempotent) | `phase18DataIntegrity.test.js` | **`PASS`** *(live M2W merge deferred)* |
| 22 | Expired `workspace_admin_session` safe cleanup helper | `phase18DataIntegrity.test.js` | **`PASS`** *(live purge deferred)* |
| 23 | Security/error handling (`500` default, redacted URIs, `X-Request-Id`, public `/api/health`) | `phase19WhiteLabel.test.js` + `mongoPersistence.test.js` | **`PASS`** |
| 24 | Clean Model B white-label package (`release/ai-calling-studio-whitelabel.tar.gz`) | Forbidden-file check + secret check + unpacked prod fail-closed env check | **`PASS`** |
| 25 | Interactive live browser E2E walkthrough (Playwright / Chrome) | Not installed/executed against running server in Phase 19 | **`NOT TESTED`** |
| 26 | Live paid inbound & outbound PSTN calls | Explicitly prohibited without user approval | **`NOT TESTED`** |
| 27 | Live Railway + Vercel production deploy & persistent volume | Explicitly prohibited without user approval | **`NOT TESTED`** |
