# Duplicate Customer / Lead Review (`ISSUE-019`)

**Date:** `2026-12-24`
**Database:** `m2w_calling_studio` (MongoDB Atlas — strictly read-only inspection)
**Action Taken:** **NO records merged or deleted.** Approval-based merge utility prepared at [leadMerge.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/services/leadMerge.js) and [reviewMergeDuplicateLeads.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/src/scripts/reviewMergeDuplicateLeads.js).

---

## 1. Cross-Company Scan Summary

| Company | Collection Prefix | Active Duplicate-Phone Pairs | Status |
| --- | --- | ---: | --- |
| **M2W Realty** (`company-m2w`) | *(unprefixed)* | **`4` pairs (`8` docs)** | Review required before merge/index |
| **PR Sparkz** (`company-pr-sparkz-oqdf`) | `company-pr-sparkz-oqdf__` | `0` | Clean |
| **Oops! We Did It** (`company-oops-we-did-it-2f99dd6d`) | `company-oops-we-did-it-2f99dd6d__` | `0` | Clean |
| **Almost Done** (`company-almost-done-e8e2cb98`) | `company-almost-done-e8e2cb98__` | `0` | Clean |

---

## 2. Detailed M2W Realty Duplicate Pairs (Phones Masked — No PII Exposed)

### Pair 1 — `+91****6617` (`DNC_CONFLICT_DNC_WINS` — **HIGH COMPLIANCE PRIORITY**)
| Lead ID | Status | DNC Flag | Calls | Appts | Follow-ups | Customers | Created | Updated |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| **`lead-47745d6c`** *(recommended primary)* | **`DO_NOT_CALL`** | **`true`** | `7` | `0` | `0` | `1` | `2026-11-14T04:46:28.516Z` | `2026-11-27T06:29:30.927Z` |
| `lead-f6d62c4c` *(secondary)* | `WARM` | `false` | `0` | `0` | `0` | `0` | `2026-11-23T06:29:20.550Z` | `2026-11-23T06:29:20.550Z` |

> [!CAUTION]
> **Critical DNC Compliance Risk:** `lead-f6d62c4c` is newer and marked `WARM` (`doNotCall: false`), whereas `lead-47745d6c` carries **`DO_NOT_CALL` (`doNotCall: true`)** with `7` calls and `1` linked customer. **Never** keep the `WARM` record as survivor without DNC propagation. Our merge utility enforces **DNC precedence** (`doNotCall: true`, `classification: 'DO_NOT_CALL'`).

### Pair 2 — `+91****2556` (`MULTIPLE_LEADS_WITH_APPOINTMENTS`, `STATUS_MISMATCH`)
| Lead ID | Status | DNC Flag | Calls | Appts | Follow-ups | Customers | Created | Updated |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| **`lead-2be0c299`** *(recommended primary)* | `NEEDS_HUMAN` | `false` | `74` | `1` | `2` | `1` | `2026-11-14T04:46:33.053Z` | `2026-11-17T13:39:37.981Z` |
| `lead-14fa4be5` *(secondary)* | `COLD` | `false` | `3` | `1` | `0` | `0` | `2026-11-13T11:15:50.279Z` | `2026-11-13T11:15:56.436Z` |

- **Recommended merge strategy:** Keep `lead-2be0c299` (`74` calls, `2` follow-ups, `1` customer), relink `3` calls and `1` appointment from `lead-14fa4be5` without deleting or overwriting either appointment, merge notes/tags, archive `lead-14fa4be5`.

### Pair 3 — `+91****1790` (`MULTIPLE_LEADS_WITH_APPOINTMENTS`, `STATUS_MISMATCH`)
| Lead ID | Status | DNC Flag | Calls | Appts | Follow-ups | Customers | Created | Updated |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| **`lead-8c2cf4fb`** *(recommended primary)* | `WARM` | `false` | `10` | `1` | `1` | `1` | `2026-11-15T08:15:37.782Z` | `2026-11-27T09:26:26.612Z` |
| `lead-4a83d6f3` *(secondary)* | `COLD` | `false` | `0` | `1` | `1` | `0` | `2026-11-15T13:10:30.562Z` | `2026-11-15T13:10:33.239Z` |

- **Recommended merge strategy:** Keep `lead-8c2cf4fb` (`10` calls, `1` customer, newer activity), review both appointments and follow-ups before relinking `lead-4a83d6f3`'s appointment + follow-up into `lead-8c2cf4fb` and archiving `lead-4a83d6f3`.

### Pair 4 — `+91****0341` (`STATUS_MISMATCH`)
| Lead ID | Status | DNC Flag | Calls | Appts | Follow-ups | Customers | Created | Updated |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| **`lead-378bad73`** *(recommended primary)* | `WARM` | `false` | `27` | `0` | `1` | `1` | `2026-11-13T11:22:56.248Z` | `2026-12-24T09:49:15.036Z` |
| `lead-4436852f` *(secondary)* | `NEEDS_HUMAN` | `false` | `1` | `0` | `1` | `0` | `2026-11-14T04:46:26.652Z` | `2026-11-14T04:46:26.652Z` |

- **Recommended merge strategy:** Keep `lead-378bad73` (`27` calls, `1` customer, active `2026-12-24`), relink `1` call and `1` follow-up from `lead-4436852f`, verify whether human callback is still pending before archiving `lead-4436852f`.

*(Note: `consentBasis` / `source` fields were not projected in the minimal masked Atlas scan; run `reviewMergeDuplicateLeads.js --company-id=company-m2w` dry-run prior to approving execution to inspect full consent/source metadata locally without modifying any record.)*

---

## 3. Approval-Based Merge Utility & Rollback Strategy

- **Dry-run (default, zero mutations):**
  ```bash
  node server/src/scripts/reviewMergeDuplicateLeads.js --company-id=company-m2w
  ```
- **Approved execution (ONLY after human review of all 4 pairs above):**
  ```bash
  node server/src/scripts/reviewMergeDuplicateLeads.js --company-id=company-m2w --execute --confirm-merge=YES_MERGE_DUPLICATES
  ```
- **Safety guarantees verified in [phase18DataIntegrity.test.js](file:///Users/sumitthakur/Desktop/oops%20calling%20voice%20agent%20ye%20hai%20mera%20final%20walaa%20updated/server/test/phase18DataIntegrity.test.js):**
  - Requires exact token `YES_MERGE_DUPLICATES` (`400 MERGE_CONFIRMATION_REQUIRED` otherwise).
  - Writes a `0600` rollback JSON snapshot under `server/data/backups/lead-merge-*.json` containing exact prior lead docs and affected IDs (`calls`, `appointments`, `followUps`, `customers`).
  - Never hard-deletes secondary leads — sets `archived: true` + `customFields.mergedIntoLeadId`.
  - Records `mergedFromLeadIds` on survivor and writes an `activitylogs` audit record.
  - Enforces `DNC_CONFLICT_DNC_WINS` and is **idempotent** if re-run.

---

## 4. Proposed Scoped Uniqueness Constraint (NOT Applied Yet)

Do **not** create an enforced unique index until the 4 pairs above are approved, merged, and verified clean (`totalGroups === 0`).

- **Current collection-per-company model:**
  ```js
  { normalizedPhone: 1 },
  {
    unique: true,
    partialFilterExpression: {
      archived: false,
      normalizedPhone: { $type: 'string', $gt: '' }
    }
  }
  ```
- **Future shared multi-tenant collection model (if `ISSUE-012` migrates):**
  ```js
  { companyId: 1, normalizedPhone: 1 } // scoped per company — NEVER global across unrelated companies!
  ```
