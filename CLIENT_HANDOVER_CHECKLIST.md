# Client Handover Checklist (White-Label Delivery)

Use this checklist before handing off a **Model B** installation to a new client.

## A. Package & Secret Hygiene
- [x] Distributable tarball built at `release/ai-calling-studio-whitelabel.tar.gz` (`1.2M`)
- [x] Excluded `.env`, `server/.env`, `client/.env`, `server/data/`, `node_modules/`, `client/dist/`, `backups/`, `recordings/`, and internal audit reports
- [x] Zero active credentials, MongoDB URIs, or prior-client phone/app/deployment IDs inside `server/src/`, `client/src/`, or `.env.example`
- [x] `.env.example` updated with every real environment variable used by code (zero real secrets)
- [x] `release/` added to `.gitignore`
- [x] Direct dependency licenses audited (`23` packages: `17 MIT`, `2 BSD-2-Clause`, `1 BSD-3-Clause`, `1 Apache-2.0`, `1 ISC`, `1 UNKNOWN` — `sarvamai@1.1.18` omits the `license` field in `package.json`; verify Sarvam SDK terms before commercial redistribution)

## B. Client Environment Provisioning
- [ ] Client creates their own MongoDB Atlas/managed cluster (TLS enabled, dedicated DB user, egress IP allowlisted)
- [ ] Client provisions Railway backend (with persistent volume mounted at `/app/data` and `RECORDINGS_DIR=/app/data/recordings`) and Vercel frontend (`client/` root, `VITE_API_BASE_URL`)
- [ ] Generate unique secrets (`openssl rand -hex 32`) for `JWT_SECRET`, `PROVIDER_CREDENTIALS_KEY`, `MASTER_ADMIN_JWT_SECRET`, `ADMIN_SETUP_TOKEN`, `SAMVAAD_WEBHOOK_SECRET`, `CRM_LOOKUP_TOKEN`
- [ ] Set `NODE_ENV=production`, `ALLOW_DEV_AUTH=false`, `SKIP_SAMPLE_SEED=true`, `ENABLE_LOCAL_MONGO_MIRROR=false`, `N8N_ENABLED=false`
- [ ] Configure `CLIENT_ORIGIN`, `PUBLIC_APP_URL`, and `PUBLIC_WEBHOOK_BASE_URL` (all non-loopback HTTPS)

## C. First-Time Client Onboarding
- [ ] Confirm `GET /ready` returns HTTP `200`
- [ ] Create initial Installation Owner via login setup flow with `ADMIN_SETUP_TOKEN`
- [ ] Immediately set `DISABLE_PUBLIC_SETUP=true`
- [ ] Unlock Workspace Admin and configure white-label branding (`PUT /api/branding`)
- [ ] Connect client-owned Sarvam account (API keys + OAuth PKCE) & verify calling number
- [ ] Create client company workspace(s), configure assistant identity, script, knowledge base, and publish
- [ ] Point Sarvam webhooks to `https://<railway-domain>/api/webhooks/samvaad` and `/api/crm/on-start`
- [ ] Run one owner-approved live call test and verify recording, transcript, summary, CRM lead, and dashboard KPIs
