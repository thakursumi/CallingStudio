# Calling Studio Master Admin

Open `/master-admin` for the platform console. The company CRM opens at `/`.

## Authorize the platform owner

1. Sign in to the CRM with the existing administrator account that owns the platform. Open the profile menu and copy its **Account ID**.
2. Put that ID in `MASTER_ADMIN_USER_IDS` in the backend environment. Restart the backend after changing its environment. The field accepts a comma-separated list when more than one existing administrator is authorized.
3. Open `/master-admin` and sign in with that account. The console issues its own two-hour session. Grant Platform Support through **Users & Teams**.

For local development, set the variable in `server/.env`. An existing administrator with a real password is required. The development shortcut and company roles cannot sign in to the platform console. Production requires primary MongoDB for platform identity and writes. Use stable secrets for `JWT_SECRET`, `MASTER_ADMIN_JWT_SECRET` and `PLATFORM_AUDIT_KEY`. If the dedicated secrets are unset, they use `JWT_SECRET`. Changing the audit key breaks verification of audit entries signed with the previous key.

## Verified working in local integration tests

| Module | Available behavior |
|---|---|
| Sign-in and roles | Separate master session audience, explicit owner authorization, least-privilege Platform Support, permissions checked on every route, and revocation for both master and CRM sessions. |
| Company onboarding | Seven steps, company-specific CRM defaults, local script draft and qualification fields, owner assignment or single-use invitation, optional inventory number reservation and plan assignment. A retry of the same request reuses its workspace. |
| Company and user lifecycle | Workspace profile and access, user invites and session revocation, last-owner protection, suspend, reactivate and archive. Suspension pauses scheduled and running campaigns. Reactivation leaves those campaigns paused. |
| Command Center, live calls and campaigns | Platform metrics, recorded provider call metadata, company growth, agent and provider totals, campaign progress, persistent queue counts and observed worker state. The live view uses recent open provider records and omits phone numbers, names of callers, transcripts and recordings. |
| Queue controls | Inspect, pause, resume, cancel and explicitly retry verified unanswered or busy jobs. Retry checks the attempt limit, saved destination, consent, Do Not Call and permitted hours. Actual dispatch still rechecks policy. |
| Voice operations | Agent and script registry, version review, platform sign-off and explicit publish controls. The phone inventory tracks reservations and assignment history. Live changes use a shared operation lease. |
| Content | Industry script and conversation-policy templates can be previewed, revised and archived independently. They do not change client scripts. |
| Subscriptions and billing | Versioned plans and company assignments, active and trial counts, recurring revenue forecasts, operator-entered invoice records and subscription history. Revenue forecasts use assigned plan prices. An invoice record has unverified payment status. |
| Usage and credits | Monthly records deduplicated by stored call identifiers, measured seconds and minutes, available recording byte counts, agent and team counts, and audited idempotent minute adjustments. Reported minutes are measured call duration. |
| Support and announcements | Ticket replies, private notes, assignment, escalation and resolution. Company users see only their workspace's public thread. Published notices can target company, plan and company role. Support mode is read-only, tied to one workspace, reason and operator, and expires after ten minutes. |
| Security and operations | Backend feature gates, configured calling policies, export controls, request IDs, signed append-only audit entries, workspace record snapshots, service diagnostics and observed status history. |

## Requires external configuration

- **Live telephony and publication.** The app integrates one shared Sarvam deployment and phone line. A live change requires verified MongoDB, a verified provider route, a company-aligned version and an explicit operator action. A workspace switch does not adjust that route. Sarvam documents assigning its own numbers to deployments separately. [Sarvam phone number management](https://docs.sarvam.ai/voice-agents/deploy/telephony/manage-numbers)
- **Model tests.** Text simulation calls the configured model when a Master Admin confirms the test. These tests do not place calls or add production call records.
- **Invitations and payments.** Invitations can be copied as single-use links. Automated delivery needs an email integration. Verified invoices, payments and transaction webhooks require an approved payment provider and billing model. The current invoice register records draft or externally issued invoices without collecting money.
- **Cloud deployment.** Verify the real MongoDB connection, provider checks and role configuration in staging before production use. The development environment currently uses local JSON because Atlas rejects its connection. A successful local build or API test does not verify those external systems.

## Planned and disabled

- Dedicated per-company dialing and inbound routing from the number inventory. Registering or reserving a number does not activate it at Sarvam.
- Provider-billed minutes, model and speech metering, automated overage, spending caps, collected revenue, verified outstanding balances, provider costs, churn rates and gross margin. Recurring revenue values are forecasts.
- Managed database restore, encrypted offsite backup scheduling, recording audio backup and automatic retention deletion. Workspace snapshots contain records and recording metadata and are written to the backend filesystem. Recovering a backup requires an isolated restore process.
- External email, calendar and payment adapters. The provider screen shows configuration and recorded check state where available.

## Operational details

Company workspaces retain their independent stores. Platform records and audit logs use global collections or the development JSON store. Template edits, feature rules and other versioned platform records reject stale revisions. Service history records observed transitions when an operator runs checks. Read integrity checks cover signatures and the sequence on the page returned. Detection of a removed newest suffix would require an audit destination outside this database.

The current aggregate views use bounded parallel reads across tenant stores. Each aggregate snapshot covers the persisted records and is cached briefly. Large deployments should add indexed aggregate rollups and verify multi-instance company provisioning against the production database topology. Plan resource counters cover ordinary CRM creation and imports, including workspace invitations. Network automation ingestion can preserve newly arrived customer records beyond the contact quota. Retention values are policy metadata until a retention worker is configured.

Development and test runs use separate data. Test provider dispatch is stubbed or disabled. The test suite covers master and CRM token separation, explicit grants, onboarding and invitations, script review, company isolation, plan revisions, invoice status, credit idempotency, metadata-only live calls, queue retries, the shared-line lease, support scope, targeting, snapshots and audit signatures.
