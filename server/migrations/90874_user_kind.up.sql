-- A user is a person ('human') or a workspace service account ('service') that
-- daemons on self-hosted cloud machines sign in as. A service account has no
-- password and never holds a session; it is excluded from people pickers,
-- seat counts and notifications.
--
-- The column has a constant default, so adding it is catalog-only and does not
-- rewrite the table. The CHECK is added NOT VALID so it does not scan every user
-- under the ALTER's ACCESS EXCLUSIVE lock; migration 90877 validates it under
-- SHARE UPDATE EXCLUSIVE. Lock acquisition and execution are bounded so the
-- change fails fast and retries on the next run instead of queueing a pending
-- ACCESS EXCLUSIVE lock in front of every sign-in.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

ALTER TABLE "user"
    ADD COLUMN kind TEXT NOT NULL DEFAULT 'human',
    ADD CONSTRAINT user_kind_known CHECK (kind IN ('human', 'service')) NOT VALID;
