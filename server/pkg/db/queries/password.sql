-- name: ResolvePasswordIdentity :one
-- Count all matching accounts, including unactivated ones. Display names are mutable.
SELECT min(identity.id::text)::uuid AS id FROM (
    SELECT id FROM "user" WHERE lower(email) NOT LIKE '%@handles.multica.invalid' AND
        (lower(email) = lower($1::text) OR
        (strpos($1::text, '@') = 0 AND lower(split_part(email, '@', 1)) = lower($1::text)))
    UNION ALL
    SELECT user_id FROM password_handle WHERE handle = lower($1::text) AND user_id IS NOT NULL
) AS identity HAVING count(*) = 1;

-- name: CreateUserForNewHandle :one
WITH claimed AS (
    INSERT INTO password_handle (handle, user_id)
    SELECT sqlc.arg(handle)::text, gen_random_uuid()
    WHERE NOT EXISTS (SELECT 1 FROM "user" WHERE lower(split_part(email, '@', 1)) = sqlc.arg(handle)::text)
    ON CONFLICT (handle) DO UPDATE SET user_id = excluded.user_id, temporary_digest = NULL, expires_at = NULL
    WHERE password_handle.user_id IS NULL AND password_handle.expires_at <= now()
    RETURNING user_id
)
INSERT INTO "user" (id, name, email)
SELECT user_id, sqlc.arg(handle)::text, sqlc.arg(email)::text FROM claimed
RETURNING *;

-- name: PendingPasswordHandle :one
SELECT EXISTS (SELECT 1 FROM password_handle WHERE handle = $1 AND temporary_digest = $2 AND expires_at > now());

-- name: CompletePasswordHandle :execrows
UPDATE password_handle SET user_id = sqlc.arg(user_id), temporary_digest = NULL, expires_at = NULL
WHERE handle = sqlc.arg(handle) AND temporary_digest = sqlc.arg(digest) AND expires_at > now()
AND NOT EXISTS (SELECT 1 FROM "user" WHERE lower(split_part(email, '@', 1)) = sqlc.arg(handle));

-- name: CreateHandlePassword :one
INSERT INTO user_password (user_id, password_verifier, must_change_password) VALUES ($1, $2, $3) RETURNING session_version;

-- name: PasswordCredential :one
SELECT password_verifier, session_version, must_change_password FROM user_password
WHERE user_id = $1 AND password_verifier IS NOT NULL;

-- name: PasswordSessionCurrent :one
SELECT EXISTS (SELECT 1 FROM user_password WHERE user_id = $1 AND session_version = $2 AND password_verifier IS NOT NULL);

-- name: InitializeMemberPassword :execrows
INSERT INTO user_password (user_id, password_verifier, must_change_password)
SELECT id, sqlc.arg(password_verifier)::bytea, true FROM "user" WHERE email = sqlc.arg(email)::text
ON CONFLICT (user_id) DO UPDATE SET password_verifier = excluded.password_verifier,
    must_change_password = true, activation_digest = NULL, activation_expires_at = NULL, session_version = gen_random_uuid()
WHERE user_password.password_verifier IS NULL;

-- name: ReplacePassword :one
UPDATE user_password SET password_verifier = $3, session_version = gen_random_uuid(), must_change_password = false
WHERE user_id = $1 AND session_version = $2 AND password_verifier IS NOT NULL RETURNING session_version;
