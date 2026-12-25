# Self-service workspace foundation

## Account access

Customer accounts can register, verify a one-time email link, sign in, request a one-time password reset, and accept workspace invitations. CRM tokens expire after 24 hours; password reset increments the user session version and invalidates prior tokens. New account emails are stored as pending until verified. Workspace invitation links expire after 48 hours.

For local development, account links are returned in API responses so the flow can be exercised without an email server. For production, set:

```env
CLIENT_ORIGIN=https://app.example.com
PUBLIC_APP_URL=https://app.example.com
AUTH_EMAIL_WEBHOOK_URL=https://mail-service.example/webhooks/calling-studio
AUTH_EMAIL_WEBHOOK_TOKEN=replace-with-a-long-random-secret
```

The API sends the webhook a JSON body with `type`, `to`, `name`, `subject`, `actionUrl`, and `expiresAt`; the webhook must return a 2xx response after accepting the message. Production requires HTTPS and a bearer token. Account operations fail closed when primary MongoDB storage is unavailable.

## Company creation and approval

The customer-side `/companies` directory and seven-step wizard create a new company with a stable generated ID. The creator receives the `owner` role for that company only; the account keeps its ordinary customer role. Creation initializes a blank tenant store, industry qualification fields, pipeline stages, appointment and follow-up categories, analytics defaults, a company agent, a local script draft, and campaign templates. No contacts are copied, no calls are queued, and no phone route is changed.

Master Admin controls `selfServiceEnabled`, `approvalRequired`, `inviteOnly`, `maxCompaniesPerAccount`, and plan-based creation limits. New workspaces default to pending approval. While pending, customer CRM operations are blocked. Master Admin can approve the workspace; calling readiness is a separate check.

A selected trial or zero-price active plan is associated with the workspace. Paid plans are not charged or assigned because a payment processor is not configured. The billing API exposes current records and measured usage; checkout, credit purchases, and invoice downloads remain unavailable until a billing provider is integrated.

## Calling and tenant boundaries

This deployment uses a single shared Sarvam calling route. Company creation and workspace switching do not assign or modify that route. Dedicated company numbers and customer-managed provider credentials are not configured through self-service. The wizard and Company Settings report this limitation, and the readiness API derives provider and script state from configuration rather than showing simulated success.

Company CRM data uses separate tenant stores keyed by company ID. User identity, memberships, plans, invitations, platform settings, and audit records remain centralized. Requests select a company only after server-side membership checks. Phone consent and opt-out checks remain in each call path; the onboarding contact count is not treated as a count of callable or eligible leads.

## Checks

The self-service API tests cover email verification, password reset and session revocation, owner creation, retry idempotency, blank workspace initialization, Master Admin visibility, workspace isolation, invitations and revocation, plan checkout blocking, and invite-only policy. They use local database stores and do not place calls.
