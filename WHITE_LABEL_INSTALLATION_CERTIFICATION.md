# White-Label Installation Certification (Model B)

**Date:** `2026-12-24` | **Package:** `release/ai-calling-studio-whitelabel.tar.gz` (`1.2 MB`, gitignored)

## Verification Summary

| Check | Result | Evidence |
| --- | --- | --- |
| Clean tarball excludes `.env`, `server/data/`, `node_modules/`, `client/dist/`, `.wav`/`.mp3`, `backups/`, internal audit reports | **`PASS`** | Verified via `tar -tzf` scan (`CLEAN: zero forbidden files in package`) |
| Zero active credentials, MongoDB URIs, phone numbers, or live app/deployment IDs in runtime source or `.env.example` | **`PASS`** | Verified via `grep -rnE` on unpacked `server/src`, `client/src`, `.env.example` |
| Production env validation fails closed on empty install | **`PASS`** | Unpacked `NODE_ENV=production` returned `failClosedProd: true` (`6` errors: `JWT_SECRET`, `MONGODB_URI`, `CLIENT_ORIGIN`, `PROVIDER_CREDENTIALS_KEY`, `MASTER_ADMIN_JWT_SECRET`, `PUBLIC_WEBHOOK_BASE_URL`), `hasRealEnv: false` |
| Empty database bootstrap security (`ADMIN_SETUP_TOKEN`) | **`PASS`** | `phase19WhiteLabel.test.js`: missing token rejected (`403`), valid token succeeds once (`201`), second attempt blocked (`409`) |
| Zero leaked companies/customers/calls/leads on fresh install | **`PASS`** | `phase19WhiteLabel.test.js`: `0` calls, `0` leads |
| Calling stays safely blocked until provider verification | **`PASS`** | `phase19WhiteLabel.test.js`: `outboundReady: false`, `liveCallingReady: false` |
| Configurable branding without source edits (`GET`/`PUT /api/branding`) | **`PASS`** | Default `Calling Studio`; admin + unlocked Workspace Admin required; rejects `javascript:` URLs & invalid hex |
| Dynamic new-company creation with zero cross-company data leakage | **`PASS`** | `phase19WhiteLabel.test.js` + `multiCompany.test.js` |
| Clean `npm ci` + full Atlas test cluster + live Sarvam connection from scratch | **`NOT TESTED`** | Unpacked smoke test linked local `node_modules` and used isolated local JSON store; live client Atlas/Sarvam requires manual client setup |
| Direct dependency licenses (`23` packages) | **`PASS` *(note 1 UNKNOWN)*** | `17 MIT`, `2 BSD-2-Clause`, `1 BSD-3-Clause`, `1 Apache-2.0`, `1 ISC`, `1 UNKNOWN` (`sarvamai@1.1.18` omits `license` in `package.json`) |

**Unavoidable Manual Client Configuration Requirements:**
1. Client-owned MongoDB Atlas cluster, DB user, TLS URI, and outbound IP allowlisting.
2. Client-owned hosting (Railway + Vercel or VPS) and persistent disk volume for `RECORDINGS_DIR`.
3. Unique random secrets (`JWT_SECRET`, `PROVIDER_CREDENTIALS_KEY`, `MASTER_ADMIN_JWT_SECRET`, `ADMIN_SETUP_TOKEN`, `SAMVAAD_WEBHOOK_SECRET`, `CRM_LOOKUP_TOKEN`).
4. Client-owned Sarvam API keys, OAuth PKCE sign-in, verified calling number, and HTTPS webhook registration.
5. `sarvamai@1.1.18` license terms review before commercial redistribution.
