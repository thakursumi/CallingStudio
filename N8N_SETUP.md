# n8n Automation Setup

The workflows process completed call outcomes, CRM follow-ups, appointment requests, and campaign telemetry. Voice streaming stays in the Node.js Voice Orchestrator.

## Included Workflows

| Workflow | File | Existing compatible webhook path | Purpose |
|---|---|---|---|
| Call analysis | `workflows/Calling-Studio-Call-Analysis.json` | `/webhook/calling-studio-call-ended` | Analyze a completed transcript using company identity and the supplied qualification schema |
| Lead follow-up | `workflows/Calling-Studio-Lead-Followup.json` | `/webhook/calling-studio-lead-followup` | Apply DNC, transfer, and explicit messaging-consent rules |
| Appointment request | `workflows/Calling-Studio-Appointment-Request.json` | `/webhook/calling-studio-appointment-request` | Keep requests unconfirmed until a human verifies availability |
| Campaign analytics | `workflows/Calling-Studio-Campaign-Analytics.json` | `/webhook/calling-studio-campaign-outcome` | Record company campaign outcomes |

The server continues to support existing deployed webhook URLs and HMAC header names. New installs use the company-neutral path names above.

Validate the workflow definitions with:

```bash
npm run check:workflow
```

## Local Setup

Start n8n with `npm run n8n:up`, open `http://127.0.0.1:5678`, import the workflow JSON files, add a Header Auth credential for Sarvam Model API use, and activate each workflow.

Set webhook URLs in the server environment. The built-in workflow slugs are retained for existing endpoints. When `N8N_WEBHOOK_SECRET` is configured, Node signs outbound payloads with HMAC-SHA256 and verifies callbacks against the same shared secret.

## Safety Rules

- Bind n8n to loopback or protect it with authenticated network access.
- Keep customer audio streams out of n8n.
- Never infer WhatsApp permission or mark appointments confirmed from an automated request.
- Store provider credentials only in the server environment. Do not include raw secrets in company profiles or workflow JSON.
