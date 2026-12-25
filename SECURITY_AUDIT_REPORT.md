# Security & Privacy Forensic Audit Report

**Audit Date:** `2026-12-24` | **Mode:** Read-Only (zero secrets/tokens/PII printed)

---

## 1. Positive Controls Verified
- **Password hashing:** `bcryptjs` (`$2b$` prefix confirmed in Atlas; cost `12` in password reset).
- **Encryption at rest (`credentialVault.js`):** AES-256-GCM with HKDF-SHA256 key derivation and random `12`-byte IV per value. Verified in Atlas: `acct-oops-almost-target` `voiceApiKey`, `modelApiKey`, `sarvamMcpAuth.accessToken`, and `sarvamMcpAuth.refreshToken` are **all `sealed:v1:`**.
- **Webhook & CRM lookup auth (Sarvam):** `authenticateSamvaadWebhook` (`503` if unset, `401` if mismatch, constant-time compare) and `authenticateCrmLookup` fail closed.
- **No XSS / dynamic code exec sinks:** `0` hits for `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `document.write`, `eval(`, `new Function(`, `child_process`, `$where`, `tlsInsecure`, `rejectUnauthorized: false` across `server/src` and `client/src`.
- **Path traversal defense:** Recording downloads and reads consistently normalize via `path.basename(...)` inside `path.resolve(config.recordingsDir)`.
- **Security headers & CORS:** `helmet` enabled, `x-powered-by` disabled, explicit CORS origin allowlist (with localhost added only when `!isProd`).
- **Lead/Call/Follow-up exports:** Formula-injection protection verified in `callExport.js`, `leadExport.js`, and `followUpService.js`.
- **Consent on CSV import:** Imports never auto-grant calling or WhatsApp consent (`leads.js:945`).
- **`.gitignore` / `.dockerignore`:** Exclude `.env`, `.env.*`, `server/data/`, `*.local.json`.
- **WebSocket auth:** `voiceOrchestrator.js:484-518` requires valid JWT (`4401`) and verifies active user record in prod.

---

## 2. Vulnerabilities & Security Gaps (Severity-Ranked)

1. **[P0] `ISSUE-001` — Fail-open `POST /api/webhooks/n8n/callback`:** [integrations.js:1714-1722](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/integrations.js#L1714-L1722). Unauthenticated writes when `N8N_WEBHOOK_SECRET` is empty; timestamp replay check bypassed if header omitted.
2. **[P0] `ISSUE-002` — `mongoose` High vulnerability (`npm audit`):** `sanitizeFilter` bypass via `$_internalSchemaXor` and `sanitizeProjection` bypasses exposing `select: false` fields. Fix available.
3. **[P1] `ISSUE-006` — `requireWorkspaceAdminSession` omits `customerAccountId`:** [auth.js:63](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/middleware/auth.js#L63). Miscomputes role for non-global-admin customer account owners (`403`).
4. **[P1] `ISSUE-008` — Production config warnings instead of fatal startup checks + shared secret reuse:** [env.js:64,130-189](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/config/env.js#L64), [auth.js:126](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/middleware/auth.js#L126). `PROVIDER_CREDENTIALS_KEY` and `MASTER_ADMIN_JWT_SECRET` both silently fall back to `JWT_SECRET`.
5. **[P1] `ISSUE-010` — World-readable (`0644`) plaintext PII local JSON mirrors & `217 MB` unencrypted backups:** [store.js:221,408,413](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/db/store.js#L221).
6. **[P2] `ISSUE-013` — `mongodb` driver Moderate vulnerability (`npm audit`):** OIDC `ENVIRONMENT` confusion bypassing `ALLOWED_HOSTS`. Fix available.
7. **[P2] `ISSUE-014` — CSV formula injection in Campaign export:** [campaigns.js:12-15](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/campaigns.js#L12-L15).
8. **[P2] `ISSUE-015` — Optional replay window on `POST /api/webhooks/samvaad`:** [samvaad.js:126](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/samvaad.js#L126).
9. **[P2] `ISSUE-022` — Un-gated, un-rate-limited Sarvam sync endpoints:** [samvaad.js:415,429](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/routes/samvaad.js#L415-L429). Any authenticated `agent` can trigger full provider syncs repeatedly.
10. **[P2] `ISSUE-023` — Inconsistent recording RBAC:** `/api/recordings/:id/audio` allows any authenticated role (`agent`/`viewer`), while `/api/transfers/:id/recording` requires `managerOrAdmin`.
11. **[P2] `ISSUE-024` — Missing Zod / `workspaceAdminOnly` on sensitive routes:** `PUT /companies/:companyId/profile`, `POST /account/integrations/sarvam/initialize-from-server`, `PUT /account/integrations/sarvam`, `POST /companies/:companyId/detach-calls`.
12. **[P3] `ISSUE-027` / `ISSUE-028` / `ISSUE-035`:** Error handler leaks `err.message` with default `400`; public `/api/health` exposes `sarvamNumber`, `sarvamAccountScope`, `failedEventsCount`; `/api/admin/database/*` lacks `workspaceAdminOnly` & rate limit.
13. **[P3] `ISSUE-036`:** Legacy user `usr-ef80ad2d` relies on implicit `company-m2w` default access without explicit `companyAccess`/`status`/`sessionVersion`.

## 3. Compliance Controls Note
Code implements calling-hours windows (`09:30–19:00 Asia/Kolkata`), DNC flags, `OUTBOUND_REQUIRE_DOCUMENTED_CONSENT` toggle (defaults to `false` — operators may dial unknown-consent numbers unless enabled), and `RECORDING_CONSENT_REQUIRED` (defaults to `true`). *Regulatory compliance (TRAI / DPDP / TCPA) cannot be certified from code review alone.*

## 4. Rate Limiting & Multi-Instance Note
`express-rate-limit` is configured on auth, master-admin login, webhooks, `on-start`, `agent/chat`, `regenerate-summary`, `tts`, and `analyze` — **using default in-memory stores**. Multi-replica deployments will divide rate-limit enforcement across replicas unless backed by Redis.
