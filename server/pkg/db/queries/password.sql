-- name: ResolvePasswordIdentity :one
-- Count all matching accounts, including unactivated ones. Display names are mutable.
SELECT min(identity.id::text)::uuid AS id FROM (
    SELECT id FROM "user" WHERE lower(email) NOT LIKE '%@handles.multica.invalid' AND
        (lower(email) = lower($1::text) OR
        (strpos($1::text, '@') = 0 AND lower(split_part(email, '@', 1)) = lower($1::text)))
    UNION ALL
    SELECT user_id FROM password_handle WHERE handle = lower($1::text) AND user_id IS NOT NULL
) AS identity HAVING count(*) = 1;

-- name: ReservePasswordHandle :execrows
INSERT INTO password_handle (handle, temporary_digest, expires_at)
SELECT sqlc.arg(handle)::text, sqlc.arg(digest)::bytea, now() + interval '15 minutes'
WHERE NOT EXISTS (SELECT 1 FROM "user" WHERE lower(split_part(email, '@', 1)) = sqlc.arg(handle)::text)
ON CONFLICT (handle) DO UPDATE SET temporary_digest = excluded.temporary_digest, expires_at = excluded.expires_at
WHERE password_handle.user_id IS NULL AND password_handle.expires_at <= now();

-- name: PendingPasswordHandle :one
SELECT EXISTS (SELECT 1 FROM password_handle WHERE handle = $1 AND temporary_digest = $2 AND expires_at > now());

-- name: CompletePasswordHandle :execrows
UPDATE password_handle SET user_id = sqlc.arg(user_id), temporary_digest = NULL, expires_at = NULL
WHERE handle = sqlc.arg(handle) AND temporary_digest = sqlc.arg(digest) AND expires_at > now()
AND NOT EXISTS (SELECT 1 FROM "user" WHERE lower(split_part(email, '@', 1)) = sqlc.arg(handle));

-- name: CreateHandlePassword :one
INSERT INTO user_password (user_id, password_verifier) VALUES ($1, $2) RETURNING session_version;

-- name: PasswordCredential :one
SELECT password_verifier, session_version FROM user_password
WHERE user_id = $1 AND password_verifier IS NOT NULL;

-- name: PasswordSessionCurrent :one
SELECT EXISTS (SELECT 1 FROM user_password WHERE user_id = $1 AND session_version = $2 AND password_verifier IS NOT NULL);

-- name: PreparePasswordActivation :execrows
INSERT INTO user_password (user_id, activation_digest, activation_expires_at)
SELECT id, $2, now() + interval '24 hours' FROM "user" WHERE email = $1
ON CONFLICT (user_id) DO UPDATE SET activation_digest = excluded.activation_digest,
activation_expires_at = excluded.activation_expires_at WHERE user_password.password_verifier IS NULL;

-- name: PasswordActivationValid :one
SELECT EXISTS (SELECT 1 FROM user_password WHERE user_id = $1 AND activation_digest = $2 AND activation_expires_at > now());

-- name: ConsumePasswordActivation :execrows
UPDATE user_password SET password_verifier = $3, activation_digest = NULL, activation_expires_at = NULL,
session_version = gen_random_uuid() WHERE user_id = $1 AND activation_digest = $2 AND activation_expires_at > now();

-- name: ReplacePassword :execrows
UPDATE user_password SET password_verifier = $3, session_version = gen_random_uuid()
WHERE user_id = $1 AND session_version = $2 AND password_verifier IS NOT NULL;
