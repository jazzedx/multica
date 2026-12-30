-- Fork migration. Guard the columns in case the table is already gone.
ALTER TABLE welink_notify_group DROP COLUMN IF EXISTS at_accounts;
ALTER TABLE welink_notify_group DROP COLUMN IF EXISTS roster;
