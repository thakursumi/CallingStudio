# Backup & Restore Guide

## 1. What Must Be Backed Up
1. **MongoDB database** (authoritative source of all companies, leads, customers, calls, transcripts, scripts, routing, branding, users, and encrypted provider credentials).
2. **`RECORDINGS_DIR`** (audio files on persistent disk/volume).
3. **Secrets Vault** (offline encrypted copy of `JWT_SECRET`, `PROVIDER_CREDENTIALS_KEY`, `MASTER_ADMIN_JWT_SECRET`). **Losing `PROVIDER_CREDENTIALS_KEY` makes stored encrypted Sarvam tokens unreadable.**

---

## 2. MongoDB Backup & Restore
```bash
# Backup (replace with client URI)
mongodump --uri="$MONGODB_URI" --archive="backup-$(date +%Y%m%d).archive.gz" --gzip
chmod 600 backup-*.archive.gz

# Restore to target database (verify target DB name before running!)
mongorestore --uri="$TARGET_MONGODB_URI" --archive="backup-YYYYMMDD.archive.gz" --gzip
```

---

## 3. File Permissions & Local Snapshots
- All local snapshots/backups under `server/data/` and `server/data/backups/` must remain `0700` (directories) and `0600` (files).
- In production, keep `ENABLE_LOCAL_MONGO_MIRROR=false` so customer PII is not duplicated onto ephemeral container disks.

---

## 4. Safe Utilities Included
- **Duplicate lead review & rollback-safe merge:**
  ```bash
  node server/src/scripts/reviewMergeDuplicateLeads.js --company-id=<companyId>
  # Writes 0600 rollback snapshot BEFORE executing (only when explicitly confirmed):
  node server/src/scripts/reviewMergeDuplicateLeads.js --company-id=<companyId> --execute --confirm-merge=YES_MERGE_DUPLICATES
  ```
- **Expired Workspace Admin session cleanup:** `server/src/services/sessionCleanup.js` (`dryRun: true` by default; never touches active sessions or non-session `platformrecords`).
- **Pre-change rollback checkpoints:** Restore individual code files from `server/data/backups/phase*-pre-repair-*/` without overwriting the live MongoDB database.
