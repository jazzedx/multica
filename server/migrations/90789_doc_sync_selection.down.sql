ALTER TABLE doc_sync_source
    DROP COLUMN IF EXISTS remote_selection,
    DROP COLUMN IF EXISTS remote_space_name;
