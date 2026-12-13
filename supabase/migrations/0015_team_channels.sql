-- Team channels (Dec 13, 2026).
--
-- Slack-style channels inside Actus, built as Actus tables. A channel
-- belongs to one entity and never crosses entities. Visibility is
-- public (everyone on the entity team can read it) or private (only
-- members can read it). A channel may link to one record: a project,
-- job, company, deal, task, workflow, or process tree. The link is
-- stored as kind plus database key plus record id, with the record
-- title kept as a snapshot so the channel still reads plainly after
-- the record is deleted.
--
-- Messages carry an optional parent id. A message with a parent is a
-- thread reply to that parent. Deleted messages keep their row with
-- deleted_at set and the body cleared, so a thread never loses its
-- shape. Reactions are one row per person per reaction, toggled by
-- inserting or deleting the row. Read state is one row per person
-- per channel holding the last time that person opened the channel.
--
-- This is user data, not seed data: it lives in its own tables so a
-- reseed never wipes it. The tables are backed up with the rest of
-- the install (see BACKUP_TABLES in src/lib/backup.ts). A database
-- that predates this migration reads channels as empty, and the
-- doctor applies the migration on launch.
--
-- Real time uses Supabase Realtime broadcast, which needs no table
-- publication and no row level security policy here: the server
-- sends a content free ping after a change and the browser refetches
-- through the permission checked API. Nothing in this migration
-- exposes these tables to the anon key.
--
-- Idempotent (IF NOT EXISTS) and the runner records the file in
-- schema_migrations, like the other migrations.

CREATE TABLE IF NOT EXISTS team_channels (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  name TEXT NOT NULL,
  topic TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'public',
  archived INTEGER NOT NULL DEFAULT 0,
  linked_kind TEXT NOT NULL DEFAULT '',
  linked_db_key TEXT NOT NULL DEFAULT '',
  linked_record_id TEXT NOT NULL DEFAULT '',
  linked_title TEXT NOT NULL DEFAULT '',
  created_by_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS team_channels_entity_idx
  ON team_channels (entity, archived, name);

CREATE INDEX IF NOT EXISTS team_channels_linked_idx
  ON team_channels (entity, linked_kind, linked_record_id);

CREATE TABLE IF NOT EXISTS team_channel_members (
  channel_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  added_by TEXT NOT NULL DEFAULT '',
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS team_channel_messages (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  entity TEXT NOT NULL,
  parent_id TEXT NOT NULL DEFAULT '',
  author_id TEXT NOT NULL DEFAULT '',
  author_name TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  mentions TEXT NOT NULL DEFAULT '[]',
  edited_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS team_channel_messages_channel_idx
  ON team_channel_messages (channel_id, parent_id, created_at);

CREATE INDEX IF NOT EXISTS team_channel_messages_entity_idx
  ON team_channel_messages (entity, created_at);

CREATE TABLE IF NOT EXISTS team_channel_reactions (
  message_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  reaction TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id, reaction)
);

CREATE TABLE IF NOT EXISTS team_channel_reads (
  channel_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  last_read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, user_id)
);
