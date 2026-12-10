ALTER TABLE personal_access_token
    ADD COLUMN source text NOT NULL DEFAULT 'manual'
        CHECK (source IN ('manual', 'cli', 'desktop'));

UPDATE personal_access_token SET source = 'cli' WHERE name LIKE 'CLI (%)';
UPDATE personal_access_token SET source = 'desktop' WHERE name = 'Multica Desktop';

ALTER TABLE daemon_credential ADD COLUMN last_used_at timestamptz;
