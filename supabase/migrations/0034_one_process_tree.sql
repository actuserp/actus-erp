-- Collect items 10 and 11 (Dec 16, 2026): one process tree per
-- business, Current state only.
--
-- Alternate designs beside the Current state belong to the BPIC
-- diagnostic, not to Actus. The Doctor consolidation
-- (src/lib/process-tree.ts) copies any it finds into this archive
-- table, flagged legacy and excluded from every Actus screen and
-- API, before clearing the live process_maps columns. Nothing is
-- deleted silently, and the Doctor preview names each archive.
--
-- The one process tree itself is a process_maps row marked
-- seed_key = 'actus:process-tree', one per business, created by the
-- same consolidation. Existing tree canvases stay in place and
-- become workflow builder canvases linked from branch nodes.
-- Idempotent; doctor-applied.

CREATE TABLE IF NOT EXISTS process_design_archive (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  map_id TEXT NOT NULL,
  map_title TEXT NOT NULL DEFAULT '',
  design_key TEXT NOT NULL,
  graph_json TEXT NOT NULL,
  archived_at TEXT NOT NULL DEFAULT '',
  UNIQUE (entity, map_id, design_key)
);
