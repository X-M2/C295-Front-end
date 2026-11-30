-- C295 student activities companion: database tables for Aiven PostgreSQL.
--
-- How to use: connect to your Aiven service (DBeaver, pgAdmin or psql, SSL mode "require"),
-- open this file and run all of it once. Running it again is safe: it only creates what is missing.
--
-- Rules that apply everywhere:
--   * Times are TIMESTAMPTZ (stored in UTC). The website and bot show Singapore time.
--   * Journal dates and clock times are what the student typed, in Singapore time (DATE and TIME).
--   * Area codes: SL Service Learning, OA Outdoor Appreciation, HL Healthy Living, CL Community Leadership.
--   * Codes, link tokens and session tokens are stored hashed (e.g. SHA-256 hex), never in plain text.
--   * Only n8n connects to this database. Never put these credentials in the website.

-- ---------------------------------------------------------------- students

CREATE TABLE IF NOT EXISTS students (
  id                 SERIAL PRIMARY KEY,
  name               TEXT NOT NULL,
  email              TEXT UNIQUE,                      -- NULL if the student only uses Telegram
  telegram_id        BIGINT UNIQUE,                    -- NULL until Telegram is linked
  telegram_username  TEXT,
  course             TEXT,
  buddy_matching     BOOLEAN NOT NULL DEFAULT FALSE,   -- PDPA consent to show the first name to others
  reminders          JSONB NOT NULL DEFAULT '{
      "before":     { "on": true,  "dayBefore": true, "twoHours": false },
      "afterwards": { "on": true },
      "newInAreas": { "on": false, "areas": [] },
      "closing":    { "on": false }
    }'::jsonb,                                         -- the Settings.reminders object in docs/api.md
  award_tracker      BOOLEAN NOT NULL DEFAULT FALSE,   -- optional add-on, off by default
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- activities

CREATE TABLE IF NOT EXISTS activities (
  id                TEXT PRIMARY KEY,                  -- the website's activity id; the scraper's id
                                                       -- (e.g. 'volunteergovsg-b165cd2919') so re-imports update, not duplicate
  area              CHAR(2) NOT NULL CHECK (area IN ('SL','OA','HL','CL')),
  title             TEXT NOT NULL,
  organiser         TEXT NOT NULL,
  location          TEXT NOT NULL,
  starts_at         TIMESTAMPTZ NOT NULL,
  ends_at           TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at),
  spots_total       INTEGER NOT NULL DEFAULT 999 CHECK (spots_total > 0),  -- 999 = no stated limit
  signup_closes_at  TIMESTAMPTZ NOT NULL,
  description       TEXT,
  photo_url         TEXT,
  photo_credit      JSONB,                             -- { "by", "licence", "page" } when the photo is openly licensed
  contact_type      TEXT NOT NULL CHECK (contact_type IN ('email','whatsapp','telegram','website')),
  contact_value     TEXT NOT NULL,                     -- WhatsApp numbers with country code, e.g. 6591234567
  source_url        TEXT,                              -- where the listing came from
  is_sample         BOOLEAN NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS activities_ends_at ON activities (ends_at);

CREATE TABLE IF NOT EXISTS signups (
  student_id   INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  activity_id  TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  joined_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  attended     BOOLEAN,
  PRIMARY KEY (student_id, activity_id)
);
-- Leaving deletes the row. spotsTaken = COUNT(*) of an activity's signups.
CREATE INDEX IF NOT EXISTS signups_activity ON signups (activity_id);

CREATE TABLE IF NOT EXISTS buddy_requests (
  id           SERIAL PRIMARY KEY,
  from_id      INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  to_id        INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  activity_id  TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (from_id, to_id, activity_id),
  CHECK (from_id <> to_id)
);

-- ---------------------------------------------------------------- journal

CREATE TABLE IF NOT EXISTS journal_entries (
  id           SERIAL PRIMARY KEY,
  student_id   INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  activity_id  TEXT REFERENCES activities(id) ON DELETE SET NULL,   -- NULL for "Log something else"
  area         CHAR(2) NOT NULL CHECK (area IN ('SL','OA','HL','CL')),
  title        TEXT NOT NULL,
  entry_date   DATE NOT NULL,
  start_time   TIME,                       -- may be missing on entries from the bot ("Incomplete")
  end_time     TIME,
  did          TEXT NOT NULL DEFAULT '',   -- "What I did"
  learned      TEXT NOT NULL DEFAULT '',   -- "What I learned"
  source       TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web','telegram')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_time IS NULL OR start_time IS NULL OR end_time > start_time)
);
-- Hours are worked out from start_time and end_time; don't store them.
-- An entry counts only when it has a photo, both times, did and learned (see docs/api.md).
CREATE INDEX IF NOT EXISTS journal_student_date ON journal_entries (student_id, entry_date);

CREATE TABLE IF NOT EXISTS photos (
  id                SERIAL PRIMARY KEY,
  entry_id          INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  url               TEXT,                  -- uploaded on the website (cloud storage link)
  telegram_file_id  TEXT,                  -- sent to the bot
  position          SMALLINT NOT NULL DEFAULT 0,
  CHECK (url IS NOT NULL OR telegram_file_id IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS reflections (
  id             SERIAL PRIMARY KEY,
  student_id     INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  body           TEXT NOT NULL,
  linkedin_text  TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- sign-in

CREATE TABLE IF NOT EXISTS login_codes (       -- 6-digit email codes, valid 10 minutes
  email       TEXT NOT NULL,
  code_hash   TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0       -- lock after 5 wrong tries
);
CREATE INDEX IF NOT EXISTS login_codes_email ON login_codes (email);

CREATE TABLE IF NOT EXISTS link_tokens (       -- one-time links: bot /web sign-in, and Profile "Link Telegram"
  token_hash  TEXT PRIMARY KEY,
  student_id  INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  purpose     TEXT NOT NULL DEFAULT 'signin' CHECK (purpose IN ('signin','link-telegram')),
  expires_at  TIMESTAMPTZ NOT NULL,
  used        BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS sessions (          -- website sessions (the Bearer token), 30 days
  token_hash  TEXT PRIMARY KEY,
  student_id  INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL
);

-- Deleting a student (Profile, "Delete my account") removes their sign-ups, buddy requests,
-- journal entries, photo rows, reflections, link tokens and sessions through ON DELETE CASCADE.
-- Delete the photo files in cloud storage first, and their login_codes by email.

-- ---------------------------------------------------------------- handy queries for n8n

-- Upcoming activities with spots taken (GET /activities):
--   SELECT a.*, (SELECT COUNT(*) FROM signups s WHERE s.activity_id = a.id) AS spots_taken
--   FROM activities a WHERE a.ends_at > now() ORDER BY a.starts_at;
--
-- Join safely, so two students can't take the last spot together (POST /activities/:id/join):
--   INSERT INTO signups (student_id, activity_id)
--   SELECT $1, a.id FROM activities a
--   WHERE a.id = $2 AND a.signup_closes_at > now()
--     AND (SELECT COUNT(*) FROM signups s WHERE s.activity_id = a.id) < a.spots_total
--   ON CONFLICT DO NOTHING RETURNING activity_id;
--   (No row back and not already joined = full or closed: answer 409.)
--   For full safety under heavy load, run it inside a transaction that first does
--   SELECT 1 FROM activities WHERE id = $2 FOR UPDATE;
--
-- Import or refresh one scraped activity (re-running updates instead of duplicating):
--   INSERT INTO activities (id, area, title, organiser, location, starts_at, ends_at, spots_total,
--                           signup_closes_at, description, contact_type, contact_value, source_url)
--   VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, 999), $9, $10, $11, $12, $13)
--   ON CONFLICT (id) DO UPDATE SET
--     area = EXCLUDED.area, title = EXCLUDED.title, organiser = EXCLUDED.organiser,
--     location = EXCLUDED.location, starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at,
--     spots_total = EXCLUDED.spots_total, signup_closes_at = EXCLUDED.signup_closes_at,
--     description = EXCLUDED.description, contact_type = EXCLUDED.contact_type,
--     contact_value = EXCLUDED.contact_value, source_url = EXCLUDED.source_url, updated_at = now();
--
-- Hours per area for the Summary (complete entries only):
--   SELECT e.area, SUM(EXTRACT(EPOCH FROM (e.end_time - e.start_time)) / 3600) AS hours, COUNT(*) AS activities
--   FROM journal_entries e
--   WHERE e.student_id = $1 AND e.start_time IS NOT NULL AND e.end_time IS NOT NULL
--     AND e.did <> '' AND e.learned <> '' AND EXISTS (SELECT 1 FROM photos p WHERE p.entry_id = e.id)
--   GROUP BY e.area;
