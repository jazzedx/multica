-- Hand adopted runtimes back to the account whose credential runs them
-- before the column that names it goes away; otherwise those daemons fail
-- the owner check after the rollback. Rows a service account registered
-- itself carry no transport owner and stay with it. Visibility changed by
-- the adoption is not restored, and service accounts the up migration
-- created stay in place.
UPDATE agent_runtime
   SET owner_id = transport_owner_id,
       updated_at = now()
 WHERE transport_owner_id IS NOT NULL;

ALTER TABLE agent_runtime DROP COLUMN IF EXISTS transport_owner_id;
