-- One chat turn Friday remembers (only the visible text, not tool calls).
CREATE TABLE messages (
  id         SERIAL PRIMARY KEY,
  chat_id    TEXT        NOT NULL,
  role       TEXT        NOT NULL CHECK (role IN ('user', 'assistant')),
  content    TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX messages_chat_created ON messages (chat_id, created_at DESC, id DESC);

-- Long-term facts about the user ("prefers short answers").
CREATE TABLE facts (
  id         SERIAL PRIMARY KEY,
  content    TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Runtime settings changed from chat (assistant name, how to address the user).
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- A risky tool call waiting for the user's "ya" (one per chat).
CREATE TABLE pending_actions (
  chat_id    TEXT PRIMARY KEY,
  tool       TEXT        NOT NULL,
  args       JSONB       NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
