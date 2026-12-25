-- name: ResolvePasswordIdentity :one
-- Count all matching accounts, including unactivated ones. Display names are mutable.
SELECT min(identity.id::text)::uuid AS id FROM (
    SELECT id FROM "user" WHERE lower(email) NOT LIKE '%@handles.multica.invalid' AND
        lower(email) NOT LIKE '%@service.multica.invalid' AND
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
SELECT password_verifier, session_version, must_change_password, password_login_email FROM user_password
WHERE user_id = $1 AND password_verifier IS NOT NULL;

-- name: PasswordSessionCurrent :one
SELECT EXISTS (
    SELECT 1 FROM user_password p JOIN "user" u ON u.id = p.user_id
    WHERE p.user_id = @user_id AND p.session_version = @session_version AND p.password_verifier IS NOT NULL
      AND (NOT @require_email::boolean OR p.password_login_email = lower(u.email))
);

-- name: InitializeMemberPassword :execrows
INSERT INTO user_password (user_id, password_verifier, must_change_password)
SELECT id, sqlc.arg(password_verifier)::bytea, true FROM "user" WHERE email = sqlc.arg(email)::text
ON CONFLICT (user_id) DO UPDATE SET password_verifier = excluded.password_verifier,
    must_change_password = true, activation_digest = NULL, activation_expires_at = NULL, session_version = gen_random_uuid()
WHERE user_password.password_verifier IS NULL;

-- name: ReplacePassword :one
UPDATE user_password SET password_verifier = $3, session_version = gen_random_uuid(), must_change_password = false,
    reset_code_hash = '', reset_code_sent_at = NULL, reset_code_attempts = 0
WHERE user_id = $1 AND session_version = $2 AND password_verifier IS NOT NULL RETURNING session_version;

-- name: StartMemberPasswordReset :execrows
UPDATE user_password SET reset_code_hash = @code_hash, reset_code_sent_at = now(), reset_code_attempts = 0
WHERE user_id = @user_id AND session_version = @session_version AND password_verifier IS NOT NULL
  AND (reset_code_sent_at IS NULL OR reset_code_sent_at <= now() - interval '60 seconds');

-- name: AttemptMemberPasswordReset :one
UPDATE user_password SET reset_code_attempts = reset_code_attempts + 1
WHERE user_id = @user_id AND session_version = @session_version
  AND reset_code_sent_at > now() - interval '10 minutes' AND reset_code_attempts < 5
RETURNING reset_code_hash;

-- name: DiscardUndeliveredPasswordReset :exec
UPDATE user_password SET reset_code_hash = '', reset_code_sent_at = NULL, reset_code_attempts = 0
WHERE user_id = @user_id AND reset_code_hash = @code_hash;

-- name: CompleteMemberPasswordReset :execrows
UPDATE user_password p SET password_verifier = @new_verifier, password_login_email = @email::text,
    session_version = gen_random_uuid(), must_change_password = false,
    reset_code_hash = '', reset_code_sent_at = NULL, reset_code_attempts = 0
FROM "user" u
WHERE p.user_id = u.id AND p.user_id = @user_id AND lower(u.email) = @email::text
  AND p.session_version = @session_version AND p.reset_code_hash = @code_hash
  AND p.reset_code_sent_at > now() - interval '10 minutes';

-- name: FindMemberEmailAccounts :many
SELECT * FROM "user" WHERE lower(email) = @email::text LIMIT 2;

-- name: CreateVerifiedEmailMember :one
INSERT INTO "user" (name, email) VALUES (split_part(@email::text, '@', 1), @email::text)
ON CONFLICT (email) DO UPDATE SET email = excluded.email
RETURNING *;

-- name: GrantExistingMemberPassword :one
-- Bind a legacy password to its verified mailbox and invalidate pre-verification sessions.
UPDATE user_password
SET session_version = CASE WHEN password_login_email IS NULL THEN gen_random_uuid() ELSE session_version END,
    password_login_email = @email::text
WHERE user_id = @user_id AND password_verifier IS NOT NULL
  AND (password_login_email IS NULL OR password_login_email = @email::text)
RETURNING session_version, must_change_password;

-- name: AuthorizeMemberPassword :one
-- A concurrent enrollment may supply a password between the grant and this upsert.
-- Keep it unless the stored grant belongs to a different mailbox.
INSERT INTO user_password (user_id, password_verifier, must_change_password, password_login_email)
VALUES (@user_id, @initial_verifier::bytea, @generated::boolean, @email::text)
ON CONFLICT (user_id) DO UPDATE SET
    password_verifier = CASE WHEN user_password.password_verifier IS NULL
        OR user_password.password_login_email <> excluded.password_login_email THEN excluded.password_verifier ELSE user_password.password_verifier END,
    must_change_password = CASE WHEN user_password.password_verifier IS NULL
        OR user_password.password_login_email <> excluded.password_login_email THEN excluded.must_change_password ELSE user_password.must_change_password END,
    activation_digest = NULL, activation_expires_at = NULL,
    session_version = CASE WHEN user_password.password_login_email IS DISTINCT FROM excluded.password_login_email
        THEN gen_random_uuid() ELSE user_password.session_version END,
    password_login_email = excluded.password_login_email
RETURNING session_version, must_change_password, (password_verifier = @initial_verifier::bytea)::boolean AS initialized;
