-- Deletion revokes these credentials in the same transaction that tombstones
-- the account. Existing installations used to rely on a physical user delete.
ALTER TABLE user_poisson_service_token DROP CONSTRAINT IF EXISTS user_poisson_service_token_user_id_fkey;
ALTER TABLE user_code_host_token DROP CONSTRAINT IF EXISTS user_code_host_token_user_id_fkey;
ALTER TABLE daemon_credential DROP CONSTRAINT IF EXISTS daemon_credential_user_id_fkey;
