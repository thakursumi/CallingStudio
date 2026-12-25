# Database Recovery and Reconciliation Report

**Audit date:** 2026-12-22  
**Database:** `m2w_calling_studio`  
**Migration writes:** None

## Connection finding

The first live probe resolved the Atlas SRV records and opened TCP connections to all three hosts, but each TLS handshake ended with alert 80 before MongoDB authentication. Later, with no URI or TLS configuration change, all three hosts completed verified TLS 1.3 handshakes and the configured database answered a real MongoDB ping. The current connection is operational.

The evidence rules out a current DNS, TCP, TLS certificate, or authentication failure. It does not identify which external condition caused the earlier transient rejection: Atlas IP access policy, cluster-side availability, or an intervening network policy cannot be distinguished without Atlas project and server logs. Runtime used Node.js 20.20.2, OpenSSL 3.0.19, Mongoose 9.12.1, and MongoDB Node driver 7.8.0. No TLS validation was disabled.

If the error returns, check that the Atlas cluster is available and the backend's current egress IP is on the project IP access list. The observed egress IP was `182.77.79.97`; allow outbound TCP 27017 and verify the database user's privileges. Atlas documents these checks in [connection troubleshooting](https://www.mongodb.com/docs/atlas/troubleshoot-connection/) and [driver connection requirements](https://www.mongodb.com/docs/atlas/driver-connection/).

## Read-only data audit

Counts below are the actual Atlas counts observed after connectivity recovered. No pre-recovery Atlas counts were available, and no migration was applied, so there is no before/after migration delta.

| Tenant namespace | Customers | Leads | Calls | Transcripts | Recordings | Appointments | Campaigns | Follow-ups |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `company-m2w` | 21 | 504 | 178 | 143 | 138 | 10 | 1 | 0 |
| `company-pr-sparkz-oqdf` | 3 | 2 | 10 | 10 | 10 | 0 | 0 | 0 |
| `company-pr-sparkz-4aw2` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

The `4aw2` namespace contains two setup documents (one agent and one platform settings document), but no CRM history. Atlas settings currently map `company-m2w` to the legacy display name “M2W Realty” and `company-pr-sparkz-oqdf` to “PR Sparkz”. The local snapshot maps `company-m2w` to **Oops! We Did It** and `company-pr-sparkz-4aw2` to **Almost Done**. Per the instruction to keep company data separate, this audit did not merge or move the `oqdf` data and did not alter Atlas company settings. The `oqdf` records therefore remain isolated under that existing ID; they are not silently exposed as `4aw2` history.

The base `company-m2w` collection set has the same record counts as the local CRM snapshot for leads, but several historical collections differ: local vs Atlas has knowledge 50 vs 34, calls 186 vs 178, transcripts 148 vs 143, recordings 143 vs 138, call summaries 194 vs 186, prompt proposals 157 vs 152, script versions 14 vs 12, and script audits 235 vs 233. The local snapshot has three pending sync identifiers; they resolve to script/configuration/audit collections, not direct lead/customer/call records. Some legacy call documents lack embedded `companyId` and `customerAccountId`, but they reside in the base company's isolated collections. No ownership fields were backfilled because an account-level mapping cannot safely be inferred from those documents.

The dry-run found 1,744 candidate inserts and 1,757 total candidate changes. These are reconciliation candidates, not proof that all are missing historical records. The audit is marked `review_required`; local and cloud history remain unchanged until record identity and ownership are reviewed.

## Implemented safeguards

- Added `npm run db:diagnose` for sanitized environment, DNS, TCP/TLS, ping, collection counts, tenant inventory, ownership gaps, and dry-run migration details.
- Kept detailed runtime diagnostics behind authenticated admin routes; the public health response omits target host and database name.
- Startup and reconnect now run read-only reconciliation. The migration CLI defaults to dry-run and requires both `--apply` and `--confirm-mongo` for writes; an apply backs up the local snapshot before its first write.
- Reconciliation no longer normalizes historical Mongo timestamps or overwrites the local snapshot while local/cloud differences require review.
- Bounded reconnect backoff, kept the pooled Mongo connection, and made readiness depend on a verified ping.
- The UI distinguishes unavailable storage from a verified empty dataset. A live database with unresolved reconciliation reports `Needs Attention` instead of `Up to Date`.

## Integration and validation status

MongoDB TLS, certificate verification, authentication, and ping all passed during the live diagnostic. The latest observed application health still reported outbound calling and live calling as not ready, so calling is not claimed operational. No external Sarvam call was initiated. Workflow JSON validation passed; no live n8n webhook or Sarvam provider operation was run as part of this database audit.

Executed checks:

- `npm run db:diagnose` — Atlas ping passed; migration audit read-only and review required.
- Mongo persistence tests — 6 passed.
- Dashboard control and data freshness tests — 7 passed.
- `npm run build`, `npm run check`, and `npm run check:workflow` — passed.
- Full `npm test` — 153 passed, 12 failed. Failures are in `businessOps`, `callSummary`, `crmSarvamAuthoring`, `masterAdmin`, `multiCompany`, `samvaad`, and `scriptLifecycle`; the database-focused tests passed.

## Local operator steps

From the repository root, run `npm run db:diagnose` to repeat the read-only audit and `npm run dev` to restart the application. An authenticated admin can use the database diagnostics and reconnect endpoints. Review tenant ownership and the company ID discrepancy before running any migration with `--apply --confirm-mongo`.
