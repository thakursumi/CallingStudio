# Orphaned Database Collection Review (`ISSUE-021`)

**Date:** `2026-12-24`
**Database:** `m2w_calling_studio` (MongoDB Atlas — strictly read-only inspection)
**Action Taken:** **NO collections dropped or modified.**

---

## 1. Summary

- **Total orphaned collections found:** **`23`** (`company-pr-sparkz-4aw2__*`)
- **Total indexes consumed by orphaned collections:** **`133`** (`~19%` of the database's `704` indexes)
- **Total CRM business documents across all 23 collections:** **`0`**
- **Total configuration stub documents:** **`2`** (`agents: 1`, `platformsettings: 1` from `2026-12-22T12:55:29Z`)
- **Cross-references found anywhere in active database:** **`0`**
  - `platformsettings.companies` referencing `company-pr-sparkz-4aw2`: **`0`**
  - `platformrecords` referencing `company-pr-sparkz-4aw2` / `4aw2`: **`0`**
  - `users` (`companyAccess` / `companyRoles`): **`0`**
  - `callrecords`, `customers`, `campaigns`, `activitylogs` with `companyId: "company-pr-sparkz-4aw2"`: **`0`**
- **Existing local backup verified:** `server/data/backups/pre-migration-005-2026-12-22T07-04-11-996Z-company-pr-sparkz-4aw2.json` (`104,370` bytes, mode `0600`).
- **Provenance:** Earlier workspace created prior to migration `005` (`2026-12-22`) and superseded by `company-pr-sparkz-oqdf`.

---

## 2. Collection-by-Collection Classification

| Collection | Docs | Indexes | Latest Evidence | Classification |
| --- | ---: | ---: | --- | --- |
| `company-pr-sparkz-4aw2__activitylogs` | `0` | `2` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__agentmemories` | `0` | `4` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__agents` | **`1`** | `2` | `agent-pr-sparkz-4aw2` (`2026-12-22T12:55:29.425Z`) | **Confirmed orphan** *(backup before drop)* |
| `company-pr-sparkz-4aw2__agentscriptversions` | `0` | `5` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__appointments` | `0` | `3` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__callevents` | `0` | `6` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__callrecords` | `0` | `18` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__callscripts` | `0` | `4` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__callsummaries` | `0` | `6` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__calltransfers` | `0` | `11` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__campaignqueueitems` | `0` | `3` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__campaigns` | `0` | `2` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__customers` | `0` | `4` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__followups` | `0` | `20` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__knowledgeitems` | `0` | `2` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__leads` | `0` | `10` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__outboundpermissions` | `0` | `2` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__platformsettings` | **`1`** | `2` | `2026-12-22T12:55:29.557Z` | **Confirmed orphan** *(backup before drop)* |
| `company-pr-sparkz-4aw2__promptproposals` | `0` | `4` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__recordings` | `0` | `6` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__scriptauditlogs` | `0` | `6` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__transcripts` | `0` | `5` | Empty | **Confirmed orphan** |
| `company-pr-sparkz-4aw2__users` | `0` | `6` | Empty | **Confirmed orphan** |

*(Phase 18 intentionally skipped creating new indexes on these 23 orphaned collections.)*

---

## 3. Recommended Cleanup & Recoverable Backup Plan (Awaiting Approval)

1. Confirm no running service or script references `company-pr-sparkz-4aw2` (verified in active DB: `0` references).
2. Export a fresh `0600`-mode archive of the `2` remaining documents (`company-pr-sparkz-4aw2__agents` and `company-pr-sparkz-4aw2__platformsettings`) into `server/data/backups/orphan-archive-company-pr-sparkz-4aw2-<timestamp>.json`.
3. Only **after explicit administrator approval**, drop the `23` `company-pr-sparkz-4aw2__*` collections to reclaim **`23` collection slots** and **`133` indexes** (especially valuable on Atlas shared tiers with a `500`-collection limit).
4. **Rollback:** Restore the `2` archived documents via `insertOne` into `company-pr-sparkz-4aw2__agents` and `company-pr-sparkz-4aw2__platformsettings` from the `0600` backup JSON (or existing `pre-migration-005-...-company-pr-sparkz-4aw2.json`).
