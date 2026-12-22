ALTER TABLE agent
    DROP COLUMN IF EXISTS definition_source_id,
    DROP COLUMN IF EXISTS share_definition;
