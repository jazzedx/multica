-- Fork migration. Guard the column in case the table is already gone.
ALTER TABLE welink_notify_group DROP COLUMN IF EXISTS webhook_url;
