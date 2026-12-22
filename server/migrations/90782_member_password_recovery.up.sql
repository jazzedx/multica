ALTER TABLE user_password
    ADD COLUMN reset_code_hash text NOT NULL DEFAULT '',
    ADD COLUMN reset_code_sent_at timestamptz,
    ADD COLUMN reset_code_attempts integer NOT NULL DEFAULT 0;
