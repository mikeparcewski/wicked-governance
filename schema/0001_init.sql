-- wicked-governance — initial schema (ARCHITECTURE §3).
-- Owned storage: the decision index (a projection of wicked-knowledge) + the
-- conformance ledger (pointers into the evidence adapter, never the evidence itself).
-- DDL only. PRAGMA user_version migrations are applied by the storage layer (TODO: storage batch).

-- policies: a thin projection of knowledge (source of truth = wicked-knowledge)
CREATE TABLE IF NOT EXISTS policy_index (
  policy_id     TEXT PRIMARY KEY,
  kind          TEXT,
  severity      TEXT,
  applies_to    TEXT,
  knowledge_ref TEXT,
  criteria      TEXT,
  confidence    REAL,
  provenance    TEXT,
  updated_at    TEXT,
  deleted       INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_applies ON policy_index(applies_to);
CREATE INDEX IF NOT EXISTS idx_kind ON policy_index(kind);

-- conformance: pointers into the evidence adapter, never the evidence itself
CREATE TABLE IF NOT EXISTS conformance (
  claim_id           TEXT PRIMARY KEY,
  scope              TEXT,
  phase              TEXT,
  decision           TEXT,
  policy_ids         TEXT,
  obligations        TEXT,
  evidence_id        TEXT,
  evidence_adapter   TEXT,
  evaluated_at       TEXT,
  evaluator_identity TEXT
);
CREATE INDEX IF NOT EXISTS idx_conf_scope_phase ON conformance(scope, phase);

-- meta: schema_version, index_built_from (knowledge digest)
CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT
);
