CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS doc_sync_link_source_external_idx ON doc_sync_link (source_id, external_id, kind);
