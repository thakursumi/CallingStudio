# Test Coverage Gaps & Code Hygiene Audit

**Audit Date:** `2026-12-24` | **Last Executed Result:** `npm test` → **`200` executed / `200` passed / `0` failed / `0` skipped**; `npm run build` → pass (`3.08s`); `npm run check` → pass.

---

## 1. Test Suite Inventory (`38` Server Files + `1` Client File)

| Metric | Count |
| --- | ---: |
| Server test files (`server/test/*.test.js`) | `38` (`17,489` lines) |
| Total `test(` matches across server files | `230` (`200` executed by `node --test`) |
| Skipped / TODO tests | `0` |
| Files using `globalThis.fetch =` mocks | `14` files (`59` mock overrides) |
| Files reading source text for regex checks | `1` (`legacyCompanyRepair.test.js` — `3` `readFile` checks) |
| Client test files (`client/test/api.test.js`) | **`1` file (`1` test!)** |
| Browser / E2E tests (Playwright/Cypress) | **`0`** |
| Tests running against real MongoDB Atlas | **`0`** *(isolated in-memory/temp JSON stores)* |

| Test File | `test(` | `assert.` | `mockFetch` | Mongo refs | HTTP refs |
| --- | ---: | ---: | ---: | :---: | :---: |
| `agentConfigurationSafety.test.js` | 4 | 19 | 0 | N | N |
| `agentDraftLifecycle.test.js` | 3 | 35 | 0 | Y | N |
| `agentRepairMigration.test.js` | 1 | 19 | 0 | Y | N |
| `auditRepairRegressions.test.js` | 11 | 92 | 3 | N | Y |
| `businessOps.test.js` | 7 | 82 | 7 | Y | Y |
| `businessTransformation.test.js` | 4 | 81 | 0 | Y | Y |
| `callHistory.test.js` | 2 | 64 | 0 | Y | Y |
| `callSummary.test.js` | 9 | 103 | 11 | Y | Y |
| `callTransfer.test.js` | 6 | 122 | 0 | Y | Y |
| `callingHours.test.js` | 2 | 4 | 0 | N | N |
| `campaignArchiveMigration.test.js` | 1 | 8 | 0 | N | N |
| `campaignDialer.test.js` | 5 | 22 | 0 | Y | N |
| `companies.test.js` | 8 | 65 | 0 | Y | Y |
| `credentialVault.test.js` | 2 | 13 | 0 | Y | N |
| `crmSarvamAuthoring.test.js` | 2 | 108 | 4 | Y | Y |
| `customerAccounts.test.js` | 3 | 44 | 2 | Y | N |
| `dashboardControl.test.js` | 4 | 57 | 2 | Y | Y |
| `dashboardUx.test.js` | 3 | 40 | 0 | Y | Y |
| `dataSyncFreshness.test.js` | 3 | 46 | 0 | Y | Y |
| `followupsModule.test.js` | 3 | 81 | 0 | Y | Y |
| `inboundRouting.test.js` | 6 | 48 | 0 | N | Y |
| `leadsCrm.test.js` | 3 | 62 | 0 | Y | Y |
| `legacyCompanyRepair.test.js` | 6 | 52 | 2 | Y | N |
| `masterAdmin.test.js` | 6 | 98 | 0 | N | Y |
| `mongoPersistence.test.js` | 11 | 109 | 0 | Y | Y |
| `multiCompany.test.js` | 13 | 122 | 0 | Y | Y |
| `naturalVoice.test.js` | 24 | 67 | 6 | Y | Y |
| `outbound-errors.test.js` | 4 | 22 | 0 | N | N |
| `outboundPage.test.js` | 3 | 43 | 0 | Y | Y |
| `platform.test.js` | 9 | 59 | 2 | Y | Y |
| `productionGoLive.test.js` | 8 | 50 | 0 | Y | Y |
| `pronunciations.test.js` | 2 | 36 | 0 | Y | Y |
| `samvaad.test.js` | 19 | 327 | 4 | Y | Y |
| `scriptLifecycle.test.js` | 11 | 263 | 8 | Y | Y |
| `scriptManagement.test.js` | 6 | 91 | 4 | Y | Y |
| `selfServiceWorkspaces.test.js` | 9 | 172 | 4 | Y | Y |
| `sheetImport.test.js` | 4 | 53 | 0 | Y | Y |
| `transferScriptPreservation.test.js` | 3 | 13 | 0 | N | N |

---

## 2. Critical Coverage Gaps
1. **Zero UI/E2E browser tests** (Playwright) covering login, Workspace Admin password lock/unlock, company switching, `Set Incoming`, `Save Draft` + `Publish Changes`, call detail drawer, recording playback, and responsive layouts.
2. **Only 1 client unit test** (`client/test/api.test.js`) — React state, `AgentsPage` draft save, `PublishChangesModal`, `OutboundCallsPage`, `CompanySwitcher`, and `friendlyErrors` have zero automated JS/DOM tests.
3. **Zero test for `POST /api/webhooks/n8n/callback` with empty `N8N_WEBHOOK_SECRET`** (missed **P0 `ISSUE-001`**).
4. **Zero test for `deployApprovedVersion()` updating `inbound_calling_route`** (missed **P1 `ISSUE-003`**).
5. **Zero test for `sarvamMcpOAuth` concurrent refresh-token race / transient 5xx wiping tokens / restart during PKCE flow** (missed **P1 `ISSUE-004` & `ISSUE-005`**).
6. **Zero test for non-global-admin customer account `owner` hitting `requireWorkspaceAdminSession`** (missed **P1 `ISSUE-006`**).
7. **Zero test for Campaign CSV export formula injection** (missed **P2 `ISSUE-014`**).
8. **Zero real MongoDB index / `explain` / unique constraint tests** (missed `ISSUE-018` & `ISSUE-019`).
9. **Zero test for `sharedLineLease` crash recovery & concurrent cross-process activation** (missed `ISSUE-007`).
10. **Zero Railway container / production env startup validation test.**

---

## 3. Code Hygiene Findings
- **Unused client files (`ISSUE-038`, `7` files):** `AgentStatusHeader.jsx`, `BasicSetupTab.jsx`, `HumanTransferHistoryPanel.jsx`, `SalesScriptTab.jsx` (`1,422L`), `SarvamKnowledgeSyncCard.jsx`, `SimpleConversationModal.jsx`, `TestPublishTab.jsx` (`1,545L`).
- **Unused server files:** `0` detected.
- **`TODO` / `FIXME` / `HACK` / `XXX` / `TEMP` comments:** `0` across `server/src` & `client/src`.
- **Duplicate logic (`ISSUE-039`):** Greeting mismatch regex duplicated between `CallingScriptTab.jsx:29` and `companyAgentIdentity.js`.
- **Test-only branches in production source (`ISSUE-040`):** `41` occurrences (`isTest`, `nodeEnv === 'test'`, `fixtureOnly`, `deterministicSimulatedReply`, `allowDevAuth`, `bypassWorkspaceAdminForLegacyTests`).
- **Outdated/vulnerable deps (`ISSUE-002`, `ISSUE-013`):** `mongoose` (High) and `mongodb` (Moderate).

## 4. Evidence Classification
- **Unit/Integration tested (mocked/local store):** Core routes, CRM logic, migrations `001`–`007`, draft lifecycle, webhook auth (Sarvam), RBAC, sheet import, date resolution.
- **Verified against real Sarvam readback:** Shared app `v3`, `v4`, `v7`, `v8`, `v10`, deployment `Oops-We-Did-642277f3-721c`.
- **Verified via historical live calls:** Completed records present for all 4 companies.
- **Not verified:** Live browser click-through (blocked by subagent `429`), live Sarvam push webhooks (`webhook_config.url: null`), live 24h refresh rotation, Railway container deployment.
