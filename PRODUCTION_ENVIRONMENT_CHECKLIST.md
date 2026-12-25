# Production Environment Checklist

Zero secret values appear below. Every variable listed is genuinely used by `server/src` or `client/src` (matching [.env.example](.env.example)).

| Variable | Req/Opt | Secret? | Local `server/.env` Ready? | Production Requirement | Source / Manual Action |
| --- | --- | --- | --- | --- | --- |
| `NODE_ENV` | Required | No | Yes | `production` | Set on Railway |
| `PORT` | Optional | No | Default | Railway auto-injects (default `4000`) | Railway runtime |
| `HOST` | Optional | No | Default | `0.0.0.0` | Set on Railway |
| `CLIENT_ORIGIN` | **Required (fatal)** | No | Yes | Non-loopback HTTPS Vercel origin(s), comma-separated | Vercel domain |
| `PUBLIC_APP_URL` | Required | No | Verify | Public HTTPS Vercel frontend URL | Vercel domain |
| `PUBLIC_WEBHOOK_BASE_URL` | **Required (fatal)** | No | Yes | Non-loopback HTTPS Railway backend URL | Railway domain |
| `VITE_API_BASE_URL` | Required (UI) | No | N/A | `https://<railway-domain>` (no trailing `/api`) | Set on Vercel |
| `JWT_SECRET` | **Required (fatal)** | **Yes** | Yes | `>= 32` random chars (`openssl rand -hex 32`) | Preserve existing on Model A |
| `PROVIDER_CREDENTIALS_KEY` | **Required (fatal)** | **Yes** | **`NO` (missing locally!)** | **Separate** `>= 32` chars; or temporarily `ALLOW_LEGACY_JWT_CREDENTIAL_KEY=true` during migration | Generate manually! |
| `MASTER_ADMIN_JWT_SECRET` | **Required (fatal)** | **Yes** | **`NO` (missing locally!)** | **Separate** `>= 32` chars; or temporarily `ALLOW_SHARED_ADMIN_JWT_SECRET=true` | Generate manually! |
| `MASTER_ADMIN_USER_IDS` | Optional | No | Verify | Comma-separated platform admin `userId`s | Owner config |
| `PLATFORM_AUDIT_KEY` | Optional | **Yes** | Optional | Recommended for audit hash chaining | `openssl rand -hex 32` |
| `ALLOW_DEV_AUTH` | Required | No | Checked | **`false`** in production | Set on Railway |
| `ADMIN_SETUP_TOKEN` | Required (fresh) | **Yes** | Model B only | Protects `POST /api/auth/setup` unconditionally | `openssl rand -hex 32` |
| `DISABLE_PUBLIC_SETUP` | Recommended | No | Model A: `true` | `true` after owner exists | Set on Railway |
| `AUTH_EMAIL_WEBHOOK_URL` / `_TOKEN` | Optional | Token: **Yes** | Optional | HTTPS endpoint for invite/reset/verify emails | Email provider |
| `MONGODB_URI` | **Required (fatal)** | **Yes** | Yes | `mongodb+srv://...` with TLS enabled | MongoDB Atlas |
| `MONGO_MAX_POOL_SIZE` & timeouts | Optional | No | Safe defaults | `12` / `10000` / `10000` / `30000` / `10000` | Tune if needed |
| `ENABLE_LOCAL_MONGO_MIRROR` | Recommended | No | Dev default | `false` in production | Keeps PII off disk |
| `REDIS_URL` | Optional | **Yes** | Optional | Needed only for multi-replica campaign queues | Redis provider |
| `RECORDING_STORAGE_DRIVER` / `RECORDINGS_DIR` | Required | No | Local | `local` + `/app/data/recordings` on mounted Railway volume | Railway volume |
| `SHARED_LINE_LEASE_TTL_MS` | Optional | No | Default `180000` | Keep `>= 180000` ms | Default |
| `SARVAM_API_KEY` | Required (models) | **Yes** | Yes | Sarvam Model API key | Sarvam dashboard |
| `SAMVAAD_API_KEY` | Required (voice) | **Yes** | Yes | Sarvam Voice Agents workspace key | Sarvam dashboard |
| `SARVAM_ORG_ID` / `SARVAM_WORKSPACE_ID` | Required | No | Yes | Active Sarvam org/workspace | Sarvam dashboard |
| `SARVAM_SAMVAAD_APP_ID` / `_DEPLOYMENT_ID` / `_CONNECTION_ID` | Required | No | Yes | Verified shared app, deployment & connection | Sarvam dashboard |
| `SAMVAAD_PHONE_NUMBER` | Required | No | Yes | Verified E.164 calling number | Sarvam dashboard |
| `SAMVAAD_WEBHOOK_SECRET` | Required | **Yes** | Yes | Authenticates `POST /api/webhooks/samvaad` | Generate & register |
| `CRM_LOOKUP_TOKEN` | Required | **Yes** | Yes | Authenticates `/api/crm/on-start` | Generate & register |
| `SARVAM_OAUTH_REFRESH_THRESHOLD_MINUTES` | Optional | No | Default `120` | Proactive refresh window (min) | Default |
| `SAMVAAD_AUTO_SYNC_ENABLED` / `_INTERVAL_SECONDS` | Optional | No | `true` / `60` | Periodic read-only reconciliation | Default |
| `CALLING_HOURS_START` / `_END` / `_TIMEZONE` | Optional | No | `09:30` / `19:00` / `Asia/Kolkata` | Calling window defaults | Owner policy |
| `OUTBOUND_REQUIRE_DOCUMENTED_CONSENT` | Optional | No | `false` | DNC/revoked ALWAYS blocked | Owner policy |
| `SKIP_SAMPLE_SEED` | Recommended | No | `true` | **`true`** in production | Set on Railway |
| `N8N_ENABLED` | Recommended | No | **`false`** | **`false`** (native backend handles post-call workflows) | Default |
| `N8N_WEBHOOK_*` / `N8N_API_*` | Optional (legacy) | Secret/Key: **Yes** | Legacy set | Leave unused while `N8N_ENABLED=false` | Only if re-enabling n8n |
