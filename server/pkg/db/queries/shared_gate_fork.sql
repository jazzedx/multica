-- name: WakeupPastDeadline :one
SELECT (enabled AND expires_at IS NOT NULL AND expires_at <= now())::bool FROM issue_wakeup WHERE id = sqlc.arg(id);
