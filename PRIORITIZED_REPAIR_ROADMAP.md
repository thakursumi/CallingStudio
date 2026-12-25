# Prioritized Repair Roadmap (P0 → P4)

**Audit Date:** `2026-12-24` | **Status:** Proposal Only — awaiting user approval before implementing any changes.

---

## Phase 1 — Critical Security & Go-Live Blockers (P0, ~1 day)
1. **`ISSUE-001`:** Make `POST /api/webhooks/n8n/callback` fail closed (`503` if `N8N_WEBHOOK_SECRET` unset; `401` if signature or timestamp missing/invalid; add nonce replay check). *Veriify:* add negative security tests.
2. **`ISSUE-002` + `ISSUE-013`:** Upgrade `mongoose` and `mongodb` driver to patched versions; re-run `npm audit`, `npm test`, and read-only Atlas smoke check.

## Phase 2 — Routing Integrity, OAuth Reliability & Auth Fixes (P1, ~2–3 days)
3. **`ISSUE-003`:** Update `inbound_calling_route` atomically inside `deployApprovedVersion()` whenever `deploymentUpdated === true` and provider readback confirms the new `appVersion`; run one-time reconcile so DB reflects live `v10` (`ver-35bc00ff`).
4. **`ISSUE-007`:** Shorten `sharedLineLease` TTL to `90–120s` with background heartbeat extension and `holder`-checked release. *(Dependency for `ISSUE-003`.)*
5. **`ISSUE-005`:** Move `pendingOAuthTransactions` from in-memory `Map` to MongoDB `platformrecords` (sealed `codeVerifier`, atomic one-time consume).
6. **`ISSUE-004`:** Fix Sarvam 24-hour reconnection bug: add refresh mutex, proactive background refresh (`<2h` remaining), and stop wiping `refreshToken`/`accessToken` on transient timeouts/`429`/`5xx`. *(Depends on `ISSUE-005`.)*
7. **`ISSUE-006`:** Fix `requireWorkspaceAdminSession` (`server/src/middleware/auth.js:63`) to pass `customerAccountId` and `isPlatformAdmin`.
8. **`ISSUE-008`:** Enforce required production env vars as fatal startup errors (`MONGODB_URI`, `CLIENT_ORIGIN`, separate `PROVIDER_CREDENTIALS_KEY` & `MASTER_ADMIN_JWT_SECRET`, `PUBLIC_WEBHOOK_BASE_URL`).
9. **`ISSUE-009`:** Configure S3-compatible object storage for recordings (or require mounted Railway persistent volume checked at boot).
10. **`ISSUE-010`:** Restrict local JSON mirrors/backups to `0700`/`0600`, stop mirroring full PII in `mongodb` mode unless opted in, prune old backups, and archive old-cluster mirror.
11. **`ISSUE-011`:** Clarify split Vercel+Railway deploy in `railway.toml`/README (or add optional static `client/dist` serving) and fix hardcoded `localhost:5173` on `GET /` (`ISSUE-029`).

## Phase 3 — Data Integrity, API Hardening & Performance (P2, ~3–4 days)
12. **`ISSUE-014`:** Apply formula-safe CSV escaping to `campaigns.js:12-15`.
13. **`ISSUE-015` + `ISSUE-016`:** Enforce webhook replay timestamp/nonce on `samvaad.js` and configure HTTPS `webhook_config.url` on live Sarvam deployment after Railway cutover.
14. **`ISSUE-017` + `ISSUE-018`:** Paginate `GET /api/customers` and filter `listAppointments({ customerId })`; add MongoDB indexes on `activitylogs.createdAt` and `callevents.status`.
15. **`ISSUE-019` (requires user approval for merge):** Manually review & merge M2W's `4` active duplicate-phone lead pairs, then add partial unique index `{ normalizedPhone: 1 }` where `archived: false`.
16. **`ISSUE-020` + `ISSUE-021` (requires approval for drop):** Add cleanup/TTL for `45` expired `workspace_admin_session` rows; back up & drop `23` orphaned `company-pr-sparkz-4aw2__*` collections.
17. **`ISSUE-022` + `ISSUE-023` + `ISSUE-024`:** Gate/rate-limit `/integrations/samvaad/sync*`, align recording RBAC, add Zod schemas on `PUT /companies/:companyId/profile` & `customerAccount` integration writes, add `workspaceAdminOnly` to `detach-calls`.
18. **`ISSUE-025` + `ISSUE-026`:** Preserve HTTP `429` with `Retry-After` backoff in `sarvam.js`; separate historical outbound call failure events from active sync-queue failures in `/api/health`.

## Phase 4 — Minor Fixes, White-Label & Test Expansion (P3/P4, Ongoing)
19. **`ISSUE-027`, `ISSUE-028`, `ISSUE-030`, `ISSUE-035`, `ISSUE-036`:** Mask 500 errors, trim public `/api/health`, update `.env.example` (+15 vars), protect `/api/admin/database/*`, explicitly migrate legacy user `usr-ef80ad2d`.
20. **`ISSUE-031`, `ISSUE-032`, `ISSUE-033`:** Remove `/m2w|bambora/i` hardcode & personal placeholder, add `AbortController` to `OutboundCallsPage.jsx` & `AgentsPage.jsx`, replace silent catches with visible error states.
21. **`ISSUE-038`–`ISSUE-046`:** Prune `7` dead agent components (`3.5K+` lines), deduplicate greeting-mismatch regex, split `BarChart`/`CrmPages`/`CallsChannelsPages`, add Playwright E2E + React unit tests, configure `maxPoolSize`/`socketTimeoutMS` via env, and plan shared-collection multi-tenant schema (`ISSUE-012`) before exceeding ~20 companies on Atlas shared tiers.

## Actions Requiring Explicit Approval Before Execution
- Merging M2W's `4` duplicate-phone lead pairs (`ISSUE-019`).
- Dropping `23` orphaned `company-pr-sparkz-4aw2__*` collections (`ISSUE-021`).
- Setting `webhook_config.url` on live Sarvam deployment `Oops-We-Did-642277f3-721c` (`ISSUE-016`).
- Running any paid live call verification across M2W Realty, PR Sparkz, Oops! We Did It, and Almost Done.
- Re-running the interactive live browser audit once subagent/API quota is available.
