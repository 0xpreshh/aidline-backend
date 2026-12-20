-- #254, #255, #256: indexes for refund listings, donor refund history, the
-- releases feed and transaction-hash lookups.
--
-- The releases feed orders by (created_at DESC, event_id DESC); the index
-- matches that order so the feed reads the newest rows first.
CREATE INDEX refunds_campaign_created_idx ON refunds (campaign_id, created_at DESC);
CREATE INDEX refunds_donor_created_idx ON refunds (donor, created_at DESC);
CREATE INDEX donations_tx_hash_idx ON donations (tx_hash);
CREATE INDEX milestone_releases_feed_idx ON milestone_releases (created_at DESC, event_id DESC);
