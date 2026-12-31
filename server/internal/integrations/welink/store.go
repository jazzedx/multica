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

// upstreamModeOf returns the mode a queue row was created under, or nil when
// the sender is disabled and no mode was chosen. An empty mode defaults to
// mock, matching Config.withDefaults and the handler's sender-mode default.
func upstreamModeOf(cfg Config) any {
	switch cfg.UpstreamMode {
	case ModeReal:
		return string(ModeReal)
	case "", ModeMock:
		return string(ModeMock)
	default:
		return nil
	}
}

// Workspace names the workspace an event belongs to. Name fills the
// template's {工作区}; when empty Enqueue loads it from the workspace row.
type Workspace struct {
	ID   string
	Name string
}

// EventInput describes one event occurrence for the generic enqueue path.
// Fields carries the event's structured values: they feed both the policy's
// condition schema and the event's notification template. Message optionally
// overrides the template-rendered card.
type EventInput struct {
	Event    string
	EventRef string
	Fields   map[string]string
	Message  *Message
	URLPath  string
	TTL      time.Duration
	// AllowRecipient optionally filters the policy's recipients right before
	// enqueueing (for example, a member without access to a private project).
	AllowRecipient func(ctx context.Context, userID string) (bool, error)
	Now            time.Time
}

// Enqueue writes the queue rows for one event occurrence and returns how many
// were created. It is generic: the event's catalog definition supplies the
// condition schema and the template, the workspace's enabled policies for the
// event are tried in sort_order (the first matching condition wins), their
// recipient groups expand into members, and one queue row per recipient is
// written with the policy's dedupe window. The mock sender is inert, so this
// only stores rows; nothing leaves the process.
func Enqueue(ctx context.Context, db DBTX, cfg Config, ws Workspace, in EventInput) (int, error) {
	if in.Now.IsZero() {
		in.Now = time.Now()
	}
	def, ok := LookupEvent(in.Event)
	if !ok {
		return 0, fmt.Errorf("weLink queue: unknown event %q", in.Event)
	}
	// A workspace can override the catalog template copy.
	if overridden, err := loadWorkspaceTemplate(ctx, db, ws.ID, def); err != nil {
		return 0, err
	} else {
		def = overridden
	}
	if ws.ID == "" {
		return 0, errors.New("weLink queue: workspace id is required")
	}
	if ws.Name == "" {
		var name string
		if err := db.QueryRow(ctx, `SELECT name FROM workspace WHERE id = $1`, ws.ID).Scan(&name); err == nil {
			ws.Name = name
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return 0, err
		}
	}

	rows, err := db.Query(ctx, `
		SELECT id::text, condition, min_level, frequency, recipient_group_ids, recipient_ids
		FROM welink_notify_policy
		WHERE workspace_id = $1 AND event = $2 AND enabled = true
		ORDER BY sort_order ASC, created_at ASC, id ASC`, ws.ID, in.Event)
	if err != nil {
		return 0, err
	}
	type policyRow struct {
		id        string
		condition Condition
		frequency Frequency
		groupIDs  []string
		legacyIDs []string
	}
	var policies []policyRow
	for rows.Next() {
		var row policyRow
		var rawCondition, rawFrequency, rawGroups, rawRecipients []byte
		var minLevel *string
		if err := rows.Scan(&row.id, &rawCondition, &minLevel, &rawFrequency, &rawGroups, &rawRecipients); err != nil {
			rows.Close()
			return 0, err
		}
		cond, err := ParseCondition(rawCondition)
		if err != nil {
			rows.Close()
			return 0, err
		}
		// Legacy rows written before VTX-521 carry min_level instead of a
		// condition: translate it against the event's schema.
		if len(cond) == 0 && minLevel != nil && strings.TrimSpace(*minLevel) != "" {
			if def.Event == EventOpsAlert {
				cond = Condition{"level": {Op: ConditionOpGte, Val: strings.TrimSpace(*minLevel)}}
			}
		}
		freq, err := ParseFrequency(rawFrequency)
		if err != nil {
			rows.Close()
			return 0, err
		}
		row.condition = cond
		row.frequency = freq
		row.groupIDs = decodeStringArray(rawGroups)
		row.legacyIDs = decodeStringArray(rawRecipients)
		policies = append(policies, row)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, err
	}
	rows.Close()

	var matched *policyRow
	for i := range policies {
		if EvaluateCondition(def, policies[i].condition, in.Fields) {
			matched = &policies[i]
			break
		}
	}
	if matched == nil {
		return 0, nil
	}

	recipients, err := expandPolicyRecipients(ctx, db, ws.ID, matched.groupIDs, matched.legacyIDs)
	if err != nil {
		return 0, err
	}
	if len(recipients) == 0 {
		return 0, nil
	}

	fields := make(map[string]string, len(in.Fields)+2)
	for k, v := range in.Fields {
		fields[k] = v
	}
	if _, ok := fields["工作区"]; !ok {
		fields["工作区"] = ws.Name
	}
	if in.URLPath != "" {
		if _, ok := fields["站点"]; !ok {
			fields["站点"] = BaseURLFromLink(in.URLPath)
		}
	}
	var msg Message
	if in.Message != nil {
		msg = *in.Message
	} else {
		msg = RenderTemplate(def, fields)
	}
	if msg.URLPath == "" {
		msg.URLPath = in.URLPath
	}
	payload, err := json.Marshal(msg.Payload(strings.TrimSpace(in.Fields["level"])))
	if err != nil {
		return 0, err
	}

	freq, err := NormalizeFrequency(in.Event, matched.frequency)
	if err != nil {
		return 0, err
	}
	cutoff, _, err := freq.DedupeCutoff(in.Now)
	if err != nil {
		return 0, err
	}
	ttl := in.TTL
	if ttl <= 0 {
		ttl = cfg.TTLFor(in.Event)
	}
	expiresAt := in.Now.Add(ttl)

	created := 0
	for _, recipient := range recipients {
		recipientID := strings.TrimSpace(recipient.ID)
		if recipientID == "" {
			continue
		}
		kind := recipient.Kind
		if kind == "" {
			kind = RecipientKindDM
		}
		if kind == RecipientKindDM && in.AllowRecipient != nil {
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
				payload, status, next_attempt_at, expires_at, upstream_mode, created_at, updated_at
			)
			SELECT $1, $2, $3, $4, $5, $6, $7::jsonb, 'pending', $8, $9, $11, $8, $8
			WHERE NOT EXISTS (
				SELECT 1 FROM welink_push_queue
				WHERE workspace_id = $1 AND event = $2 AND event_ref = $3 AND recipient_kind = $5 AND recipient_id = $6
				  AND created_at > $10
			)`,
			ws.ID, in.Event, in.EventRef, matched.id, kind, recipientID,
			string(payload), in.Now, expiresAt, cutoff, upstreamModeOf(cfg))
		if err != nil {
			return created, err
		}
		created += int(tag.RowsAffected())
	}
	return created, nil
}

func decodeStringArray(raw []byte) []string {
	out := []string{}
	if len(raw) == 0 {
		return out
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return []string{}
	}
	return out
}

// expandPolicyRecipients resolves a policy's recipient groups into delivery
// targets: a group robot for a group with a webhook, its members as dm
// recipients otherwise. Legacy rows written before recipient groups carry a
// flat recipient_ids list; it is used only when no group is configured.
func expandPolicyRecipients(ctx context.Context, db DBTX, workspaceID string, groupIDs, legacyIDs []string) ([]Recipient, error) {
	if len(groupIDs) == 0 {
		out := make([]Recipient, 0, len(legacyIDs))
		for _, id := range legacyIDs {
			out = append(out, Recipient{Kind: RecipientKindDM, ID: id})
		}
		return out, nil
	}
	rows, err := db.Query(ctx, `
		SELECT group_id::text, name, member_ids, webhook_url
		FROM welink_notify_group
		WHERE workspace_id = $1 AND group_id::text = ANY($2::text[])`, workspaceID, groupIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	groups := []Group{}
	for rows.Next() {
		var group Group
		var rawMembers []byte
		if err := rows.Scan(&group.ID, &group.Name, &rawMembers, &group.WebhookURL); err != nil {
			return nil, err
		}
		group.MemberIDs = decodeStringArray(rawMembers)
		groups = append(groups, group)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return ExpandGroupRecipients(groups, groupIDs), nil
}

// EnqueueOpsSample evaluates one server sample against the ops alert rules and
// enqueues an ops_alert per alert that matches the workspace policy. Each
// alert dedupes by the policy's frequency, so the 60-second sampler does not
// re-notify about the same condition every minute.
// loadWorkspaceTemplate applies a workspace's saved template override to the
// catalog definition. Whether the event sends at all is decided by the policy
// rows' enabled state, not by the template.
func loadWorkspaceTemplate(ctx context.Context, db DBTX, workspaceID string, def EventDefinition) (EventDefinition, error) {
	if workspaceID == "" {
		return def, nil
	}
	var title string
	var rawBody []byte
	err := db.QueryRow(ctx, `
		SELECT title, body FROM welink_notify_template
		WHERE workspace_id = $1 AND event = $2`, workspaceID, def.Event).Scan(&title, &rawBody)
	if errors.Is(err, pgx.ErrNoRows) {
		return def, nil
	}
	if err != nil {
		return def, err
	}
	if strings.TrimSpace(title) != "" {
		def.Template.Title = title
	}
	if len(rawBody) > 0 {
		var body []string
		if err := json.Unmarshal(rawBody, &body); err != nil {
			return def, fmt.Errorf("weLink template: %w", err)
		}
		if len(body) > 0 {
			def.Template.Body = body
		}
	}
	return def, nil
}

func EnqueueOpsSample(ctx context.Context, db DBTX, cfg Config, ws Workspace, serverID, serverName string, sample serverconn.Sample, urlPath string, now time.Time) (int, error) {
	if now.IsZero() {
		now = time.Now()
	}
	ttl := cfg.TTLFor(EventOpsAlert)
	created := 0
	for _, alert := range EvaluateSample(serverName, sample) {
		detail := alert.Content
		if alert.Level == LevelCritical && !cfg.StrongReminder {
			detail = detail + "\n" + criticalFallbackNote
		}
		n, err := Enqueue(ctx, db, cfg, ws, EventInput{
			Event:    EventOpsAlert,
			EventRef: "server:" + serverID + ":" + alert.Key,
			Fields: map[string]string{
				"level": alert.Level,
				"场景":    OpsBoardScene,
				"对象":    serverName,
				"告警项":   alert.Title,
				"明细":    detail,
				"站点":    BaseURLFromLink(urlPath),
			},
			URLPath: urlPath,
			TTL:     ttl,
			Now:     now,
		})
		if err != nil {
			return created, err
		}
		created += n
	}
	return created, nil
}

// EnqueueBlockedTask writes the blocked_task queue rows for one blocked
// transition of an issue. The event ref is the issue id; the policy's
// frequency decides whether a repeat is suppressed.
func EnqueueBlockedTask(ctx context.Context, db DBTX, cfg Config, ws Workspace, issueID, identifier, title, urlPath string, allow func(ctx context.Context, userID string) (bool, error), now time.Time) (int, error) {
	if now.IsZero() {
		now = time.Now()
	}
	return Enqueue(ctx, db, cfg, ws, EventInput{
		Event:    EventBlockedTask,
		EventRef: "issue:" + issueID,
		Fields: map[string]string{
			"任务号": strings.TrimSpace(identifier),
			"标题":  strings.TrimSpace(title),
			"站点":  BaseURLFromLink(urlPath),
		},
		URLPath:        urlPath,
		TTL:            cfg.TTLFor(EventBlockedTask),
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
	switch row.RecipientKind {
	case RecipientKindDM:
		return w.processDM(ctx, row, now)
	case RecipientKindGroup:
		return w.processGroup(ctx, row, now)
	default:
		return w.recordFailed(ctx, row, now, "unsupported_kind", "unsupported recipient kind", 0)
	}
}

func (w *Worker) processDM(ctx context.Context, row QueueRow, now time.Time) error {
	welinkUserID, err := w.resolveWelinkUser(ctx, row.RecipientID)
	if err != nil {
		return err
	}
	if welinkUserID == "" {
		return w.recordFailed(ctx, row, now, "unbound", "接收人尚未绑定 WeLink", 0)
	}
	result := w.Sender.SendNotificationCenter(ctx, welinkUserID, row.Payload.Message())
	attempts := row.Attempts + 1
	if result.Class == ClassNotFollowed {
		if err := w.markNeedsFollow(ctx, row.RecipientID, now); err != nil {
			return err
		}
	}
	return w.applyResult(ctx, row, now, result, attempts)
}

// processGroup delivers one queue row to a recipient group's WeLink group
// robot webhook. The webhook URL and the accounts to @ are read at send time
// so editing the group takes effect without re-enqueueing.
func (w *Worker) processGroup(ctx context.Context, row QueueRow, now time.Time) error {
	webhookURL, atAccounts, err := w.resolveGroupRobot(ctx, row.WorkspaceID, row.RecipientID)
	if err != nil {
		return err
	}
	if strings.TrimSpace(webhookURL) == "" {
		return w.recordFailed(ctx, row, now, "webhook_missing", "接收组未配置群机器人 Webhook", 0)
	}
	token, err := ParseWebhookURL(webhookURL)
	if err != nil {
		return w.recordFailed(ctx, row, now, "webhook_invalid", err.Error(), 0)
	}
	result := w.Sender.SendWebhook(ctx, token, row.Payload.Message(), atAccounts)
	return w.applyResult(ctx, row, now, result, row.Attempts+1)
}

// applyResult maps one send attempt onto the queue row and delivery log.
func (w *Worker) applyResult(ctx context.Context, row QueueRow, now time.Time, result Result, attempts int) error {
	switch result.Class {
	case ClassSuccess:
		return w.recordSent(ctx, row, now, result, attempts)
	case ClassFailed, ClassNotFollowed:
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

func (w *Worker) resolveGroupRobot(ctx context.Context, workspaceID, groupID string) (string, []string, error) {
	var webhookURL string
	var rawAt []byte
	err := w.DB.QueryRow(ctx, `
		SELECT webhook_url, at_accounts FROM welink_notify_group
		WHERE workspace_id = $1 AND group_id::text = $2`, workspaceID, groupID).Scan(&webhookURL, &rawAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, nil
	}
	if err != nil {
		return "", nil, err
	}
	return webhookURL, NormalizeAtAccounts(decodeStringArray(rawAt)), nil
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

func (w *Worker) upstreamMode() string {
	if w.Sender == nil {
		return ""
	}
	return string(w.Sender.Config().UpstreamMode)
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
			status, code, attempts, delivered_at, upstream_mode, created_at
		) VALUES ($1, $2, $3, $4, $5, 'sent', $6, $7, $8, $9, $8)`,
		row.ID, row.WorkspaceID, row.Event, row.RecipientID, row.RecipientKind, result.Code, attempts, now, w.upstreamMode())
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
			status, code, err_msg, attempts, upstream_mode, created_at
		) VALUES ($1, $2, $3, $4, $5, 'failed', $6, $7, $8, $9, $10)`,
		row.ID, row.WorkspaceID, row.Event, row.RecipientID, row.RecipientKind, code, errMsg, attempts, w.upstreamMode(), now)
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
			status, code, err_msg, attempts, upstream_mode, created_at
		) VALUES ($1, $2, $3, $4, $5, 'expired', $6, $7, $8, $9, $10)`,
		row.ID, row.WorkspaceID, row.Event, row.RecipientID, row.RecipientKind, code, errMsg, attempts, w.upstreamMode(), now)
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
			status, code, err_msg, attempts, next_attempt_at, upstream_mode, created_at
		) VALUES ($1, $2, $3, $4, $5, 'retrying', $6, $7, $8, $9, $10, $11)`,
		row.ID, row.WorkspaceID, row.Event, row.RecipientID, row.RecipientKind, result.Code, result.ErrMsg, attempts, next, w.upstreamMode(), now)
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

// AgentNotificationRatePerMinute bounds how many agent-authored cards one
// recipient can receive in a sliding minute. Retries with the same idempotency
// key reuse their existing row and never count against the budget.
const AgentNotificationRatePerMinute = 20

// ErrAgentNotificationRateLimited is returned when one recipient exceeds the
// per-minute agent notification budget.
var ErrAgentNotificationRateLimited = errors.New("weLink agent notification rate limit reached")

// AgentNotificationInput describes one notification an agent run wants to send
// to its initiating member's own WeLink notification center. The recipient is
// always RecipientUserID (the trusted initiator); no caller-chosen recipient is
// accepted.
type AgentNotificationInput struct {
	WorkspaceID     string
	RecipientUserID string
	AgentID         string
	TaskID          string
	IdempotencyKey  string
	Message         Message
	TTL             time.Duration
	Now             time.Time
}

// AgentNotificationResult is the queue row created or reused for a send.
type AgentNotificationResult struct {
	ID        string
	Status    string
	Duplicate bool
}

// EnqueueAgentNotification writes one pending queue row for an agent-authored
// notification. The idempotency key is the dedupe reference: concurrent or
// repeated calls with the same key reuse the existing row and its delivery id.
func EnqueueAgentNotification(ctx context.Context, db DBTX, cfg Config, in AgentNotificationInput) (AgentNotificationResult, error) {
	if in.Now.IsZero() {
		in.Now = time.Now()
	}
	if strings.TrimSpace(in.WorkspaceID) == "" || strings.TrimSpace(in.RecipientUserID) == "" {
		return AgentNotificationResult{}, errors.New("weLink agent notification: workspace and recipient are required")
	}
	if strings.TrimSpace(in.AgentID) == "" || strings.TrimSpace(in.TaskID) == "" {
		return AgentNotificationResult{}, errors.New("weLink agent notification: agent and task are required")
	}
	key := strings.TrimSpace(in.IdempotencyKey)
	if key == "" {
		return AgentNotificationResult{}, errors.New("weLink agent notification: idempotency key is required")
	}
	msg := in.Message.Normalized()
	if msg.Title == "" || msg.Content == "" {
		return AgentNotificationResult{}, errors.New("weLink agent notification: title and content are required")
	}
	// Serialize this recipient's enqueue on a transaction-scoped advisory lock
	// so the rate-limit count and the insert are atomic across concurrent
	// requests with different idempotency keys. Callers should pass a pgx.Tx;
	// on a bare pool the lock still prevents deadlocks but only holds for the
	// statement.
	if _, err := db.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, in.WorkspaceID+":"+in.RecipientUserID); err != nil {
		return AgentNotificationResult{}, err
	}
	existing, err := findAgentNotification(ctx, db, in.WorkspaceID, key, in.RecipientUserID)
	if err != nil {
		return AgentNotificationResult{}, err
	}
	if existing != nil {
		existing.Duplicate = true
		return *existing, nil
	}
	var recent int
	if err := db.QueryRow(ctx, `
		SELECT count(*) FROM welink_push_queue
		WHERE workspace_id = $1 AND event = $2 AND recipient_kind = 'dm' AND recipient_id = $3
		  AND created_at > $4`, in.WorkspaceID, EventAgentNotification, in.RecipientUserID, in.Now.Add(-time.Minute)).Scan(&recent); err != nil {
		return AgentNotificationResult{}, err
	}
	if recent >= AgentNotificationRatePerMinute {
		return AgentNotificationResult{}, ErrAgentNotificationRateLimited
	}
	ttl := in.TTL
	if ttl <= 0 {
		ttl = cfg.TTLFor(EventAgentNotification)
	}
	payload, err := json.Marshal(msg.Payload(""))
	if err != nil {
		return AgentNotificationResult{}, err
	}
	var result AgentNotificationResult
	err = db.QueryRow(ctx, `
		INSERT INTO welink_push_queue (
			workspace_id, event, event_ref, recipient_kind, recipient_id,
			payload, status, next_attempt_at, expires_at,
			source, agent_id, task_id, initiator_user_id, idempotency_key, upstream_mode,
			created_at, updated_at
		) VALUES (
			$1, $2, $3, 'dm', $4::text,
			$5::jsonb, 'pending', $6, $7,
			'agent', $8::uuid, $9::uuid, $4::uuid, $3::text, $10,
			$6, $6
		)
		ON CONFLICT (workspace_id, event_ref, recipient_kind, recipient_id)
			WHERE event = 'agent_notification'
			DO NOTHING
		RETURNING id::text, status`,
		in.WorkspaceID, EventAgentNotification, key, in.RecipientUserID,
		string(payload), in.Now, in.Now.Add(ttl),
		in.AgentID, in.TaskID, upstreamModeOf(cfg)).Scan(&result.ID, &result.Status)
	if errors.Is(err, pgx.ErrNoRows) {
		existing, findErr := findAgentNotification(ctx, db, in.WorkspaceID, key, in.RecipientUserID)
		if findErr != nil {
			return AgentNotificationResult{}, findErr
		}
		if existing == nil {
			return AgentNotificationResult{}, errors.New("weLink agent notification: conflicting row disappeared")
		}
		existing.Duplicate = true
		return *existing, nil
	}
	if err != nil {
		return AgentNotificationResult{}, err
	}
	return result, nil
}

func findAgentNotification(ctx context.Context, db DBTX, workspaceID, key, recipientID string) (*AgentNotificationResult, error) {
	var result AgentNotificationResult
	err := db.QueryRow(ctx, `
		SELECT id::text, status FROM welink_push_queue
		WHERE workspace_id = $1 AND event = $2 AND event_ref = $3
		  AND recipient_kind = 'dm' AND recipient_id = $4
		ORDER BY created_at ASC, id ASC
		LIMIT 1`, workspaceID, EventAgentNotification, key, recipientID).Scan(&result.ID, &result.Status)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &result, nil
}

// AgentDelivery is one agent notification's current queue state plus the latest
// delivery-log result. It is scoped to the workspace and initiating member.
// Mode is the upstream mode recorded for this delivery (the latest attempt's
// mode, or the mode configured when it was queued); empty means unknown, for
// example a row written before the mode was persisted.
type AgentDelivery struct {
	ID            string
	Status        string
	Code          string
	LastError     string
	Mode          string
	Attempts      int
	NextAttemptAt *time.Time
	DeliveredAt   *time.Time
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

// GetAgentNotification reads one agent notification row for the initiating
// member. A row belonging to another member or workspace returns (nil, nil),
// so callers cannot tell whether a foreign delivery id exists.
func GetAgentNotification(ctx context.Context, db DBTX, workspaceID, initiatorUserID, deliveryID string) (*AgentDelivery, error) {
	var out AgentDelivery
	var nextAt, deliveredAt *time.Time
	err := db.QueryRow(ctx, `
		SELECT q.id::text, q.status, q.attempts, COALESCE(q.last_error, ''),
		       COALESCE(l.code, ''), COALESCE(l.upstream_mode, q.upstream_mode, ''),
		       q.next_attempt_at, l.delivered_at, q.created_at, q.updated_at
		FROM welink_push_queue q
		LEFT JOIN LATERAL (
			SELECT code, delivered_at, upstream_mode
			FROM welink_delivery_log dl
			WHERE dl.queue_id = q.id
			ORDER BY dl.created_at DESC, dl.id DESC
			LIMIT 1
		) l ON true
		WHERE q.id = $1 AND q.workspace_id = $2 AND q.event = $3
		  AND q.source = 'agent' AND q.initiator_user_id = $4`,
		deliveryID, workspaceID, EventAgentNotification, initiatorUserID).Scan(
		&out.ID, &out.Status, &out.Attempts, &out.LastError,
		&out.Code, &out.Mode, &nextAt, &deliveredAt, &out.CreatedAt, &out.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	out.NextAttemptAt = nextAt
	out.DeliveredAt = deliveredAt
	return &out, nil
}
