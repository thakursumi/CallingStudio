# API & MongoDB Performance Comparison (Phase 18)

**Date:** `2026-12-24`
**Atlas Database:** `m2w_calling_studio` (`connectMs: 527`, `pingMs: 29`)

---

## 1. Real MongoDB Atlas `explain('executionStats')` — Before vs After Phase 18 Indexes

`24` justified, non-unique, background indexes were added strictly across the `4` active companies (`6` indexes × `4` companies; **zero** indexes added to the `23` orphaned `company-pr-sparkz-4aw2__*` collections):
- `activitylogs`: `{ createdAt: -1 }`
- `callevents`: `{ status: 1, eventType: 1, updatedAt: -1 }`, `{ createdAt: -1 }`
- `customers`: `{ updatedAt: -1 }`
- `appointments`: `{ leadId: 1, createdAt: -1 }`, `{ status: 1, confirmedDateIso: 1 }`

| Query (`company-m2w` unprefixed) | Before Stage | Before Docs Examined | Before Keys Examined | After Stage & Index | After Docs Examined | After Keys Examined | Server Exec | Wall Time | Improvement |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | --- |
| `activitylogs.find({}).sort({ createdAt: -1 }).limit(50)` | `SORT` (`COLLSCAN`) | `2,303` | `0` | `LIMIT → FETCH` (`createdAt_-1`) | **`50`** | **`50`** | `2 ms → 1 ms` | `32 ms → 33 ms` | **`-97.8%` docs scanned** |
| `callevents.find({ status: 'failed' })` | `COLLSCAN` | `3,685` | `0` | `FETCH → IXSCAN` (`status_1_eventType_1_updatedAt_-1`) | **`1`** | **`1`** | `2 ms → 1 ms` | `32 ms → 30 ms` | **`-99.97%` docs scanned** |
| `callevents.find({ status: 'failed', eventType: 'outbound_initiate_failed' })` | *(not queried pre-fix)* | — | — | `FETCH → IXSCAN` (`status_1_eventType_1_updatedAt_-1`) | **`1`** | **`1`** | **`0 ms`** | `29 ms` | Exact index hit |
| `customers.find({}).sort({ updatedAt: -1 }).limit(50)` | `SORT` (`COLLSCAN`) | `20` | `0` | `LIMIT → FETCH` (`updatedAt_-1`) | **`20`** | **`20`** | `0 ms → 1 ms` | `29 ms → 30 ms` | Eliminates in-memory sort at scale |
| `callrecords.find({ direction: 'outbound' }).sort({ startedAt: -1 }).limit(20)` | `LIMIT → FETCH` (indexed) | `20` | `20` | `LIMIT → FETCH` (`direction_1_startedAt_-1`) | **`20`** | **`20`** | `1 ms → 0 ms` | `29 ms → 28 ms` | Already optimal |

### Storage / Index Footprint Impact
- Total collections: `118` → **`118`** (`delta: 0`)
- Total indexes: `674` → **`704`** (`+24` created directly by Phase 18 + `6` additional index delta observed between snapshots, likely Mongoose schema index sync from another running process)
- Index size: `15,511,552` bytes (`14.79 MB`) → **`16,027,648` bytes (`15.29 MB`, `+504 KB`)**

---

## 2. Application-Level Query & Response Payload Optimizations

| Endpoint / Operation | Before Phase 18 | After Phase 18 |
| --- | --- | --- |
| `GET /api/customers` | Unbounded; fetched ALL customers + ALL memories | Paginated (`default limit 200`, `max 500`, Mongo `skip`/`limit`/`sort`), memories scoped via `$in: customerIds` |
| `GET /api/customers/:id` | Called unfiltered `store.listAppointments()` | Queries `store.listAppointments({ customerId, leadId, matchOr: true })` backed by indexes |
| `GET /api/calls/:id` | Called unfiltered `store.listAppointments()` | Queries `store.listAppointments({ sourceCallId, customerId, leadId, matchOr: true })` |
| `GET /api/appointments` | No customer/lead/status query filter | Supports `?customerId=&leadId=&status=&sourceCallId=` |
| `GET /api/events` | Loaded ALL `callEvents` (`3,685+` docs) into Node RAM then `.slice(0, 100)` | Pushes `status`/`eventType`/`interactionId`/`callId`/`limit` (`<= 200`) to MongoDB `.find().sort({ createdAt: -1 }).limit()` |
| `GET /api/health` | Loaded ALL failed `callEvents` (`3,685` docs scanned) | Uses `status_1_eventType_1_updatedAt_-1` index; separates historical call failures from active sync failures |
| `OutboundCallsPage.jsx` | Company-switch fetch had no `AbortController`, unguarded `setLeads` | Aborts stale requests cleanly via `AbortController` and `cancelled` guard |

---

## 3. Isolated Synthetic HTTP Fixture Benchmark

**Fixture:** `250` customers, `250` calls, `50` appointments (`5` runs each, `os.tmpdir()` local JSON store — measures Express/serialization/filter overhead **without** Atlas network RTT).

| Endpoint | Median (ms) | p95 (ms) | Payload Size (bytes) |
| --- | ---: | ---: | ---: |
| `GET /api/customers?page=1&limit=25` | **`3.74 ms`** | `21.91 ms` | **`13,995`** (`87%` smaller than default 200-cap!) |
| `GET /api/customers` *(default cap 200)* | **`4.19 ms`** | `4.33 ms` | `111,362` |
| `GET /api/calls?page=1&limit=25` | **`18.26 ms`** | `21.13 ms` | `33,355` |
| `GET /api/appointments?customerId=...` | **`1.94 ms`** | `2.50 ms` | `19` |
| `GET /api/events?limit=50` | **`1.41 ms`** | `1.63 ms` | `13` |
| `GET /api/health` | **`0.72 ms`** | `2.10 ms` | `892` |
| `GET /api/campaigns` | **`2.54 ms`** | `2.81 ms` | `2,233` |

*(Production end-to-end latency = server processing above + MongoDB Atlas RTT, measured at `~28–33 ms` per query. No production load test was executed against Atlas.)*

---

## 4. Scalability Note (Deferred Beyond Phase 18)

- Per-company collections currently consume `23` collections & `~134–140` indexes each. At `4` active + `1` orphaned company (`118` collections), Atlas shared tiers (`500`-collection limit) remain safe through ~15–20 companies; migrating to shared multi-tenant collections (`ISSUE-012`) is deferred to a future architecture phase.
- Unlimited scalability is **not** claimed; load testing under concurrent multi-company production traffic remains **`NOT TESTED`**.
