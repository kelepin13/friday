-- The mobile app channel: notifications shown in the app (and sent as push), the phones to push to,
-- and job emails already announced (so each one is pushed once).
CREATE TABLE app_notifications (
  id         SERIAL PRIMARY KEY,
  kind       TEXT        NOT NULL,
  title      TEXT        NOT NULL,
  body       TEXT        NOT NULL,
  data       JSONB       NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at    TIMESTAMPTZ
);
CREATE INDEX app_notifications_created ON app_notifications (created_at DESC, id DESC);

CREATE TABLE app_devices (
  token      TEXT PRIMARY KEY,
  platform   TEXT        NOT NULL DEFAULT 'android',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE seen_job_emails (
  email_id TEXT PRIMARY KEY,
  seen_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
