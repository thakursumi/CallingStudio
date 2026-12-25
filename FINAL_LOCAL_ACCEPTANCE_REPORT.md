# Final Local Acceptance Report (Phase 21)

**Date:** `2026-12-24`
**Local Servers Verified:** Backend API (`:4000`, PID `1231`) + Vite Frontend (`:5173`, PID `98427`)
**Strict Scope:** Local verification & stabilization only — **zero** deployments, **zero** paid calls placed, **zero** live incoming route mutations, **zero** CRM record deletions/merges/drops.

---

## 1. Critical Runtime Bugs Caught & Fixed During Interactive Browser Testing

| # | Bug Found in Browser | Root Cause & File | Fix Applied | Re-Test Status |
| --- | --- | --- | --- | --- |
| 1 | **`P0` Crash on `/leads` (`Customers & Leads`)** | `ReferenceError: defaultProject is not defined` inside [LeadAddEditModal.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/crm/LeadAddEditModal.jsx#L70) (renamed prop `defaultService` missed on line `70`). Wiped out app shell via `PageErrorBoundary`. | Changed `makeEmptyForm(defaultProject)` → `makeEmptyForm(defaultService)` (backed up to `server/data/backups/phase21-checkpoint-2026-12-24/`). | **`PASS`** (all 4 companies + Add Customer modal verified in Chrome) |
| 2 | **`P0` Crash on `Open Customer Profile`** | Rules of Hooks violation in [LeadProfileDrawer.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/crm/LeadProfileDrawer.jsx#L174-L185): `useEffect` executed conditionally below `if (!open) return null;`. | Moved `appointmentTypes` and `useEffect` above `if (!open) return null;` with stable `appointmentTypesKey` dependency (backed up). | **`PASS`** (`Manan` drawer + Overview, Call History `29`, Notes, Activity Timeline tabs verified in Chrome) |

---

## 2. Git Checkpoint & Secret Hygiene

- `git status --short`: **`CLEAN`** of secrets, `.env` files (only `.env.example` modified), `server/data/`, backups, recordings, `.wav`/`.mp3`, and `release/` tarballs.
- Recoverable metadata checkpoint saved to `server/data/backups/phase21-checkpoint-2026-12-24/` (`0700`/`0600`): `git-status.txt`, `git-diff-stat.txt`, `LeadAddEditModal.jsx`, `LeadProfileDrawer.jsx`.
- No `git add .`, no commit forced over user changes, no push.

---

## 3. Complete Interactive Browser Walkthrough (`http://localhost:5173`)

| Page / Flow | Status | Observed Result |
| --- | --- | --- |
| Auth / Dev Session & Branding | **`PASS`** | Loaded directly into dashboard (`Calling Studio` / `AI voice workspace`); shared calling number `+9179****4612` (`Calling ready`). |
| Overview (`/`) | **`PASS`** | KPI cards, charts, funnel, Needs Your Attention, AI assistant card, Recent calls rendered cleanly. |
| My Companies (`/companies`) | **`PASS`** | All `4` companies shown (`4` active, `0` pending). |
| Make a Call (`/outbound`) | **`PASS`** | Script selector, assistant card, transfer state, and Recent Outgoing Calls rendered; `Start AI Call` disabled when phone empty. *(No call placed.)* |
| Call History (`/calls`) | **`PASS`** | Summary cards, filters, pagination, `Recordings` tab, Call Details drawer (`Overview`, `Recording`, `Transcript`). |
| Customers & Leads (`/leads`) | **`PASS`** *(after 2 P0 fixes!)* | Pipeline toggle, Table view, `Add Customer` modal (canceled), and `LeadProfileDrawer` tabs all clean across all 4 companies. |
| Campaigns (`/campaigns`) | **`PASS`** | `Testing` campaign (Paused, `10` eligible, `4` completed), queue monitor (`Worker active`, `Provider status: Verified`). |
| Follow-ups (`/followups`) | **`PASS`** | `14` total (`Completed 3`, `Unscheduled 11`, `Senior Exec 8`, `Needs Attention 8`), filters & pagination. |
| Appointments (`/appointments`) | **`PASS`** | `All (9)`, `Overdue (8)`, `Awaiting Confirmation (7)`, `Completed (1)` with source-call links. |
| Reports / Analytics (`/analytics`) | **`PASS`** | Tabs & KPIs consistent with Overview (`163` calls, `87%`, `38s`, `18` interested, `3` hot, `1` confirmed appt on M2W). |
| AI Assistant (`/agents`) & Workspace Admin (`/workspace-admin`) | **LOCKED (Expected)** | Properly gated by password re-auth prompt (`Unlock Workspace Admin`). No password attempted. |
| Help & Support (`/support`) & My Profile (`/settings`) | **`PASS`** | Rendered cleanly; zero mutations submitted. |
| Mobile viewport (`390×844` Overview) | **`PASS`** | Visually clean, no horizontal clipping/overflow; minor 3-line wrap on `All Follow-ups →`. |
| Console errors (final state) | **`PASS`** | **Zero** runtime console errors (only non-blocking DevTools form `id`/`name` accessibility notices). |
| Failed HTTP requests (`>= 400`) | **`PASS`** | **Zero** HTTP 4xx/5xx responses across entire walkthrough & re-tests (transient `net::ERR_ABORTED` on duplicate initial GETs retried immediately with `200`). |

### Company-by-Company Live UI Switching Verification (Zero Stale Data)

| Company | Assistant / Voice / Published Script | Overview Calls (In / Out) | Call History | Make a Call Outgoing | `/leads` Total |
| --- | --- | --- | --- | --- | ---: |
| **M2W Realty** *(Incoming Active)* | `Priya` / `simran_enhi_customer` / **`v10`** / Transfer `Enabled` | `163` (`89` / `74`) | `163` | `74` | `504` |
| **PR Sparkz** | `Vidhi` / `priya` / **`v8`** / Transfer `Disabled` | `11` (`7` / `4`) | `11` | `4` | `2` |
| **Oops! We Did It** | `Priya` / `simran_enhi_customer` / **`v3`** / Transfer `Disabled` | `22` (`9` / `13`) | `22` | `13` | `1` |
| **Almost Done** | `Vidhi` / `simran_enhi_customer` / **`v4`** / Transfer `Disabled` | `7` (`1` / `6`) | `7` | `6` | `1` |

*(Note: Atlas raw `callrecords` counts `164` for M2W vs `163` telecom calls in UI because `1` non-telecom/test call is excluded from telecom KPIs.)*

---

## 4. Incoming Routing Reconciliation (Awaiting Owner Approval)

Fresh read-only verification at `2026-12-24T11:32:19.384Z`:
- **Live Sarvam deployment (`Oops-We-Did-642277f3-721c`):** `ok: true`, `verified: true`, `appId: "Oops-We-Did-42f53e52-3eee"`, **`appVersion: 10`**, `deploymentStatus: "active"`, `isPhoneMatched: true`, `outboundReady: true`, `webhookUrl: null`.
- **MongoDB `inbound_calling_route` (`phone:+917965864612`):** `defaultCompanyId: "company-m2w"` (**M2W Realty**), `scriptVersionId: "ver-d820032a"`, `scriptNumber: 49`, **`verifiedAppVersion: 7`**, `lastVerifiedAt: "2026-12-24T09:42:49.939Z"`.
- **Result from `getInboundRoutingStatus()`:** M2W Realty reports **`routingStatus: "verification_required"`** (`PR Sparkz`, `Oops! We Did It`, and `Almost Done` report `not_default`, `eligibleToActivate: true`, `blockerCodes: []`).
- **Action requested (NO mutation executed yet):** Approve running the existing read-only `reconcileInboundRouting()` / clicking **Refresh Routing Status** in **Workspace Admin → Calling Numbers → Incoming Call Routing** to update **only the MongoDB pointer** from `ver-d820032a` (`v7`) → `ver-35bc00ff` (`v10`), keeping live Sarvam deployment, scripts, and incoming company (`M2W Realty`) unchanged.

---

## 5. Native Backend Workflow & Sarvam OAuth Refresh Verification

| Check | Status | Evidence |
| --- | --- | --- |
| `N8N_ENABLED=false` (native backend active) | **`PASS`** | Confirmed in live readback (`n8nEnabled: false`) + `auditRepairRegressions.test.js`, `samvaad.test.js`, `inboundRouting.test.js` (**`35/35` passed**, `2.81s`). |
| Current OAuth token status (`acct-oops-almost-target`) | **`PASS`** | `connected: true`, `status: "connected"`, `isExpired: false`, **`expiresAt: "2026-12-25T06:10:03.028Z"`**, `hasRefreshToken: true`, `refreshStatus: "ready"`, `lastRefreshedAt: ""`, `lastRefreshError: ""`. |
| Real 24-hour wall-clock Sarvam token refresh cycle | **`NOT TESTED`** | Proactive scheduler triggers when `<2h` remains (~`2026-12-25T04:10Z`); mocked concurrent/transient/revoked tests pass. |

---

## 6. Clean White-Label Package (`npm ci`, Zero Symlinks)

Rebuilt after **both** P0 UI fixes (`release/ai-calling-studio-whitelabel.tar.gz`, **`1.2M`**, gitignored):
- **Prior clean extraction with fresh `npm ci` (`297` packages in `5s`, no symlinked `node_modules`):** **`PASS`**
  - `PROD_ENV_FAIL_CLOSED: true` (`6` missing required prod env errors)
  - `outboundReady: false`, `liveCallingReady: false`, `defaultBrand: "Calling Studio"`
  - `hasUsersBeforeSetup: false`, `setupRequiresToken: true`, `badSetupStatus: 400`, `okSetupStatus: 201`
  - `initialLeads: 0`, `initialCalls: 0`, `newCompanyStatus: 201`
  - `vite build`: **`2.98s`** (`0` errors)
- **Repackaged tarball after `LeadAddEditModal.jsx` + `LeadProfileDrawer.jsx` fixes:** **`PASS`** (`1.2M`; separate clean Atlas test cluster **`NOT TESTED`** — isolated local DB used).

---

## 7. Live Call Acceptance Matrix (Requires Approval + Test Destination)

| Company | Published Version | Read-Only Readiness | Live Outbound Call | Live Inbound Switch Test |
| --- | --- | --- | --- | --- |
| **M2W Realty** | `v10` (`ver-35bc00ff`) | **`PASS`** *(DB pointer `v7` pending reconcile)* | **`NOT TESTED`** *(awaiting approval & number)* | **`NOT TESTED`** *(awaiting approval)* |
| **PR Sparkz** | `v8` (`ver-73162c5a`) | **`PASS`** | **`NOT TESTED`** *(awaiting approval & number)* | **`NOT TESTED`** *(awaiting approval)* |
| **Oops! We Did It** | `v3` (`ver-a7400d25`) | **`PASS`** | **`NOT TESTED`** *(awaiting approval & number)* | **`NOT TESTED`** *(awaiting approval)* |
| **Almost Done** | `v4` (`ver-7a97aff3`) | **`PASS`** | **`NOT TESTED`** *(awaiting approval & number)* | **`NOT TESTED`** *(awaiting approval)* |

---

## 8. Remaining Non-Critical UI / Historical Data Items Observed in Browser

1. **Historical cross-attribution records (Nov 27–28, pre-repair):** One M2W call (`चौर्य`, Nov 27 `02:50 pm`) contains a PR Sparkz/Vidhi greeting, and several Nov 27–28 calls appear in both M2W & PR Sparkz with differing labels/names. **Preserved untouched** (historical audit records; never delete/move without approval).
2. **Minor UI/label polish (non-blocking):**
   - `Call Details` Transcript tab prints raw ISO UTC timestamps instead of IST.
   - `Overview` Recent calls table shows raw `UNKNOWN` / `NOT_YET_CONTACTED` enums; mobile status pills lowercase; `All Follow-ups →` wraps 3 lines at `390px`.
   - `Follow-ups` shows two `Calendar View` buttons; `Recordings` pagination reads `Show [10] of 141 recordings`; `My Companies` `Archive` button wraps on 3 cards; `Help & Support` categories are lowercase; `Overview` campaign chart shows `0` completed while `/campaigns` shows `4`; `M2W` checklist says `AI agent draft: Needs review` despite `Published · v10`; `Pipeline` uses legacy column labels `Legacy Site Visit Scheduled/Completed`; `PR Sparkz` `Caller 0341` shows `Follow-up Required` in Call History vs `Not Interested` in Outgoing Recent Calls; `Appointments` shows overlapping tab totals & test record `Caller (m2w-verified)`.
   - Transient duplicate initial GET requests (`net::ERR_ABORTED`, retried immediately with `200`).
3. **External / deployment prerequisites:** Separate `PROVIDER_CREDENTIALS_KEY` & `MASTER_ADMIN_JWT_SECRET` (missing locally in `server/.env`), Railway service + persistent volume (`/app/data`), Vercel deploy, Atlas egress allowlisting, live Sarvam `webhook_config.url` (`ISSUE-016`), and `sarvamai@1.1.18` license review.

---

## 9. Final Automated Test & Build Results (Post-P0 Fixes)

- `npm run build` — **`PASS`** (`2.95s`)
- `npm run check` — **`PASS`** (`exit 0`)
- `npm test` — **`PASS`** (`213/213` passed, `0` failed, `0` skipped, `22.17s` — ran after `LeadAddEditModal.jsx` fix; no server files changed in `LeadProfileDrawer.jsx` fix)
- `node --test client/test/api.test.js` — **`PASS`** (`1/1` passed, `101.7ms`)
- `node --test server/test/auditRepairRegressions.test.js server/test/samvaad.test.js server/test/inboundRouting.test.js` — **`PASS`** (`35/35` passed, `2.81s`)
- `npm audit` — **`PASS`** (`0 vulnerabilities`)

## 10. Exact Files Modified in Phase 21
- [client/src/pages/crm/LeadAddEditModal.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/crm/LeadAddEditModal.jsx#L70) (`defaultProject` → `defaultService`)
- [client/src/pages/crm/LeadProfileDrawer.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/crm/LeadProfileDrawer.jsx#L174-L185) (moved `useEffect` above early `return null`)
- `release/ai-calling-studio-whitelabel.tar.gz` (rebuilt with both fixes)

**Stopped cleanly after local acceptance verification. Awaiting your approval before reconciling `inbound_calling_route` (`v7 → v10`), placing any paid live test calls, or deploying.**
