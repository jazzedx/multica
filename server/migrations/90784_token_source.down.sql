ALTER TABLE daemon_credential DROP COLUMN IF EXISTS last_used_at;
ALTER TABLE personal_access_token DROP COLUMN IF EXISTS source;
