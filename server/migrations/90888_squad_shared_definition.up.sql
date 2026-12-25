-- Keep the routing mode even if the author later stops sharing the definition.
ALTER TABLE squad_member ADD COLUMN IF NOT EXISTS use_personal_runtime boolean NOT NULL DEFAULT false;
