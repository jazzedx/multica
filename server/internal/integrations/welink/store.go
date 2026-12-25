package welink

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/multica-ai/multica/server/internal/serverconn"
)

// DBTX is the slice of pgx the queue needs; *pgxpool.Pool and pgx.Tx satisfy it.
type DBTX interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// EnqueueInput describes one event occurrence's push request. Enqueue reads
// the workspace's policy for the event, filters recipient levels, and writes
// one queue row per policy recipient (one recipient's failure can never block
// another's).
type EnqueueInput struct {
	WorkspaceID string
	Event       string
	EventRef    string
	Level       string // ops_alert only; empty for events without levels
	Message     Message
	TTL         time.Duration
	// DedupeWindow suppresses a new row for the same event_ref + recipient
	// written within the window. Zero disables dedupe.
	DedupeWindow time.Duration
	// AllowRecipient optionally filters the policy's recipients right before
	// enqueueing (for example, a member without access to a private project).
	AllowRecipient func(ctx context.Context, userID string) (bool, error)
	Now            time.Time
}

// blockedDedupeWindow keeps a blocked-task notification from being enqueued
// twice when several inbox items (one per subscriber) are processed for the
// same blocked transition.
const blockedDedupeWindow = 10 * time.Minute

// Enqueue writes the queue rows for one event occurrence and returns how many
// were created. A workspace with no policy for the event gets none. The mock
// sender is inert, so this only stores rows; nothing leaves the process.
func Enqueue(ctx context.Context, db DBTX, in EnqueueInput) (int, error) {
	if in.Now.IsZero() {
		in.Now = time.Now()
	}
	if !validEvent(in.Event) {
		return 0, fmt.Errorf("weLink queue: unknown event %q", in.Event)
	}
	var policyID string
	var minLevel *string
	var rawRecipients []byte
	err := db.QueryRow(ctx, `
		SELECT id::text, min_level, recipient_ids
		FROM welink_notify_policy
		WHERE workspace_id = $1 AND event = $2`, in.WorkspaceID, in.Event).Scan(&policyID, &minLevel, &rawRecipients)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	if in.Event == EventOpsAlert {
		level := in.Level
		if level == "" {
			level = LevelInfo
		}
		threshold := ""
		if minLevel != nil {
			threshold = *minLevel
		}
		if !LevelAtLeast(level, threshold) {
			return 0, nil
		}
		in.Level = level
	}
	var recipients []string
	if err := json.Unmarshal(rawRecipients, &recipients); err != nil {
		return 0, fmt.Errorf("weLink queue: decode recipients: %w", err)
	}
	if len(recipients) == 0 {
		return 0, nil
	}
	payload, err := json.Marshal(in.Message.Payload(in.Level))
	if err != nil {
		return 0, err
	}
	ttl := in.TTL
	if ttl <= 0 {
		ttl = DefaultConfig().TTLFor(in.Event)
	}
	expiresAt := in.Now.Add(ttl)
	cutoff := time.Time{}
	if in.DedupeWindow > 0 {
		cutoff = in.Now.Add(-in.DedupeWindow)
	}
	created := 0
	for _, recipientID := range recipients {
		recipientID = strings.TrimSpace(recipientID)
		if recipientID == "" {
			continue
		}
		if in.AllowRecipient != nil {
			allowed, err := in.AllowRecipient(ctx, recipientID)
			if err != nil {
				return created, err
			}
			if !allowed {
				continue
			}
		}
		tag, err := db.Exec(ctx, `
			INSERT INTO welink_push_queue (
				workspace_id, event, event_ref, policy_id, recipient_kind, recipient_id,
				payload, status, next_attempt_at, expires_at, created_at, updated_at
			)
			SELECT $1, $2, $3, $4, $5, $6, $7::jsonb, 'pending', $8, $9, $8, $8
			WHERE NOT EXISTS (
				SELECT 1 FROM welink_push_queue
				WHERE workspace_id = $1 AND event = $2 AND event_ref = $3 AND recipient_id = $6
				  AND created_at > $10
			)`,
			in.WorkspaceID, in.Event, in.EventRef, policyID, RecipientKindDM, recipientID,
			string(payload), in.Now, expiresAt, cutoff)
		if err != nil {
			return created, err
		}
		created += int(tag.RowsAffected())
	}
	return created, nil
}

func validEvent(event string) bool {
	return event == EventOpsAlert || event == EventBlockedTask
}

// EnqueueOpsSample evaluates one server sample against the ops alert rules and
// enqueues an ops_alert per alert that matches the workspace policy. Each
// alert dedupes within the alert TTL, so the 60-second sampler does not
// re-notify about the same condition every minute.
func EnqueueOpsSample(ctx context.Context, db DBTX, cfg Config, workspaceID, serverID, serverName string, sample serverconn.Sample, urlPath string, now time.Time) (int, error) {
	if now.IsZero() {
		now = time.Now()
	}
	ttl := cfg.TTLFor(EventOpsAlert)
	created := 0
	for _, alert := range EvaluateSample(serverName, sample) {
		msg := Message{
			Title:   alert.Title,
			Content: alert.Content,
			URLPath: urlPath,
		}
		n, err := Enqueue(ctx, db, EnqueueInput{
			WorkspaceID:  workspaceID,
			Event:        EventOpsAlert,
			EventRef:     "server:" + serverID + ":" + alert.Key,
			Level:        alert.Level,
			Message:      msg,
			TTL:          ttl,
			DedupeWindow: ttl,
			Now:          now,
		})
		if err != nil {
			return created, err
		}
		created += n
	}
	return created, nil
}

// EnqueueBlockedTask writes the blocked_task queue rows for one blocked
// transition of an issue. The event ref is the issue id, deduped over a short
// window so the several inbox items of one transition do not double-enqueue.
func EnqueueBlockedTask(ctx context.Context, db DBTX, cfg Config, workspaceID, issueID, title, content, urlPath string, allow func(ctx context.Context, userID string) (bool, error), now time.Time) (int, error) {
	if now.IsZero() {
		now = time.Now()
	}
	return Enqueue(ctx, db, EnqueueInput{
		WorkspaceID:    workspaceID,
		Event:          EventBlockedTask,
		EventRef:       "issue:" + issueID,
		Message:        Message{Title: title, Content: content, URLPath: urlPath},
		TTL:            cfg.TTLFor(EventBlockedTask),
		DedupeWindow:   blockedDedupeWindow,
		AllowRecipient: allow,
		Now:            now,
	})
}

// QueueRow is one claimed pending queue row.
type QueueRow struct {
	ID            string
	WorkspaceID   string
	Event         string
	EventRef      string
	RecipientKind string
	RecipientID   string
	Payload       Payload
	Attempts      int
	ExpiresAt     time.Time
}

// ProcessResult describes what the worker did with one queue row.
type ProcessResult struct {
	QueueID string
	Status  string // sent / failed / retrying / expired
	Code    string
	ErrMsg  string
}

// Worker consumes the queue: expire rows past their TTL and attempt the due
// ones through the sender. A claim moves next_attempt_at forward by Lease, so
// concurrent replicas skip each other's rows and a crashed worker's rows
// become due again.
type Worker struct {
	DB     DBTX
	Sender *Sender
	Now    func() time.Time
	Lease  time.Duration
	Batch  int
}

func (w *Worker) now() time.Time {
	if w.Now != nil {
		return w.Now()
	}
	return time.Now()
}

func (w *Worker) lease() time.Duration {
	if w.Lease > 0 {
		return w.Lease
	}
	return 2 * time.Minute
}

func (w *Worker) batch() int {
	if w.Batch > 0 {
		return w.Batch
	}
	return 50
}

// Once expires overdue rows and processes due rows. It returns how many rows
// were expired or attempted.
func (w *Worker) Once(ctx context.Context) (int, error) {
	now := w.now()
	expired, err := w.expire(ctx, now)
	if err != nil {
		return 0, err
	}
	rows, err := w.claim(ctx, now)
	if err != nil {
		return expired, err
	}
	processed := 0
	for _, row := range rows {
		if err := w.process(ctx, row, now); err != nil {
			slog.WarnContext(ctx, "weLink push row failed to process", "queue_id", row.ID, "error", err)
			continue
		}
		processed++
	}
	return expired + processed, nil
}

func (w *Worker) expire(ctx context.Context, now time.Time) (int, error) {
	tag, err := w.DB.Exec(ctx, `
		WITH due AS (
			UPDATE welink_push_queue
			SET status = 'expired', last_error = 'ttl_expired', updated_at = $1
			WHERE id IN (
				SELECT id FROM welink_push_queue
				WHERE status = 'pending' AND expires_at <= $1
				ORDER BY expires_at
				LIMIT $2
				FOR UPDATE SKIP LOCKED
			)
			RETURNING id, workspace_id, event, recipient_id, recipient_kind, attempts
		)
		INSERT INTO welink_delivery_log (
			queue_id, workspace_id, event, recipient_id, recipient_kind,
			status, err_msg, attempts, created_at
		)
		SELECT id, workspace_id, event, recipient_id, recipient_kind,
		       'expired', 'TTL 已过期，不再补发', attempts, $1
		FROM due`, now, w.batch())
	if err != nil {
		return 0, err
	}
	return int(tag.RowsAffected()), nil
}

func (w *Worker) claim(ctx context.Context, now time.Time) ([]QueueRow, error) {
	lease := w.lease()
	rows, err := w.DB.Query(ctx, `
		UPDATE welink_push_queue
		SET next_attempt_at = $1 + make_interval(secs => $2), updated_at = $1
		WHERE id IN (
			SELECT id FROM welink_push_queue
			WHERE status = 'pending' AND next_attempt_at <= $1 AND expires_at > $1
			ORDER BY next_attempt_at
			LIMIT $3
			FOR UPDATE SKIP LOCKED
		)
		RETURNING id::text, workspace_id::text, event, event_ref, recipient_kind, recipient_id, payload, attempts, expires_at`,
		now, lease.Seconds(), w.batch())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []QueueRow
	for rows.Next() {
		var row QueueRow
		var rawPayload []byte
		if err := rows.Scan(&row.ID, &row.WorkspaceID, &row.Event, &row.EventRef, &row.RecipientKind, &row.RecipientID, &rawPayload, &row.Attempts, &row.ExpiresAt); err != nil {
			return nil, err
		}
		if len(rawPayload) > 0 {
			_ = json.Unmarshal(rawPayload, &row.Payload)
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

func (w *Worker) process(ctx context.Context, row QueueRow, now time.Time) error {
	if row.RecipientKind != RecipientKindDM {
		return w.recordFailed(ctx, row, now, "unsupported_kind", "group channel is not configured", 0)
	}
	welinkUserID, err := w.resolveWelinkUser(ctx, row.RecipientID)
	if err != nil {
		return err
	}
	if welinkUserID == "" {
		return w.recordFailed(ctx, row, now, "unbound", "接收人尚未绑定 WeLink", 0)
	}
	result := w.Sender.SendNotificationCenter(ctx, welinkUserID, row.Payload.Message())
	attempts := row.Attempts + 1
	switch result.Class {
	case ClassSuccess:
		if err := w.recordSent(ctx, row, now, result, attempts); err != nil {
			return err
		}
		return nil
	case ClassNotFollowed:
		if err := w.markNeedsFollow(ctx, row.RecipientID, now); err != nil {
			return err
		}
		return w.recordFailed(ctx, row, now, result.Code, result.ErrMsg, attempts)
	case ClassFailed:
		return w.recordFailed(ctx, row, now, result.Code, result.ErrMsg, attempts)
	default: // ClassRetry
		if attempts >= w.Sender.Config().MaxAttempts {
			return w.recordFailed(ctx, row, now, result.Code, result.ErrMsg, attempts)
		}
		delay := Backoff(attempts, w.Sender.Config().BackoffBase, w.Sender.Config().BackoffMax)
		next := now.Add(delay)
		if !next.Before(row.ExpiresAt) {
			return w.recordExpired(ctx, row, now, result.Code, result.ErrMsg, attempts)
		}
		return w.recordRetry(ctx, row, now, next, result, attempts)
	}
}

func (w *Worker) resolveWelinkUser(ctx context.Context, userID string) (string, error) {
	var welinkUserID *string
	err := w.DB.QueryRow(ctx, `
		SELECT welink_user_id FROM welink_user_binding WHERE user_id = $1`, userID).Scan(&welinkUserID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if welinkUserID == nil {
		return "", nil
	}
	return strings.TrimSpace(*welinkUserID), nil
}

func (w *Worker) markNeedsFollow(ctx context.Context, userID string, now time.Time) error {
	_, err := w.DB.Exec(ctx, `
		UPDATE welink_user_binding
		SET status = 'needs_follow', updated_at = $2
		WHERE user_id = $1`, userID, now)
	return err
}

func (w *Worker) recordSent(ctx context.Context, row QueueRow, now time.Time, result Result, attempts int) error {
	if _, err := w.DB.Exec(ctx, `
		UPDATE welink_push_queue
		SET status = 'sent', attempts = $2, last_error = NULL, updated_at = $3
		WHERE id = $1`, row.ID, attempts, now); err != nil {
		return err
	}
	_, err := w.DB.Exec(ctx, `
		INSERT INTO welink_delivery_log (
			queue_id, workspace_id, event, recipient_id, recipient_kind,
			status, code, attempts, delivered_at, created_at
		) VALUES ($1, $2, $3, $4, $5, 'sent', $6, $7, $8, $8)`,
		row.ID, row.WorkspaceID, row.Event, row.RecipientID, row.RecipientKind, result.Code, attempts, now)
	return err
}

func (w *Worker) recordFailed(ctx context.Context, row QueueRow, now time.Time, code, errMsg string, attempts int) error {
	if attempts == 0 {
		attempts = row.Attempts
	}
	if _, err := w.DB.Exec(ctx, `
		UPDATE welink_push_queue
		SET status = 'failed', attempts = $2, last_error = $3, updated_at = $4
		WHERE id = $1`, row.ID, attempts, errMsg, now); err != nil {
		return err
	}
	_, err := w.DB.Exec(ctx, `
		INSERT INTO welink_delivery_log (
			queue_id, workspace_id, event, recipient_id, recipient_kind,
			status, code, err_msg, attempts, created_at
		) VALUES ($1, $2, $3, $4, $5, 'failed', $6, $7, $8, $9)`,
		row.ID, row.WorkspaceID, row.Event, row.RecipientID, row.RecipientKind, code, errMsg, attempts, now)
	return err
}

func (w *Worker) recordExpired(ctx context.Context, row QueueRow, now time.Time, code, errMsg string, attempts int) error {
	if _, err := w.DB.Exec(ctx, `
		UPDATE welink_push_queue
		SET status = 'expired', attempts = $2, last_error = $3, updated_at = $4
		WHERE id = $1`, row.ID, attempts, errMsg, now); err != nil {
		return err
	}
	_, err := w.DB.Exec(ctx, `
		INSERT INTO welink_delivery_log (
			queue_id, workspace_id, event, recipient_id, recipient_kind,
			status, code, err_msg, attempts, created_at
		) VALUES ($1, $2, $3, $4, $5, 'expired', $6, $7, $8, $9)`,
		row.ID, row.WorkspaceID, row.Event, row.RecipientID, row.RecipientKind, code, errMsg, attempts, now)
	return err
}

func (w *Worker) recordRetry(ctx context.Context, row QueueRow, now, next time.Time, result Result, attempts int) error {
	if _, err := w.DB.Exec(ctx, `
		UPDATE welink_push_queue
		SET status = 'pending', attempts = $2, next_attempt_at = $3, last_error = $4, updated_at = $5
		WHERE id = $1`, row.ID, attempts, next, result.ErrMsg, now); err != nil {
		return err
	}
	_, err := w.DB.Exec(ctx, `
		INSERT INTO welink_delivery_log (
			queue_id, workspace_id, event, recipient_id, recipient_kind,
			status, code, err_msg, attempts, next_attempt_at, created_at
		) VALUES ($1, $2, $3, $4, $5, 'retrying', $6, $7, $8, $9, $10)`,
		row.ID, row.WorkspaceID, row.Event, row.RecipientID, row.RecipientKind, result.Code, result.ErrMsg, attempts, next, now)
	return err
}

// Run consumes the queue until ctx ends.
func (w *Worker) Run(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = 5 * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if _, err := w.Once(ctx); err != nil && ctx.Err() == nil {
				slog.WarnContext(ctx, "weLink push queue tick failed", "error", err)
			}
		}
	}
}
