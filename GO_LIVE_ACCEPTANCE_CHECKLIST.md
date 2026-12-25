# Go-Live Acceptance Checklist

All items marked `[ ]` require **explicit owner approval or live production infrastructure** before executing.

## 1. Pre-Cutover Approvals & Manual Actions
- [ ] Approve Railway backend service + persistent volume (`/app/data`) & Vercel frontend project
- [ ] Approve MongoDB Atlas Network Access rules for Railway egress IP(s) (prefer static egress IP over `0.0.0.0/0`)
- [ ] Provision **separate** `PROVIDER_CREDENTIALS_KEY` and `MASTER_ADMIN_JWT_SECRET` in Railway (currently absent locally in `server/.env`) — or temporarily set `ALLOW_LEGACY_JWT_CREDENTIAL_KEY=true` / `ALLOW_SHARED_ADMIN_JWT_SECRET=true` during transition
- [ ] Approve updating Sarvam deployment `webhook_config.url` (`ISSUE-016`) to `https://<railway-domain>/api/webhooks/samvaad` and `/api/crm/on-start`
- [ ] Click **Refresh Routing Status** in **Workspace Admin → Calling Numbers → Incoming Call Routing** to reconcile stale DB `v7` → live Sarvam `v10` (`ISSUE-003`)
- [ ] Review & approve (or defer):
  - M2W's `4` duplicate-phone lead pairs (`ISSUE-019`, DNC wins on `+91****6617`)
  - Dropping `23` orphaned `company-pr-sparkz-4aw2__*` collections (`ISSUE-021`)
  - Pruning `45` expired `workspace_admin_session` rows (`ISSUE-020`)
  - Explicit workspace mapping for legacy user `usr-ef80ad2d` (`ISSUE-036`)
- [ ] Review `sarvamai@1.1.18` SDK license terms before commercial white-label redistribution

## 2. Live Browser & Acceptance Testing (Post-Deploy, Before Public Rollout)
- [ ] Desktop, laptop, and mobile viewport check; dark & light themes
- [ ] Login, logout, session expiration, Workspace Admin unlock, company switching, refresh, back/forward navigation
- [ ] Verify browser console & network tab show zero unexpected 4xx/5xx errors
- [ ] Verify **every** page loads accurate company-scoped real Atlas data across all 4 companies
- [ ] *(Owner-approved test number only)* Place 1 live outbound call & 1 live inbound call
- [ ] Verify recording playback, transcript, AI summary, lead qualification, follow-up/appointment request, and dashboard KPIs
- [ ] Verify live Sarvam OAuth token refresh stays connected across a 24-hour cycle
- [ ] Portfolio-safe check: confirm no real customer records, recordings, phone numbers, `.env`, DB exports, or `release/` tarballs are ever pushed to a public repo
