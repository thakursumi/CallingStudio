# Campaign operations

## Tenant and permissions

Campaigns, queue items, calls, leads, appointment links, and activity records are read through the active company store. Campaign create, schedule, launch, pause, resume, stop, archive, and export routes require an administrator or manager. Sales executives can read company campaign data; phone numbers use the existing role mask. Launch and resume require an explicit server-validated confirmation.

The company provider number is shared by the current Sarvam deployment. Switching a workspace does not change the live company or phone routing. A campaign can run only when its company owns the live deployment, its current approved script version matches, and its selected service is confirmed in that company profile.

## Eligibility and results

The wizard preview and queue preparation validate the selected company leads, normalized phones, duplicate phones, CRM opt-outs, recorded calling permission, company migration consent cutoff, and provider readiness. The outbound call service rechecks permission and calling hours immediately before each provider request. An opt-out always blocks a call, even if a campaign has an older `respectDnd` value set to false.

Campaign analytics use stored queue items, provider call status, explicit call qualification, and stored appointment records. A contact is connected only when the linked provider call reports `connected`, `active`, or `completed`, or has a recorded positive duration. Connection rate is connected unique contacts divided by unique attempted contacts. Qualified leads require an explicit call qualification flag or a call disposition of HOT, WARM, or QUALIFIED. Appointments count only stored appointment records linked to a campaign call or lead.

Imported contacts do not receive consent automatically. Their permission stays pending until a company user records it in CRM. CSV imports can create CRM leads and deduplicate rows, but do not create campaign queue jobs.

## Queue state and recovery

MongoDB is the production queue store when the app is connected to MongoDB. Each company uses its own collection set. Queue items are persisted before processing, each item is claimed with a conditional database update, and each campaign has a short worker lease to serialize workers across instances. Campaign last-dial time is persisted so worker restarts do not reset pacing. Startup polling reconciles in-progress items with stored call/provider status and resumes due campaigns after their scheduled time.

Without MongoDB, the app uses a local JSON persistent queue. This is suitable for local development and a single server process only. It is not a horizontally scalable production queue. `REDIS_URL` no longer selects a BullMQ queue: the previous code added jobs without a BullMQ worker, so the queue status now reports the actual MongoDB or local persistent store.

## Limits and external provider behavior

- The current deployment has one shared provider number and one active company script at a time. Workspace switching cannot route live calls to a new company.
- Queue claims, campaign worker leases, calling windows, retries, and consent checks are persisted or repeated before each attempt. The provider request and database update cannot share a transaction. If the provider accepts a call and the process stops before saving its returned ID, that queue item may need provider reconciliation; it is not blindly retried as a fresh call.
- A stale in-progress item is surfaced as failed after reconciliation timeout. An operator should inspect the provider call history before retrying it.
- Stop cancels queued items. A provider request already in flight cannot be guaranteed to cancel remotely and may finish; its call history remains intact.
- Provider readiness is based on the existing live verification record. The app does not report calling as ready when credentials, deployment verification, or storage checks are incomplete.
- Local-file deployments do not support multiple independent API workers. Use MongoDB and a single coordinated campaign worker deployment before scaling the worker pool.

## Legacy campaign archival

Migration 004 writes a tenant data snapshot to `server/data/backups/` before adding archive markers to campaigns that reference Bambora, M2W, M2W Realty, or Bambora Farmhouse. It preserves each campaign’s old status, queue rows, calls, and results. Archived campaigns are hidden by default and cannot be started or resumed.

Run a preview with `npm run migrate:archive-campaigns -- --dry-run`. To apply to the configured MongoDB store, run `npm run migrate:archive-campaigns`. For the local development mirror only, use `npm run migrate:archive-campaigns -- --local-only`.
