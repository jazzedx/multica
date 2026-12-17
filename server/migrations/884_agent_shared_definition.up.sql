ALTER TABLE agent
    ADD COLUMN IF NOT EXISTS share_definition boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS definition_source_id uuid;
