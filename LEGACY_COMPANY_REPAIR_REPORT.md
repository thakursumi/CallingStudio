# Legacy Company Repair Report (`M2W Realty` & `PR Sparkz`)

**Date:** `2026-12-24`
**Primary Evidence:** [LEGACY_COMPANY_ROOT_CAUSE_REPORT.md](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/LEGACY_COMPANY_ROOT_CAUSE_REPORT.md)
**Phase Status:** **COMPLETE & VERIFIED** — Both `M2W Realty` and `PR Sparkz` are published and verified on the shared Sarvam application `Oops-We-Did-42f53e52-3eee` with `scope: "instant_outbound"`. Live inbound deployment `Oops-We-Did-642277f3-721c` remains pinned to `Oops! We Did It` (`v3`).

---

## 1. Draft Save Before Publish Error — Root Cause & Repair

**Symptom:** The CRM Publish Changes dialog stopped at `"Save Assistant Draft"` with `"Could not save draft before publishing."` ([PublishChangesModal.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/components/agents/PublishChangesModal.jsx)).

**Root causes found:**
1. **`saveDraftToBackend()` silently returned falsy values** in [AgentsPage.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/AgentsPage.jsx):
   - `if (!selectedAgent || !canEdit) return activeDraftOrLiveVersion;` returned `null`/`undefined` instead of throwing an error.
   - The empty-script guard checked `commonInstructions`, `inboundScript`, and `outboundScript` (ignoring `systemPrompt`) and returned `null` while setting page-level error text hidden behind the open modal.
   - `draftRes.version` was not validated for `versionId` before continuing.
2. **Stale `linkedVersionId` masked newer prepared drafts**:
   - `company-m2w` `scr-c6764431` pointed to `ver-7f802582` (`v48-draft`, `Geetakshi`) instead of `ver-d820032a` (`num: 49`, `Priya`).
   - `company-pr-sparkz-oqdf` `scr-f01b93a9` pointed to `ver-86e5c241` (`num: 8`, `Sumit`) instead of `ver-73162c5a` (`num: 9`, `Vidhi` / `PR Sparkz`).
3. **`PublishChangesModal.jsx` accepted `archived` versions as publishable drafts** (checking only `lifecycleStatus !== 'live'`).
4. **`deployApprovedVersion()` did not sync `commonInstructions`** back to the linked `CallScript` (leaving `scr-f01b93a9.commonInstructions` with `"Sumit"` until fixed).

**Fixes applied:**
- [AgentsPage.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/pages/AgentsPage.jsx): Throw explicit actionable errors for missing agent, missing edit permission, empty script (now also checking `systemPrompt`), and missing `savedVersion.versionId`; prefer a strictly newer active `local_draft`/`synced_draft` over a stale or archived `linkedVersionId` when only one active script exists.
- [PublishChangesModal.jsx](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/client/src/components/agents/PublishChangesModal.jsx): Restrict pre-publish reuse to `PUBLISHABLE_PREP_STATES` (`local_draft`, `synced_draft`, `committed`, `tested`) and replace the generic fallback error with an explicit diagnostic message.
- [scriptLifecycle.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/scriptLifecycle.js): Sync `commonInstructions` (`editedConfig.commonInstructions || editedConfig.systemPrompt || matchedScript.commonInstructions`) back to `matchedScript` on `deployApprovedVersion()`.
- Synced `scr-f01b93a9.commonInstructions` (`1620` chars, `Sumit=false`) and `scr-c6764431.commonInstructions` (`4557` chars, `Geetakshi=false`).
- Note: MongoDB `scriptauditlogs` confirmed zero `save_draft` POSTs reached the backend on `2026-12-24` before repair, consistent with the client-side early return/error masking.

---

## 2. Live Shared Sarvam Publication Results (Sequential, `instant_outbound`)

Pre-publish recheck confirmed live deployment `Oops-We-Did-642277f3-721c` was pinned to **`v3`** and remote draft `v7` matched committed `v6` (`promptSha: 397a755d006fed0c`). Existing backup at `server/data/backups/pre-legacy-repair-2026-12-24T09-22-09-639Z/` (`mode 0700`/`0600`) was preserved untouched.

### A. M2W Realty (`company-m2w`, `agent-bambora-sales`, `ver-d820032a`)
- **Synced & readback verified:** `remoteDraftVersion: 7`, `promptSha: 75a997c5250da0b0`, `contentVerifiedOnReadback: true`.
- **Committed provider version:** `Oops-We-Did-42f53e52-3eee` **`v7`** (`verifiedOnSarvam: true`).
- **8-Point Quality & Safety Checks:** **`8/8` passed** (`mode: sarvam_105b_live`, `testedSarvamAppVersion: 7`, `providerBlocked: false`, `blockedCount: 0`).
- **Published scope:** **`instant_outbound`** (`deploymentUpdated: false`, `inboundDeploymentVersion: 3`, `lifecycleStatus: live`, `sarvamWorkspaceVerification.verified: true`, `checkedAt: 2026-12-24T09:37:40.174Z`).
- **Committed prompt readback check (`4789` chars):** `hasPriya: true`, `hasBambora: true`, `hasGeetakshi: false`, `hasOops: false`, `hasAlmostDone: false`, `hasSumit: false`.
- **Active `CallScript` `scr-c6764431`:** `linkedVersionId: ver-d820032a`, `publishedVersion: 7`, `assistantName: Priya`, greetings & `commonInstructions` aligned (`Geetakshi=false`).
- **Preserved historical records:** `ver-8332ef62` (`appId: M2w-real-es-1ca006c2-df81`, `appVer: 46`, `checksum: efa4b837cdcd2818`, `status: archived`) and `ver-7f802582` (`v48-draft`, `checksum: efa4b837cdcd2818`, `status: archived`).

### B. PR Sparkz (`company-pr-sparkz-oqdf`, `agent-pr-sparkz-oqdf`, `ver-73162c5a`)
- **Synced & readback verified:** `remoteDraftVersion: 8`, `promptSha: 0b3c1a81ab749dee`, `contentVerifiedOnReadback: true`.
- **Committed provider version:** `Oops-We-Did-42f53e52-3eee` **`v8`** (`verifiedOnSarvam: true`).
- **8-Point Quality & Safety Checks:** **`8/8` passed** (`mode: sarvam_105b_live`, `testedSarvamAppVersion: 8`, `providerBlocked: false`, `blockedCount: 0`).
- **Published scope:** **`instant_outbound`** (`deploymentUpdated: false`, `inboundDeploymentVersion: 3`, `lifecycleStatus: live`, `sarvamWorkspaceVerification.verified: true`, `checkedAt: 2026-12-24T09:38:38.707Z`).
- **Committed prompt readback check (`5660` chars):** `hasVidhi: true`, `hasPRSparkz: true`, `hasSumit: false`, `hasOops: false`, `hasAlmostDone: false`, `hasBambora: false`, `hasM2W: false`.
- **Active `CallScript` `scr-f01b93a9`:** `linkedVersionId: ver-73162c5a`, `publishedVersion: 8`, `assistantName: Vidhi`, greetings & `commonInstructions` aligned (`Sumit=false`).
- **Preserved historical records:** `ver-825917d0` (`appId: M2w-real-es-1ca006c2-df81`, `appVer: 59`, `checksum: 4f64638a5ea85e4c`, `status: archived`) and `ver-86e5c241` (`appId: M2w-real-es-1ca006c2-df81`, `appVer: 60`, `checksum: e4ba2f28873ee425`, `status: archived`).

---

## 3. All 4 Companies — Verified Final State (Fresh Registry Reload)

| Company | Intended / Verified Assistant | Active Script Version | Provider App & Version | Checksum | Workspace Verified | Outbound Readiness | Incoming Routing Status | Blockers | Credits |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **M2W Realty** (`company-m2w`) | `Priya` / `Priya` | **`ver-d820032a`** (`num: 49`) | `Oops-We-Did-42f53e52-3eee` **`v7`** (`instant_outbound`) | `cf9a1f94d49415a6` | `true` | **`true`** | `not_default` (**eligible for Set Incoming**) | `[]` | `available` |
| **PR Sparkz** (`company-pr-sparkz-oqdf`) | `Vidhi` / `Vidhi` (`PR Sparkz`) | **`ver-73162c5a`** (`num: 9`) | `Oops-We-Did-42f53e52-3eee` **`v8`** (`instant_outbound`) | `6d36691f5743e6b9` | `true` | **`true`** | `not_default` (**eligible for Set Incoming**) | `[]` | `available` |
| **Oops! We Did It** (`company-oops-we-did-it-2f99dd6d`) | `Priya` / `Priya` | **`ver-a7400d25`** (`num: 3`, *unchanged*) | `Oops-We-Did-42f53e52-3eee` **`v3`** (`inbound_and_instant_outbound`) | `3684728c5714b392` | `true` | **`true`** | **`active_default`** | `[]` | `available` |
| **Almost Done** (`company-almost-done-e8e2cb98`) | `Vidhi` / `Vidhi` | **`ver-7a97aff3`** (`num: 3`, *unchanged*) | `Oops-We-Did-42f53e52-3eee` **`v4`** (`instant_outbound`) | `f27830f5babed08c` | `true` | **`true`** | `not_default` (**eligible for Set Incoming**) | `[]` | `available` |

- **Current incoming owner:** **`Oops! We Did It`** (`company-oops-we-did-it-2f99dd6d`, deployment `Oops-We-Did-642277f3-721c`, **`app_version: 3`**, calling number `+917965864612`).
- **Shared app migration audit (`auditCompaniesAgainstSharedApp`):** `ok: true`, **`requiresActionCount: 0`**, all 4 companies `migrationStatus: "compatible"`.
- **Live `/api/health`:** `ok: true`, `dbMode: "mongodb"`, `dbVerified: true`, `dbWriteReadVerified: true`, `providerVerified: true`, `databaseReady: true`, `inboundActive: true`, `outboundReady: true`, `telephonyReady: true`, `liveCallingReady: true`, `telephonyBlocker: ""`.
- **MongoDB record counts (zero records deleted):**
  - `company-m2w`: `161` callrecords (`+1` completed outbound call `out-5d5b4666-2`, `12.03s`, `scriptVersionId: ver-d820032a`, `2026-12-24T09:38:36.392Z`), `504` leads, `20` customers, `9` appointments, `137` transcripts, `138` recordings.
  - `company-pr-sparkz-oqdf`: `11` callrecords (`+1` completed outbound call `out-8cfba4ab-e`, `7.37s`, `scriptVersionId: ver-73162c5a`, `2026-12-24T09:39:56.881Z`), `2` leads, `2` customers, `0` appointments, `10` transcripts, `10` recordings.
  - `company-oops-we-did-it-2f99dd6d`: `22` callrecords, `1` lead, `1` customer, `0` appointments, `12` transcripts, `12` recordings.
  - `company-almost-done-e8e2cb98`: `7` callrecords, `1` lead, `1` customer, `0` appointments, `2` transcripts, `2` recordings.

---

## 4. Regression Testing & Build Verification

- **`npm test`:** **`200/200` passed** (`0` failed, `0` cancelled, `0` skipped) — includes new regression test in [legacyCompanyRepair.test.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/test/legacyCompanyRepair.test.js) covering `AgentsPage.jsx` draft-save error handling, stale `linkedVersionId` draft preference, `PublishChangesModal.jsx` `PUBLISHABLE_PREP_STATES` guard, and `scriptLifecycle.js` `commonInstructions` sync.
- **`npm run build`:** Passed (`vite build` in `3.08s`).
- **`npm run check`:** Passed (`node --check server/src/index.js`).
- **Immutability verified:** `Oops! We Did It` `ver-a7400d25` (`v3`, `3684728c5714b392`) and `Almost Done` `ver-7a97aff3` (`v4`, `f27830f5babed08c`) untouched.

---

## 5. Honest Verification Classification & Remaining External Notes

- **Locally verified readiness:** **PASS** across all 4 companies, fresh registry reload, `200/200` tests, build, and syntax check.
- **Actual provider acceptance:** **PASS** — Sarvam accepted and readback-verified `Oops-We-Did-42f53e52-3eee` `v7` (M2W Realty `Priya`) and `v8` (PR Sparkz `Vidhi`), with `8/8` live `sarvam_105b_live` checks passing for each, while keeping deployment `Oops-We-Did-642277f3-721c` pinned to `v3`.
- **Completed live call verification:** No paid calls were initiated by the agent. Two externally initiated outbound calls (`out-5d5b4666-2` on M2W Realty with `ver-d820032a` / `12.03s`, and `out-8cfba4ab-e` on PR Sparkz with `ver-73162c5a` / `7.37s`) appeared in MongoDB with `status: "completed"`; transcript/audio review of those calls was not performed.
- **Remaining external notes (non-blocking for outbound):**
  - `webhook_config.url` on `Oops-We-Did-642277f3-721c` is still `null` (relying on periodic polling sync).
  - `/api/health` still reports `failedEventsCount: 1` from an earlier failed event (`dataSyncStatus: "needs_attention"`).
  - `PR Sparkz`, `Oops! We Did It`, and `Almost Done` currently have empty human-transfer phone numbers (`transferPhone` not configured).
  - `server/src/index.js` note: full end-to-end interactive browser click-through of the `Save Draft` and `Publish Changes` buttons with Workspace Admin password unlock was not executed automatically (verified via code inspection, regression tests, live API health, and live `scriptLifecycle` pipeline).
