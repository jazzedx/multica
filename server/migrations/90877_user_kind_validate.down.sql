-- PostgreSQL cannot mark a validated constraint NOT VALID again, so recreate
-- the state migration 90874 left: enforcing every new write, not yet validated.
ALTER TABLE "user" DROP CONSTRAINT IF EXISTS user_kind_known;
ALTER TABLE "user" ADD CONSTRAINT user_kind_known
    CHECK (kind IN ('human', 'service')) NOT VALID;
