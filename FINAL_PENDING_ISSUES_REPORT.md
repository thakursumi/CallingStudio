# Final Pending Issues & Repair Report (Phase 22)

**Date:** `2026-12-24`
**Project:** AI Calling Studio — Multi-Company White-Label Voice CRM
**Scope:** Strictly the limited approved repairs following [FINAL_LOCAL_ACCEPTANCE_REPORT.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/FINAL_LOCAL_ACCEPTANCE_REPORT.md) (Phase 21). **Zero** paid calls placed, **zero** hosting purchased or deployed, **zero** live provider webhook changes, **zero** real DB records deleted/merged/moved, **zero** encryption keys regenerated.

---

## Executive Summary

| # | Approved Item | Status | Summary |
| --- | --- | --- | --- |
| 1 | Incoming routing reconciliation (`v7 → v10`) | **`PASS`** *(subsequently switched by owner)* | Reconciled MongoDB `inbound_calling_route` `rev 4` (`v7 → v10`, M2W Realty) with live Sarvam readback. Owner then switched live incoming routing via UI (`rev 5`, `11:50:59Z`) to **Oops! We Did It (`v3`)** — left untouched. |
| 2 | CRM statistics inconsistencies (4 items) | **`PASS`** | Fixed Overview campaign chart (`0 → 4` completed), `Caller 0341` interest mismatch, `Appointments` `Overdue` (`8 → 3`), and `/companies` `Create the AI agent draft` checklist (`Needs review` → green Complete, `1 published script version available`). |
| 3 | Minor UI & label polish | **`PASS`** *(minor notes listed)* | IST transcript timestamps, human-readable call enums, duplicate `Calendar View` removed, Recordings pagination, `390px` `All Follow-ups →` wrap, `Appointment` pipeline labels, capitalized Support options, `My Companies` card button alignment. |
| 4 | Historical cross-company records (read-only) | **`PASS`** *(audit complete)* | Found exactly **`8`** shared `interactionId` pairs (all `2026-11-27`/`28` on retired app `M2w-real-es-1ca006c2-df81`). **`0`** cross-company duplicates on `2026-12-22+`. Zero records altered. |
| 5 | Admin authentication | **Automated `PASS` / Manual `NOT TESTED`** | `ALLOW_DEV_AUTH=true` locally; password/lock tests pass and `Unlock Workspace Admin` gate works. Owner manual password login & unlock verification requested. |
| 6 | Sarvam OAuth refresh | **Ready / 24h cycle `NOT TESTED`** | `acct-oops-almost-target` connected, expires `2026-12-25T06:10:03.028Z`, refresh token present. Live wall-clock proactive refresh cycle not yet exercised. |
| 7 | Final regression, package & Git checkpoint | **`PASS`** | `213/213` server tests, `1/1` client test, `4/4` workflow checks, `vite build` `4.33s`, `npm audit` `0` vulns, browser `/companies` verified, tarball rebuilt (`1.2M`, clean), Git checkpoint saved (`155` lines, zero secrets). |
| 8 | Free hosting plan (Cloudflare + Oracle VM) | **`PASS`** *(plan only)* | Added [DEPLOYMENT_ORACLE_CLOUDFLARE.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/DEPLOYMENT_ORACLE_CLOUDFLARE.md) and [client/public/_redirects](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/public/_redirects). Preserved `railway.toml` and `client/vercel.json`. No deployment run. |

---

## 1. Incoming Routing Reconciliation

1. **Approved MongoDB pointer reconciliation (`rev 4`, `2026-12-24T11:49:50.474Z`):**
   - Live readback of deployment `Oops-We-Did-642277f3-721c` confirmed `appId: "Oops-We-Did-42f53e52-3eee"`, `appVersion: 10`, `isPhoneMatched: true`, `deploymentStatus: "active"`.
   - Executed `reconcileInboundRouting()` — updated MongoDB `inbound_calling_route` (`phone:+917965864612`) from `ver-d820032a` (`v7`) → **`ver-35bc00ff` (`v10`)** (`routingStatus: "active_default"`, `blockerCodes: []` across all 4 companies). No Sarvam mutation, no script republish, no calling number change.
2. **Subsequent live switch by owner (`rev 5`, `2026-12-24T11:50:59.903Z`):**
   - Owner (`thakursumit498@gmail.com`) switched incoming routing through the UI from `M2W Realty` (`v10`) to **`Oops! We Did It` (`company-oops-we-did-it-2f99dd6d`, `ver-a7400d25`, `verifiedAppVersion: 3`, `status: "verified"`)**, recording `previousDefaultCompanyId: "company-m2w"` and `previousAppVersion: 10`.
   - **Left completely untouched** as the owner's explicit action.
3. **Informational observation (no mutation made):**
   - `platformrecords` (`acct-oops-almost-target`) currently shows `voiceConfiguration.appVersion: 3` and `inbound_calling_route.verifiedAppVersion: 3`, while cached `sarvamVoiceStatus.appVersion` still shows `10` (`verifiedAt: "2026-12-24T11:49:49.374Z"`, 70 seconds before the owner's switch, though `lastProviderReconciliationAt` updated at `12:00:22.791Z`). Triggering a live read-only status refresh updates that cached field when needed.

---

## 2. CRM Statistics Inconsistencies (Fixed & Browser-Verified)

| Issue | Root Cause | Change | Verified Result |
| --- | --- | --- | --- |
| Overview campaign chart `0` completed vs `/campaigns` `4` completed | `campaignPerformance` ignored persisted `camp.stats` when not filtering by date-derived calls. | [store.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/store.js#L3787-L3812) reconciles `camp.stats.completed`/`failed`/`hotLeads` when `!deriveFromFilteredCalls`. | Overview shows **`4` completed** for `Testing` (Chrome verified). |
| `PR Sparkz` `Caller 0341` (`27 Nov 02:39 pm`) interest mismatch | `renderCustomerInterestBadge` fell back differently than Call History. | [OutboundCallsPage.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/calls/OutboundCallsPage.jsx#L96-L116) prefers server `call.callInterest`/`call.callInterestLabel`. | Consistent **`Follow-up Required`** on both `Make a Call` and `Call History` (Chrome verified). |
| `/companies` `Create the AI agent draft` showing `Needs review` despite verified published script (plus crash when `isLive: false`) | (1) `OnboardingChecklist` referenced missing `hasSharedAccountRoute` (hidden while M2W was `isLive: true`, surfaced immediately after switch to Oops!). (2) `registry.getUsage()` omitted `agentscriptversions`. | [companies.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/companies.js#L425-L456) adds `scriptVersions` and `publishedScriptVersions` to `getUsage()`; [MyCompaniesPage.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/MyCompaniesPage.jsx#L57-L84) defines `hasSharedAccountRoute` and checks `usage.scriptVersions`/`publishedScriptVersions`. | Zero crash; M2W shows **green Complete: `1 published script version available (10 total)`** (`3 of 6 complete`, Chrome verified). *(Note: `store.js:832` caps `MAX_LIST_LIMITS.scriptVersions = 10`, so `10` reflects the 10 newest of `16` Atlas docs; the older retired `v40` doc falls outside the cap.)* |
| `Appointments` `Overdue` inflated (`8`) | Unconfirmed requests fell back to `createdAt` when computing overdue state. | [AppointmentsPage.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/crm/AppointmentsPage.jsx#L241-L245) checks explicit `confirmedDateIso \|\| requestedDateIso \|\| resolvedDateIso`. | **`Overdue` dropped `8 → 3`** (`Today (0)`, `Overdue (3)`, `Upcoming Confirmed (0)`, `Awaiting Confirmation (7)`, `Completed (1)`, `Cancelled (0)`, `All (9)`, Chrome verified). |

---

## 3. Minor UI & Label Polish

### Completed & Browser-Verified
- **Transcript timestamps → IST:** [CallHistoryDrawer.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/calls/CallHistoryDrawer.jsx#L557) & [CallTranscriptTab.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/calls/CallTranscriptTab.jsx#L223) (`27 NOV 2026, 02:50 PM`).
- **Call enums & mobile pill casing:** [RecentCallsTable.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/components/dashboard/RecentCallsTable.jsx) maps `UNKNOWN` / `NOT_YET_CONTACTED` via `OUTCOME_LABELS` (`Not Classified`, `Not Yet Contacted`, etc.) and capitalizes mobile pills.
- **Duplicate `Calendar View` button removed:** [FollowupsPage.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/crm/FollowupsPage.jsx#L470-L482).
- **Recordings pagination label:** [RecordingsTabView.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/calls/RecordingsTabView.jsx#L286) (`of 141 recordings · Showing 1–10`).
- **Mobile wrap at `390×844`:** [NeedsAttentionSection.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/components/dashboard/NeedsAttentionSection.jsx#L89) adds `whitespace-nowrap shrink-0` to `All Follow-ups →`.
- **Legacy real-estate pipeline labels removed:** [LeadPipelineView.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/crm/LeadPipelineView.jsx#L11-L12) (`Appointment Scheduled`, `Appointment Completed`).
- **Lowercase Support `<select>` labels:** [WorkspaceSupportPage.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/operations/WorkspaceSupportPage.jsx#L72).
- **`My Companies` card button alignment:** All 4 cards render buttons on a single horizontal row (no wrapping/clipping).

### Remaining Non-Blocking Minor Visual Notes
- `/leads` Pipeline cards still show raw enum tags (`NEEDS_HUMAN`, `DO_NOT_CALL`, `WARM`, `COLD`) alongside `High priority`.
- `/calls?tab=recordings` deep link briefly flashes `0` pills while loading; `Almost Done` `/calls` `Outgoing Calls 6` pill briefly shows `1` stale row before settling.
- React StrictMode triggers benign duplicate initial GET requests (`200` + `304`, zero HTTP `>= 400` errors).
- `/companies` checklist minor wording: Step 3 still says `"Create the AI agent draft"` when complete with a published version; Steps 2 and 4 show instructional hints rather than explicit `0 confirmed` / `Not tested yet`; the `✓ Default` button sits beneath `Default workspace: Not selected`.
- DevTools reports benign `A form field element should have an id or name attribute (count: 2)` accessibility notices.

---

## 4. Historical Cross-Company Records (Read-Only Forensic Result)

Read-only comparison across all `M2W Realty` and `PR Sparkz` call records found **exactly `8` shared `interactionId` pairs** — **all from `2026-11-27` and `2026-11-28`**, **all on retired app `M2w-real-es-1ca006c2-df81`** (`v57`/`v59`). No records were deleted, merged, moved, or rewritten.

| `interactionId` | Started (UTC) | Dir | App / Ver | M2W `callId` | PR Sparkz `callId` | Observed Greeting |
| --- | --- | --- | --- | --- | --- | --- |
| `20261127/0a76139a-14:38:05-aw183d01` | `2026-11-27T09:08:05Z` | out | `M2w-real-es-1ca006c2-df81` `v57` | `out-f139ed0c-6` | `out-70152696-2` | `Vidhi, PR Sparkz` |
| `20261127/30144248-14:39:18-aw176a0e` | `2026-11-27T09:09:18Z` | out | `M2w-real-es-1ca006c2-df81` `v57` | `out-ec7f6d21-3` | `out-f81e2c14-3` | `Vidhi, PR Sparkz` |
| `20261127/0a76139a-14:45:22-aw106603` | `2026-11-27T09:15:22Z` | out | `M2w-real-es-1ca006c2-df81` `v57` | `out-8dcb6823-d` | `out-0368d938-7` | `Vidhi, PR Sparkz` |
| `20261127/0a76139a-14:50:24-aw1c5908` | `2026-11-27T09:20:24Z` | in | `M2w-real-es-1ca006c2-df81` `v57` | `samvaad-5ce307c5-0` | `samvaad-36007fff-7` | `PR Sparkz` / `Vidhi` *(divergent outcome labels)* |
| `20261127/0a76139a-15:24:33-aw1da7fb` | `2026-11-27T09:54:33Z` | in | `M2w-real-es-1ca006c2-df81` `v59` | `samvaad-26cb0433-a` | `samvaad-a842aef9-4` | `Sumit` / `Vidhi` |
| `20261127/30144248-15:28:20-aw1a610f` | `2026-11-27T09:58:20Z` | in | `M2w-real-es-1ca006c2-df81` `v59` | `samvaad-66306d38-5` | `samvaad-63af0484-d` | `Sumit` / `Vidhi` |
| `20261127/0a76139a-15:30:05-aw1c9223` | `2026-11-27T10:00:05Z` | in | `M2w-real-es-1ca006c2-df81` `v59` | `samvaad-7465c86f-0` | `samvaad-3bddde76-a` | `Sumit` / `Vidhi` |
| `20261128/30144248-10:41:14-aw1bd1d9` | `2026-11-28T05:11:14Z` | in | `M2w-real-es-1ca006c2-df81` `v59` | `samvaad-45abe8b4-d` | `samvaad-b80efce5-1` | `Sumit` / `Vidhi` *(profane caller line omitted)* |

- **Current isolation status (`2026-12-22+`):** **`0` cross-company duplicates**. Verified recent calls stay strictly scoped (`out-5d5b4666-2`, `samvaad-3238abe0-e`, `samvaad-890f4827-1`, `samvaad-16bd8eed-9` on `company-m2w`; `out-8cfba4ab-e` `v8` on `company-pr-sparkz-oqdf`).
- **Verdict:** Historical pre-repair artifact from the retired shared app, **not** an active isolation vulnerability. Presented above for manual administrator review (do not auto-delete or reassign).

---

## 5. Admin Authentication & 6. Sarvam OAuth Refresh

### Admin Authentication
- Local `server/.env` contains `ALLOW_DEV_AUTH=true` (`N8N_ENABLED=false`).
- Automated tests (`masterAdmin.test.js`, `phase17Reliability.test.js`, `productionGoLive.test.js`) verify password verification, `requireWorkspaceAdminSession`, and fail-closed production env checks.
- UI `Unlock Workspace Admin` lock was respected (never bypassed).
- **`NOT TESTED` — Action for owner:** Perform one manual real password sign-in (with `ALLOW_DEV_AUTH=false` or incognito logout/login) and unlock `Workspace Admin` / `AI Assistant` with the real account password.

### Sarvam OAuth Refresh
- Active shared account **`acct-oops-almost-target`** (`platformrecords`, `rev 1825`):
  - `status: "connected"`, `authMethod: "sarvam_oauth_pkce"`, `obtainedAt: "2026-12-24T06:10:05.028Z"`, **`expiresAt: "2026-12-25T06:10:03.028Z"`**, `refreshToken`: present *(redacted)*, `lastVerifiedAt: "2026-12-24T10:17:48.380Z"`, `lastError: ""`.
  - Unused legacy record `acct-legacy-owner` (`rev 14`, `obtainedAt: "2026-12-24T06:07:29.037Z"`, `lastError: "This operation was aborted"`) remains in `platformrecords`; all 4 active companies map to `acct-oops-almost-target`.
- **`NOT TESTED`:** Real 24-hour wall-clock proactive OAuth refresh rotation (expected ~`2026-12-25T04:10Z` when `<2h` remains). Mocked mutex/transient/revoked tests pass.

---

## 7. Final Regression, All 4 Companies, Release Package & Git Checkpoint

### Live MongoDB Script & Routing State (All 4 Companies)

| Company | `companyId` | Script Versions (Atlas) | Published Provider Version(s) (Shared App `Oops-We-Did-42f53e52-3eee`) | Live Incoming Role |
| --- | --- | ---: | --- | --- |
| **M2W Realty** | `company-m2w` | `16` *(UI shows newest `10`)* | **`v10`** (`ver-35bc00ff`, `live`) *(legacy `v40` on retired app retained)* | Shared outbound *(prev. default `v10`)* |
| **PR Sparkz** | `company-pr-sparkz-oqdf` | `7` | **`v8`** (`ver-73162c5a`, `live`) | Shared outbound |
| **Oops! We Did It** | `company-oops-we-did-it-2f99dd6d` | `2` | **`v3`** (`ver-a7400d25`, `live`) + `v5` (`ver-83ea1db9`, `committed`) | **`Incoming Active` (`rev 5`, `v3`)** |
| **Almost Done** | `company-almost-done-e8e2cb98` | `2` | **`v4`** (`ver-7a97aff3`, `live`) + `v6` (`ver-42301d33`, `committed`) | Shared outbound |

### Automated Checks (Post-Final Edit)
- `npm run check` — **`PASS`** (`exit 0`)
- `npm run check:workflow` — **`PASS`** (`4/4` workflow specs OK)
- `npm test` — **`PASS`** (`213/213` passed, `0` failed, `0` cancelled, `0` skipped, `20.01s`)
- `node --test client/test/api.test.js` — **`PASS`** (`1/1` passed, `106.8ms`)
- `npm run build` — **`PASS`** (`vite build`, `4.33s`)
- `npm audit --omit=dev` — **`PASS`** (`found 0 vulnerabilities`)
- Live `/api/health` — `ok: true`, `dbMode: "mongodb"`, `dbVerified: true`, `n8nEnabled: false`, `n8nMode: "native_backend"`, `syncFailedEventsCount: 0`, `historicalCallFailuresCount: 1`, `providerVerified: true`, `telephonyReady: true`, `liveCallingReady: true`.
- Chrome verification on `/companies` (`M2W Realty`) — **`PASS`**: `Create the AI agent draft` green Complete (`1 published script version available (10 total)`), `GET /api/companies/company-m2w/usage` → `200`/`304`, `0` console errors, `0` HTTP `>= 400`.

### White-Label Release Package & Git Checkpoint
- **Release tarball rebuilt:** `release/ai-calling-studio-whitelabel.tar.gz` (**`1.2M`**, gitignored) — verified **clean** of `.env`, `server/data`, `node_modules`, `client/dist`, `recordings`, and `backups`; verified **contains** `DEPLOYMENT_ORACLE_CLOUDFLARE.md`, `client/public/_redirects`, `client/src/pages/MyCompaniesPage.jsx`, and `server/src/db/companies.js`.
- **Git checkpoint:** Saved `server/data/backups/phase21-checkpoint-2026-12-24/final-git-status.txt` (`155` lines, `chmod 600`). Only `.env.example` matches `env` (zero `.env`, `server/data/`, `release/`, `recordings/`, or `.pem`/`.key` files in `git status --short`).

---

## 8. Free Hosting Deployment Plan (Not Deployed)

- Created **[DEPLOYMENT_ORACLE_CLOUDFLARE.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/DEPLOYMENT_ORACLE_CLOUDFLARE.md)** and **[client/public/_redirects](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/public/_redirects)** (`/* /index.html 200`):
  - **Frontend:** Cloudflare Pages (`client/`, `npm run build` → `dist`, `VITE_API_BASE_URL=https://api.<yourdomain>`).
  - **Backend:** Oracle Cloud Always Free VM (standard Node.js/Express behind Caddy auto-HTTPS + WebSocket proxy, `systemd`, **no** Cloudflare Workers rewrite).
  - **Database:** Existing MongoDB Atlas (allowlist VM static IPv4 only).
  - **Post-call workflow:** Native Express (`N8N_ENABLED=false`).
  - **Recordings:** Persistent VM volume (`/var/lib/calling-studio/recordings`, `0700`/`0600`).
- Preserved [railway.toml](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/railway.toml) and `client/vercel.json` untouched as alternatives.

---

## 9. Remaining Pending, Deferred, Approval-Gated & Untested Items

### Local Environment Secrets to Configure on Oracle VM / Railway (Missing Locally in `server/.env`)
- `PROVIDER_CREDENTIALS_KEY` — **MISSING** locally (required in production unless migrating with temporary `ALLOW_LEGACY_JWT_CREDENTIAL_KEY=true`).
- `MASTER_ADMIN_JWT_SECRET` — **MISSING** locally (required in production).
- `ADMIN_SETUP_TOKEN` — **MISSING** locally (required for fresh white-label installations).
- `ENABLE_LOCAL_MONGO_MIRROR` — unset locally (set `false` in production).
- `ALLOW_DEV_AUTH` — currently `true` locally (**must** be `false` / omitted in production).

### Untested Flows Requiring Owner Approval / Live Window
- **Manual real password login & Workspace Admin unlock** (`ALLOW_DEV_AUTH=false` or logout/login with real password).
- **Live 24-hour Sarvam OAuth proactive refresh cycle** (next window ~`2026-12-25T04:10Z` UTC).
- **Live paid outbound & inbound switch acceptance calls** for all 4 companies (`M2W Realty v10`, `PR Sparkz v8`, `Oops! We Did It v3`, `Almost Done v4`) — awaiting owner approval and authorized test phone number.
- **Oracle Cloud VM + Cloudflare Pages deployment** & live HTTPS cutover.
- **Clean Atlas test cluster installation smoke test** (local empty DB + fresh `npm ci` previously passed in Phase 21).

### Deferred / Approval-Gated Issues from [REMAINING_ISSUES_REGISTER.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/REMAINING_ISSUES_REGISTER.md)
- **`ISSUE-016` (External Blocker):** Live Sarvam `webhook_config.url` is `null` — configure HTTPS webhook URLs only after backend `/ready` returns `200`.
- **`ISSUE-019` (Awaiting Approval):** `4` duplicate-phone pairs in M2W Realty (`reviewMergeDuplicateLeads.js` ready).
- **`ISSUE-020` (Awaiting Approval):** `45/49` expired `workspace_admin_session` rows in `platformrecords` (`sessionCleanup.js` ready).
- **`ISSUE-021` (Awaiting Approval):** `23` orphaned `company-pr-sparkz-4aw2__*` collections (`0` CRM docs, `133` indexes).
- **`ISSUE-036` (Awaiting Owner Mapping):** Legacy user `usr-ef80ad2d` missing explicit workspace membership/account fields.
- **`ISSUE-012` / `ISSUE-015` / `ISSUE-031` / `ISSUE-032` / `ISSUE-034` / `ISSUE-037` / `ISSUE-039`–`042` / `ISSUE-044`–`046`:** Architectural/scale/historical/polish items intentionally deferred as documented in `REMAINING_ISSUES_REGISTER.md`.
- **Dependency license review:** Review `sarvamai@1.1.18` license terms prior to commercial client redistribution.
- **Historical cross-company review:** The `8` Nov 27–28 `M2w-real-es-1ca006c2-df81` calls listed in Section 4 await administrator review (preserved untouched).
- **Optional cleanup note:** Unused `acct-legacy-owner` record in `platformrecords` and stale cached `sarvamVoiceStatus.appVersion: 10` on `acct-oops-almost-target` (refresh status when convenient).
