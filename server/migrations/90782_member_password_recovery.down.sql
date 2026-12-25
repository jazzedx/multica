ALTER TABLE user_password
    DROP COLUMN reset_code_attempts,
    DROP COLUMN reset_code_sent_at,
    DROP COLUMN reset_code_hash;
