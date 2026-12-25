# White-Label Configuration Guide

## 1. Installation Branding (No Source Code Edits)

Branding is stored in MongoDB (`platformrecords` → `kind: "installation_branding"`, `recordId: "default"`). Unconfigured installations default cleanly to **`Calling Studio`**.

### Endpoints
- **`GET /api/branding`** *(public, read-only)* — returns safe display metadata for the login page, browser tab title, CSS variable `--brand-primary`, and favicon.
- **`PUT /api/branding`** *(requires Admin JWT + unlocked `X-Workspace-Admin-Token`)* — updates branding with strict Zod validation and platform audit logging (`installation.branding_updated`).

### Supported Fields
| Field | Type / Rule | Default |
| --- | --- | --- |
| `appName` | String (`1–60` chars) | `Calling Studio` |
| `tagline` | String (`0–80` chars) | `AI Calling Studio` |
| `logoUrl` | `https://`, `http://`, or relative `/path` (`javascript:` rejected) | `""` |
| `faviconUrl` | `https://`, `http://`, or relative `/path` | `""` |
| `brandPrimaryColor` | 6-digit hex (`#rrggbb`) | `#0f766e` |
| `loginSubtitle` | String (`0–240` chars) | `""` |
| `supportEmail` | Valid email | `""` |
| `supportPhone` | String (`0–40` chars) | `""` |
| `footerText` | String (`0–160` chars) | `""` |
| `exportPrefix` | `[a-z0-9-]+` (`<=41` chars) | `calling-studio` |

### Example Request
```bash
curl -X PUT https://<api-domain>/api/branding \
  -H "Authorization: Bearer <ADMIN_JWT>" \
  -H "X-Workspace-Admin-Token: <WORKSPACE_ADMIN_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "appName": "Acme Voice CRM",
    "tagline": "AI Calling Workspace",
    "brandPrimaryColor": "#1d4ed8",
    "supportEmail": "support@acme.example",
    "exportPrefix": "acme-voice"
  }'
```

---

## 2. Multi-Company Management

Inside one client installation:
- Every company has an immutable `companyId`, independent CRM collections, assistant identity, scripts, knowledge base, qualification schema, campaigns, follow-ups, appointments, reports, and team roles.
- Companies inherit the client's single authorized Sarvam account (no separate Sarvam account required per company).
- Adding a new company **never** replaces the active default incoming call company and **never** publishes over another company's live script.
- To choose which company answers incoming calls on the shared verified number, use **Workspace Admin → Calling Numbers → Incoming Call Routing** or the **Set Incoming** button inside the top workspace switcher.
