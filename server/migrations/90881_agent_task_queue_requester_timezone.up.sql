-- IANA timezone of the person who sent the chat message, captured at send
-- time so the chat prompt and the chat footer can format wall-clock times in
-- one timezone (VTX-141). Nullable: historical tasks and channel-ingested
-- turns without a timezone fall back to the prompt's UTC-only branch.
ALTER TABLE agent_task_queue ADD COLUMN requester_timezone text;
