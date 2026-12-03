-- name: ResolvePasswordIdentity :one
-- Count all matching accounts, including unactivated ones. Display names are mutable.
SELECT min(id::text)::uuid AS id FROM "user"
WHERE lower(email) = lower($1::text) OR
    (strpos($1::text, '@') = 0 AND lower(split_part(email, '@', 1)) = lower($1::text))
HAVING count(*) = 1;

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
