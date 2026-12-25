# Client Installation Guide (Model B — Clean White-Label Deployment)

This guide deploys a **brand-new, empty** client-owned installation of AI Calling Studio. Never copy another client's `.env`, MongoDB database, `server/data/` directory, backups, or recordings.

---

## 1. Required Client-Owned Accounts & Prerequisites

- **Node.js `>= 20.19.0`** and npm
- **Client-owned MongoDB database** (MongoDB Atlas or managed MongoDB with TLS enabled)
- **Client-owned hosting** (e.g., Railway for backend API + WebSockets, Vercel for React/Vite frontend, or Ubuntu VPS/Docker)
- **Client-owned persistent storage** for call recordings (e.g., Railway volume mounted at `/app/data` with `RECORDINGS_DIR=/app/data/recordings`)
- **Client-owned Sarvam AI account** (Model API key, Voice Agents/Samvaad API key, Org ID, Workspace ID, App/Deployment, and verified E.164 calling number)
- *(Optional)* Redis instance for multi-replica campaign queues
- *(Optional)* HTTPS email webhook (`AUTH_EMAIL_WEBHOOK_URL` + `AUTH_EMAIL_WEBHOOK_TOKEN`) for verification/reset/invite emails

---

## 2. Install Source & Dependencies

```bash
tar -xzf ai-calling-studio-whitelabel.tar.gz
cd ai-calling-studio-whitelabel
npm ci
```

---

## 3. Configure Environment Variables

Copy `.env.example` to `server/.env` (or configure directly on your host) and generate **unique random secrets** for this client:

```bash
openssl rand -hex 32   # run separately for each secret below
```

Required in `NODE_ENV=production` (startup **fails closed** if missing or invalid):
- `MONGODB_URI`
- `CLIENT_ORIGIN` — non-loopback HTTPS Vercel/frontend origin(s)
- `PUBLIC_APP_URL` — public HTTPS frontend URL
- `PUBLIC_WEBHOOK_BASE_URL` — non-loopback HTTPS backend URL
- `JWT_SECRET` (`>= 32` chars)
- `PROVIDER_CREDENTIALS_KEY` (separate `>= 32` chars)
- `MASTER_ADMIN_JWT_SECRET` (separate `>= 32` chars)
- `ADMIN_SETUP_TOKEN` (one-time bootstrap token; keep secret)
- `ALLOW_DEV_AUTH=false`
- `SKIP_SAMPLE_SEED=true`
- `ENABLE_LOCAL_MONGO_MIRROR=false`

Set `VITE_API_BASE_URL=https://<your-api-domain>` on the frontend build host (Vercel).

---

## 4. First-Time Initialization Sequence

1. Start the backend (`npm run start -w server`) and verify `GET /ready` returns HTTP `200`.
2. Deploy/open the frontend. On a genuinely empty database, the login screen displays **Create initial admin account**.
3. Enter the owner's name, email, strong password, and the `ADMIN_SETUP_TOKEN`.
4. After owner creation succeeds, set `DISABLE_PUBLIC_SETUP=true` and redeploy. (Subsequent `POST /api/auth/setup` calls are automatically rejected with HTTP `403` once an account exists.)
5. Unlock **Workspace Admin**, configure **White-Label Branding** (`PUT /api/branding`), connect the client's **Sarvam account**, create the first company workspace, assign the verified calling number, configure the AI assistant & calling script, publish & verify on Sarvam, and confirm calling readiness before placing any real call.

---

## 5. Updating Without Losing Data

1. Back up MongoDB and `RECORDINGS_DIR` (see [BACKUP_AND_RESTORE_GUIDE.md](BACKUP_AND_RESTORE_GUIDE.md)).
2. Keep existing `MONGODB_URI`, `JWT_SECRET`, `PROVIDER_CREDENTIALS_KEY`, and `MASTER_ADMIN_JWT_SECRET` unchanged.
3. Deploy the new release, run `npm ci --omit=dev` / frontend build, and verify `GET /health`, `GET /ready`, and workspace sign-in.
