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

## Day Book tablet screens

The tablet (`/kiosk`) opens in a new layout called Day Book, in OpenCare's own colours, font, flower banner and buttons. Under Display settings you can choose the cream "Paper" look instead, or go back to OpenCare's one-page layout. A paired phone always uses OpenCare's layout.

- **Five tabs:** Today, People, Health, Notes (with the shopping list) and Radio, which only says "Coming soon". No scrolling: long lists have a More button.
- **Always on screen:** "I need help" and "Talk to Rex". Rex opens OpenCare's "Ask me" page. There is no wake word yet.
- **Pills:** a question comes up when they are due, and once more after 15 minutes. A tick can be taken off again. After 4 hours the screen no longer offers the tick. It says to ask the family or a pharmacist first. **A pharmacist has not agreed this rule yet.** OpenCare hides these pills instead.
- **Night page** in quiet hours (9 PM to 7 AM unless changed), and light or dark colours by day.
- **Settings for family:** tap the top right corner five times within 3 seconds.
- **Calling:** numbers are shown to dial on a phone. Turn on "This device can make phone calls" to get a Phone button that asks first.

What the family can now do in OpenCare:

- Tasks has a new category, Resident's routine, with an optional time. These show on the tablet and start fresh each day.
- Fridge notes have a new tick box, "Show it on the resident's tablet too". Notes without it stay between the family.
- Calendar titles starting with "Note:", "Dinner:" or "Message:" show as a note, tonight's meal, or a message that fills the screen until it is touched.

The care plan, the family chat and unticked notes are never shown on these screens, because they talk about the resident.

New: `routes/dayBook.ts` and `lib/dayBook.ts` on the server, `components/daybook/` and `lib/dayBook.ts` on the client, and the columns `tasks.time_of_day` and `circle_notes.on_tablet`.

## Fixes that could go back to OpenCare

- Opening `/kiosk` directly showed the sign-in page when the server also serves the app (Windows install).

## Regional defaults

- `DEFAULT_REGION=CA` starts new circles with Canadian dollars, metric units, weeks that start on Sunday, and 911.
- Dates and numbers follow the device's Canadian English or French.

## Upkeep

- `es-toolkit` updated for GHSA-mc5p-3gj7-h877.
- `scripts/seed-test-home.mjs` fills a local server with a made-up home for testing.
