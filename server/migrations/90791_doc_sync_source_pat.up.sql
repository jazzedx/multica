-- A sync source may authenticate to the remote wiki with its own personal
-- access token instead of the creator's Multica domain account. The token is
-- sealed by the server before it is stored and is never read back out to a
-- client: the response only reports whether one is set. ONES tokens name no
-- team, so the team they belong to is stored alongside.
ALTER TABLE doc_sync_source
    ADD COLUMN IF NOT EXISTS pat_sealed TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS pat_team TEXT NOT NULL DEFAULT '';
