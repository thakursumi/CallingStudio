# Troubleshooting Guide

## 1. MongoDB TLS / Handshake / Timeout Errors
- Run `npm run db:diagnose` (read-only).
- Confirm Atlas **Network Access** includes the server's outbound IP(s) (`SSL alert 80` = blocked IP).
- Confirm `MONGODB_URI` is valid and TLS is enabled.
- Increase `MONGO_SOCKET_TIMEOUT_MS` (default `30000`) or `MONGO_SERVER_SELECTION_TIMEOUT_MS` (default `10000`) for slow links.

## 2. Production Startup Validation Fails Immediately
Phase 17+ enforces fatal checks in `NODE_ENV=production`:
- Set `MONGODB_URI`, HTTPS non-loopback `CLIENT_ORIGIN`, HTTPS non-loopback `PUBLIC_WEBHOOK_BASE_URL`.
- Provide **separate** `>= 32`-char `PROVIDER_CREDENTIALS_KEY` and `MASTER_ADMIN_JWT_SECRET` (temporary migration flags exist only for upgrading legacy shared-key installs: `ALLOW_LEGACY_JWT_CREDENTIAL_KEY=true`, `ALLOW_SHARED_ADMIN_JWT_SECRET=true`).

## 3. Sarvam HTTP Errors
- **HTTP `401` / `invalid_grant`**: API key rejected or OAuth refresh token revoked → reconnect in **Integrations → Sarvam**.
- **HTTP `402`**: Sarvam reports insufficient credits or billing restriction on the active key's organisation/workspace. Verify the active credentials match the funded organisation; never force readiness flags to `true`.
- **HTTP `429`**: Rate limit reached. Model calls auto-retry with `Retry-After` + jitter; outbound call initiation is never blindly retried.
- **Transient OAuth refresh errors (`429`/`5xx`/timeout)**: Stored refresh tokens are preserved automatically; retry once Sarvam recovers.

## 4. Incoming Call Routing Drift (`vX` DB vs `vY` Live)
- Open **Workspace Admin → Calling Numbers → Incoming Call Routing** and click **Refresh Routing Status** to reconcile MongoDB against the actual live Sarvam deployment readback.

## 5. `409 SHARED_LINE_BUSY`
- Another incoming routing switch, script sync, commit, or deploy holds the MongoDB distributed lock (`operation_lease`, default `180s` TTL with `30s` heartbeat). Wait for the active operation to complete or the stale lock TTL to expire before retrying.

## 6. `423 WORKSPACE_ADMIN_LOCKED` / `401 WORKSPACE_ADMIN_IDLE_TIMEOUT`
- Re-enter the account password to unlock **Workspace Admin**. Grants expire after 15 minutes of inactivity or 1 hour total.

## 7. Recordings Missing After Container Redeploy
- Verify a persistent volume is mounted at `/app/data` and `RECORDINGS_DIR=/app/data/recordings`. Startup logs `recording_storage_ready` or `recording_storage_unwritable`.
