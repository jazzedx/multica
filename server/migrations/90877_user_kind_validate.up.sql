-- Validate the CHECK migration 90874 added NOT VALID. Split out so the scan runs
-- under SHARE UPDATE EXCLUSIVE, which readers and writers run straight through.
-- Every existing row took the column default, so this only marks the
-- constraint trusted.
ALTER TABLE "user" VALIDATE CONSTRAINT user_kind_known;
