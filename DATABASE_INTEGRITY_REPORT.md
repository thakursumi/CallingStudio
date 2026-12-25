# MongoDB Atlas & Data Integrity Audit Report

**Audit Date:** `2026-12-24` | **Access Mode:** Strictly Read-Only (`find`, `aggregate`, `countDocuments`, `explain`, `dbStats`)

---

## 1. Connectivity, TLS & Storage Profile

- **URI Scheme:** `mongodb+srv://` (Atlas SRV with TLS; `tlsInsecure`/`tlsAllowInvalid` = **`false`**).
- **Database Name:** `m2w_calling_studio`
- **Measured Latency:** Connect `679 ms`, Ping `29 ms`, Query wall time `30–31 ms`.
- **Pool / Timeout Config** ([server/src/db/store.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/store.js#L561-L569)): `maxPoolSize: 8`, `serverSelectionTimeoutMS: 8000`, `connectTimeoutMS: 8000`, `socketTimeoutMS: 8000`, `heartbeatFrequencyMS: 10000`, `family: 4`. *(Note: `8s` `socketTimeoutMS` is tight for large sync/report queries.)*
- **DB Stats:** **`118` collections**, **`9,445` objects**, **`8.41 MB` data**, **`5.46 MB` storage**, **`14.79 MB` index size** (`674` indexes).
- **Schema Validators (`$jsonSchema`):** **`0 / 118`** collections have native MongoDB validators.

---

## 2. Exact Record Counts & Anomalies per Company

| Collection | M2W Realty (unprefixed) | PR Sparkz (`company-pr-sparkz-oqdf__`) | Oops! We Did It (`company-oops-we-did-it-2f99dd6d__`) | Almost Done (`company-almost-done-e8e2cb98__`) | Orphaned (`company-pr-sparkz-4aw2__`) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `callrecords` | `164` (`74` out / `90` in) | `11` (`4` out / `7` in) | `22` (`13` out / `9` in) | `7` (`6` out / `1` in) | `0` |
| `leads` | `504` | `2` | `1` | `1` | `0` |
| `customers` | `20` | `2` | `1` | `1` | `0` |
| `followups` | `13` | `0` | `0` | `0` | `0` |
| `appointments` | `9` | `0` | `0` | `0` | `0` |
| `campaigns` | `1` | `0` | `0` | `0` | `0` |
| `transcripts` | `140` | `11` | `12` | `2` | `0` |
| `recordings` | `141` | `11` | `12` | `2` | `0` |
| `activitylogs` | `2,303` | `87` | *(present)* | `357` | `0` |
| `callevents` | `3,685` | `21` | `228` | `179` | `0` |
| `agents` | `3` | `1` | `1` | `1` | **`1` (orphan)** |
| `platformsettings` | `1` (root) | `1` | *(shared)* | *(shared)* | **`1` (orphan)** |

### Call Status Distribution
- **M2W Realty:** `completed: 142`, `busy: 14`, `no_answer: 4`, `failed: 4`
- **PR Sparkz:** `completed: 11`
- **Oops! We Did It:** `completed: 12`, `failed: 8`, `busy: 2`
- **Almost Done:** `failed: 3`, `completed: 2`, `busy: 1`, `no_answer: 1`

### Integrity Check Results
- **Duplicate `callId` / `attemptId` / `interactionId`:** **`0`** across all 5 prefixes.
- **Orphaned transcripts / recordings / follow-ups / appointments:** **`0`** across all 5 prefixes.
- **Stuck calls (`queued`/`ringing`/`in_progress`/`initiating`/`connected`):** **`0`**.
- **String dates vs BSON `Date` on `callrecords.createdAt`:** `0` strings / `100%` BSON `Date`.
- **Missing `createdAt` / `status` / `direction` / `companyId` / wrong `companyId`:** **`0`**.
- **Negative or `> 3600s` durations:** **`0`**. `completed` calls with `0s`/null duration: **`0`**.
- **Demo/dummy-like calls or leads (`demo|dummy|sample|test|example.com`):** **`0`**.
- **Confirmed anomalies:**
  1. **M2W duplicate active lead phones (`ISSUE-019`):** `4` pairs (`8` docs, all `archived: false`):
     - `lead-378bad73` (`manual`, `2026-11-13`) & `lead-4436852f` (`sarvam_analytics_sync`, `2026-11-14`)
     - `lead-8c2cf4fb` (`sarvam_analytics_sync`, `2026-11-15T08:15Z`) & `lead-4a83d6f3` (`sarvam_analytics_sync`, `2026-11-15T13:10Z`)
     - `lead-14fa4be5` (`sarvam_analytics_sync`, `2026-11-13`) & `lead-2be0c299` (`sarvam_analytics_sync`, `2026-11-14`)
     - `lead-47745d6c` (`sarvam_analytics_sync`, `2026-11-14`) & `lead-f6d62c4c` (`manual`, `2026-11-23`)
     - *Do NOT auto-delete; review & merge manually, then enforce partial unique index.*
  2. **Missing `scriptVersionId` on historical outbound calls (`ISSUE-037`):** `72` M2W, `3` PR Sparkz, `2` Oops, `0` Almost Done (pre-tracking historical calls).
  3. **Stale `inbound_calling_route` (`ISSUE-003`):** `phone:+917965864612` records `company-m2w`, `ver-d820032a`, `appVersion: 7` (`09:42:49Z`), whereas Sarvam & `sarvamVoiceStatus` are at **`v10`** (`ver-35bc00ff`, `09:49:48Z`).
  4. **Orphaned company collections (`ISSUE-021`):** `23` collections prefixed `company-pr-sparkz-4aw2__` (`platformsettings: 1`, `agents: 1`, `0` CRM rows).
  5. **Expired `workspace_admin_session` rows (`ISSUE-020`):** `49` total in `platformrecords`, **`45` expired**, no cleanup/TTL.
  6. **Stale root `platformsettings.sarvamMcpAuth` (`ISSUE-034`):** `status: "error"`, expired `2026-11-29T17:48:22Z`, still holding encrypted tokens.
  7. **Failed `callevents`:** M2W `1` (`evt-b95d97ef`, `404 Not Found` at `08:52:15Z`), Almost Done `3` (historical `402`), Oops `8` (historical `402`).
  8. **Legacy `users` record `usr-ef80ad2d` (`ISSUE-036`):** `status`, `companyAccess`, `companyRoles`, `accountIds`, `sessionVersion` all `undefined`.
  9. **Migration tracking:** `platformrecords` records only `007_repair_legacy_company_configurations` (`2026-12-24T09:01:19Z`); migrations `001`–`006` have no unified ledger record.

---

## 3. Query Execution Plans (`explain('executionStats')`)

| Query | Stage | Docs Examined | Returned | Server Exec | Verdict |
| --- | --- | ---: | ---: | ---: | --- |
| `callrecords { direction: 'outbound' } sort { startedAt: -1 } limit 20` | `LIMIT` (IXSCAN) | `20` | `20` | `0 ms` | **GOOD** |
| `leads { archived: false } sort { updatedAt: -1 } limit 50` | `LIMIT` (IXSCAN) | `50` | `50` | `0 ms` | **GOOD** |
| `activitylogs {} sort { createdAt: -1 } limit 50` | **`SORT`** | **`2,303`** | `50` | `2 ms` | **MISSING INDEX (`ISSUE-018`)** |
| `callevents { status: 'failed' }` | **`COLLSCAN`** | **`3,685`** | `1` | `2 ms` | **MISSING INDEX (`ISSUE-018`)** |

---

## 4. Local Disk Backups & Mirrors (`server/data/`)

- Total `server/data/`: **`247 MB`** (`217 MB` in `server/data/backups/`, `56` entries).
- Legacy plaintext JSON mirror `m2w-local-db--shreyash55661-db-user-vbf8uljrtamnfvvx--m2w-calling-studio.json` (`7 KB`) from old Atlas cluster remains present alongside `m2w-local-db--cluster0-v1yjtzt-mongodb-net--m2w-calling-studio.json` (`7.3 MB`) and `m2w-local-db.json` (`7.0 MB`), all with **`0644`** permissions (`ISSUE-010`).
