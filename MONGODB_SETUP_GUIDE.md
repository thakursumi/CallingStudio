# MongoDB Setup Guide

AI Calling Studio uses **MongoDB as the authoritative source of truth** for CRM data, encrypted provider credentials, distributed leases, OAuth transactions, and audit logs. Each white-label client must own their own database.

---

## 1. Requirements
- **MongoDB 6.x / 7.x / Atlas** with **TLS enabled** (never disable TLS verification or add `tlsInsecure=true`).
- Dedicated database user with read/write privileges scoped only to the client's database (e.g., `calling_studio_client`).
- **Atlas Network Access:** Allowlist your Railway/VPS static egress IP(s) or configure restricted network access so containers complete the TLS handshake cleanly.

---

## 2. Environment Variables
```env
MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>.mongodb.net/<database>?retryWrites=true&w=majority
MONGO_MAX_POOL_SIZE=12
MONGO_SERVER_SELECTION_TIMEOUT_MS=10000
MONGO_CONNECT_TIMEOUT_MS=10000
MONGO_SOCKET_TIMEOUT_MS=30000
MONGO_HEARTBEAT_FREQUENCY_MS=10000
ENABLE_LOCAL_MONGO_MIRROR=false
```

---

## 3. Indexes & Query Performance
Mongoose defines indexes in `server/src/db/models.js` (including Phase 18 read-performance indexes):
- `activitylogs`: `{ createdAt: -1 }`
- `callevents`: `{ status: 1, eventType: 1, updatedAt: -1 }`, `{ createdAt: -1 }`
- `customers`: `{ updatedAt: -1 }`
- `appointments`: `{ leadId: 1, createdAt: -1 }`, `{ status: 1, confirmedDateIso: 1 }`
- `callrecords`: `{ direction: 1, startedAt: -1 }`, `{ channel: 1, startedAt: -1 }`, `{ campaignId: 1, startedAt: -1 }`, `{ status: 1, startedAt: -1 }`

> **Caution:** Do **not** attach an unfiltered TTL index to `platformrecords`. It is a mixed-purpose collection storing customer accounts, integrations, inbound routing, leases, migrations, and sessions. Use `server/src/services/sessionCleanup.js` to prune strictly expired `workspace_admin_session` rows.

---

## 4. Scalability Note (Collection-per-Company)
Each company currently creates `23` prefixed collections (`~134–140` indexes). MongoDB Atlas free/shared tiers (`M0`/`M2`/`M5`) cap total collections at `500`, comfortably supporting **~15–20 companies**. For larger deployments (`20–100+` companies), use a dedicated Atlas tier or plan migration to shared multi-tenant collections indexed by `{ companyId, ... }`.

---

## 5. Diagnostics
```bash
npm run db:diagnose
```
Read-only check verifying SRV DNS, TLS connectivity, ping latency, collection counts, and dry-run migration status without printing secrets.
