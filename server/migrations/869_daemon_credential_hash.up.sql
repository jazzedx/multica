CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_daemon_credential_hash ON daemon_credential (token_hash);
