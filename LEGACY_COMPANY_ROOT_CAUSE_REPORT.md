# Legacy Company Root Cause Report (`M2W Realty` & `PR Sparkz`)

**Date:** `2026-12-24` (IST `14:45–14:49`)
**Scope:** Strictly read-only forensic diagnosis of **M2W Realty** (`company-m2w`) and **PR Sparkz** (`company-pr-sparkz-oqdf`), using **Oops! We Did It** (`company-oops-we-did-it-2f99dd6d`) and **Almost Done** (`company-almost-done-e8e2cb98`) strictly as read-only references.
**Mutations performed during this phase:** None (no MongoDB writes, no script publications, no routing changes, no credential rotations, no paid calls).

> [!IMPORTANT]
> Status tags used throughout: **`CONFIRMED`** (directly observed in live MongoDB, code, or Sarvam readback), **`SUSPECTED`** (strongly indicated by timestamps/code structure but not directly logged), **`NOT VERIFIED`** (could not be directly observed without mutation or unavailable historical API access).

---

## Executive Summary

| Company | Current Status | Primary Root Cause | Classification |
| --- | --- | --- | --- |
| **M2W Realty** (`company-m2w`) | Incoming: `Publication Required` · Outbound: blocked locally (`outboundReady: false`; prior live call `out-e4f3d9d8-3` failed with `HTTP 404`) | **Two stacked defects:** (1) Its latest `"live"` script (`ver-8332ef62`, `v47-draft`, Sarvam `appVersion: 46`) belongs to retired Sarvam app **`M2w-real-es-1ca006c2-df81`** (Org `019f7b9e-...`), which does **not** exist in the connected shared workspace (`Oops-We-Did-42f53e52-3eee`), AND (2) its greeting introduces **`"Geetakshi"`** while `defaultCompany.agentName` is **`"Priya"`**, causing `inspectCompanyAgentIdentity` to filter out all candidates before checking `appIdMismatch`. | **`CONFIRMED`** |
| **PR Sparkz** (`company-pr-sparkz-oqdf`) | Incoming: `Verification Required` · Outbound: blocked locally (`outboundReady: false`) | Its latest `"live"` script (`ver-825917d0`, `v7-draft`, Sarvam `appVersion: 59`) passes identity (`Vidhi === Vidhi`), but points to retired Sarvam app **`M2w-real-es-1ca006c2-df81`**, which returns `{"ok":false,"error":{"code":"not_found","detail":"App not found in org / workspace"}}` in the connected shared workspace (`Oops-We-Did-42f53e52-3eee`). Its `"v7-draft"` label is an artifact of draft creation never being renamed on publish. | **`CONFIRMED`** |
| **Oops! We Did It** (`company-oops-we-did-it-2f99dd6d`) | Incoming: `Active for Incoming Calls` (`v3`) · Outbound: `outboundReady: true` | Reference working company — live `ver-a7400d25` matches connected app `Oops-We-Did-42f53e52-3eee` (`v3`), `Priya === Priya`. | **`CONFIRMED`** |
| **Almost Done** (`company-almost-done-e8e2cb98`) | Incoming: `Not Default` (`eligible: true`, `v4`) · Outbound: `outboundReady: true` | Reference working company — live `ver-7a97aff3` matches connected app `Oops-We-Did-42f53e52-3eee` (`v4`), `Vidhi === Vidhi`. Confirmed outbound carrier reachability after repair (`out-5e7126a8-b`, `no_answer`, `2026-12-24T09:01:42Z`). | **`CONFIRMED`** |

---

## Side-by-Side Comparison (Working vs. Broken Companies)

All four rows come from live read-only MongoDB inspection and Sarvam MCP/REST readbacks:

| Field | **M2W Realty** *(Broken)* | **PR Sparkz** *(Broken)* | **Oops! We Did It** *(Working Ref)* | **Almost Done** *(Working Ref)* |
| --- | --- | --- | --- | --- |
| **Immutable Company ID** | `company-m2w` | `company-pr-sparkz-oqdf` | `company-oops-we-did-it-2f99dd6d` | `company-almost-done-e8e2cb98` |
| **Company Name** | `M2W Realty` | `PR Sparkz` | `Oops! We Did It` | `Almost Done` |
| **Owner Account / User ID** | `acct-oops-almost-target` / `""` (empty `ownerUserId`) | `acct-oops-almost-target` / `""` (empty `ownerUserId`) | `acct-oops-almost-target` / `usr-ff4cf706` | `acct-oops-almost-target` / `usr-ff4cf706` |
| **Resolved Sarvam Org ID** | `01a29dd3-74bf-7f76-ae03-4b266d2a3c1b` | `01a29dd3-74bf-7f76-ae03-4b266d2a3c1b` | `01a29dd3-74bf-7f76-ae03-4b266d2a3c1b` | `01a29dd3-74bf-7f76-ae03-4b266d2a3c1b` |
| **Resolved Sarvam Workspace ID** | `01a29dd3-74c4-78ff-89f8-ffa8f6cd7a2b` | `01a29dd3-74c4-78ff-89f8-ffa8f6cd7a2b` | `01a29dd3-74c4-78ff-89f8-ffa8f6cd7a2b` | `01a29dd3-74c4-78ff-89f8-ffa8f6cd7a2b` |
| **Connected Shared App ID** | `Oops-We-Did-42f53e52-3eee` | `Oops-We-Did-42f53e52-3eee` | `Oops-We-Did-42f53e52-3eee` | `Oops-We-Did-42f53e52-3eee` |
| **Script's Stored App ID** | **`M2w-real-es-1ca006c2-df81`** *(mismatch)* | **`M2w-real-es-1ca006c2-df81`** *(mismatch)* | `Oops-We-Did-42f53e52-3eee` | `Oops-We-Did-42f53e52-3eee` |
| **Connected Deployment ID** | `Oops-We-Did-642277f3-721c` (live `v3`) | `Oops-We-Did-642277f3-721c` (live `v3`) | `Oops-We-Did-642277f3-721c` (live `v3`) | `Oops-We-Did-642277f3-721c` (live `v3`) |
| **Script's Stored Deployment ID** | **`M2W-Realty--9492d89e-2e05`** *(legacy)* | **`M2W-Realty--9492d89e-2e05`** *(legacy)* | `Oops-We-Did-642277f3-721c` | `Oops-We-Did-642277f3-721c` |
| **Primary CRM Agent ID** | `agent-bambora-sales` *(3 agents total)* | `agent-pr-sparkz-oqdf` | `agent-oops-we-did-it-2f99dd6d` | `agent-almost-done-e8e2cb98` |
| **Agent `assistantName` / Company `agentName`** | `""` (empty) / **`Priya`** · Greeting says **`"Geetakshi"`** | `Vidhi` / `Vidhi` · Greeting says `"Sumit"` instead of `"PR Sparkz"` | `Priya` / `Priya` · Greeting says `Priya` | `Vidhi` / `Vidhi` · Greeting says `Vidhi` |
| **Active Default `callScript` ID** | `scr-c6764431` (links `ver-7f802582`, `publishedVersion: 4`) | `scr-f01b93a9` (links `ver-86e5c241`, `publishedVersion: 59`) | `scr-1d9e52ea` (links `ver-83ea1db9`, `publishedVersion: 3`) | `scr-07638bda` (links `ver-42301d33`, `publishedVersion: 4`) |
| **Latest Draft / Unpub Script Version** | `ver-7f802582` (`num: 48`, `v48-draft`, `local_draft`, `appVer: null`) | `ver-86e5c241` (`num: 8`, `tested`, `appVer: 60`, `appId: M2w-real-es-...`) | `ver-83ea1db9` (`num: 4`, `committed`, `appVer: 5`, `Oops-We-Did-...`) | `ver-42301d33` (`num: 4`, `committed`, `appVer: 6`, `Oops-We-Did-...`) |
| **Active `"live"` Script Version** | `ver-8332ef62` (`num: 47`, `v47-draft`, `live`, `appVer: 46`) | `ver-825917d0` (`num: 7`, `v7-draft`, `live`, `appVer: 59`) | `ver-a7400d25` (`num: 3`, `live`, `appVer: 3`) | `ver-7a97aff3` (`num: 3`, `live`, `appVer: 4`) |
| **Published Script Content Hash** | `efa4b837cdcd2818` | `4f64638a5ea85e4c` | `3684728c5714b392` | `f27830f5babed08c` |
| **`lastPublishResult.orgId` / `scope`** | `""` / `""` (published `2026-11-23T05:55:51Z`) | `""` / `""` (published `2026-11-27T09:54:19Z`) | `01a29dd3-...` / `inbound_and_instant_outbound` (`2026-12-22T19:11:28Z`) | `01a29dd3-...` / `instant_outbound` (`2026-12-22T19:29:54Z`) |
| **Authorized Calling Number** | `+917965864612` (`b0c40a99-...`) | `+917965864612` (`b0c40a99-...`) | `+917965864612` (`b0c40a99-...`) | `+917965864612` (`b0c40a99-...`) |
| **`sarvamWorkspaceVerification.verified`** | `false` (`migration_007_legacy_app_mismatch`) | `false` (`migration_007_legacy_app_mismatch`) | `true` (`appVersion: 3`) | `true` (`appVersion: 4`) |
| **Incoming Routing Eligibility** | **`false` — `Publication Required`** | **`false` — `Verification Required`** | **`true` — `Active for Incoming Calls`** | **`true` — `Not Default`** |
| **Outbound Calling Readiness** | **`false`** (`identityVerified: false`, `workspaceVerified: false`, `appIdMismatch: true`) | **`false`** (`identityVerified: true`, `workspaceVerified: false`, `appIdMismatch: true`) | **`true`** | **`true`** |
| **Credit State** | `available` (ev: `out-5b2051f5-e`) | `available` (ev: `out-5b2051f5-e`) | `available` (ev: `out-5b2051f5-e`) | `available` (ev: `out-5b2051f5-e`) |

*(Note: Differences such as `ownerUserId: ""` on legacy admin-created companies and `scr-*` linking to a newer committed/tested draft than the live version are present across companies — specifically `Oops! We Did It` and `Almost Done` also have `callScript.linkedVersionId` pointing to their newer `committed` versions `ver-83ea1db9`/`ver-42301d33` — so those alone are **not** what breaks outbound/inbound readiness.)*

---

## Company 1: M2W Realty (`company-m2w`)

1. **Exact root cause (`CONFIRMED`):**
   - **Cause A (Provider App Missing — Primary Outbound Blocker):** M2W Realty's only `live_verified` script (`ver-8332ef62`, `versionNumber: 47`, `sarvamAppVersion: 46`) belongs to retired Sarvam app **`M2w-real-es-1ca006c2-df81`** (deployment `M2W-Realty--9492d89e-2e05`, old phone `+917965860856`, published `2026-11-23T05:55:51.149Z`). It was **never migrated or republished** to the connected shared app **`Oops-We-Did-42f53e52-3eee`**.
   - **Cause B (Assistant Identity Mismatch — Primary Incoming `"Publication Required"` Blocker):** `company.agentName` is `"Priya"`, primary agent `agent-bambora-sales.assistantName` is `""`, and both `ver-8332ef62` (`v47-draft`, `live`) and `ver-7f802582` (`v48-draft`, `local_draft`) greet callers as **`"Geetakshi"`**. (Earlier archived versions `ver-5d88fcee`–`ver-7540ba24` used `"Priya"`; `"Geetakshi"` first appeared in `ver-6d82b8ec` on `2026-11-16T10:32:38Z`.)
   - Evaluation against prompt checklist (Section 3):
     - **A. Incorrectly mapped?** Partially — company maps to `acct-oops-almost-target`, but its script versions still reference legacy app `M2w-real-es-1ca006c2-df81` (`CONFIRMED`).
     - **B. Invalidated during migration?** `ver-8332ef62`'s bogus `sarvamWorkspaceVerification` was truthfully set `verified: false` by migration `007` because `M2w-real-es-1ca006c2-df81` does not exist in `01a29dd3-...` (`CONFIRMED`).
     - **C. Belongs to old Sarvam app?** **YES** — `ver-8332ef62`..`ver-5d88fcee` point to `M2w-real-es-1ca006c2-df81`, and `ver-e2dea943`/`ver-cfa26688` even point to an older app `m2wRealtyag-7f5317ef-b9aa` / `M2W-Bambora-4b37214a-9912` (`CONFIRMED`).
     - **D. Agent identity changed & validation fails?** **YES** — greeting says `"Geetakshi"` while workspace `agentName` says `"Priya"` (`CONFIRMED`).
     - **E. Never successfully published?** No — it **was** successfully published on the **old** Sarvam app on `2026-11-23`, but **never** published on the **new** Sarvam app `Oops-We-Did-42f53e52-3eee` (`CONFIRMED`).
     - **F. Legacy business-name restriction?** No — `identityAliases: ["Bambora Farms"]` permits `Bambora Farms` properly (`CONFIRMED`).
     - **G. DB/provider version conflict?** **YES** — DB says `appId: M2w-real-es-1ca006c2-df81, appVersion: 46`; connected Sarvam workspace contains only `Oops-We-Did-42f53e52-3eee` (`v1`–`v6` committed, `v7` draft) (`CONFIRMED`).
   - Secondary legacy clutter (`CONFIRMED`): `agent-bambora-sales` has 10 versions; `agent-af1343d0` (inactive) holds `ver-675b34e4` (`num: 3`, `"Priya"`, `appId: ""`, `local_draft`); `agent-98b5a207` (active, non-default) holds `ver-agent-98b5a207-v40` (`live`, `appId: M2w-real-es-1ca006c2-df81`, `appVer: 40`, no `lastPublishResult`).

2. **Supporting database evidence (`CONFIRMED`):**
   - `agentscriptversions` doc `ver-8332ef62`: `lifecycleStatus: "live"`, `label: "v47-draft"`, `contentChecksum: "efa4b837cdcd2818"`, `sarvamAppId: "M2w-real-es-1ca006c2-df81"`, `sarvamAppVersion: 46`, `sarvamDeploymentId: "M2W-Realty--9492d89e-2e05"`, `lastPublishResult.orgId: undefined`, `sarvamWorkspaceVerification.verified: false`.
   - Failed outbound call `out-e4f3d9d8-3` (`2026-12-24T08:52:15.586Z`) and event `evt-b95d97ef` (`2026-12-24T08:52:15.697Z`): `appId: "M2w-real-es-1ca006c2-df81"`, `appVersion: 46`, `deploymentId: "Oops-We-Did-642277f3-721c"`, `connectionId: "b0c40a99-b3-fdc72cd1-b4df"`, `httpStatus: 404`, `failureReason: "(404) Not Found"`.
   - Legacy references remaining in Atlas: `platformsettings.businessProfile` (`7965860856`), `platformsettings.sarvamMcpAuth` (`M2w-real-es-1ca006c2-df81`, `019f7b9e-a1fc-7890-bb24-6e325f4482cb` — unused root field), `agentscriptversions` (`10` app / `11` dep), `callrecords` (`154` / `153` — historical, must stay intact), `callevents` (`7` / `923` — historical), `scriptauditlogs` (`32` — historical).

3. **Relevant provider configuration evidence (`CONFIRMED`):**
   - Sarvam MCP `agents.list` returned only `Oops-We-Did-42f53e52-3eee` (`app_version: 7`, `status: "draft"`, `is_deployed: true`).
   - Sarvam MCP `agents.get(id="M2w-real-es-1ca006c2-df81", params={app_version: 46})` returned `{"ok":false,"error":{"code":"not_found","detail":"App not found in org / workspace","retryable":false}}`.
   - Sarvam MCP `telephony.list_deployments` returned only `Oops-We-Did-642277f3-721c` (`+917965864612`, `app_version: 3`, `status: "active"`).

4. **Exact failing API endpoints (`CONFIRMED`):**
   - Outbound (prior live failure): `POST https://apps.sarvam.ai/api/outbounds/v1/orgs/01a29dd3-74bf-7f76-ae03-4b266d2a3c1b/workspaces/01a29dd3-74c4-78ff-89f8-ffa8f6cd7a2b/outbounds` → **`HTTP 404 (Not Found)`**.
   - Outbound (current): `POST /api/telephony/outbound` → blocked locally before hitting Sarvam (`COMPANY_SCRIPT_WORKSPACE_MISMATCH` / `outboundReady: false` / identity error).
   - Incoming: `POST /api/inbound-routing/activate` (and `GET /api/inbound-routing/{summary,status}`) → `409 PUBLICATION_REQUIRED`.

5. **Exact failing validation conditions (`CONFIRMED`):**
   - **Incoming routing (`PUBLICATION_REQUIRED`):** `resolveCompanyInboundScript` filters candidates through `inspectCompanyAgentIdentity({ company, agent, version: v }).ok` **before** checking `appIdMismatch`. Because `ver-8332ef62` fails `greetingMismatch` (`"Geetakshi"` vs `"Priya"`), `chosen` becomes `null`, returning `PUBLICATION_REQUIRED` instead of `SCRIPT_APP_MISMATCH`!
   - **Outbound calling:** `isCompanyScriptVerifiedInWorkspace(currentVersion, config)` returns `false` because `scriptAppId ("M2w-real-es-1ca006c2-df81") !== expectedAppId ("Oops-We-Did-42f53e52-3eee")` and `verification.verified === false`, AND `assertCompanyAgentIdentity` fails on `"Geetakshi"` vs `"Priya"`.

6. **Relevant source files and line numbers (`CONFIRMED`):**
   - [inboundRouting.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/inboundRouting.js#L135-L189) — `resolveCompanyInboundScript` filters out identity-failing versions at lines `157-161`, hits `if (!chosen)` at lines `180-189` returning `PUBLICATION_REQUIRED`.
   - [companyAgentIdentity.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/companyAgentIdentity.js#L17-L92) — `detectGreetingAssistantMismatch` (`17-29`) and `inspectCompanyAgentIdentity` (`40-92`) detect `"Geetakshi"` vs `"Priya"`.
   - [publishedCompanyScript.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/publishedCompanyScript.js#L15-L27) — `isCompanyScriptVerifiedInWorkspace` requires `scriptAppId === expectedAppId`.
   - [companies.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/companies.js#L911-L955) — computes `companyScriptWorkspaceVerified`, `companyScriptAppMismatch`, and `publishedCompanyScriptStatus`.
   - [samvaad.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/samvaad.js#L1816-L1873) — `initiateSarvamOutboundCall` gates outbound requests on `isCompanyScriptVerifiedInWorkspace` (`1841`), `assertCompanyAgentIdentity` (`1844`), and `getTelephonyStatus` (`1861`).
   - [samvaad.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/samvaad.js#L2028) — sends `appId: targetScriptVersion?.sarvamAppId || verification.appId` (which sent `M2w-real-es-1ca006c2-df81` in `out-e4f3d9d8-3`).
   - [scriptLifecycle.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/scriptLifecycle.js#L1101) — auto-labels new drafts `v${nextNum}-draft` without renaming on publish.

7. **Why the working companies pass (`CONFIRMED`):**
   - `Oops! We Did It` (`ver-a7400d25`) and `Almost Done` (`ver-7a97aff3`) were authored and committed directly against **`Oops-We-Did-42f53e52-3eee`** (`v3` and `v4`) in Org `01a29dd3-...` on `2026-12-22`, with matching `assistantName` and spoken greeting names (`Priya === Priya`, `Vidhi === Vidhi`).

8. **Why previous repair attempts failed (`CONFIRMED`):**
   - Before migration `007`, `callSarvamMcpTool` treated inner `{ ok: false }` MCP JSON payloads as `ok: true` (when `isError` was omitted), stamping false `verified: true` on `ver-8332ef62` (`v46`) and `ver-825917d0` (`v59`) at `2026-12-24T07:49:24Z`.
   - `isCompanyScriptVerifiedInWorkspace` previously did not verify `version.sarvamAppId === config.samvaadExpectedAppId`.
   - `OutboundCallsPage.jsx` previously hid `SARVAM_OUTBOUND_FAILED` behind `"Calling is temporarily unavailable"`.
   - Account migration updated `acct-oops-almost-target` credentials/app/deployment/phone, **without** republishing M2W Realty's or PR Sparkz's scripts into the new Sarvam app (and without updating `company-pr-sparkz-oqdf__platformsettings`).

9. **Minimum required repair (requires user approval — NOT applied):**
   1. Decide M2W Realty's intended assistant name (**`Priya`** vs **`Geetakshi`**) and align `defaultCompany.agentName`, `agent-bambora-sales.assistantName`, and the greeting text on a new draft (leaving historical `ver-8332ef62` intact).
   2. Optionally improve `resolveCompanyInboundScript` diagnostics so it also reports `appIdMismatch` alongside `identityMismatch` (instead of masking the app mismatch as `"Publication Required"`).
   3. Upload, commit, verify, and publish M2W Realty's script as a **new committed version** on `Oops-We-Did-42f53e52-3eee` (e.g. `v8+`, **without** touching `v3` or `v4`!) — or provision a separate M2W app inside `Shreyash's Workspace` if full provider-app separation is desired.
   4. Clean stale unused root fields (`platformsettings.businessProfile` old phone if no longer accurate; `platformsettings.sarvamMcpAuth` unused legacy token) only after backup & approval.

10. **Script republication required?** **YES** (`CONFIRMED`). `M2w-real-es-1ca006c2-df81 v46` does not exist in `Shreyash's Organisation`.
11. **Provider configuration change required?** Only if you want a **separate** Sarvam app/deployment for M2W Realty. On the shared app model, **no** credential rotation or phone change is needed (`Oops-We-Did-42f53e52-3eee` + `+917965864612` are already valid).
12. **Risk to working companies (`CONFIRMED` / `NOT VERIFIED`):**
    - Publishing M2W Realty onto the shared app `Oops-We-Did-42f53e52-3eee` commits a **new** immutable version number (`v8+`) without modifying `v3` (Oops) or `v4` (Almost Done) — **`scope: "instant_outbound"`** keeps inbound deployment on `v3` until you explicitly run `Set Incoming`.
    - **CAUTION (`CONFIRMED`):** The shared Sarvam app has only **one** live draft slot (`app_version: 7`). Syncing/uploading M2W's draft will overwrite the shared remote draft (`v7`), so check whether `v7` holds un-committed Oops or Almost Done edits before uploading!
13. **Safe repair & rollback plan:**
    - Back up Atlas (`platformsettings`, `agentscriptversions`, `agents`, `callscripts`) and snapshot Sarvam remote draft `v7` before any upload.
    - Never delete `ver-8332ef62` or modify `ver-a7400d25` (`v3`) / `ver-7a97aff3` (`v4`).
    - Rollback = keep `Oops-We-Did-642277f3-721c` pinned to `v3` and leave M2W's previous version metadata intact.

---

## Company 2: PR Sparkz (`company-pr-sparkz-oqdf`)

1. **Exact root cause (`CONFIRMED`):**
   - PR Sparkz's latest `"live"` script (`ver-825917d0`, `label: "v7-draft"`, `versionNumber: 7`, `sarvamAppVersion: 59`) and its newer `"tested"` script (`ver-86e5c241`, `versionNumber: 8`, `sarvamAppVersion: 60`) **both** point to retired Sarvam app **`M2w-real-es-1ca006c2-df81`** (deployment `M2W-Realty--9492d89e-2e05`, old phone `+917965860856`).
   - Sarvam confirms `M2w-real-es-1ca006c2-df81` returns `not_found` in `Shreyash's Organisation`.
   - **Why it is labelled `"v7-draft"` while shown as published `v59` (`CONFIRMED`):** [scriptLifecycle.js:1101](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/scriptLifecycle.js#L1101) auto-names every new draft `` `v${nextNum}-draft` `` and never renames `label` when committed/deployed. `ver-825917d0` **was** genuinely committed (`2026-11-27T09:54:13.132Z`) and published live (`2026-11-27T09:54:19.006Z`, `status: "live_verified"`, `observedVersion: 59`) on the **old** Sarvam app. (Even Oops `ver-a7400d25` and Almost Done `ver-7a97aff3` keep `"(Draft)"` in their live labels.)
   - **Additional content anomaly discovered (`CONFIRMED`):** Starting at `ver-3e261f62` (`v6`, `2026-11-27T09:53:01Z`) and continuing through `ver-825917d0` (`v7`) and `ver-86e5c241` (`v8`), PR Sparkz's greetings say **`"Sumit"`** instead of **`"PR Sparkz"`** (`"Namaste {{user_name}} ji, main Vidhi, Sumit se baat kar rahi hoon."` / `"Namaste! Sumit mein aapka swagat hai."`). Earlier versions `ver-a8347e2f`–`ver-a28232f8` (`v3`–`v5`) correctly said `"PR Sparkz"`.

2. **Supporting database evidence (`CONFIRMED`):**
   - `company-pr-sparkz-oqdf__agentscriptversions`: all **6** docs (`ver-a8347e2f` through `ver-86e5c241`) reference `M2w-real-es-1ca006c2-df81` and `M2W-Realty--9492d89e-2e05`.
   - `company-pr-sparkz-oqdf__platformsettings`: stale company-scoped collection **still contains** all four legacy identifiers:
     - `businessProfile`: `7965860856`
     - `telephonyConfig`: `7965860856`
     - `sarvamVoiceStatus`: `M2w-real-es-1ca006c2-df81`, `M2W-Realty--9492d89e-2e05`, `7965860856`, `a7971842-48-58f2c77f-db32`
     *(Note: Runtime `createScopedStore.getSettings()` overrides `telephonyConfig` and `sarvamVoiceStatus` with `acct-oops-almost-target`, so those company-scoped docs are **stale metadata**, not the active cause of `SCRIPT_APP_MISMATCH`.)*
   - Historical records (MUST remain untouched): `company-pr-sparkz-oqdf__callrecords` (`10` docs from `2026-11-27`, last successful call `out-0368d938-7` used `appVersion: 57`, `connectionId: a7971842-48-58f2c77f-db32`, `+917965860856`), `company-pr-sparkz-oqdf__callevents` (`3`), `company-pr-sparkz-oqdf__activitylogs` (`6` app / `2` phone), `company-pr-sparkz-oqdf__scriptauditlogs` (`2`).
   - Last call event `evt-8433dba3` (`2026-11-27T09:15:15Z`) succeeded with `HTTP 200` on the **old** account; **no** outbound calls have been attempted from PR Sparkz since the switch to `acct-oops-almost-target` (`CONFIRMED` from `company-pr-sparkz-oqdf__callevents`).

3. **Relevant provider configuration evidence (`CONFIRMED`):**
   - Sarvam MCP `agents.get(id="M2w-real-es-1ca006c2-df81", params={app_version: 59})` returned `{"ok":false,"error":{"code":"not_found","detail":"App not found in org / workspace","retryable":false}}`.
   - `company-pr-sparkz-oqdf`'s resolved runtime config **already** points to `acct-oops-almost-target`, `Oops-We-Did-42f53e52-3eee`, `Oops-We-Did-642277f3-721c`, `b0c40a99-b3-fdc72cd1-b4df`, `+917965864612`.

4. **Exact failing API endpoints (`CONFIRMED`):**
   - Incoming: `POST /api/inbound-routing/activate` → `409 SCRIPT_APP_MISMATCH`.
   - Outbound: `POST /api/telephony/outbound` → blocked locally before hitting Sarvam (`COMPANY_SCRIPT_WORKSPACE_MISMATCH` / `outboundReady: false`). Prior to migration `007`, it would have sent `app_id: "M2w-real-es-1ca006c2-df81", app_version: 59` to `Oops-We-Did-642277f3-721c` and failed with `HTTP 404 (Not Found)` exactly like M2W Realty `out-e4f3d9d8-3`.

5. **Exact failing validation conditions (`CONFIRMED`):**
   - Incoming: `resolveCompanyInboundScript` picks `ver-825917d0` (since `Vidhi === Vidhi` passes identity), then sets `appIdMismatch = Boolean(sharedAppId && chosen.sarvamAppId && chosen.sarvamAppId !== sharedAppId)` → `true` → `reasonCode: "SCRIPT_APP_MISMATCH"`, `routingStatus: "verification_required"`, `eligibleToActivate: false`.
   - Outbound: `isCompanyScriptVerifiedInWorkspace(ver-825917d0, config)` returns `false` because `ver-825917d0.sarvamAppId ("M2w-real-es-1ca006c2-df81") !== config.samvaadExpectedAppId ("Oops-We-Did-42f53e52-3eee")` and `verification.verified === false`.

6. **Relevant source files and line numbers (`CONFIRMED`):**
   - [inboundRouting.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/inboundRouting.js#L194-L200) — `appIdMismatch` / `SCRIPT_APP_MISMATCH`.
   - [inboundRouting.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/inboundRouting.js#L378-L380) — sets `routingStatus = 'verification_required'`.
   - [publishedCompanyScript.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/publishedCompanyScript.js#L15-L27) — rejects legacy `sarvamAppId`.
   - [samvaad.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/samvaad.js#L1841-L1843) — blocks outbound dial on `COMPANY_SCRIPT_WORKSPACE_MISMATCH`.
   - [scriptLifecycle.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/scriptLifecycle.js#L1101) — auto-generated `v7-draft` label.

7. **Why the working companies pass (`CONFIRMED`):** Same as above — `Oops! We Did It` (`v3`) and `Almost Done` (`v4`) live on `Oops-We-Did-42f53e52-3eee` with verified `lastPublishResult.orgId` matching `01a29dd3-...`.

8. **Why previous repair attempts failed (`CONFIRMED`):** Same stacked bugs (`callSarvamMcpTool` inner `ok: false` blind spot + missing `samvaadExpectedAppId` check), plus migration `007` cleaned `platformsettings.companies[]` but did not touch the company-scoped collection `company-pr-sparkz-oqdf__platformsettings`.

9. **Minimum required repair (requires user approval — NOT applied):**
   1. Decide whether PR Sparkz's greeting should say `"PR Sparkz"` (restoring `v3`–`v5` phrasing) instead of `"Sumit"`.
   2. Upload, commit, verify, and publish PR Sparkz's script as a **new committed version** on `Oops-We-Did-42f53e52-3eee` (without modifying `v3` or `v4`, and after backing up remote draft `v7`).
   3. Clean stale `company-pr-sparkz-oqdf__platformsettings` (`sarvamVoiceStatus`, `telephonyConfig`, `businessProfile` old phone) after backup, leaving all historical `callrecords`/`callevents`/`agentscriptversions` intact.

10. **Script republication required?** **YES** (`CONFIRMED`).
11. **Provider configuration change required?** No credential/number rotation required for the shared-app setup (`CONFIRMED`).
12. **Risk to working companies:** Same shared-draft (`v7`) caveat as M2W Realty (`CONFIRMED`). Keep `Oops-We-Did-642277f3-721c` pinned to `v3` during outbound-only publishing.
13. **Safe repair & rollback plan:** Back up MongoDB + remote draft `v7`; preserve historical `ver-825917d0`/`ver-86e5c241` and all 10 historical calls; keep `Oops! We Did It` (`v3`) and `Almost Done` (`v4`) untouched.

---

## Outbound Call Trace (Broken vs. Working)

| Stage | **M2W Realty (`out-e4f3d9d8-3`, `08:52:15Z`)** | **PR Sparkz (Current)** | **Oops! We Did It (`out-0a40cd97-a`, `08:51:23Z`)** | **Almost Done (`out-5e7126a8-b`, `09:01:42Z`)** |
| --- | --- | --- | --- | --- |
| Frontend → Backend | `POST /api/telephony/outbound` | `POST /api/telephony/outbound` | `POST /api/telephony/outbound` | `POST /api/telephony/outbound` |
| Auth & Company Resolution | `company-m2w` | `company-pr-sparkz-oqdf` | `company-oops-we-did-it-2f99dd6d` | `company-almost-done-e8e2cb98` |
| Number Resolution | `+917965864612` (`b0c40a99-...`) | `+917965864612` (`b0c40a99-...`) | `+917965864612` (`b0c40a99-...`) | `+917965864612` (`b0c40a99-...`) |
| Script Resolution | `ver-8332ef62` (`M2w-real-es-...`, `v46`) | `ver-825917d0` (`M2w-real-es-...`, `v59`) | `ver-a7400d25` (`Oops-We-Did-...`, `v3`) | `ver-7a97aff3` (`Oops-We-Did-...`, `v4`) |
| Reached Sarvam? | **Yes (before fix) → `HTTP 404 (Not Found)`**; **No (now, blocked locally)** | **No (blocked locally; no post-migration call attempted)** | **Yes → accepted (`attempt_id: 84906858-...`, `busy`)** | **Yes → accepted (`attempt_id: 700a8110-...`, `no_answer`)** |
| Failure Side | Provider-side `404` caused by stale local `appId` | Local gate (`COMPANY_SCRIPT_WORKSPACE_MISMATCH`) preventing `404` | Succeeded reaching carrier | Succeeded reaching carrier |

*(Verified `CONFIRMED`: zero credit/402 errors remain on any of the four companies; outbound failures on M2W & PR Sparkz are 100% caused by legacy-app mapping and M2W's greeting identity mismatch, **not** by credentials or billing.)*

---

## Account Migration & Legacy Reference Audit

- **`server/.env` (`CONFIRMED`):** Contains **zero** legacy identifiers (`M2w-real-es-1ca006c2-df81`, `M2W-Realty--9492d89e-2e05`, `7965860856`, `019f7b9e-...`). Note: `SARVAM_APP_VERSION=2` is still set in `.env`, though overridden by live `voiceStatus.appVersion=3`. *(During the shell scan, only `ANTIGRAVITY_SOURCE_METADATA` matched because it holds the prompt text.)*
- **`server/src/`, `client/src/`, `server/scripts/` (`CONFIRMED`):** Zero hardcoded legacy IDs.
- **Migration ledger (`platformrecords`, `kind: "migration"`):** Only `007_repair_legacy_company_configurations` (applied `2026-12-24T09:01:18.071Z`, `backupPath: server/data/backups/migration-007-2026-12-24T09-01-18-071Z.json`) is recorded in `platformrecords`.
- **Historical vs. Active MongoDB references (`CONFIRMED`):**
  - **Historical (DO NOT delete or rewrite):** `callrecords` (M2W: 154), `company-pr-sparkz-oqdf__callrecords` (10), `callevents` (M2W: 7/923), `company-pr-sparkz-oqdf__callevents` (3), `scriptauditlogs` (32), `company-pr-sparkz-oqdf__scriptauditlogs` (2), `company-pr-sparkz-oqdf__activitylogs` (6/2), `agentscriptversions` (10/11), `company-pr-sparkz-oqdf__agentscriptversions` (6), `platformrecords` (1 — migration `007` ledger), `company-pr-sparkz-4aw2__platformsettings` (1 — pre-rename historical collection).
  - **Stale config leftovers (safe to clean after backup & approval — not active blockers):**
    - `platformsettings.businessProfile` (`7965860856`)
    - `platformsettings.sarvamMcpAuth` (`M2w-real-es-1ca006c2-df81`, `019f7b9e-a1fc-7890-bb24-6e325f4482cb` — overridden by `acct-oops-almost-target`)
    - `company-pr-sparkz-oqdf__platformsettings` (`businessProfile`, `telephonyConfig`, `sarvamVoiceStatus` — overridden by `acct-oops-almost-target`)
- **Account migration completeness (`CONFIRMED`):** Credentials, calling number (`+917965864612`), shared app (`Oops-We-Did-42f53e52-3eee`), and deployment (`Oops-We-Did-642277f3-721c`) **were** migrated to `acct-oops-almost-target`. **M2W Realty's and PR Sparkz's script versions, M2W's assistant greeting identity, PR Sparkz's `"Sumit"` greeting text, and the legacy `platformsettings` fields above were NOT migrated.**
- **Shared Sarvam deployment routing capability (`CONFIRMED`):** Existing Sarvam deployment `Oops-We-Did-642277f3-721c` serves one inbound `app_version` at a time (`v3` = Oops, `v4` = Almost Done), while Instant Outbound accepts an explicit committed `app_version` per call (`out-0a40cd97-a` used `v3`, `out-5e7126a8-b` used `v4` independently while inbound stayed on `v3`).

---

## Decisions Needed Before Any Repair Phase

1. **M2W Realty assistant identity:** Keep **`Priya`** (update greeting on a new draft) or switch workspace `agentName` to **`Geetakshi`**?
2. **PR Sparkz greeting:** Restore **`"PR Sparkz"`** in place of **`"Sumit"`** on a new draft?
3. **Provider app topology:** Republish M2W Realty and PR Sparkz as new committed versions (`v8+`) on the shared app **`Oops-We-Did-42f53e52-3eee`** *(inspecting/backing up remote draft `v7` first)*, OR create separate Sarvam apps inside `Shreyash's Workspace`?
4. **Cleanup approval:** Approve backing up and clearing the stale unused `platformsettings.businessProfile` / `platformsettings.sarvamMcpAuth` and `company-pr-sparkz-oqdf__platformsettings` legacy fields (and improving `resolveCompanyInboundScript` so M2W also surfaces `SCRIPT_APP_MISMATCH`)?

**Stopping here per instructions — zero code, DB, routing, or provider mutations were performed during this diagnostic phase.**
