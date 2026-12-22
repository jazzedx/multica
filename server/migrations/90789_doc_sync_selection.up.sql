-- The sync source picker chooses a remote space by name and then the pages to
-- mirror. remote_space_name keeps that display label without another remote
-- read, and remote_selection lists the chosen page ids (empty mirrors the
-- whole space, which is how every source created before this migration works).
ALTER TABLE doc_sync_source
    ADD COLUMN IF NOT EXISTS remote_space_name TEXT NOT NULL DEFAULT '' CHECK (char_length(remote_space_name) <= 200),
    ADD COLUMN IF NOT EXISTS remote_selection TEXT[] NOT NULL DEFAULT '{}';
