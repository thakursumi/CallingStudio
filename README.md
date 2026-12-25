# AI Calling Studio — White-Label Multi-Company Voice CRM

AI Calling Studio is a self-hosted, **client-owned white-label AI voice calling and CRM platform**. Each client runs their own independent installation with their own MongoDB database, hosting, branding, Sarvam AI account, calling numbers, team permissions, and multiple isolated company workspaces.

> **Product Model:** One-to-one independent white-label installations — **not** a centralized SaaS platform with subscriptions or shared customer databases.

---

## Key Capabilities

- **Multi-company isolation:** One client installation supports multiple independent companies sharing the client's authorized Sarvam account while keeping call history, leads, customers, campaigns, follow-ups, appointments, scripts, knowledge bases, reports, and permissions strictly separated by immutable `companyId`.
- **Default Incoming Call Routing:** Choose which company handles inbound calls on a shared verified calling number via `Workspace Admin → Calling Numbers → Incoming Call Routing` or the workspace dropdown (`Set Incoming`). Outbound calls resolve the selected company's own verified script independently.
- **Native post-call processing:** Call ingestion, transcript analysis, lead qualification, follow-ups, appointment requests, and summaries run natively on the Node/Express backend (optional legacy `n8n` integration is disabled by default: `N8N_ENABLED=false`).
- **Configurable white-label branding:** Public `GET /api/branding` + admin-locked `PUT /api/branding` configure app name, tagline, logo, favicon, primary hex color, login subtitle, support contact, footer, and export prefix without modifying source code (defaults to `Calling Studio`).
- **Security & governance:** JWT auth, unlocked password-reauthenticated Workspace Admin sessions, AES-256-GCM encrypted provider credentials, formula-safe CSV/XLSX exports, fail-closed production env checks, rate limits, `X-Request-Id` correlation IDs, and MongoDB-backed distributed locks.

---

## Quick Start (Local Development)

1. Requires **Node.js >= 20.19** and npm.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy the environment template:
   ```bash
   cp .env.example server/.env
   ```
4. Fill at minimum `JWT_SECRET`, `PROVIDER_CREDENTIALS_KEY`, `MASTER_ADMIN_JWT_SECRET`, `ADMIN_SETUP_TOKEN`, and (for cloud persistence) `MONGODB_URI`.
5. Start backend + frontend:
   ```bash
   npm run dev
   ```
6. Open `http://localhost:5173`. On a fresh empty database, complete initial owner setup using your `ADMIN_SETUP_TOKEN`.

---

## Two Installation Models

- **Model A — Existing Installation:** Preserves existing MongoDB data, companies, scripts, credentials, routing, and historical records untouched.
- **Model B — New White-Label Client Installation:** Uses a clean distributable package, a fresh empty client-owned MongoDB database, fresh random encryption/JWT secrets, client-owned Sarvam account, and zero legacy data. See [CLIENT_INSTALLATION_GUIDE.md](CLIENT_INSTALLATION_GUIDE.md).

---

## Validation Commands

```bash
npm run check
npm test
node --test client/test/api.test.js
npm run build
npm audit
```

---

## Documentation Index

- [CLIENT_INSTALLATION_GUIDE.md](CLIENT_INSTALLATION_GUIDE.md) — clean Model B client deployment & onboarding
- [WHITE_LABEL_CONFIGURATION_GUIDE.md](WHITE_LABEL_CONFIGURATION_GUIDE.md) — branding API, colors, logos, multi-company setup
- [SARVAM_SETUP_GUIDE.md](SARVAM_SETUP_GUIDE.md) — API keys, OAuth PKCE, shared line & incoming routing
- [MONGODB_SETUP_GUIDE.md](MONGODB_SETUP_GUIDE.md) — MongoDB Atlas/self-hosted setup, TLS, pooling, indexes
- [SECURITY_CONFIGURATION_GUIDE.md](SECURITY_CONFIGURATION_GUIDE.md) — secrets, Workspace Admin lock, webhooks, RBAC
- [BACKUP_AND_RESTORE_GUIDE.md](BACKUP_AND_RESTORE_GUIDE.md) — backups, permissions, safe migrations & rollback
- [TROUBLESHOOTING_GUIDE.md](TROUBLESHOOTING_GUIDE.md) — diagnosing `402`/`401`/`429`, TLS, OAuth & routing drift
- [DEPLOYMENT_RAILWAY_VERCEL.md](DEPLOYMENT_RAILWAY_VERCEL.md) — split Railway (API) + Vercel (UI) guide
