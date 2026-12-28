-- VTX-440: drop snapshot rows keyed on per-request rolling windows.
-- Snapshots are now keyed on calendar-day windows (local midnight bounds),
-- which are whole-hour instants in whole-hour zones. Rows created from a
-- window that ended at "now" (minute-precision until_at) can never be hit
-- again and would be swept every hour. They rebuild on the next page read or
-- hourly observation.
DELETE FROM repository_activity_snapshots
WHERE since_at <> date_trunc('hour', since_at)
   OR until_at <> date_trunc('hour', until_at);
