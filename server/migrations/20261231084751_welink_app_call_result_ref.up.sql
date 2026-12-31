-- Fork migration. Records the result reference (for WeLink, the delivery id)
-- on app_tool_call so a successful call remains traceable and its delivery can
-- be recovered even when writing the custom audit link fails.
ALTER TABLE app_tool_call ADD COLUMN IF NOT EXISTS result_ref TEXT;
