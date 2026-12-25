# Remaining Issues & Deferred Items Register (Post-Phase 19)

**Date:** `2026-12-24` | All **`P0`** (`2/2`), **`P1`** (`9/10` fixed; `ISSUE-012` architecture deferred), and core **`P2`/`P3`/`P4`** reliability/security fixes across Phases 16–19 are resolved. The items below remain intentionally deferred, require user approval, or depend on external hosting cutover.

| ID | Priority | Status | Description & Next Action |
| --- | --- | --- | --- |
| **`ISSUE-003`** *(live DB sync)* | P1 | **Pending Admin Click** | Code fix complete (`syncInboundRouteAfterDeploymentUpdate` + `reconcileInboundRouting`). Existing live DB `inbound_calling_route` still records `v7` (`ver-d820032a`) vs live Sarvam `v10` (`ver-35bc00ff`). Click **Refresh Routing Status** in Workspace Admin → Calling Numbers → Incoming Call Routing. |
| **`ISSUE-012`** | P1 | **Deferred (Architecture)** | Collection-per-company model (`23` cols / `~140` indexes per company). Safe up to ~15–20 companies on Atlas shared tiers (`500`-collection limit); migrate to shared multi-tenant collections before scaling past ~20 companies. |
| **`ISSUE-015`** *(multi-replica nonce)* | P2 | **Deferred (Scale)** | Static secret & `sarvam-signature`+`sarvam-timestamp` compatible; in-memory nonce cache is single-replica. Add persistent nonce store alongside multi-replica deployment. |
| **`ISSUE-016`** | P2 | **`EXTERNAL BLOCKER`** | Live Sarvam `webhook_config.url` is `null`; configure HTTPS URL after Railway production deploy. |
| **`ISSUE-019`** *(live merge + unique index)* | P2 | **Awaiting Approval** | M2W has `4` duplicate-phone pairs (`DNC_CONFLICT_DNC_WINS` on `+91****6617`). Utility ready (`reviewMergeDuplicateLeads.js`). Review [DUPLICATE_CUSTOMER_REVIEW.md](DUPLICATE_CUSTOMER_REVIEW.md), approve merge, then add partial unique index. |
| **`ISSUE-020`** *(live purge)* | P2 | **Awaiting Approval** | `45/49` expired `workspace_admin_session` rows remain in mixed-purpose `platformrecords` (already rejected at auth time; no TTL index added). Approve running `sessionCleanup.js` if desired. |
| **`ISSUE-021`** *(live drop)* | P2 | **Awaiting Approval** | `23` orphaned `company-pr-sparkz-4aw2__*` collections (`0` CRM docs, `2` stub docs, `133` indexes). See [ORPHANED_COLLECTION_REVIEW.md](ORPHANED_COLLECTION_REVIEW.md). |
| **`ISSUE-031`** *(legacy aliases)* | P3 | **Partial (Backward-Compat)** | Removed personal placeholder (`AuthGate.jsx`) and `/m2w\|bambora/i` script filter (`OutboundCallsPage.jsx`). Legacy compatibility identifiers (`company-m2w`, `X-M2W-*`, `m2w_auth_token`, `m2w-local-db.json`, `scriptEngine.js:78` `suppressLegacyPropertyContent`) intentionally retained so Model A existing installation does not break. |
| **`ISSUE-032`** | P3 | **Partial** | Critical error states surface cleanly on `OverviewPage` & `AgentsPage`; remaining secondary `.catch(() => null)` handlers across other CRM tabs can be incrementally surfaced in future polish. |
| **`ISSUE-034`** | P3 | **Deferred** | Root `platformsettings.sarvamMcpAuth` retains expired `2026-11-29` tokens; active OAuth lives on `acct-oops-almost-target`. |
| **`ISSUE-036`** | P3 | **Awaiting Owner Mapping** | Legacy user `usr-ef80ad2d` (`t***@gmail.com`, `role: "agent"`) has `undefined` `companyAccess`/`companyRoles`/`accountIds`/`sessionVersion`. Do not silently alter permissions; assign explicit workspace membership manually. |
| **`ISSUE-037`** | P3 | **Historical Data** | `72` M2W / `3` PR Sparkz / `2` Oops historical outbound calls lack `scriptVersionId` (pre-tracking; do not fabricate). |
| **`ISSUE-039`** | P4 | **Deferred** | Duplicate greeting-mismatch regex between `CallingScriptTab.jsx` and `companyAgentIdentity.js` (low risk; unify in shared constants package later). |
| **`ISSUE-040`** | P4 | **Deferred** | `isTest` branches remain in several `server/src` modules (replace gradually with DI). |
| **`ISSUE-041`** | P4 | **Deferred** | Large lazy chunks (`BarChart` `~430 KB`, `index` `~423 KB`, `CrmPages` `~252 KB`, `CallsChannelsPages` `~209 KB`). |
| **`ISSUE-042`** | P4 | **Deferred** | Multiple client `setInterval` pollers (can consolidate to shared visibility-aware hook/WS push). |
| **`ISSUE-044`** | P4 | **Deferred** | Native MongoDB `$jsonSchema` validators not applied (`0/118` collections; relies on Mongoose schemas). |
| **`ISSUE-045`** | P4 | **Config Pending** | PR Sparkz, Oops! We Did It, and Almost Done lack `transferPhone` (non-blocking until human transfer is enabled). |
| **`ISSUE-046`** | P4 | **Deferred** | Legacy `workflows/*.json` / `docker-compose.yml` n8n defaults remain documented as optional/legacy while `N8N_ENABLED=false`. |
