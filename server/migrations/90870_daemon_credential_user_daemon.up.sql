CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_daemon_credential_user_daemon ON daemon_credential (user_id, daemon_id, profile);
