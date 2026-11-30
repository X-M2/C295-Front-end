# n8n back end: requirements

Everything the back end needs to do, for the teammate building it in n8n. The website's exact request and response formats are in [`api.md`](api.md); this document covers the rest: database, Telegram bot, scheduled jobs, sign-in and rules.

**Priority labels:**
- **Must:** needed for the demo.
- **Should:** wanted; build after the Musts.
- **Later:** only if time allows.

## 1. Overview

```
Telegram bot  ─┐
               ├─►  n8n workflows  ─►  Aiven PostgreSQL
Website (JS) ──┘    (webhooks, schedules)
```

- n8n is the only thing that reads or writes the database.
- The website calls n8n **Webhook** nodes and gets JSON back through **Respond to Webhook** nodes.
- The bot uses the **Telegram Trigger** and **Telegram** nodes.
- Use one n8n **credential** each for the Aiven database, the Telegram bot token and the email account. Never put secrets inside nodes.
- **n8n must be reachable on a public HTTPS address** (for example n8n Cloud, or self-hosted). Telegram and the website both need it. Test this first.

## 2. Database (Aiven PostgreSQL)

The database is a PostgreSQL service on Aiven. Only n8n connects to it; the website never does.

**Set it up once:**

1. In the Aiven console, wait until the service shows **Running**. On its **Overview** page, under **Connection information**, note the host, port, database (`defaultdb`), user (`avnadmin`) and password. SSL mode is `require`.
2. Connect with a database app (DBeaver or pgAdmin, both free) using those details, with SSL set to **require**.
3. Open [`schema-postgres.sql`](schema-postgres.sql) and run all of it. It creates every table below. Running it again is safe.
4. In the service's settings, check **Allowed IP addresses**: your n8n server must be allowed to connect.
5. Check what your Aiven plan does when the service is idle (free services can be switched off), so the database is running for the demo.

**Connect n8n:** add a **Postgres** credential with the same host, port, database, user and password, and turn **SSL** on (`require`). If n8n rejects Aiven's certificate, download the CA certificate from the Aiven Overview page and paste it into the credential, rather than turning SSL checks off. Then use **Postgres** nodes in the workflows, with query parameters (`$1`, `$2`) for anything a student typed, never text pasted into the SQL.

**Tables** (full definitions in `schema-postgres.sql`):

| Table | What it holds |
|---|---|
| `students` | Name, email, Telegram ID and username, `buddy_matching` (off by default), `reminders` (JSON, the Settings object in `api.md`). |
| `activities` | One row per activity. `id` is the website's activity id: the scraper's id (e.g. `volunteergovsg-b165cd2919`), so re-importing updates the row instead of adding a copy. `spots_total` defaults to 999 when a listing gives no limit. |
| `signups` | Who joined what. Leaving deletes the row; `spotsTaken` = number of rows. |
| `buddy_requests` | Buddy requests between two students for an activity. |
| `journal_entries` | Date, start and end time, `did`, `learned`, area, title, and `source` (web or telegram). Hours are worked out from the times, not stored. |
| `photos` | Journal photos: a storage link (website) or a Telegram file ID (bot). |
| `reflections` | Compiled reflections and LinkedIn text (later page). |
| `login_codes`, `link_tokens`, `sessions` | Sign-in: hashed codes and tokens only. `link_tokens.purpose` is `signin` (bot `/web`) or `link-telegram` (Profile). |

All times are stored as `timestamptz` (UTC); the website and bot show Singapore time. Journal dates and clock times are what the student typed, in Singapore time.

The end of `schema-postgres.sql` has ready-made queries for listing activities, joining without overbooking, importing scraped activities and adding up hours per area.

**Later (award tracker add-on):** `area_goals` (student, area, goal, verifier name and email, approver, start and end dates, target hours, target months) and `leadership_projects` (student, where, when, purpose, preparation).

## 3. Website endpoints

The request and response shapes are in [`api.md`](api.md). The rules behind them:

| Endpoint | Priority | Rules |
|---|---|---|
| `GET /activities` | Must | Activities whose `ends_at` is in the future. `spotsTaken` = number of signups. If signed in: `joined` and `friendsGoing`. |
| `GET /activities/:id` | Must | Same fields. 404 if it doesn't exist. |
| `POST /activities/:id/join` | Must | Signed in only (401). 409 "Sign-up for this activity has closed." after `signup_closes_at`. 409 "Sorry, this activity just filled up." when full. Joining twice is not an error: return the activity. Do the count check and insert in **one SQL statement or transaction**, so two students can't take the last spot together (the join query in `schema-postgres.sql` does this). |
| `POST /activities/:id/leave` | Must | Deletes the signup. Leaving when not joined is not an error. |
| `POST /auth/email/start` | Must | See section 5. Always answer `{ "sent": true }`, even for unknown emails, so nobody can test which emails exist. |
| `POST /auth/email/verify` | Must | See section 5. |
| `POST /auth/token` | Must | See section 5. |

**`friendsGoing` (PDPA):**
- first names of other students signed up who have `buddy_matching = 1`;
- never for signed-out visitors;
- never including the student asking.

**Signed-in requests** carry `Authorization: Bearer <token>`. Look up the hashed token in `sessions`. If it's missing or expired, treat the request as signed out, or return 401 for join and leave.

**CORS:** the website is on a different address from n8n, so every webhook must allow the website's origin. Either set **Allowed Origins (CORS)** in each Webhook node's options, or add an `Access-Control-Allow-Origin` header in Respond to Webhook. Make sure `OPTIONS` preflight requests succeed. Do this first, or the browser blocks every call.

**Errors:** respond with the right status and `{ "message": "..." }`. The website shows the message to students as it is, so write it for them.

**Profile page** (shapes in [`api.md`](api.md#profile-and-settings-signed-in-only)):

| Endpoint | Priority | Rules |
|---|---|---|
| `GET /me/settings`, `PUT /me/settings` | Must | `buddy_matching` column plus the `reminders` JSONB column. `PUT` receives only what changed; return the full settings. `telegram` comes from `telegram_id` / `telegram_username` and can't be set here. |
| `POST /me/telegram/link` | Should | Make a one-time code (hashed in `link_tokens`, 15 minutes) and return `https://t.me/RPVolunteerBuddyDemoBot?start=<code>`. The bot's `/start <code>` handler saves the sender's Telegram ID and username on that student. |
| `DELETE /me/telegram` | Should | Set `telegram_id` and `telegram_username` to NULL. |
| `GET /me/export` | Must (PDPA) | Everything about the student as JSON: student row (no token hashes), settings, sign-ups, journal entries with photo links. |
| `DELETE /me` | Must (PDPA) | Delete the student and everything linked to them, photos in storage included, in one transaction. |

**Planned for later pages.** Shapes will be agreed when those pages are designed:

| Endpoint | Priority | Purpose |
|---|---|---|
| `GET /me/summary` | Should | Hours and number of activities per area for the signed-in student. |
| `GET /me/journal`, `POST /me/journal`, `PUT/DELETE /me/journal/:id` | Should | Journal entries, with hours worked out from start and end time. |
| `POST /me/journal/:id/photos` | Should | Photo upload from the website to cloud storage. |
| `POST /admin/activities`, `POST /admin/import` | Should | Add one activity, or import a CSV. Re-importing updates rows with the same activity `id` instead of duplicating them (`ON CONFLICT (id) DO UPDATE`, see `schema-postgres.sql`). Some real listings don't state `spots_total`; when it is empty, store a default such as 999 (no stated limit) instead of skipping the row. |
| Award tracker endpoints | Later | Goals, targets and log book data. |

## 4. Telegram bot

Use inline keyboard buttons where possible, so students tap instead of type.

| Command or action | Priority | What it does |
|---|---|---|
| `/start` | Must | New student: ask name, course and areas of interest (buttons), then buddy matching consent (Yes or No, with one line explaining what's shared). Existing student: show the menu. |
| `/browse` | Must | Area buttons, then the next 5 activities in that area: title, date and time, place, spots left. Each has **Join** and **More** buttons. |
| Join button | Must | Same rules as the website's join. Reply "You're going to …" or the reason it failed. |
| `/going` | Must | The student's upcoming joined activities, each with a **Leave** button. |
| `/web` | Must | Creates a one-time link token (section 5) and replies with `https://<website>/index.html?token=<token>`. |
| `/log` | Should | Asks area (or which joined activity), date, start and end time, what happened. Accepts photos. Saves a journal entry with `source = 'telegram'`. |
| Photo sent to the bot | Should | Asks which entry or activity it belongs to; saves `telegram_file_id`. |
| `/summary` | Should | Hours and activities per area. |
| Buddy requests | Should | When someone sends one: a message with **Accept** and **Decline**. After both accept, each gets the other's Telegram username. |
| `/settings` | Should | Change areas of interest, buddy matching on or off. |

## 5. Sign-in

**Email code:**
1. `POST /auth/email/start`:
   - make a random 6-digit code;
   - store its hash in `login_codes` with a 10-minute expiry;
   - email it with n8n's Send Email or Gmail node.
2. `POST /auth/email/verify`:
   - check the hash and expiry;
   - allow at most 5 attempts, then the code is dead;
   - on success, delete the code and find or create the student by email;
   - create a session.

**Telegram link:**
1. `/web` creates a random token. Store its hash in `link_tokens`, valid for 15 minutes, usable once.
2. `POST /auth/token` checks it, marks it used and creates a session.

**Session:**
- a random token of at least 32 bytes, stored hashed in `sessions`, valid for 30 days;
- return `{ "token": "<plain token>", "student": { "id", "name", "email" } }`.

A student who signs in by email and also uses the bot ends up as one student row: match on email, or link them through `/web`.

## 6. Scheduled workflows

| Workflow | Schedule | Priority | What it does |
|---|---|---|---|
| Reminder | Daily, 18:00 Singapore time | Should | Messages every student with `reminders.before.on` and `dayBefore` who has a signup for an activity starting tomorrow: title, time, place. |
| Reminder (2 h) | Every 15 minutes | Could | Same, for `twoHours`, for activities starting in about 2 hours. |
| Log prompt | Daily, 20:00 | Should | Messages students with `reminders.afterwards.on` whose activity ended today: "How did it go? Send /log to record it." |
| New in my areas | When an activity is added | Could | Messages students with `reminders.newInAreas.on` whose `areas` include the new activity's area. |
| Sign-up closing | Daily, 12:00 | Could | Messages students with `reminders.closing.on` about activities in their areas whose sign-up closes within 24 hours and that they haven't joined. |
| Clean-up | Daily, 03:00 | Should | Deletes expired `login_codes`, `link_tokens` and `sessions`. |

## 7. Privacy and safety (PDPA)

- Other students only ever see a student's first name, and only if `buddy_matching = 1`.
- Telegram usernames are shared only after both students accept a buddy request.
- Codes, link tokens and session tokens are stored **hashed**, never in plain text.
- No passwords are stored. Sign-in is by code or link only.
- Only send what the website or bot needs; never return other students' emails or Telegram IDs.
- Reminders only go to linked Telegram accounts and only for the reminder types the student turned on.
- `GET /me/export` and `DELETE /me` let students see and erase their data; delete really deletes (photos in storage too).
- Sample and test activities have `is_sample = 1` and are labelled as sample on the website.

## 8. Testing checklist

- [ ] The website loads activities from n8n, with no CORS errors in the browser console.
- [ ] Join, leave, join again: the count goes up, down, up.
- [ ] Join a full activity: error message shown. Join after the deadline: error message shown.
- [ ] Two students joining the last spot at the same time: only one gets it.
- [ ] Email sign-in: correct code works; wrong code 5 times locks it; an expired code fails.
- [ ] `/web` link signs in once; opening the same link again fails.
- [ ] Signed out: `friendsGoing` is empty. Signed in: only opted-in friends are named.
- [ ] Bot `/browse` → Join shows up on the website as joined, and the other way round.
- [ ] Reminder arrives the evening before (test by temporarily changing the schedule).
- [ ] Profile: turning a setting on, refreshing, and it's still on. Reminders you turned off don't arrive.
- [ ] Link Telegram from Profile: the bot's /start saves the account; Unlink clears it.
- [ ] Download my data returns your own data only. Delete my account removes every row and photo.

## 9. Build order

1. Database tables, n8n reachable over HTTPS, CORS working.
2. `GET /activities` and `GET /activities/:id` (the website then works signed out).
3. Sign-in: `/web` plus `POST /auth/token`, then email codes.
4. Join and leave, from both the website and the bot.
5. `/start`, `/browse`, `/going` in the bot.
6. Reminders, `/log`, `/summary`, buddy requests.
7. Admin import, journal and summary endpoints for the next website pages.
