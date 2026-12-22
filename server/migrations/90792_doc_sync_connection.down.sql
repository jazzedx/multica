ALTER TABLE doc_sync_source
    DROP CONSTRAINT IF EXISTS doc_sync_source_connection_check,
    DROP CONSTRAINT IF EXISTS doc_sync_source_provider_check,
    DROP COLUMN IF EXISTS connection,
    DROP COLUMN IF EXISTS base_url,
    DROP COLUMN IF EXISTS app_id;

ALTER TABLE doc_sync_source
    ADD CONSTRAINT doc_sync_source_provider_check CHECK (provider IN ('ones', 'confluence'));
