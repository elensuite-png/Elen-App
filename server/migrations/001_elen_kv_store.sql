CREATE TABLE IF NOT EXISTS elen_kv_store (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS elen_kv_store_updated_at_idx
  ON elen_kv_store (updated_at);
