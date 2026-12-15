ALTER TABLE vcs_connection DROP CONSTRAINT vcs_connection_check;
ALTER TABLE vcs_connection ADD CONSTRAINT vcs_connection_check CHECK (auth_mode IN ('fixed', 'personal') AND (auth_mode <> 'personal' OR relay_id IS NOT NULL) AND (relay_id IS NULL OR provider = 'gitlab'));
DROP TABLE IF EXISTS user_code_host_token;
