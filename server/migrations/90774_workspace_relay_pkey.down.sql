-- Roll back through 90773 before reapplying: the constraint owns the index.
ALTER TABLE workspace_relay DROP CONSTRAINT IF EXISTS workspace_relay_pkey;
