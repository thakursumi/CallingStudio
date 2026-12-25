# Telephony and Voice Provider Notes

## Current Provider Model

The application currently integrates with Sarvam Voice Agents for inbound and outbound calling. Provider credentials and the active deployment are configured on the server. The currently configured phone line is a shared resource, so only the company that explicitly owns the live deployment can place PSTN calls. Switching the active workspace does not change provider routing.

Outbound calling requires a successful authenticated provider verification, a committed script version, documented permission, DNC checks, calling-hour checks, and a matching live company. If provider credentials, network access, or database connectivity are unavailable, the application reports the blocker and does not claim that live calling is ready.

Each company profile can record a dedicated provider configuration using server environment variable names for credentials. Dedicated per-company routing must remain blocked until its provider adapter is configured and verified; adding a company never changes the shared live line.

## Voice Session Flow

Browser voice sessions use `/ws/voice` and the Voice Orchestrator. Keep live audio and speech streaming in the orchestrator rather than routing it through n8n. Company context is selected on the server and tenant data is stored in that company's collections.

## Outbound Safety

- DNC and customer opt-out status are evaluated before dialing.
- Documented permission is required according to the workspace settings.
- Workspace calling hours and timezone are checked.
- Calls only proceed when the company owns the verified live provider deployment.
- Recording access is authenticated and recording consent rules are enforced.
- Appointment requests remain unconfirmed until a human verifies and confirms the time.
