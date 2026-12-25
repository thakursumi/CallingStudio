# Free Hosting Deployment Plan — Cloudflare Pages + Oracle Cloud Always Free VM + MongoDB Atlas

> **Status:** Architecture & deployment plan only — **no** VM created, **no** DNS/webhook/Atlas rules changed, **no** deployment executed. Existing `railway.toml` and `client/vercel.json` remain intact as alternative options. Backend runs as standard Node.js/Express (**no** Cloudflare Workers rewrite).

---

## 1. Architecture Overview

| Layer | Free Service | Responsibility |
| --- | --- | --- |
| **Frontend SPA** | **Cloudflare Pages** (Free tier) | Builds `client/` (`npm run build`, output `client/dist`), serves static React/Vite assets + SPA fallback (`_redirects`: `/* /index.html 200`). |
| **Backend API + WebSockets** | **Oracle Cloud Always Free VM** (Ubuntu 22.04/24.04, ARM Ampere A1 or AMD E2.1.Micro) | Runs standard Node.js `>=20.19` Express server (`npm run start -w server`) behind **Caddy** (automatic Let's Encrypt HTTPS + WebSocket `/ws/voice` proxy), managed by `systemd` (`Restart=always`). |
| **Database** | **Existing MongoDB Atlas** | Authoritative persistence (`m2w_calling_studio`, TLS enabled). Allowlist the Oracle VM's **static public IP** in Atlas Network Access (do not open `0.0.0.0/0`). |
| **Post-Call Workflow** | **Native Express Backend** | `N8N_ENABLED=false` — zero n8n hosting needed. |
| **Call Recordings & Backups** | **Persistent VM Block Volume** | e.g., `/var/lib/calling-studio/recordings` (`0700` dir, `0600` files) with scheduled `mongodump` + tarball backups. |

---

## 2. Oracle Cloud Always Free VM Setup (Manual Steps After Approval)

1. Provision an Ubuntu LTS Always Free VM with a **reserved static public IPv4**.
2. Firewall / Oracle Security List: allow **inbound TCP `22` (SSH from your IP), `80`, `443` only**. Never expose port `4000` publicly.
3. Install Node.js `20.x` LTS and Caddy (`apt install caddy`).
4. Create non-root service user `callingstudio` and persistent directory:
   ```bash
   sudo mkdir -p /var/lib/calling-studio/recordings /opt/calling-studio
   sudo chown -R callingstudio:callingstudio /var/lib/calling-studio /opt/calling-studio
   sudo chmod 700 /var/lib/calling-studio/recordings
   ```
5. Deploy release (`ai-calling-studio-whitelabel.tar.gz` or private Git deploy), run `npm ci --omit=dev`.
6. Create `/opt/calling-studio/server/.env` (`chmod 600`) with all required production variables from [PRODUCTION_ENVIRONMENT_CHECKLIST.md](PRODUCTION_ENVIRONMENT_CHECKLIST.md) — **including separate `PROVIDER_CREDENTIALS_KEY` & `MASTER_ADMIN_JWT_SECRET` (or temporary legacy migration flag `ALLOW_LEGACY_JWT_CREDENTIAL_KEY=true` during transition)**, `RECORDINGS_DIR=/var/lib/calling-studio/recordings`, `ENABLE_LOCAL_MONGO_MIRROR=false`, `N8N_ENABLED=false`, `CLIENT_ORIGIN=https://<pages-domain>`, `PUBLIC_APP_URL=https://<pages-domain>`, and `PUBLIC_WEBHOOK_BASE_URL=https://<api-subdomain>`.
7. Configure **Caddy** (`/etc/caddy/Caddyfile`) pointing `api.<yourdomain>` → `127.0.0.1:4000` (auto-HTTPS + WebSockets built in!).
8. Configure **`systemd`** unit `/etc/systemd/system/calling-studio.service` (`ExecStart=/usr/bin/npm run start -w server`, `Restart=on-failure`, `User=callingstudio`).
9. Verify `https://api.<yourdomain>/health` (`200`), `/ready` (`200`), and `journalctl -u calling-studio` shows `recording_storage_ready`.

---

## 3. Cloudflare Pages Setup (Frontend)

- **Root directory:** `client`
- **Build command:** `npm run build`
- **Output directory:** `dist`
- **Environment variable:** `VITE_API_BASE_URL=https://api.<yourdomain>` (no trailing `/api`)
- **SPA routing:** Ensure `client/public/_redirects` contains `/* /index.html 200` (so refreshing `/leads`, `/calls`, `/workspace-admin` never returns 404).
- After Cloudflare assigns `https://<project>.pages.dev` (or custom domain), add that exact HTTPS origin to `CLIENT_ORIGIN` & `PUBLIC_APP_URL` on the Oracle VM and restart the service.

---

## 4. Cutover & Existing Alternatives

- Allowlist the Oracle VM's static public IP in **MongoDB Atlas → Network Access**.
- Update Sarvam deployment `webhook_config.url` (`ISSUE-016`) only **after** verifying `https://api.<yourdomain>/ready` returns `200`:
  - Call End Webhook: `https://api.<yourdomain>/api/webhooks/samvaad`
  - Returning Caller Tool: `https://api.<yourdomain>/api/crm/on-start`
- **Preserved Alternatives:** Existing [railway.toml](railway.toml) and `client/vercel.json` stay untouched for paid/managed split-host deployments.
