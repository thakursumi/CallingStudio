# Security Configuration Guide

## 1. Secret Separation (Enforced in Production)
Startup **fails closed** in `NODE_ENV=production` unless all required secrets are set and separated:
- `JWT_SECRET` (`>= 32` random chars) — signs user session JWTs
- `PROVIDER_CREDENTIALS_KEY` (**separate** `>= 32` chars) — encrypts Sarvam API keys, OAuth tokens & PKCE verifiers via AES-256-GCM
- `MASTER_ADMIN_JWT_SECRET` (**separate** `>= 32` chars) — signs Master Admin JWTs
- `ADMIN_SETUP_TOKEN` — protects one-time owner creation (`POST /api/auth/setup`)
- `SAMVAAD_WEBHOOK_SECRET` & `CRM_LOOKUP_TOKEN` — authenticate Sarvam webhooks and `on_start` CRM lookups
- `PLATFORM_AUDIT_KEY` *(optional)* — tamper-evident audit hash chaining

Generate each independently via `openssl rand -hex 32`. Never reuse keys across clients or commit real `.env` files.

---

## 2. Authorization & Role Model
- **Installation Owner / Super Admin (`admin` + `owner`)**: Full workspace, user, integration, and branding control.
- **Unlocked Workspace Admin (`X-Workspace-Admin-Token`)**: Password-reauthenticated grant (15-min idle timeout, 1-hour max TTL, fingerprint-bound) required for sensitive actions: `PUT /api/branding`, `POST /api/companies/:companyId/detach-calls`, `PUT /api/companies/:companyId/profile`, Sarvam account integration writes, script publishing, and incoming routing switches.
- **Manager (`manager`)**: CRM, campaigns, reports, and full analytics sync (`POST /api/integrations/samvaad/sync`).
- **Agent (`agent`)**: Assigned calling, call history, leads, follow-ups, call recordings (consent-gated), and call-attempt status refresh (`POST /api/integrations/samvaad/sync-attempts`). Executive transfer recordings require `manager`/`admin`.

---

## 3. Webhook & Export Protections
- **`POST /api/webhooks/n8n/callback`**: Disabled by default (`N8N_ENABLED=false` → HTTP `503`). When enabled, fails closed (`503` without secret, `401` on invalid/missing timestamp or timing-safe HMAC signature, `403` on company mismatch, `409` on persistent 24h replay digest, `413` over `256 KB`, `60/min` rate limit).
- **`POST /api/webhooks/samvaad`**: Verifies `SAMVAAD_WEBHOOK_SECRET` or `sarvam-signature` + `sarvam-timestamp`, app/deployment/phone identity, and deduplicates by `interaction_id`.
- **CSV / XLSX Exports**: All exports (`calls`, `leads`, `followups`, `campaigns`) neutralize spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`) and emit UTF-8 BOM for proper Unicode/Hindi rendering.

---

## 4. Operational Hygiene
- Public `GET /api/health` hides `sarvamAccountScope`, `sarvamNumber`, `queueMode`, and `dbLatencyMs` from unauthenticated callers.
- Global error handler defaults to HTTP `500`, redacts MongoDB URIs/Bearer tokens, masks internal error details in production, and includes `X-Request-Id`.
- Local JSON mirrors/backups use `0700` dirs / `0600` files and `ENABLE_LOCAL_MONGO_MIRROR=false` in production.
- Set `DISABLE_PUBLIC_SETUP=true` immediately after creating the initial owner.
