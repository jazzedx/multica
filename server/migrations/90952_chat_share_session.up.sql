CREATE INDEX CONCURRENTLY IF NOT EXISTS chat_share_session_idx
    ON chat_share (workspace_id, chat_session_id, created_at DESC);
