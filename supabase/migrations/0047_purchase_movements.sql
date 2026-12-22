-- Each operation has an immutable PO snapshot and a business-scoped retry key.
CREATE TABLE IF NOT EXISTS purchase_movements (
  entity TEXT NOT NULL, request_id TEXT NOT NULL, sequence_no BIGINT NOT NULL,
  po_id TEXT NOT NULL, actor_id TEXT NOT NULL, entry_json TEXT NOT NULL,
  PRIMARY KEY (entity, request_id), UNIQUE (entity, sequence_no)
);
