-- Reminders Friday sends on its own. Repeating ones move due_at forward after each send.
CREATE TABLE reminders (
  id           SERIAL PRIMARY KEY,
  chat_id      TEXT        NOT NULL,
  text         TEXT        NOT NULL,
  due_at       TIMESTAMPTZ NOT NULL,
  repeat       TEXT        NOT NULL DEFAULT 'none' CHECK (repeat IN ('none', 'daily', 'weekdays', 'weekly')),
  active       BOOLEAN     NOT NULL DEFAULT true,
  last_sent_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX reminders_due ON reminders (due_at) WHERE active;

-- Things the user wants kept (ideas, lists, info). Unlike facts, notes are looked up on demand, not put in every prompt.
CREATE TABLE notes (
  id         SERIAL PRIMARY KEY,
  content    TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Job applications the user is tracking.
CREATE TABLE job_applications (
  id             SERIAL PRIMARY KEY,
  company        TEXT        NOT NULL,
  role           TEXT        NOT NULL,
  status         TEXT        NOT NULL DEFAULT 'applied'
                 CHECK (status IN ('wishlist', 'applied', 'interviewing', 'offer', 'rejected', 'withdrawn')),
  location       TEXT,
  url            TEXT,
  applied_on     DATE,
  next_action    TEXT,
  next_action_on DATE,
  notes          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
