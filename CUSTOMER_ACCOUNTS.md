# Customer accounts and Sarvam credentials

## Account boundary

Customer accounts are stored as platform records. Company workspaces keep stable company IDs and point at one customer account. Users carry explicit account membership and account roles; company access and API authorization still apply inside the account.

Live Mongo registry after the 2026-12-22 workspace reconciliation:

| Company ID | Company | Customer account | State |
| --- | --- | --- | --- |
| `company-m2w` | M2W Realty | `acct-legacy-owner` | Existing workspace preserved |
| `company-pr-sparkz-oqdf` | PR Sparkz | `acct-legacy-owner` | Existing live workspace preserved |
| `company-oops-we-did-it-2f99dd6d` | Oops! We Did It | `acct-oops-almost-target` | New isolated workspace |
| `company-almost-done-e8e2cb98` | Almost Done | `acct-oops-almost-target` | New isolated workspace |

The new Oops and Almost Done workspaces were initialized from the saved software and marketing profiles. Their CRM histories were not copied. The older `company-pr-sparkz-4aw2` local snapshot remains separate and is not the live Almost Done workspace. The active live-company pointer remains PR Sparkz.

The new target account has no active provider integration yet. Its Model API key and Sarvam IDs are staged in ignored `server/.env` variables that the app does not load. The exposed Samvaad key is absent from the project environment and must be revoked and replaced before a provider connection is saved. The existing legacy account integration was preserved.

## Sarvam credentials

The account administrator configures the Sarvam Voice Agents API key and deployment in Workspace Admin. An optional model API key is stored separately for Sarvam chat and speech features. The backend verifies Voice Agents deployment access with Sarvam’s read-only deployment endpoint. Raw keys are encrypted before storage in the account integration record and are never returned by account APIs.

Set `PROVIDER_CREDENTIALS_KEY` to a stable secret in every environment that stores provider credentials. A stable `JWT_SECRET` is accepted when that is already part of the deployment. Account credential writes fail closed when neither stable key is configured. Keep the encryption key available through restarts and backups; replacing it without an encrypted-key rotation will make saved credentials unreadable.

New accounts do not inherit environment credentials or OAuth tokens from the legacy owner. The legacy account can continue using its existing environment configuration until its credentials are explicitly moved.

## Migration

Run the default command to inspect the active local mirror. It does not write migration records:

```sh
npm run migrate:customer-accounts
```

Review the stable company IDs, names, owner, account conflicts, provider references, and before counts in the output. Applying against the primary MongoDB requires both explicit flags:

```sh
npm run migrate:customer-accounts -- --apply --confirm-mongo
```

Apply requires a verified MongoDB connection and creates a mode `0600` backup under `server/data/backups/` before updating the account mapping. It preserves CRM collections and checks record counts after the update. The migration is idempotent. If the stable IDs or company names differ, it stops without guessing the mapping.

The migration was dry-run against the checked-in local mirror. Applying it is currently blocked because the configured Atlas target terminated a read-only TLS connection check (SSL alert 80). No cloud account migration has been applied.

## Calling limitation

Saving and verifying an account connection does not buy a phone number, publish a script, or change live routing. This build still has a single active Sarvam deployment and phone line. A workspace switch does not change that route. The account integration settings and CRM data are scoped independently, while simultaneous account-specific production calling requires the dedicated deployment/number adapter and provider-side number configuration.
