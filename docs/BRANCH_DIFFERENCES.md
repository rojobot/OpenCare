# What this branch changes

The `family-assistant` branch builds on [OpenCare](https://github.com/NexaFlowFrance/OpenCare). `main` stays a clean copy of it. This page lists every way the branch differs. Add a line with each change.

## Sign-in and access

| | OpenCare | This branch |
|---|---|---|
| Signing in | Email and password | Google, Apple or Microsoft. Passwords can be turned off with `PASSWORD_LOGIN=false` |
| What signing in reveals | Email, name | The same. It never opens the person's calendar or mail |
| Existing accounts | - | Link a provider in Settings. An account is never matched by email address alone |
| Calendar, tasks, contacts, email | No Google, Apple or Microsoft connection | One household account per circle, connected once by an admin on the Integrations page. Google and Microsoft grant everything in one approval |
| Apple calendar, contacts, email | - | An app-specific password. Apple has no approval screen for these, and tasks are not included |

The household account is only connected and stored (encrypted) so far. No feature reads from it or writes to it yet.

New tables: `user_identities`, `oauth_flows`, `oauth_handoffs`, `household_accounts`. The settings are in `.env.example`.

## Regional defaults

- `DEFAULT_REGION=CA` starts new circles with Canadian dollars, metric units, weeks that start on Sunday, and 911.
- Dates and numbers follow the device's Canadian English or French.

## Upkeep

- `es-toolkit` updated for GHSA-mc5p-3gj7-h877.
- `scripts/seed-test-home.mjs` fills a local server with a made-up home for testing.
