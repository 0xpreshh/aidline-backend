-- #287: pledged and matched totals on the platform stats and daily snapshots.
--
-- Existing snapshot rows get 0. The stats backfill cannot rebuild these per day
-- because pledges carry no creation time, so only snapshots taken after this
-- migration hold real values.
ALTER TABLE daily_stats_snapshots
  ADD COLUMN total_pledged NUMERIC(39, 0) NOT NULL DEFAULT 0,
  ADD COLUMN total_matched NUMERIC(39, 0) NOT NULL DEFAULT 0;
