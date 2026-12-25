# AI Calling Studio — System Audit Report

**Audit date:** 2026-12-24
**Scope:** Existing standalone installation with four workspaces; audit-only
**Result:** Post-repair verification is recorded below. Historical findings and roadmap items further down describe the pre-repair snapshot and are superseded where noted.

## Post-repair verification — 2026-12-24

- All four companies now resolve to the same connected Sarvam customer account. Its authorized shared number and active deployment were verified with a read-only provider response (HTTP 200); no additional number was bought or generated.
- M2W Realty and PR Sparkz retain their own company CRM scripts (Sarvam v46 and v59). Their published versions were read back and verified against the connected Sarvam workspace. Oops! We Did It v3 remains the inbound owner; Almost Done v4 remains company-specific outbound.
- MongoDB is operational and ping/write-read verified. Outbound calling is blocked by the provider’s HTTP 402 response: Sarvam credits or billing activation are required. The UI shows the same blocker and keeps calling disabled.
- Full server suite: 191 passed, 0 failed. Client production build passed (2,089 modules). API health returned HTTP 200 after restart and reports the HTTP 402 blocker.
- No paid calls or live deployment changes were made. No CRM history collections were edited. MongoDB still reports `audit_only` local-to-cloud differences, so those historical mismatches remain for row-level review; no sync or reconciliation was run.
- The shared account supports separate published outbound versions at the application layer. M2W and PR’s older Sarvam app IDs differ from the current shared inbound app, so the company switcher will not make either one the default inbound owner. That would require publishing to the shared inbound app and is outside this repair’s no-live-deployment-change boundary.

Current MongoDB snapshots (customers, leads, calls, transcripts, recordings, summaries, follow-ups, appointments):

| Company | Customers | Leads | Calls | Transcripts | Recordings | Summaries | Follow-ups | Appointments |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| M2W Realty | 20 | 504 | 159 | 136 | 137 | 167 | 13 | 9 |
| PR Sparkz | 2 | 2 | 10 | 10 | 10 | 9 | 0 | 0 |
| Oops! We Did It | 1 | 1 | 21 | 12 | 12 | 13 | 0 | 0 |
| Almost Done | 1 | 1 | 6 | 2 | 2 | 3 | 0 | 0 |

The original audit below is retained as a pre-repair snapshot; its claims that M2W/PR lacked a shared route, that Bambora content failed M2W identity validation, that live provider status was unverified, and that browser checks were unavailable no longer describe the current state.

## Executive summary

The installation has separate CRM collections for each company, shared platform-level authentication and provider integration records, and backend routes for calls, scripts, campaigns, follow-ups, appointments, reports, and administration.

The main calling blocker is configuration scope. M2W Realty and PR Sparkz use the legacy account scope and have no usable scoped Sarvam keys, app/deployment, connection, or calling-number fields. Oops! We Did It and Almost Done share one configured Sarvam account integration. The local health endpoint is evaluated in the default M2W workspace and reports provider verification, inbound, and outbound readiness as false.

For Oops and Almost, the database stores the same Sarvam app and number configuration while their current saved outbound publications reference app versions 3 and 4. The outbound implementation supplies app version per request, matching Sarvam’s published API contract. This is code-level support only: no live calls or concurrent calls were made, so provider acceptance and actual concurrent routing remain unverified. The configured deployment owner is Oops. If an inbound webhook has no matching attempt, interaction, app, or deployment identifiers, the fallback owner is the global live company, currently PR Sparkz. That ownership mismatch needs resolution before inbound routing can be certified.

The latest saved Oops quality run was blocked on HTTP 402 for no credits, with 0/8 checks passed. Historical call records contain 7 Oops and 3 Almost failures categorized as HTTP 402. Credits were not checked again. M2W’s stored provider-live script still contains retired Bambora Farms content and is rejected by the current identity guard.

MongoDB reads found M2W relationship orphans: 8 summaries without a call, 1 appointment whose source call is absent, 2 leads and 2 follow-ups linked to missing customers. No duplicate business keys were found in the audited collections. Direct CRM UI counts could not be compared because the authenticated browser session was unavailable.

## Scope and limits

This audit read source files, ran non-mutating MongoDB queries, checked local HTTP health, ran the automated suite and build checks, and reviewed provider documentation. No MongoDB records, scripts, credentials, or provider settings were changed. No paid calls, live provider verification, script publication, OAuth refresh, or destructive migration was performed.

The worktree already contained local application edits from the earlier repair phase when this audit began. This phase added only this report; it did not alter those application edits. A prior backup and Git checkpoint are available at:

- Backup: /Users/sumitthakur/Desktop/CallingStudio-secure-backup-2026-12-24T06-16-32-185Z
- Checkpoint: 3f1fc06 — checkpoint: before multi-company calling repair

Browser automation inventory returned no browser session because the browser access host was unavailable. Therefore browser console inspection, authenticated login, page-refresh/company-switch behavior, and button/form/filter testing were not performed. Direct local HTTP checks returned HTTP 200 for the Vite root and API health endpoint.

## Architecture reviewed

- **Frontend:** React 19, Vite, React Router, lazy-loaded workspace, CRM, calls, admin, and reports pages. Main routes are in [client/src/App.jsx](client/src/App.jsx#L637).
- **Backend:** Node/Express API. Route groups are mounted in [server/src/app.js](server/src/app.js#L463), including auth, companies, agents/knowledge, leads, calls, transfers, appointments, follow-ups, campaigns, integrations, and Samvaad.
- **Data:** Mongoose models live in [server/src/db/models.js](server/src/db/models.js#L245). The default company uses base collections; other companies use company-prefixed collections. Platform users, settings, and customer-account integrations are global. Tenant routing and integration resolution are in [server/src/db/companies.js](server/src/db/companies.js#L782).
- **Calling:** Outbound calls resolve company/provider context, verify the current company’s publication, then send app ID and app version in the request payload. Call attempts and failed provider responses are persisted.
- **Inbound/webhooks:** Samvaad webhooks are authenticated and resolved to a company by stored attempt/interaction, provider deployment identity, or fallback owner. Current fallback and configured deployment ownership do not agree.
- **Background work:** Campaign queue, provider sync, follow-up scheduler, and native post-call workflows start from [server/src/index.js](server/src/index.js#L21).
- **n8n:** Current local health reports native backend mode and no configured n8n webhook. Four workflow templates validate. Native equivalents exist and are covered by automated tests; the external n8n Cloud account was not checked.

## Findings

### P0 — M2W and PR do not have the configured shared Sarvam route

**Affected companies:** M2W Realty and PR Sparkz
**Issue:** Neither company has a stored integration containing voice/model credentials or the required org, workspace, app, deployment, connection, and number values. Their company profile provider fields are also empty. The two companies are in the legacy account scope, while Oops and Almost share a separately configured customer account.

**Root cause:** When the configured customer-account ID differs from the legacy owner account, provider resolution deliberately clears environment-managed keys and route identifiers for the legacy account. This prevents cross-account credential leakage, but leaves M2W and PR without a dialable route.

**Evidence:** Read-only Mongo checks found no usable scoped route fields for M2W or PR. Direct health for the default M2W workspace reported Sarvam configured false and outbound/inbound readiness false. Source: [server/src/db/companies.js](server/src/db/companies.js#L952), [server/src/services/telephony.js](server/src/services/telephony.js#L14), [server/src/config/env.js](server/src/config/env.js#L54).

**Reproduction:** After an authorized workspace login, inspect the provider status while switched to M2W or PR. The outbound path has no authorized caller number and returns before sending a provider request. Do not test by placing a call.

**Recommended fix:** Confirm the intended Sarvam customer account and phone ownership with the account owner. Then configure a single, explicit shared account integration for all intended workspaces, while keeping each workspace’s script identity isolated. Do not copy credentials into the legacy scope until the account mapping is confirmed.

**Regression risk:** A careless account remap could expose one tenant’s keys or number to another.
**External access/payment:** Sarvam account access and number/deployment confirmation required. No call payment is required just to correct stored configuration.

### P0 — Stored provider failures show an insufficient-credit blocker

**Affected companies:** Oops! We Did It and Almost Done
**Issue:** Oops’ latest saved live quality report is blocked with HTTP 402, 0/8 checks passed, and provider failure category no credits. MongoDB contains 7 Oops and 3 Almost failed call records categorized as HTTP 402. The failures were persisted with corresponding call events, so the call rows did not disappear.

**Root cause:** The shared Sarvam account returned the no-credit response. The two workspaces share the same provider integration record, so this account-level issue affects both.

**Evidence:** Saved Oops version 5 quality report recorded HTTP 402 and zero passed checks. The latest such stored response is dated 2026-12-22. Read-only call/event counts show 7 Oops and 3 Almost HTTP 402 failures. Source for the outbound failure persistence is [server/src/services/samvaad.js](server/src/services/samvaad.js#L2035).

**Reproduction:** Review the saved version quality report and call-event status for the two workspaces. No request was sent during this audit. Current credit balance was not checked.

**Recommended fix:** Confirm credits and account billing in Sarvam, then run a permitted provider quality check. Keep the existing live version until a real provider test passes; do not convert blocked checks to success.

**Regression risk:** Republishing or retrying before confirming the right account and app version can replace the shared line’s working configuration or create more failed attempts.
**External access/payment:** Sarvam account access and possibly payment/credits required.

### P1 — Inbound routing has two possible owners

**Affected companies:** Oops! We Did It and PR Sparkz; potentially all companies sharing the line
**Issue:** The stored shared integration names Oops as deployment owner. The platform’s global live company and script owner are PR Sparkz. A webhook with a matching provider deployment/app ID resolves to Oops; an event without a matching stored call or provider identity can fall back to PR.

**Root cause:** Inbound ownership uses provider identifiers when present, then the global live-company fallback. The configured account-level deployment owner is company-specific, while the fallback is a separate global setting. The actual current Sarvam webhook payload and deployment were not inspected live.

**Evidence:** Read-only settings show the Oops deployment owner and global live owner PR. Source: [server/src/db/companies.js](server/src/db/companies.js#L728), [server/src/app.js](server/src/app.js#L340), [server/src/routes/samvaad.js](server/src/routes/samvaad.js#L49).

**Reproduction:** Trace a new inbound webhook lacking attempt/interaction IDs and provider app/deployment identifiers in a test fixture. The current fallback is the global live company. Do not send a real inbound call.

**Recommended fix:** Declare Oops as the single inbound owner and make unmatched inbound events fail closed instead of silently using the legacy global fallback. Confirm that the provider includes the identifiers used for routing before enabling the line.

**Regression risk:** Strict fail-closed routing can reject incomplete provider callbacks until their payload mapping is corrected.
**External access/payment:** Read-only Sarvam deployment/webhook access is needed to confirm live payload fields; no paid test call is required for the code change.

### P1 — M2W stored live script contains retired Bambora Farms identity

**Affected company:** M2W Realty
**Issue:** The M2W collection contains a provider-live verified record for CRM script version 47 / provider version 46 whose saved script content still mentions Bambora Farms. A second version record is also marked live for a different M2W agent but has no verified publish result.

**Root cause:** Legacy M2W/Bambora script content remains in the version history and one record retains a live publication marker. Current identity validation correctly flags Bambora even for the legitimate M2W workspace.

**Evidence:** Read-only inspection checked saved script text for identity markers without printing script content. [server/src/services/companyAgentIdentity.js](server/src/services/companyAgentIdentity.js#L29) rejects the retired brand; [server/src/services/scriptLifecycle.js](server/src/services/scriptLifecycle.js#L2362) applies that guard before deployment. The current global live company is PR, so this is not evidence that M2W is currently the line owner.

**Reproduction:** Review M2W version history and run the existing identity check against the marked live version. Do not publish or overwrite it during the audit.

**Recommended fix:** Preserve the legacy version for history, create a clean M2W draft from approved facts, and only publish after a real identity and provider verification pass.

**Regression risk:** Replacing the wrong agent/version can remove useful history or update the shared provider app.
**External access/payment:** Admin approval and live provider verification required before publication; testing may require paid credits.

### P1 — M2W call-related records have unresolved references

**Affected company:** M2W Realty
**Issue:** The database has 8 call summaries whose call IDs are absent from the call collection, 1 appointment whose source call is absent, 2 leads linked to missing customer IDs, and 2 follow-ups linked to missing customer IDs. One completed call also has no linked transcript and one has no linked recording. No duplicate business keys were found in the audited collections.

**Root cause:** The referenced call/customer records are not present in the current M2W collection set. The audit cannot establish whether they were intentionally archived, removed before this audit, or failed to synchronize.

**Evidence:** Direct read-only counts: M2W has 159 calls, 167 summaries, 136 transcripts, 137 recordings, 13 follow-ups, and 9 appointments. No unmatched references of these kinds were found in PR, Oops, or Almost.

**Reproduction:** Compare each summary callId and appointment sourceCallId with the M2W calls collection, and each lead/follow-up customerId with customers. IDs and personal data were not printed in this report.

**Recommended fix:** Export the affected IDs and reconcile them against backups and provider history before changing records. Repair links only when provenance is established; do not delete these rows as a cleanup shortcut.

**Regression risk:** Guessing links can attach call analysis or appointments to the wrong person.
**External access/payment:** Backup/provider history access may help; no payment is required for database reconciliation.

### P2 — Health status is scoped to M2W, not the whole installation

**Affected companies:** All four
**Issue:** The unauthenticated health endpoint reported zero failed call events, while direct database reads found 8 failed Oops events and 3 failed Almost events. It also reports provider status for the default M2W scope, not a four-company roll-up.

**Root cause:** The health handler reads settings and events through the scoped store while the health route bypasses company selection and therefore uses the default M2W context.

**Evidence:** Local health returned database operational, providerVerified false, outboundReady false, inboundActive false, n8nConfigured false, native_backend mode, and failedEventsCount 0. MongoDB contained 11 failed events in Oops and Almost. Source: [server/src/app.js](server/src/app.js#L180).

**Reproduction:** Compare GET /api/health with read-only per-company CallEvent counts.

**Recommended fix:** Separate database liveness from provider readiness and aggregate provider/event status across all companies, or label the endpoint as default-workspace-only.

**Regression risk:** A global aggregation can overstate impact if one workspace’s provider failure is shown as an installation-wide outage.
**External access/payment:** None.

### P3 — Small white-label and dependency cleanup items

**Affected companies:** Future client installations
**Issue:** Runtime source still contains one M2W-specific legacy knowledge-base name. npm dependency inventory reports one extraneous platform-specific Rollup package; no missing or invalid top-level dependencies were reported.

**Root cause:** Installation-specific legacy support remains in source and the local package tree contains a platform package not declared as a direct dependency.

**Evidence:** [server/src/services/sarvamMcp.js](server/src/services/sarvamMcp.js#L2159); npm ls --depth=0 output. Source/config scan found no personal email address or old n8n Cloud URL in runtime files.

**Recommended fix:** Review the legacy name before packaging another client’s installation. Leave the Rollup package alone unless a clean install reproduces a dependency issue; the production build passes.

**Regression risk:** Removing legacy knowledge aliases can break existing imports or migration recognition.
**External access/payment:** None.

## Shared Sarvam account, number, and script routing

### Account and route evidence

| Company | Account integration evidence | App/deployment/connection/number | Current evidence |
|---|---|---|---|
| M2W Realty | Legacy account scope; no usable stored integration | Missing in scoped config | Provider route not ready |
| PR Sparkz | Legacy account scope; stored legacy row has no usable route values | Missing in scoped config | Provider route not ready |
| Oops! We Did It | Shares configured account with Almost | Stored app, deployment, connection, and number | Deployment owner is Oops |
| Almost Done | Shares configured account with Oops | Same stored integration | Outbound-only publication; inbound owner remains Oops |

Sensitive credential and phone values were not printed. The integration store seals credentials at rest in [server/src/services/customerAccounts.js](server/src/services/customerAccounts.js#L90).

### Outbound script selection

The local implementation chooses the current verified published company script and sends its app ID and app version in the outbound request. For the shared Oops/Almost app, the database records Oops provider version 3 and Almost provider version 4. Sarvam’s [Create outbound call API](https://docs.sarvam.ai/api-reference/instant-outbound/create?explorer=true) accepts app_version inside each request’s app_config. This supports per-request version selection at the API contract level. It does not establish that the currently stored provider versions are live, that the credits issue is resolved, or that simultaneous calls behaved correctly. No outbound request was sent for this audit.

The M2W and PR records do not have a current account-scoped provider route. PR’s version 59 is marked live in CRM data, while version 60 is marked tested but its saved test report is provider_blocked with missing credentials and 0/8 passed. M2W’s provider version 46 record includes Bambora content. These saved states are not proof of current provider runtime.

### Inbound policy

The configured shared integration says Oops owns the inbound deployment; Almost is outbound-only. Sarvam documents inbound deployments as assigning an agent version to one or more phone numbers in its [deployment API](https://docs.sarvam.ai/voice-agents/api/deployments/create) and describes number use for inbound or outbound routing in its [telephony guide](https://docs.sarvam.ai/voice-agents/deploy/telephony). The local fallback owner is currently PR Sparkz, so unmatched webhook routing is not aligned with the stored deployment owner. No live provider deployment was inspected.

## MongoDB counts and relationships

Counts below come from direct collection reads. They were not compared with authenticated CRM table totals because the browser UI was unavailable.

| Company | Customers | Leads | Calls | Transcripts | Recordings | Summaries | Follow-ups | Appointments | Campaigns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| M2W Realty | 20 | 504 | 159 | 136 | 137 | 167 | 13 | 9 | 1 |
| PR Sparkz | 2 | 2 | 10 | 10 | 10 | 9 | 0 | 0 | 0 |
| Oops! We Did It | 1 | 1 | 20 | 11 | 11 | 11 | 0 | 0 | 0 |
| Almost Done | 1 | 1 | 5 | 1 | 1 | 1 | 0 | 0 | 0 |

Call status counts:

- M2W: 138 completed, 14 busy, 4 no-answer, 3 failed.
- PR: 10 completed.
- Oops: 11 completed, 8 failed, 1 initiated.
- Almost: 1 completed, 3 failed, 1 initiated.

No duplicate business-key groups were found for customer, lead, call, transcript, recording, summary, follow-up, or appointment IDs in these collections. Collection scoping and the company ID map match the four expected workspaces. The report does not infer that orphan records were lost; it records only that their references cannot currently be resolved.

## Script publication lifecycle

The code includes draft persistence, provider sync, explicit commit confirmation, post-commit test requirements, deployment confirmation, provider read-back, version history, rollback, and a shared-line lease. Deploy code rejects uncommitted versions and blocked/fixture-only tests. See [server/src/routes/agents.js](server/src/routes/agents.js#L760) and [server/src/services/scriptLifecycle.js](server/src/services/scriptLifecycle.js#L2322).

Automated tests cover draft persistence/restart, provider errors, identity guards, and deploy/publish safety. Current Mongo state still contains the following blockers:

- M2W provider version 46 / CRM version 47 is marked live and contains Bambora content; identity check rejects it.
- PR provider version 59 is marked live in records, but its account route is not configured. Version 60 is provider-blocked, with 0/8 passed.
- Oops version 3 is marked live; candidate provider version 5 is committed, but the saved quality report is blocked by HTTP 402, with 0/8 passed.
- Almost version 4 is marked live with outbound_verified; candidate provider version 6 is committed. Current live credits and deployment status were not checked.

Publishing updates are serialized with a shared-line lease in [server/src/services/sharedLineLease.js](server/src/services/sharedLineLease.js#L4). This reduces simultaneous publish mutations, but no concurrent live call test was run. No rollback or publish was performed during the audit.

## Call lifecycle and n8n

| Stage | Audit result |
|---|---|
| Outbound request guard and payload assembly | PASS by code and automated tests; no live call |
| Provider acceptance and call connection | NOT TESTED live |
| Webhook authentication and company resolution | PASS by code/tests; live provider payload and owner mismatch remain unverified |
| Call persistence on provider failure | PASS; failed records and events are present in Mongo |
| Transcript/recording retrieval and playback | PARTIAL; database records exist, one completed M2W call lacks each artifact, browser playback not tested |
| AI analysis and customer qualification | PASS by automated tests; not re-run against all production records |
| Follow-up/appointment/campaign workflows | PASS by native workflow tests; CRM UI not tested |
| n8n Cloud | NOT TESTED; current health says not configured |
| Native backend workflows | PASS in automated tests; current local mode is native_backend |

Native workflow code includes lead follow-up, DNC, appointment verification, and campaign outcome handling. A regression test confirms a call record remains when AI analysis fails. The four JSON workflows pass the repository validator. Native workflow evidence is not proof that an external n8n Cloud account is active or needed.

## Authentication and company isolation

Password storage uses a passwordHash field, and login compares the submitted password with bcrypt. Workspace Admin requires a reauthentication password, an allowed company-admin role, and a user/company-bound session with a one-hour maximum and 15-minute idle timeout. The test-only bypass is gated on test environment. Tenant business collections are routed via the active company context. Relevant source: [server/src/db/models.js](server/src/db/models.js#L7), [server/src/routes/auth.js](server/src/routes/auth.js#L155), [server/src/middleware/auth.js](server/src/middleware/auth.js#L54).

The automated suite includes Workspace Admin scope and idle-expiry tests. Live login, logout, company switching, multiple tabs, refresh, expired sessions, and team-member permissions were not manually tested because no authenticated browser session was available. No authentication bypass was used in this audit.

OAuth refresh logic supports stored refresh tokens and expiration handling in [server/src/services/sarvamMcpOAuth.js](server/src/services/sarvamMcpOAuth.js#L522). Stored records include refresh-token and expiry metadata, but token validity and the previous 24-hour reconnect behavior were not verified because no live refresh was attempted. Oops and Almost share one account integration, so account-level reconnect/refresh affects both.

## CRM UI test matrix

All interaction-level tests below are NOT TESTED for each company. The browser access host returned no browser session, and no login credentials were submitted.

| Module | M2W Realty | PR Sparkz | Oops! We Did It | Almost Done |
|---|---|---|---|---|
| A. Overview Dashboard | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| B. My Companies | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| C. Make a Call | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| D. Call History | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| E. Customers and Leads | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| F. Campaigns | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| G. Follow-ups | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| H. Appointments | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| I. Reports and Analytics | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| J. Workspace Admin | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| K. Company Profile | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| L. Integrations | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| M. Calling Numbers | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| N. AI Assistant | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| O. Scripts and Knowledge Base | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| P. Team and Permissions | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| Q. Activity Logs | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| R. Security and Privacy | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| S. Workspace Settings | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| T. User Profile | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| U. Notifications | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |

## Verification matrix by company

| Company | MongoDB data | Shared provider route | Script publication | Inbound routing | CRM UI |
|---|---|---|---|---|---|
| M2W Realty | PASS — direct read succeeded; relationship issues listed above | FAIL — scoped Sarvam route fields missing | FAIL — stored provider-live script contains retired Bambora content | NOT TESTED — no route; global fallback currently PR | NOT TESTED |
| PR Sparkz | PASS — direct read succeeded; no audited orphans | FAIL — scoped Sarvam route fields missing | FAIL — version 59 marker exists, but route is missing; version 60 test was blocked | NOT TESTED — global fallback owner, no verified live deployment | NOT TESTED |
| Oops! We Did It | PASS — direct read succeeded; no audited orphans | NOT TESTED — stored shared config exists; live provider state not checked | EXTERNAL BLOCKER — candidate version 5 quality run received HTTP 402, 0/8 passed | NOT TESTED live — stored deployment owner is Oops | NOT TESTED |
| Almost Done | PASS — direct read succeeded; no audited orphans | NOT TESTED — uses the same stored account integration as Oops | NOT TESTED — version 4 has outbound_verified marker; current provider state not checked | NOT TESTED — configured as outbound-only under Oops deployment | NOT TESTED |

## White-label readiness

This is not a SaaS conversion. A new standalone client installation would need:

1. Client-owned MongoDB Atlas database, database user, allowlisted network, and a stable MONGODB_URI.
2. Stable JWT_SECRET and PROVIDER_CREDENTIALS_KEY so sessions and encrypted provider credentials remain valid after restarts.
3. Client-owned Sarvam account and workspace/API access, OAuth client/redirect registration if using OAuth, voice/model credentials, app/version IDs, deployment/connection IDs, and verified phone ownership.
4. An explicit inbound owner and per-company outbound routing plan for every number. Current data is not a four-company account mapping.
5. Public domain, TLS, CORS origins, PUBLIC_APP_URL, and webhook base URL/secret. Current development defaults should not be reused for a delivered install.
6. Initial administrator and email/verification delivery configuration, company profiles/mappings, retention and recording-consent policy.
7. n8n is optional in current local mode; native backend workflows are active. If the client requires n8n, it also needs its own webhook URLs and secrets.

No payment integration is required by the repository for standalone delivery. Sarvam usage/credits and phone service are external provider dependencies.

## Test and runtime evidence

- npm test: 185 passed, 0 failed.
- npm run build: passed; Vite transformed 2,088 modules.
- npm run check: passed.
- npm run check:workflow: all four workflow JSON files validated.
- npm ls --depth=0: no missing or invalid dependencies; one extraneous Rollup platform package reported.
- Local API GET /api/health: HTTP 200, MongoDB operational, providerVerified false, outboundReady false, inboundActive false, telephonyReady false, n8nConfigured false, native_backend mode.
- Local API GET /api/ready: HTTP 200; this endpoint confirms database readiness, not provider calling readiness.
- Local Vite root: HTTP 200.
- MongoDB: read-only ping and collection reads succeeded.
- No live Sarvam API request, OAuth refresh, provider verification, call, script publish, or n8n Cloud check.

## Prioritized repair roadmap

1. **Resolve account and phone ownership:** confirm one intended Sarvam account and shared number, map all four workspaces to the intended account, and define Oops as the explicit inbound owner if that remains the policy. Keep M2W/PR calling blocked until their route is complete.
2. **Resolve provider credits and re-test honestly:** confirm the shared account balance, run the saved quality checks against the actual committed versions, and do not deploy a version without a passing provider-backed report.
3. **Reconcile inbound owner resolution:** make provider event ownership deterministic, fail closed on unmatched inbound identity, and confirm actual webhook fields from provider documentation or a read-only deployment inspection.
4. **Repair M2W script identity:** preserve Bambora history, create a clean M2W draft from approved facts, validate it, and publish only after external verification.
5. **Reconcile M2W orphan references:** compare orphan IDs with the secure backup and provider/export history, then restore or relink only with verified provenance.
6. **Make health installation-wide:** show database readiness separately from calling readiness and aggregate/label per-company provider errors so Oops/Almost failures are not hidden by M2W scope.
7. **Run authenticated browser regression:** after browser access is available, test each listed module for every company, including switching, refresh, permissions, filters, playback, and empty/error/loading states.
8. **Verify restart and token behavior:** with a stable client-owned credential key, test backend restart, OAuth expiry refresh, provider timeout, and database reconnect without paid calls where possible.
9. **Prepare a client-specific installation checklist:** remove or map legacy M2W-specific source references only after confirming they are not needed for historical migration or imports.

No roadmap item above was implemented in this audit phase.
