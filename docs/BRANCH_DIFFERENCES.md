# What this branch changes

The `assistant` branch builds on [OpenCare](https://github.com/NexaFlowFrance/OpenCare). `main` stays a clean copy of it. This page lists every way the branch differs. Add a line with each change.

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
- **Coming up:** the next two weeks, day by day, with the place and who is coming. When nothing is left today, the big card shows the next day's first visit. Rex answers "Who is coming tomorrow?".
- **Weather:** the day's high and low, and what to wear. It goes by how cold it feels, and mentions rain or slippery ground.
- **My information:** under Notes. The resident's name, address, phone, doctor and pharmacy, then the lists the family wrote.
- **People:** photos, and up to six people the family put first. Somebody with both an account and a contact shows once.
- **Always on screen:** "I need help", "All is well" and "Talk to Rex". Talking to Rex is described below.
- **Pills:** a question comes up when they are due, and once more after 15 minutes. A tick can be taken off again. After 4 hours the screen no longer offers the tick. It says to ask the family or a pharmacist first. **A pharmacist has not agreed this rule yet.** OpenCare hides these pills instead.
- **Night page** in quiet hours (9 PM to 7 AM unless changed), and light or dark colours by day.
- **New versions load by themselves,** by day, once the screen has been left alone for 5 minutes. Never in a conversation, at night, or while ticks wait to be sent.
- **Settings for family:** tap the top right corner five times within 3 seconds.
- **Calling:** numbers are shown to dial on a phone. Turn on "This device can make phone calls" to get a Phone button that asks first.

### Talking to Rex

On an English screen, touch Talk and speak. The microphone is on only until that conversation ends. "Rex listens for his name" in the tablet's settings, off at first, keeps it on so that nobody needs to touch anything, and adds "Rex, help" at night. OpenCare's "Ask me" page is then for typing only, and records nothing.

- **All listening happens on the tablet.** No sound is stored or leaves it. The written words go to your own OpenCare server, and from there to an AI service only if you have connected one. He speaks with the tablet's own voice.
- **By day** he answers to "Rex" or the Talk button. **In quiet hours** he hears only "Rex, help". Whisper starts a soft conversation.
- **He can** answer about the day, tomorrow, pills, dinner, notes, lists, allergies and what to wear; tick off pills and routine; change the shopping list; pass on a message to family with an account; and show a number to call. The call itself always takes a touch.
- **A clear yes comes first** for ticks, messages and taking things off the list. "Maybe", silence or anything else means no. Adding to the shopping list can be undone for 30 seconds.
- **When he asks by himself** ("Did you take your morning pills?", "Are you all right?", a message from the family) he listens for about 15 seconds, without his name or a touch, if the microphone is already allowed. The card turns green and says "I'm listening". Only a short, clear yes ticks off pills, and he says what he ticked. "I don't remember" ticks nothing and says to ask the family or a pharmacist first. If the answer is unclear or nobody speaks, he asks once more, then stops listening. The buttons always work.
- **A call for help** ("Rex, help", "I've fallen", "chest pain") tells the family at once, shows the emergency number, and keeps trying without a connection. Then he says who was told, asks what is wrong (by voice or six large buttons) and sends that on, and says so when somebody in the family touches "I'm on it". Until then he repeats every two minutes, three times, that nobody has answered. The red button does the same. A neighbour is told that help is needed, not what for. "I'm OK" sends a second message and never takes back the first. It can miss or mishear a call, and does not replace an emergency button.
- **The AI can only talk.** It cannot reach any action. Its answers are checked for advice, promises, money and numbers that are not in the facts.

### Tablets shared by a couple

In OpenCare a tablet belongs to one person. In this branch a tablet can show two people, and a home can have several such tablets.

- **To share a tablet:** Settings, Kiosk mode, "Also shows". It takes somebody who is admin or family in both circles. The records stay in two circles: nothing is merged. A shared tablet always uses the Day Book layout. Phones cannot be shared.
- **Today shows both,** with a name on every line. What both have, such as the same visitor at the same time, is one line without a name. Health and My information show one person at a time, chosen by name. New shopping items go on the list of the person the tablet was paired for.
- **Pills are asked one person at a time, by name:** "Joan, did you take your morning pills?" Rex cannot tell two voices apart. A spoken yes counts only with the right name in it; otherwise he asks who said it. A touch on the card also counts. Names are matched by sound when nothing else was said, never when both names sound alike.
- **Rex** answers questions for both, by name. Before he ticks, sends or notes something for the doctor he asks for whom, unless a name was said.
- **A call for help** goes out at once as "Joan or Ken", with the tablet's name ("Bathroom"). Then he asks who needs help and what is wrong. It stands in both circles, and one "I'm on it" answers both. Two tablets that hear the same shout send one call.
- **"All is well",** a visitor, and typing to Rex first ask for whom.
- **Quiet mornings:** a touch on a shared tablet no longer counts as a sign of life, because it may be the other person's. Ticks, "All is well" and the answer to "Joan, are you all right?" do.
- **One tablet speaks.** With several tablets in the home, the one touched last asks the question and listens, and the others only show it. An answer on one clears it on all. If a tablet cannot reach the server, it speaks. Which one speaks is kept in memory, so it works with one server process.
- **"Hide health details"** in a tablet's settings is for rooms with visitors: no names of medicines, readings, medical appointments or the family's lists, on the page or from Rex, and no AI. The emergency sheet stays.

New: table `kiosk_device_people`, the header `X-Kiosk-Person`, `lib/tabletPeople.ts` and `lib/tabletVoice.ts` on the server, `lib/household.ts` and `components/daybook/useHomes.ts` on the client.

To set it up: run `node scripts/get-speech-model.mjs` once on the server (about 40 MB), and open the tablet page over https, because browsers allow a microphone only there. `SPEECH_DIR` changes where the files are kept.

What the family can now do in OpenCare:

- Tasks has a new category, Resident's routine, with an optional time. These show on the tablet and start fresh each day.
- Fridge notes have a new tick box, "Show it on the resident's tablet too". Notes without it stay between the family.
- Calendar titles starting with "Note:", "Dinner:" or "Message:" show as a note, tonight's meal, or a message that fills the screen until it is touched.

The care plan, the family chat and unticked notes are never shown on these screens, because they talk about the resident.

New: `routes/dayBook.ts` and `lib/dayBook.ts` on the server, `components/daybook/` and `lib/dayBook.ts` on the client, and the columns `tasks.time_of_day` and `circle_notes.on_tablet`.

## Everyday help for the family

All of this works without an outside account.

- **Messages and photos for the tablet.** Sent from the Messages page, shown full screen and read out. The resident answers "Thank you" or "Please call me". After 5 minutes without a touch, the photos fill the screen (a setting).
- **Ticks without internet.** The tablet keeps them, with the time they were made, and sends them later. The help button says at once when it could not go out, and keeps trying while its window is open.
- **Information lists.** Written on a new page, "Information lists", and read on the tablet: bin days, how the oven works. Each line can have more detail and a date. If somebody else saved the list meanwhile, the second person is told and nothing is overwritten. Neighbours do not see the page.
- **Photos and order of people.** In each contact: a photo, a place on the tablet, or "Not shown on the tablet".
- **Three watches, off until an administrator turns them on** (Settings). One tells the family when a routine item with a time is still not ticked. The other asks "Are you all right?" on a morning when nobody has touched the tablet, and tells the family if the answer is "Not so good" or there is none. The third tells the family when a tablet has not been heard from for 30 minutes outside its quiet hours, and again when it is back. All can be paused for days away.
- **Refills.** Refills left, the end of the prescription and the pharmacy, in the stock window of each medicine. "Refill picked up" adds the tablets and takes one refill off. The family is told in time.
- **Doctor visits.** Three days before a medical appointment a draft appears: questions to bring, and a summary since the last visit. It only counts what was recorded; no AI writes any of it. It cannot be printed or emailed from the page until somebody has recorded who agreed to sharing and approved it, and any later change needs a new approval. It goes by email only to a doctor or nurse in Contacts, and only when the server can send mail.
- **The resident's say.** On the tablet, under Notes, "For my doctor" shows the questions. The resident can keep out their morning answers, calls for help, readings or routine. The family is told and cannot put them back.
- **Who's around.** The top of the page says "You and Anna are here". The page behind it lists people, their devices, the tablets and the share links. You can sign out your own devices, and an administrator anyone's. Administrators are told about a sign-in on a new device. Only the kind of device and the time it was last used are kept, never a place. Two people changing the same thing at once are not warned yet.
- **Rex** also answers "Who can see my day?", keeps "Remind me to ask the doctor about...", and says what to do when somebody asks for money or codes. If the resident may already have paid, the family is told.

New tables: `info_lists`, `tablet_messages`, `day_watch`, `checkins`, `doctor_visits`, `visit_items`, `user_sessions`. New columns: `contacts.photo`, `contacts.tablet_place`, `day_watch.tablet_alerts`, `kiosk_devices.offline_alerted_at`. Changing a password now signs out every device, and signing out ends the session on the server.

## Fixes that could go back to OpenCare

- Changes saved without internet on a paired tablet were sent without the tablet's key, so the server refused them.

- Opening `/kiosk` directly showed the sign-in page when the server also serves the app (Windows install).

## Regional defaults

- `DEFAULT_REGION=CA` starts new circles with Canadian dollars, metric units, weeks that start on Sunday, and 911.
- Dates and numbers follow the device's Canadian English or French.

## Upkeep

- `es-toolkit` updated for GHSA-mc5p-3gj7-h877.
- `scripts/get-speech-model.mjs` fetches and checks what Rex listens with (vosk-browser and its English model, both Apache-2.0). The recogniser runs from `/speech/worker.js` with a script rule of its own; the app's rules are unchanged.
- `scripts/seed-test-home.mjs` fills a local server with a made-up home for testing.
