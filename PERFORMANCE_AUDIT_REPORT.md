# Performance & Scalability Audit Report

**Audit Date:** `2026-12-24` | **Mode:** Read-Only Measurements + Isolated Temp-Dir Benchmark (zero Atlas writes)

---

## 1. Measured Runtime Metrics

### Live Backend API & Dev Server
| Endpoint / Process | Status | Latency | Payload / Memory |
| --- | ---: | ---: | --- |
| `GET /health` | `200` | *(fast liveness)* | — |
| `GET /api/health` | `200` | `332 ms` | `829 B` |
| `GET /api/auth/status` | `200` | `29 ms` | `224 B` |
| `GET /api/health/live`, `/api/health/ready` | `404` | `1–32 ms` | *(canonical paths are `/health` and `/ready`)* |
| `GET http://localhost:5173/` | `200` | `9 ms` | `625 B` |
| Live API process (`node src/index.js`) | Running | `CPU 17.0%` (snapshot during sync) | **`RSS 167 MB` (`171,008 KB`)** |
| Vite dev server process | Running | `CPU 0.0%` | **`RSS 68 MB` (`69,360 KB`)** |

### MongoDB Atlas Latency & `explain('executionStats')`
- Connect: **`679 ms`** | Ping: **`29 ms`** | Typical query wall time: **`30–31 ms`**
- `callrecords` outbound sort (`limit 20`): `LIMIT` (`IXSCAN`), `20` examined, `0 ms` server exec (**GOOD**)
- `leads` active sort (`limit 50`): `LIMIT` (`IXSCAN`), `50` examined, `0 ms` server exec (**GOOD**)
- `activitylogs` sort by `createdAt: -1` (`limit 50`): **`SORT` (no index!)**, **`2,303` docs examined**, `2 ms` server exec (**`ISSUE-018`**)
- `callevents { status: 'failed' }`: **`COLLSCAN`**, **`3,685` docs examined**, `2 ms` server exec (**`ISSUE-018`**)

---

## 2. Frontend Bundle Sizes (`client/dist/`, Total `2.1 MB`)

| Asset Chunk | Size | Note |
| --- | ---: | --- |
| `BarChart-*.js` | **`420 KB`** | `recharts` bundle — lazy-load only on analytics views |
| `index-*.js` | **`413 KB`** | Main entry chunk |
| `CrmPages-*.js` | **`246 KB`** | Leads / Follow-ups / Appointments combined |
| `CallsChannelsPages-*.js` | **`204 KB`** | Inbound / Outbound / Call History combined |
| `AgentsPage-*.js` | **`142 KB`** | `1,140` lines (`AgentsPage.jsx`) |
| `index-*.css` | **`109 KB`** | Tailwind v4 stylesheet |
| `MasterAdminApp-*.js` | `93 KB` | Separate admin bundle |
| `OverviewPage-*.js` | `70 KB` | Dashboard |
| `CampaignsPage-*.js` | `59 KB` | Campaigns |
| `CallHistoryDrawer-*.js` | `54 KB` | Call drawer (`1,241` lines) |

---

## 3. Isolated Multi-Company Scalability Benchmark (Temp Store, `N = 5..100`)

| Companies (`N`) | Batch Create Time | `refresh(true)` | Iterate All Agents | Process RSS | Heap Used | Projected Atlas Collections (`23N + 3`) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `5` | `48 ms` | `0 ms` | `1 ms` | `107 MB` | `36 MB` | `118` |
| `10` | `63 ms` | `0 ms` | `0 ms` | `120 MB` | `34 MB` | `233` |
| `50` | **`803 ms`** | `0 ms` | `1 ms` | **`185 MB`** | **`103 MB`** | **`1,153`** *(exceeds Atlas M0/M2/M5 500 cap!)* |
| `100` | **`2,094 ms`** | `0 ms` | `1 ms` | **`347 MB`** | **`132 MB`** | **`2,303`** *(exceeds shared Atlas caps & hurts index RAM!)* |

> **Scaling takeaway (`ISSUE-012`):** In-process routing stays fast to `100` companies, **but** MongoDB collection count (`23` per company + `~134` indexes per company) and RSS (`~2.4 MB/company` in temp JSON store) scale linearly. Above **`~20` companies** on Atlas shared tiers (`500`-collection limit), collection creation fails unless upgraded or migrated to shared `{ companyId }` collections.

---

## 4. Key Performance Bottlenecks Found
1. **`ISSUE-017` — Unbounded queries:** `GET /api/customers` loads all customers + all memories; `GET /api/customers/:id` loads ALL appointments before filtering in JS.
2. **`ISSUE-018` — Missing indexes:** `activitylogs.createdAt` and `callevents.status` lack indexes (`SORT` / `COLLSCAN`).
3. **`ISSUE-041` — Large bundles:** `BarChart` (`420K`), `index` (`413K`), `CrmPages` (`246K`), `CallsChannelsPages` (`204K`).
4. **`ISSUE-042` — `13` client `setInterval` timers:** Includes `5s` polling in `FloatingCallPanel.jsx:71` and `OutboundCallsPage.jsx:449`; `OutboundCallsPage` also lacks `AbortController` (`ISSUE-033`).
5. **`ISSUE-043` — Connection pool / socket timeout:** `maxPoolSize: 8`, `socketTimeoutMS: 8000` hardcoded in `store.js:561-569`.
6. **Disk bloat (`ISSUE-010`):** `247 MB` in `server/data/` (`217 MB` backups) — repeated full JSON snapshot serialization runs on every mutation when in local-json fallback mode.
