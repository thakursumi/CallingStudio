# AI Calling Studio — Master Forensic System Audit Report

**Audit Date:** `2026-12-24`
**Mode:** **STRICTLY READ-ONLY FORENSIC AUDIT** (Zero source edits, zero DB mutations, zero provider writes, zero script publishes, zero paid calls, zero deployments)
**Repository:** `/Users/sumitthakur/Desktop/oops calling voice agent ye hai mera final walaa updated`
**Runtime Audited:** Node.js `v20.20.2`, npm `10.8.2`, MongoDB Atlas `m2w_calling_studio` (`mongodb+srv`, TLS enabled), shared Sarvam app `Oops-We-Did-42f53e52-3eee`, deployment `Oops-We-Did-642277f3-721c`.

---

## Executive Summary (Measured Counts)

| Metric | Measured Value |
| --- | --- |
| Total repository files inspected/inventoried (excl. `node_modules`, `.git`, `dist`, `backups`, `recordings`, `.codex`) | **308 files** (`19` server route files, `40` server services, `6` db modules, `7` migrations, `1` middleware, `3` validation modules, `7` utils, `3` server scripts, `44` client pages, `36` client components, `19` client other, `38` server test files, `1` client test file) |
| Total Express API routes (incl. `masterCompanies.js`, `masterBusiness.js`, `masterOperations.js` helper routes) | **274 routes** (`218` direct `router.*` declarations + `56` helper-mounted master routes) |
| Total client routes (`client/src/App.jsx`) | **28 routes** |
| Total CRM modules audited (code + DB + provider) | **26 modules (A–Z)** |
| Total environment variables referenced in code | **60** (`15` missing from `.env.example`) |
| Automated server tests executed (latest run prior to audit) | **200 executed / 200 passed / 0 failed** (`38` files, `230` regex-matched `test(` occurrences incl. helpers) |
| Automated client tests | **1 file (`1` test)** — `client/test/api.test.js` |
| `npm audit` dependency vulnerabilities | **2** (`1` **High**: `mongoose`; `1` **Moderate**: `mongodb`; `0` Critical) |
| **P0 — Critical issues** | **2** |
| **P1 — High issues** | **10** |
| **P2 — Medium issues** | **14** |
| **P3 — Low issues** | **11** |
| **P4 — Improvements** | **9** |
| **Total cataloged issues & improvements** | **46** |

> **Deployment Recommendation: `NO-GO` (for unattended production / multi-client Railway rollout) — `CONDITIONAL` for single-operator supervised local/staging use.**
>
> **Why `NO-GO`:** Two **P0** issues (fail-open unauthenticated `POST /api/webhooks/n8n/callback` when `N8N_WEBHOOK_SECRET` is unset, and `mongoose` High `sanitizeFilter`/`sanitizeProjection` advisory) plus ten **P1** issues — including live `inbound_calling_route` drift (`v7` in DB vs `v10` live on Sarvam), `sarvamMcpOAuth` 24-hour reconnection bugs (in-memory PKCE state, no proactive refresh, no refresh mutex, transient errors wipe tokens), `requireWorkspaceAdminSession` locking out non-global-admin customer account owners, `sharedLineLease` 30-minute dead-lock risk on crash, ephemeral recordings/backup storage on Railway, `247 MB` of `0644`-permission plaintext JSON PII mirrors/backups, and missing hard startup guards for required production secrets — must be resolved before production go-live.

---

## Live State Snapshot Observed (`2026-12-24`, Read-Only)

- **Shared Sarvam deployment `Oops-We-Did-642277f3-721c`:** `status: "active"`, `app_version: 10`, `draftVersionNumber: 11`, `webhook_config.url: null`.
- **Live inbound drift detected (`ISSUE-003`):** At `09:42:49Z` `inbound_calling_route` (`phone:+917965864612`) was switched to `company-m2w` (`ver-d820032a`, `verifiedAppVersion: 7`). At `09:47:36Z` (`ver-92aa341d`, `v9`) and `09:49:48Z` (`ver-35bc00ff`, `v10`), `M2W Realty` published updates via the UI AI Assistant page (`deploy_live`, `inbound_and_instant_outbound`), proving the earlier draft-save fix worked — but `deployApprovedVersion()` did **not** update `inbound_calling_route`, leaving it stale at `v7` while Sarvam serves `v10`.
- **OAuth sessions:**
  - `acct-oops-almost-target`: `status: "connected"`, `obtainedAt: 2026-12-24T06:10:05Z`, `expiresAt: 2026-12-25T06:10:03Z` (`24.00h` TTL), `hasRefreshToken: true`, `voiceApiKey`/`modelApiKey`/OAuth tokens all `sealed:v1:`.
  - `acct-legacy-owner`: `status: "connected"`, `expiresAt: 2026-12-25T06:07:27Z`, `lastError: "This operation was aborted"`.
  - `platformsettings.sarvamMcpAuth` (legacy root doc): `status: "error"`, expired `2026-11-29T17:48:22Z`, still holding sealed tokens.
- **MongoDB Atlas (`m2w_calling_studio`):** `118` collections, `9,445` objects, `8.41 MB` data, `5.46 MB` storage, `14.79 MB` indexes (`674` indexes), `29 ms` ping, TLS enabled (`tlsInsecure: false`). Includes `23` orphaned collections for `company-pr-sparkz-4aw2` (`1` `platformsettings`, `1` `agents`, `0` CRM records).
- **Scale benchmark (isolated temp JSON store, zero Atlas writes):** `N=5` → `107 MB` RSS (`48 ms` create), `N=10` → `120 MB` (`63 ms`), `N=50` → `185 MB` (`803 ms`, projected `1,153` Atlas collections), `N=100` → `347 MB` (`2,094 ms`, projected `2,303` Atlas collections).

---

## Remaining Unverified Areas (Honest Disclosure)

1. **Interactive live browser click-through (Section 2):** The `browser` subagent hit `RESOURCE_EXHAUSTED (429)` mid-run after generating a partial recording artifact; no DOM/console/network report was returned, and the dev server daemon (`task-545`) was subsequently canceled. Interactive browser checks (desktop + mobile responsive widths, console errors, modal Tab/focus flow, and every nested tab) remain **NOT TESTED** in this audit.
2. **Real paid live call execution (Sections 5, 7):** No new paid outbound/inbound calls were placed. Evidence relies on historical MongoDB call records and non-billable provider readbacks.
3. **Real Sarvam `429`/timeout/refresh-token rotation behavior:** Verified by static code analysis only (cannot safely trigger rate limits or revoke live tokens during read-only audit).
4. **Actual Railway/Vercel cloud deployment:** No cloud environment provisioned or tested; audited from `railway.toml`, `server/Dockerfile`, `client/Dockerfile`, `docker-compose*.yml`, `infra/Caddyfile`, `.env.example`, and runtime source.
5. **External webhook delivery:** `webhook_config.url` on `Oops-We-Did-642277f3-721c` is `null`; live push webhook ingestion from Sarvam could not be tested (polling sync is active).

---

## Companion Deliverables

1. [COMPLETE_ISSUE_REGISTER.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/COMPLETE_ISSUE_REGISTER.md) — All `46` cataloged issues (`P0`–`P4`) with exact `file:line`, root cause, repro, impact, fix, and complexity.
2. [COMPANY_VERIFICATION_MATRIX.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/COMPANY_VERIFICATION_MATRIX.md) — Company-wise matrix across all 26 CRM modules (A–Z) using strict evidence-based statuses.
3. [DATABASE_INTEGRITY_REPORT.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/DATABASE_INTEGRITY_REPORT.md) — Full Atlas inventory, counts, indexes, `explainStats`, duplicates, orphans, and scalability projections.
4. [SECURITY_AUDIT_REPORT.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/SECURITY_AUDIT_REPORT.md) — Auth, RBAC, webhooks, encryption, `npm audit`, privacy, backup permissions, and white-label leakage audit.
5. [PERFORMANCE_AUDIT_REPORT.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/PERFORMANCE_AUDIT_REPORT.md) — Measured latencies, query plans, bundle sizes, memory/RSS, polling intervals, and 5–100 company benchmark.
6. [TEST_COVERAGE_GAPS.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/TEST_COVERAGE_GAPS.md) — Complete inventory of all `38` server test files + `1` client test file and missing E2E/security/concurrency coverage.
7. [DEPLOYMENT_READINESS_REPORT.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/DEPLOYMENT_READINESS_REPORT.md) — Railway/Vercel/Docker readiness, env vars, ephemeral filesystem, localhost refs, and white-label installation audit.
8. [PRIORITIZED_REPAIR_ROADMAP.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/PRIORITIZED_REPAIR_ROADMAP.md) — Sequenced P0→P4 remediation plan with dependencies, verification gates, and approvals needed.
