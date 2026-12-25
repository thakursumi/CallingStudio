# Company-Wise CRM Module Verification Matrix (A–Z)

**Audit Date:** `2026-12-24`
**Allowed Statuses:** `PASS` | `PARTIAL` | `FAIL` | `NOT TESTED` | `EXTERNAL BLOCKER` | `NOT APPLICABLE`

> **Strict Honesty Rule:** Interactive live browser click-through was blocked when the `browser` subagent hit `RESOURCE_EXHAUSTED (429)`, and no new paid live calls were initiated. Features verified via static code + real Atlas read-only checks + automated tests are marked `PASS` or `PARTIAL`; UI-only click-through states not verified in browser are noted explicitly.

## Company Overview Snapshot (Read-Only Atlas + Sarvam)

| Field | M2W Realty (`company-m2w`) | PR Sparkz (`company-pr-sparkz-oqdf`) | Oops! We Did It (`company-oops-we-did-it-2f99dd6d`) | Almost Done (`company-almost-done-e8e2cb98`) |
| --- | --- | --- | --- | --- |
| Customer Account | `acct-oops-almost-target` | `acct-oops-almost-target` | `acct-oops-almost-target` | `acct-oops-almost-target` |
| AI Assistant | `Priya` (`agent-bambora-sales`) | `Vidhi` (`agent-pr-sparkz-oqdf`) | `Priya` (`agent-oops-we-did-it-2f99dd6d`) | `Vidhi` (`agent-almost-done-e8e2cb98`) |
| Active Live Script | `ver-35bc00ff` (`num: 51`, **`v10`**, `inbound_and_instant_outbound`) | `ver-73162c5a` (`num: 9`, **`v8`**, `instant_outbound`) | `ver-a7400d25` (`num: 3`, **`v3`**, `inbound_and_instant_outbound`) | `ver-7a97aff3` (`num: 3`, **`v4`**, `instant_outbound`) |
| Shared App | `Oops-We-Did-42f53e52-3eee` | `Oops-We-Did-42f53e52-3eee` | `Oops-We-Did-42f53e52-3eee` | `Oops-We-Did-42f53e52-3eee` |
| Live Inbound Owner (Sarvam) | **`YES` (`v10` live)** | No (`eligible`) | No (`eligible`) | No (`eligible`) |
| `inbound_calling_route` DB | **`STALE` (`v7`, `ISSUE-003`)** | `not_default` | `previousDefault` (`v3`) | `not_default` |
| Calls / Leads / Customers | `164` / `504` / `20` | `11` / `2` / `2` | `22` / `1` / `1` | `7` / `1` / `1` |
| Follow-ups / Appointments / Campaigns | `13` / `9` / `1` | `0` / `0` / `0` | `0` / `0` / `0` | `0` / `0` / `0` |
| Transcripts / Recordings | `140` / `141` | `11` / `11` | `12` / `12` | `2` / `2` |
| Transfer Phone | Configured (`+919311906379`) | Not configured | Not configured | Not configured |

---

## 26-Module Verification Matrix (A–Z)

| # | Module | M2W Realty | PR Sparkz | Oops! We Did It | Almost Done | Key Evidence / Issues |
| --- | --- | --- | --- | --- | --- | --- |
| A | Overview Dashboard | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | Backend aggregations tested; `OverviewPage` uses `AbortController`; live browser render `NOT TESTED`; `BarChart` chunk `420K`. |
| B | My Companies | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | Shared account inheritance works; `MyCompaniesPage.jsx:22` hardcodes `'acct-legacy-owner'`; browser click-through `NOT TESTED`. |
| C | Make a Call (Outbound) | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | Sarvam credits `available`, calling ready; historical completed outbound calls exist on all 4; `OutboundCallsPage.jsx` lacks `AbortController`, has `7` silent catches & `/m2w\|bambora/i` filter (`ISSUE-031..033`); no new paid calls placed. |
| D | Call History | `PASS` | `PASS` | `PASS` | `PASS` | `callrecords` counts match API (`164/11/22/7`), `0` dupes, `0` stuck calls, indexed `startedAt_-1` (`0 ms` server exec). |
| E | Call Details | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | `72` M2W, `3` PR Sparkz, `2` Oops historical outbound calls lack `scriptVersionId` (`ISSUE-037`). `CallDetailsPage` uses `AbortController`. |
| F | Recording Playback | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | Disk-checked HTTP 206 streaming works in tests; **ephemeral Railway disk risk (`ISSUE-009`)**, RBAC mismatch vs transfer recordings (`ISSUE-023`), browser playback `NOT TESTED`. |
| G | Conversation Transcripts | `PASS` | `PASS` | `PASS` | `PASS` | `0` orphan transcripts (`140/11/12/2`). Audio/transcript content accuracy of latest calls not manually reviewed. |
| H | Customers & Leads | `FAIL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | M2W has **`4` active duplicate-phone lead pairs** (`ISSUE-019`). `GET /api/customers` is **unbounded** (`ISSUE-017`). |
| I | Lead Pipeline | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | Code/indexes intact (`salesStage_1_updatedAt_-1`); live browser drag/filter `NOT TESTED`. |
| J | Customer Import & Export | `PASS` | `PASS` | `PASS` | `PASS` | `leads.js` formula-safe CSV/XLSX; duplicate intra-file checks; imports never auto-grant consent. Campaign CSV export has formula bug (`ISSUE-014`). |
| K | Campaigns | `PARTIAL` | `NOT APPLICABLE` | `NOT APPLICABLE` | `NOT APPLICABLE` | `campaigns.js:12-15` lacks CSV formula-injection neutralization (`ISSUE-014`); no rate limit on start/resume; `1` campaign on M2W (`0` on others). |
| L | Follow-ups | `PASS` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `13` follow-ups on M2W (`0` on others); formula-safe export; `20` indexes; scheduler runs every `30s`. |
| M | Appointments | `PASS` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `9` appointments on M2W (`0` on others); date-resolution tests pass. |
| N | Reports & Analytics | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | Date-window & telecom KPI tests pass; `AnalyticsPage` uses `AbortController`; browser render `NOT TESTED`. |
| O | Workspace Admin | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | Password lock works for global `admin`; **`ISSUE-006` locks out non-global-admin account owners**; `45/49` expired sessions (`ISSUE-020`). |
| P | Company Profile | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PUT /companies/:companyId/profile` lacks Zod schema (`ISSUE-024`). |
| Q | Integrations | `FAIL` | `FAIL` | `FAIL` | `FAIL` | **P0** `POST /webhooks/n8n/callback` fail-open (`ISSUE-001`), **P1** OAuth 24h reconnect bugs (`ISSUE-004`, `ISSUE-005`), **P2** `webhook_config.url: null` (`ISSUE-016`), un-gated sync route (`ISSUE-022`). |
| R | Calling Numbers & Routing | `FAIL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | **`inbound_calling_route` stale (`v7` vs Sarvam `v10`, `ISSUE-003`)**; 30-min lease without heartbeat (`ISSUE-007`). |
| S | AI Assistant | `PASS` | `PASS` | `PASS` | `PASS` | All 4 identities aligned (`Priya`/`Vidhi`/`Priya`/`Vidhi`), `0` blockers, `v10` live publish via UI confirmed working (`09:49Z`). |
| T | Scripts & Knowledge Base | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | Draft save + `commonInstructions` sync fixed; `7` dead unused agent components (`ISSUE-038`); duplicate regex (`ISSUE-039`); `34` KB items on M2W (`0–1` on others). |
| U | Qualification Fields | `PASS` | `PASS` | `PASS` | `PASS` | Schema-backed qualification per company; tested in `businessTransformation.test.js`. |
| V | Team & Permissions | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | RBAC tests pass; `ISSUE-006` owner lockout bug; legacy user `usr-ef80ad2d` has implicit `company-m2w` access (`ISSUE-036`). |
| W | Activity Logs | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | Data present (`2,303` / `87` / etc.); **missing `createdAt` index** causes full in-memory sort (`ISSUE-018`). |
| X | Security & Privacy | `FAIL` | `FAIL` | `FAIL` | `FAIL` | `ISSUE-001` (P0), `ISSUE-002` (P0), `ISSUE-010` (`0644` PII backups), `ISSUE-013` (`mongodb`), `ISSUE-014` (CSV), `ISSUE-015` (replay). |
| Y | Notifications | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | `/api/health` stuck at `needs_attention` due to 1 historical failed outbound call event (`ISSUE-026`). |
| Z | Workspace Settings & User Profile | `PARTIAL` | `PARTIAL` | `PARTIAL` | `PARTIAL` | Theme/UI prefs persist in `localStorage` under legacy `m2w_*` keys (`ISSUE-031`); browser audit `NOT TESTED`. |

---

## Classification Summary

- **Confirmed Bugs:** `ISSUE-001` through `ISSUE-037` (`37` confirmed from code, `npm audit`, live Atlas, or live Sarvam readback).
- **Suspected Bugs:** Possible race conditions in multi-tab `X-Company-Id` switches on `OutboundCallsPage` (no `AbortController`) and rotating refresh token races under real Sarvam load.
- **Unverified Functionality:** Full live interactive browser click-through (desktop + mobile), live Sarvam push webhook ingestion (`webhook_config.url: null`), live call audio/transcript quality on newest calls, Railway+Vercel live deploy.
- **Security Vulnerabilities:** `ISSUE-001`, `ISSUE-002`, `ISSUE-006`, `ISSUE-008`, `ISSUE-010`, `ISSUE-013`, `ISSUE-014`, `ISSUE-015`, `ISSUE-022`, `ISSUE-023`, `ISSUE-024`, `ISSUE-028`, `ISSUE-035`.
- **Data Integrity Issues:** `ISSUE-003` (stale `inbound_calling_route`), `ISSUE-019` (`4` M2W dup lead pairs), `ISSUE-020` (`45` expired WS sessions), `ISSUE-021` (`23` orphaned `4aw2` collections), `ISSUE-034` (expired root `sarvamMcpAuth`), `ISSUE-036` (legacy user nulls), `ISSUE-037` (pre-tracking `scriptVersionId` nulls).
- **Performance Issues:** `ISSUE-012` (collection-per-company scaling), `ISSUE-017` (unbounded `/api/customers`), `ISSUE-018` (missing indexes), `ISSUE-041` (large bundles), `ISSUE-042` (`13` polling intervals), `ISSUE-043` (`maxPoolSize: 8` / `socketTimeoutMS: 8000`).
- **Deployment Blockers:** `ISSUE-001`, `ISSUE-002`, `ISSUE-005`, `ISSUE-008`, `ISSUE-009`, `ISSUE-011`, `ISSUE-016`, `ISSUE-030`.
- **Optional Improvements:** `ISSUE-038` through `ISSUE-046`.
