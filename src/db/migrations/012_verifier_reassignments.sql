-- #283: history of verifier reassignments per campaign. The `campaigns` table only
-- keeps the current verifier, so this mirrors the `vf_reass` event the contract emits
-- (see `verifier_reassigned` in src/stellar/events.ts) to make past changes queryable.
CREATE TABLE verifier_reassignments (
  event_id TEXT PRIMARY KEY,
  campaign_id BIGINT NOT NULL REFERENCES campaigns (id),
  old_verifier TEXT NOT NULL,
  new_verifier TEXT NOT NULL,
  ledger INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX verifier_reassignments_campaign_idx ON verifier_reassignments (campaign_id, created_at DESC);
