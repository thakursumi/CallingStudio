# Deployment Readiness & White-Label Audit Report (Railway + Vercel)

**Audit Date:** `2026-12-24` | **Verdict: `NO-GO`** for unattended production until P0/P1 blockers below are fixed.

---

## 1. Railway & Vercel Configuration Check

| Area | Current State | Status | Issue |
| --- | --- | --- | --- |
| `railway.toml` build/start | `npm ci --omit=dev` → `npm run start -w server` | `PARTIAL` | Does NOT build or serve `client/dist` (`ISSUE-011`) — requires separate Vercel frontend. |
| Node runtime (`engines`) | `>=20.19.0` (`package.json`, `client`, `server`), local `v20.20.2` | `PASS` | Pin exact Node 20.x in Nixpacks/Docker (`node:20-alpine` in `server/Dockerfile`). |
| Dynamic `PORT` & `HOST` | `PORT \|\| 4000`, `HOST \|\| '0.0.0.0'` in prod (`env.js:49-50`) | `PASS` | Railway compatible. |
| Health checks | `/health` (fast `200`), `/ready` (`503` if Mongo down in prod) | `PASS` | `railway.toml` points to `/health`. |
| `trust proxy` | `app.set('trust proxy', config.isProd ? 1 : 'loopback')` | `PASS` | Compatible with single Railway proxy. |
| Production env validation | Missing `MONGODB_URI`, `CLIENT_ORIGIN`, `PROVIDER_CREDENTIALS_KEY`, `MASTER_ADMIN_JWT_SECRET`, `SAMVAAD_WEBHOOK_SECRET`, `CRM_LOOKUP_TOKEN`, `PUBLIC_WEBHOOK_BASE_URL` are **warnings only** | `FAIL` | **`ISSUE-008`** |
| OAuth redirect & PKCE state | `pendingOAuthTransactions` stored **in-memory** (`Map`) | `FAIL` | **`ISSUE-005`** (fails on restart / multi-instance) |
| Sarvam OAuth 24h refresh | Lazy-only, no mutex, wipes tokens on transient errors | `FAIL` | **`ISSUE-004`** |
| Live webhook callback URL | `webhook_config.url: null` on `Oops-We-Did-642277f3-721c` | `FAIL` | **`ISSUE-016`** (polling only until HTTPS cutover) |
| Ephemeral disk (`recordingsDir`, `server/data/`) | Written to local container filesystem | `FAIL` | **`ISSUE-009`** (wiped on redeploy without Railway Volume or S3) |
| Redis / Campaign queue | Optional (`REDIS_URL` unset → in-process fallback) | `PARTIAL` | Single-replica only without Redis; rate limits also in-memory. |
| MongoDB Atlas TLS & pooling | `mongodb+srv://`, TLS enforced, `family: 4`, `maxPoolSize: 8`, `socketTimeoutMS: 8000` | `PARTIAL` | Allow Railway egress IP in Atlas; raise `socketTimeoutMS` (`ISSUE-043`). |
| CORS & `VITE_API_BASE_URL` | Strict allowlist via `CLIENT_ORIGIN`; `buildApiUrl`/`buildWsUrl` respect `VITE_API_BASE_URL` | `PASS` | Ensure exact Vercel HTTPS domain is set. |
| WebSocket `/ws/voice` | Authenticated via JWT (`4401`) | `PASS` | Verify Railway proxy WS timeout behavior. |
| `.env.example` completeness | `15` env vars referenced in code missing from `.env.example` | `PARTIAL` | **`ISSUE-030`** |
| `GET /` response | Hardcodes `frontendUrl: 'http://localhost:5173'` | `PARTIAL` | **`ISSUE-029`** |
| Docker / Compose (`infra/`) | `docker-compose.yml` uses `mongo:7` + defaults `N8N_*` to `http://n8n:5678/...` | `PARTIAL` | Document native-backend mode vs optional Docker n8n (`ISSUE-046`). |
| Dependency security | `npm audit`: `1` High (`mongoose`), `1` Moderate (`mongodb`) | `FAIL` | **`ISSUE-002`**, **`ISSUE-013`** |
| Backup/secrets exclusion | `.gitignore` & `.dockerignore` exclude `.env`, `server/data/`, `*.local.json` | `PASS` | Good. |

### Missing Env Vars in `.env.example` (`15`)
`DATA_RETENTION_DAYS`, `HOST`, `MASTER_ADMIN_JWT_SECRET`, `MASTER_ADMIN_USER_IDS`, `MONGODB_URI`, `N8N_ENABLED`, `NODE_ENV`, `PLATFORM_AUDIT_KEY`, `PORT`, `RECORDINGS_DIR`, `RECORDING_CONSENT_REQUIRED`, `REDIS_URL`, `SAMVAAD_AUTO_SYNC_ENABLED`, `SAMVAAD_SYNC_INTERVAL_SECONDS`, `VITE_API_BASE_URL`.

---

## 2. White-Label Client Delivery Audit

Can a fresh copy be delivered cleanly to an independent client (own MongoDB + own Sarvam + multiple companies)? **Mostly yes architecturally, with the following cleanup items (`ISSUE-031`):**

- **Hardcoded personal/company refs in runtime source:**
  - `client/src/pages/calls/OutboundCallsPage.jsx:339,360` — `!isM2wCompany && /m2w|bambora/i` script filter.
  - `client/src/components/AuthGate.jsx:96` — `"e.g. Sumit Thakur"` placeholder.
  - `client/src/pages/AgentsPage.jsx:133` — `company?.agentName || 'Priya'` fallback.
  - `client/src/pages/MyCompaniesPage.jsx:22` & `server/src/services/customerAccounts.js:4` — `'acct-legacy-owner'` string.
  - `server/src/db/companies.js:37-38` — `'company-m2w'` / `'company-m2w-history-archive'` structural default IDs (kept for backward compatibility; safe only as internal default ID if renamed visually).
  - `localStorage`, custom events, and headers still use `m2w_*` / `X-M2W-*` prefixes (`App.jsx`, `api.js`, `friendlyErrors.js:855`, `CallRecordingPlayer.jsx:14`, `app.js:88-90`).
  - Migration scripts `001`–`006` contain historical company names (`M2W`, `Bambora`, `Oops`, `Almost Done`, `PR Sparkz`) — **acceptable for migrations**, keep gated out of new-client fresh installs.
- **Manual steps still required for a new client install:** Provision MongoDB Atlas + allow egress IPs, create Sarvam org/workspace/app/deployment/number, set all env vars (incl. separate `JWT_SECRET`, `PROVIDER_CREDENTIALS_KEY`, `MASTER_ADMIN_JWT_SECRET`, `SAMVAAD_WEBHOOK_SECRET`, `CRM_LOOKUP_TOKEN`, `N8N_WEBHOOK_SECRET`), set `PUBLIC_WEBHOOK_BASE_URL` + configure Sarvam webhook URL, bootstrap first admin via `INITIAL_ADMIN_*` or `ADMIN_SETUP_TOKEN`, connect Sarvam OAuth once, create companies & publish scripts.
