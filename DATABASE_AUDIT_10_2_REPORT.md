# Database Audit 10.2

Audit snapshot: 2026-12-22 14:00 UTC. MongoDB Atlas was reachable from this workspace. This report contains no connection strings, provider tokens, or unmasked phone numbers.

## Post-audit workspace update — 2026-12-22

MongoDB now contains two additional isolated workspaces: Oops! We Did It (`company-oops-we-did-it-2f99dd6d`) and Almost Done (`company-almost-done-e8e2cb98`), both under `acct-oops-almost-target`. They were initialized from the saved company profiles with fresh local drafts and empty CRM collections. The existing M2W Realty and PR Sparkz data, including the live-company pointer, was preserved. The new account has no provider credentials or deployed Sarvam agent yet.

## A — Database status

- Database: `m2w_calling_studio` on Atlas host `cluster0.v1yjtzt.mongodb.net`.
- MongoDB URI is configured on the backend. The frontend calls the backend API and has no MongoDB credentials.
- Atlas ping succeeded. The earlier `db:diagnose` run also passed the connection and write/read readiness checks.
- Inventory: 72 application collections and 7,753 documents at the snapshot time. The `_m2w_health_probes` collection was empty.
- When a Mongo URI is configured but storage is not verified, customer APIs now return `503 MONGODB_REQUIRED` instead of serving the local JSON mirror. Health and protected database recovery routes remain available.
- The local snapshot reconciliation is not clean: the read-only migration audit reports 1,745 candidate inserts, 1,758 candidate changes, and 3 pending local sync IDs. No sync was applied. Those rows need identity and ownership review before migration.

### Collection inventory

Counts are current at the snapshot time. Base collection names are the `company-m2w` namespace; other tenant collections use the full prefixed names shown below.

| Base/global collection | Documents | Classification |
|---|---:|---|
| `users` | 2 | Preserved; account membership incomplete |
| `agents` | 3 | Preserved legacy configuration |
| `agentscriptversions` | 12 | Preserved; 2 live, 1 draft, 9 archived |
| `callscripts` | 0 | Empty |
| `scriptauditlogs` | 233 | Preserved audit history |
| `knowledgeitems` | 34 | Preserved; includes legacy records |
| `customers` | 20 | Preserved after removal of one marked sample |
| `leads` | 504 | Preserved; no sample leads found |
| `callrecords` | 159 | Preserved after removal of 19 browser practice sessions |
| `callsummaries` | 167 | Preserved after removal of 19 practice summaries |
| `transcripts` | 136 | Preserved after removal of 7 practice transcripts |
| `recordings` | 137 | Preserved after removal of 1 practice recording |
| `appointments` | 9 | Preserved after removal of 1 practice appointment |
| `followups` | 0 | Empty |
| `agentmemories` | 21 | Preserved after removal of one zero-interaction sample memory |
| `outboundpermissions` | 1 | Preserved consent/permission record |
| `callevents` | 3,673 | Preserved provider/workflow events |
| `campaigns` | 1 | Preserved legacy campaign |
| `campaignqueueitems` | 10 | Preserved queue records |
| `platformsettings` | 1 | Preserved settings and integration status |
| `activitylogs` | 2,259 | Preserved activity history |
| `platformauditlogs` | 5 | Preserved audit events |
| `platformrecords` | 6 | Preserved admin-session and integration records |
| `promptproposals` | 150 | Preserved after removal of 2 practice proposals |
| `calltransfers` | 34 | Preserved after removal of 1 practice transfer |
| `_m2w_health_probes` | 0 | Empty health-check collection |

| Tenant collection suffix | `company-pr-sparkz-oqdf` | `company-pr-sparkz-4aw2` |
|---|---:|---:|
| `knowledgeitems` | 0 | 0 |
| `customers` | 2 | 0 |
| `agentmemories` | 2 | 0 |
| `callsummaries` | 9 | 0 |
| `calltransfers` | 0 | 0 |
| `callrecords` | 10 | 0 |
| `callevents` | 16 | 0 |
| `scriptauditlogs` | 20 | 0 |
| `outboundpermissions` | 0 | 0 |
| `campaigns` | 0 | 0 |
| `users` | 0 | 0 |
| `callscripts` | 1 | 0 |
| `appointments` | 0 | 0 |
| `platformsettings` | 1 | 1 |
| `agentscriptversions` | 6 | 0 |
| `leads` | 2 | 0 |
| `campaignqueueitems` | 0 | 0 |
| `transcripts` | 10 | 0 |
| `followups` | 0 | 0 |
| `promptproposals` | 9 | 0 |
| `agents` | 1 | 1 |
| `activitylogs` | 75 | 0 |
| `recordings` | 10 | 0 |

## B — Companies actually stored

| Stable ID | Stored name | Account / owner | Industry | Customers | Leads | Calls | Follow-ups | Appointments | Campaigns | Agents / scripts | Status and classification |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---|---|
| `company-m2w` | M2W Realty | Account and owner are not stored on the default company record; runtime defaults to the legacy account | Not stored | 20 | 504 | 159 | 0 | 9 | 1 | 3 agents; 12 versions (2 live, 1 draft, 9 archived) | Active by registry default; genuine/legacy records preserved |
| `company-pr-sparkz-oqdf` | PR Sparkz | `acct-legacy-owner`; owner user ID absent | Not stored | 2 | 2 | 10 | 0 | 0 | 0 | 1 agent; 6 versions (1 live, 1 committed, 4 archived) | Active; separate tenant data preserved |
| `company-pr-sparkz-4aw2` | No company name in the Atlas registry. Its stored agent is named “Almost Done AI Agent.” | No account or owner reference stored | Not stored | 0 | 0 | 0 | 0 | 0 | 0 | 1 agent; 0 script versions | Orphaned setup namespace; preserved for review |

The user-confirmed aliases `company-m2w → Oops! We Did It` and `company-pr-sparkz-4aw2 → Almost Done` appear in the local snapshot, not in the Atlas company registry. Atlas currently lists M2W Realty and PR Sparkz. The third namespace, `company-pr-sparkz-oqdf`, has its own CRM history and remains separate from `company-pr-sparkz-4aw2`. No company records or CRM histories were merged, moved, renamed, or re-routed in this cleanup.

The default company has no stored create date, industry, owner, account, or company-specific calling-number assignment. PR Sparkz has a stored create date of `2026-11-27`, but no industry or owner. The 4aw2 tenant settings record was created `2026-12-22`; its company name, owner, account, and status are absent. The two existing users have no account IDs, company access arrays, or default company IDs in MongoDB; their email addresses are masked in this report.

## C — Cleanup report

Only records with an explicit `isSample: true` marker or a direct relationship to a `browser_mic` practice call were removed. The practice calls had no provider interaction IDs or phone routing data. No leads, users, consent records, provider credentials, company IDs, or historical telecom calls were removed.

| Collection | Before | Confirmed dummy/practice removed | After | Preserved records |
|---|---:|---:|---:|---:|
| `callrecords` | 178 | 19 | 159 | 159 telecom/history rows |
| `callsummaries` | 186 | 19 | 167 | 167 |
| `transcripts` | 143 | 7 | 136 | 136 |
| `recordings` | 138 | 1 | 137 | 137 |
| `appointments` | 10 | 1 | 9 | 9 |
| `promptproposals` | 152 | 2 | 150 | 150 |
| `calltransfers` | 35 | 1 | 34 | 34 |
| `customers` | 21 | 1 | 20 | 20 |
| `agentmemories` | 22 | 1 | 21 | 21 |
| `company-pr-sparkz-oqdf__customers` | 3 | 1 | 2 | 2 |
| `company-pr-sparkz-oqdf__agentmemories` | 3 | 1 | 2 | 2 |
| `company-pr-sparkz-oqdf__activitylogs` | 76 | 1 | 75 | 75 |
| **Atlas total removed** | — | **55 documents** | — | All unrelated records preserved |

The two sample customers had no linked leads, calls, appointments, follow-ups, opt-outs, or consent records. Each had one zero-interaction memory, which was included in the backup and removed. The 19 browser practice sessions and direct child artifacts were backed up before deletion. Two base local JSON snapshots each had 51 matching rows removed; the separate 4aw2 local snapshot had 3. Historical archive files and alternate-target snapshots were untouched.

Backups are stored under `server/data/backups/practice-cleanup-2026-12-22T13-46-57-546Z/` with mode `0600`; the directory is ignored by Git. It contains the 55 Mongo documents in EJSON plus complete pre-cleanup copies of the three modified local snapshots.

## D — Unresolved records and relationships

- The 4aw2 namespace is not registered in Atlas settings and has no account/owner link. Its one agent is branded Almost Done; its local snapshot contains older M2W/Bambora configuration. It was preserved, not attached to an account or rewritten.
- The legacy account integration record reports Sarvam OAuth `connected` with a verification timestamp of `2026-12-22 13:29 UTC`, but its stored voice configuration has no org, workspace, app, deployment, connection ID, or calling number. This is not enough to establish a usable customer calling route.
- The default global voice settings report a deployment verification from `2026-11-27`, but current `getTelephonyStatus` reports outbound and inbound calling not ready because the live script identity is unverified. No live provider request or call was made during this audit.
- The configured live company and Sarvam script owner are both `company-pr-sparkz-oqdf`. Routing was left unchanged.
- Base `company-m2w` records lack explicit `companyId` and `customerAccountId` fields (159 calls, 504 leads, 20 customers and related rows). PR Sparkz tenant records also lack those fields. The collection namespace currently supplies the partition boundary; no ownership backfill was attempted.
- Relationship checks found 18 base calls with a `customerId` absent from the current customer collection, 8 call summaries with no current call row, and 1 appointment whose `sourceCallId` has no current call row. No duplicate call IDs, interaction IDs, or lead IDs were found. These rows were preserved as legacy/orphaned records; no repair was made without verified ownership.
- There are zero `customer_account` platform records. The legacy account ID exists on the PR Sparkz registry row and integration, but the actual user membership records do not establish account ownership. Cross-account isolation cannot be proven from current live account data.
- Local snapshot reconciliation remains `review_required` (1,745 candidate inserts, 1,758 candidate changes, 3 pending IDs). This was not synchronized because it may contain historical records with unresolved ownership.

## E — Source audit and changes

- No Demo Mode or Try Demo flow, hardcoded company switcher list, fake dashboard metrics, or runtime mock API was found in the application UI. Company options are fetched from `/api/companies`.
- Browser storage holds authentication token, selected company ID, theme/UI preferences, active-call state, and filters. CRM lists and dashboard data are fetched from the backend.
- Seed data contains no customers, leads, calls, transcripts, recordings, follow-ups, appointments, or campaigns. It retains only neutral workspace bootstrap configuration. Startup no longer inserts seed CRM records when a collection is empty. The default agent creation timestamp now reflects its actual creation time.
- Browser microphone practice results are ephemeral: they do not persist CRM records, call summaries, or n8n events. Local-to-Mongo migration also excludes those calls and direct children.
- The live `/analytics/clear-sample` endpoint no longer performs unbacked deletes; administrators receive a `409 AUDITED_CLEANUP_REQUIRED`. Use `npm run db:cleanup-practice` for dry-run, and add `--apply --confirm-sample-cleanup` only after reviewing candidates.
- Modified for this audit: `server/src/db/seedData.js`, `server/src/db/store.js`, `server/src/routes/calls.js`, `server/src/services/voiceOrchestrator.js`, `server/src/routes/integrations.js`, `server/src/db/migrateLocalToMongo.js`, `server/src/app.js`, `server/scripts/cleanupPracticeData.js`, `client/src/components/VoicePlayground.jsx`, `client/src/pages/OverviewPage.jsx`, `package.json`, `server/test/callSummary.test.js`, `server/test/samvaad.test.js`, and `server/test/businessOps.test.js`.
- Historical M2W/Bambora references remain in legacy database/config records and a local fallback snapshot. They were preserved because names alone do not establish dummy data. One legacy knowledge-base name remains in compatibility logic. No tests or fixtures run against the authorized Atlas database.

## F — Verification

- Atlas connection and database inventory: verified.
- Cleanup: backed up, applied by exact `_id`, and post-delete counts verified. A fresh dry-run found zero remaining practice calls or marked sample records in Atlas and the active local snapshots.
- Dashboard: company-tagged responses are discarded on company switch; when analytics fails without a successful response, metrics are hidden instead of shown as verified zeroes.
- Company selector: server-backed and authorization-filtered. `company-pr-sparkz-4aw2` is not currently present in the live registry.
- Customer account isolation: code uses server-side company access checks, but live customer-account/owner rows are incomplete; no blanket pass is claimed.
- Sarvam: stored OAuth and old deployment verification were preserved. Current live status is not ready due to unverified script identity; provider access was not tested by this audit.
- n8n: `npm run check:workflow` passed for all four workflow definitions. No live n8n request was sent.
- No live calls were initiated and no deployment was performed.
- Build, `npm run check`, `npm run check:workflow`, and `git diff --check` passed.
- Focused browser-practice, Mongo-fail-closed, and migration tests passed. Full suite: **156 passed, 10 failed of 166**. Remaining failures are in `crmSarvamAuthoring` (1), `masterAdmin` (2), `multiCompany` (2), `samvaad` (2), and `scriptLifecycle` (3). The failures include unmet pre-existing integration/lifecycle expectations; full suite is not green. The focused `businessOps` file now passes all 7 tests.
