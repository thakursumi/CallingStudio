# Multi-Company Upgrade — Implementation Report

## 1. Company ID mapping (applied by migration 001)
Defined in `server/config/company-mapping.json`. IDs never change; only names do.

| Label | companyId | Old name | New name |
|---|---|---|---|
| Company 1 | `company-m2w` | M2W Realty | **Oops! We Did It** |
| Company 2 | `company-pr-sparkz-4aw2` | PR sparkz | **Almost Done** |

The owner confirmed this mapping in the project conversation. Company IDs remain unchanged.

## 2. Database migration & preservation
- **Backup (before anything):** `server/data/backups/pre-multicompany-20261219-202443/` (all company folders, both local DBs, `.env` copy chmod 600, working-tree patch).
- **Migration 001** (`server/src/db/migrations/001_rebrand_companies.js`): validates the whole mapping first (unknown id / duplicate name aborts with nothing changed), supports `--dry-run`, idempotent. It changes ONLY: company display name, agent `business` label, legacy-brand knowledge facts, and creates DRAFT scripts.
- **Result in the repository's cluster-scoped local JSON fallback:** company IDs are preserved; legacy knowledge is quarantined with its previous status recorded. The fallback contains 504 leads and 183 calls for `company-m2w`, and 0 leads/calls for `company-pr-sparkz-4aw2`. Historical call text still says "M2W" because that's what was recorded — intentionally not rewritten.
- **Production database status:** Atlas rejected this environment's connection with TLS alert 80. The local fallback results do not establish that production MongoDB was migrated or synchronized.
- **Local mirror fix:** the new MongoDB cluster uses its own mirror file (`m2w-local-db--cluster0-…json`), now seeded by *copying* the legacy file so data isn't "lost" from view. Legacy file untouched.
- **Migration 005 applied locally (2026-12-22):** both stable company IDs were verified before writes. The migration archived the one active legacy script version, repaired each local agent identity and draft, and reset all-day calling hours to weekday windows. It did not alter contacts, leads, call history, recordings, or provider routing. Backups: `server/data/backups/pre-migration-005-2026-12-22T07-04-11-996Z-company-m2w.json` and `server/data/backups/pre-migration-005-2026-12-22T07-04-11-996Z-company-pr-sparkz-4aw2.json`. A second local dry run reported `changed: false` for both companies.

## 3. What was built
| Area | Files |
|---|---|
| Company profile (logo, description, industry, products/services, contact, website, voice, objectives, recording disclosure, provider config as **env-var names only**) | `services/companyProfile.js`, `db/companies.js` |
| AI Script Engine (one `AgentScriptVersion` source of truth, facts only from profile + *verified & approved* KB; profile changes create drafts, retired company script endpoints are read-only) | `services/scriptEngine.js`, `services/companyAgentDraft.js`, `routes/agents.js`, `routes/companies.js` |
| Server-side company authorization (stable company membership plus owner/company admin/manager/sales executive/viewer roles; route path and header cannot bypass tenant checks) | `middleware/auth.js`, `app.js`, `db/models.js` |
| Pre-call resolution (company, agent, provider mode; blocks unroutable/unready providers with exact blocker; logs `outbound_context_resolved`) | `services/callContext.js`, `services/samvaad.js` |
| Per-company campaigns (dialer scans each company in its own context; removed the "default company only" block) | `services/queue.js`, `app.js` |
| Onboarding API + UI (profile at creation, initial draft, access grants, audit log, no calls started) | `routes/companies.js`, `CompanySwitcher.jsx` |
| Company & Scripts page (profile editor, readiness, qualification schema, centralized Agent Studio drafts, company-scoped team role editor) | `client/src/pages/operations/CompanyPage.jsx`, `client/src/pages/AgentsPage.jsx`, `App.jsx` |
| Reporting (real company-scoped calls/leads/campaigns, date/direction/agent/campaign filters, agent performance, workspace usage) | `client/src/pages/operations/AnalyticsPage.jsx`, `routes/integrations.js`, `db/store.js` |
| Notification center (actual follow-up, transfer, appointment, lead, missed/failed-call, campaign, database and provider states; read state is per-user and per-company) | `routes/integrations.js`, `db/models.js`, `client/src/components/AppHeader.jsx`, `client/src/App.jsx` |
| De-branding of hard-wired M2W/Bambora logic (base prompt, script compiler, pronunciation defaults, Sarvam id fallbacks, fallback greetings, UI strings, titles, filenames) | `prompt.js`, `scriptImport.js`, `scriptLifecycle.js`, `utils/pronunciations.js`, ~35 client files |

## 4. Tests (run locally)
- `npm test`: **149 tests, 149 pass, 0 fail** (2026-12-22).
- Regression coverage includes company owner/admin/manager/sales-executive/viewer permissions, viewer write blocking, last-owner protection, tenant-specific notification read state, report filters, central script drafts, proposed-service handling, provider routing and cross-company path isolation.
- `npm run build`, `npm run check`, and `npm run check:workflow` pass. There is no configured lint or TypeScript check script in `package.json`.
- No lint or TypeScript check scripts are defined in `package.json`.
- The integration suite covers both configured company IDs and a temporary third company for onboarding, dynamic qualification, and tenant-isolation behavior. Provider calls are mocked in these tests.

## 5. Voice calling — honest status
- **No live or sandbox call was placed.** Dial paths were verified with mocked provider transport only (existing `samvaad.test.js` suite: outbound, double-click guard, DNC block, webhooks, retries, recordings, analytics sync — all pass).
- **Currently blocked in your environment:**
  1. MongoDB Atlas rejected this environment's connection with TLS alert 80. The app fell back to the cluster-scoped local JSON mirror; remote database contents were not verified. The running API health check reports `dbMode=local-json`, `dbVerified=false`, and `databaseReady=false`.
  2. The API health check reports `providerVerified=true`, but `inboundActive=false`, `outboundReady=false`, `telephonyReady=false`, and `liveCallingReady=false`. Provider route readiness therefore remains unconfirmed; run *Verify Calling Line* in Integrations after restoring database connectivity.
  3. n8n: remote workflow status was not verified. The four repository workflow templates validate locally; `N8N_API_KEY` is empty (webhook-only mode).
- **Architectural limit (not faked):** Sarvam gives one app + one number. Only the company whose script is live on that line can dial (`COMPANY_SCRIPT_NOT_LIVE`). A company with a dedicated provider config is **refused** (`COMPANY_PROVIDER_NOT_ROUTABLE`) because dedicated per-company dialing is **not implemented** — the profile fields exist but the dial path still uses the shared line.

## 6. Security checks
Tenant membership and role checks are enforced in middleware on every authenticated `/api` request (403 `COMPANY_FORBIDDEN`); company owners/admins can manage workspace membership; managers can create drafts and manage campaigns; sales executives retain restricted campaign/configuration access; viewers are read-only. Provider publication, shared-line activation, subscription and platform account administration remain platform-admin only. Provider key fields accept env-var names only; non-platform users never receive provider config. Company access changes are audit logged; webhook authentication and duplicate-call protection remain covered by the passing suite.

## 7. Legacy references and external resources
- Internal integration identifiers and storage keys still contain `m2w` for compatibility. Historical calls, transcripts, summaries and old script versions retain their original wording.
- The live Sarvam deployment was not changed. Local script identity verification remains unverified until a company-aligned draft is reviewed and explicitly published. Outbound readiness stays blocked while that identity or verified provider/database dependency is unavailable.
- Browser-level responsive and accessibility automation could not be run because the computer-use browser host was unavailable. The production build, API health endpoint, automated tests, and workflow validation were run successfully.

## 8. Pending from you
- Review the saved company descriptions/services and add verified contact details or hours where needed. No phone number, email, website, price or business hours were invented.
- Review and publish each company’s canonical Agent Studio version only after provider and database connectivity are verified.
- Restore Atlas connectivity; optional `N8N_API_KEY`; (future) dedicated provider routing if each company needs its own number.

## 9. Environment variables
Existing: `MONGODB_URI, SARVAM_API_KEY, SAMVAAD_API_KEY, SARVAM_ORG_ID, SARVAM_WORKSPACE_ID, SARVAM_SAMVAAD_APP_ID, SARVAM_SAMVAAD_DEPLOYMENT_ID, SARVAM_CONNECTION_ID, SAMVAAD_WEBHOOK_SECRET, CRM_LOOKUP_TOKEN, N8N_*, JWT_SECRET, CLIENT_ORIGIN`.
New per-company (optional, only for dedicated lines): any variable *named in* a company's `provider.apiKeyEnvVar`.
