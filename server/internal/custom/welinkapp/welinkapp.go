// Package welinkapp serves WeLink as a native Connected App (VTX-577): the
// agent-facing tools, the trusted-initiator and authorization rules, and the
// delivery view shared with the legacy MCP endpoint. The recipient is always
// the initiating member's own bound WeLink account; no tool argument chooses
// it. Credentials stay on the server and are never part of a tool result.
package welinkapp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/welinkmcp"
	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/util"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	sdk "github.com/multica-ai/multica/server/pkg/composio"
)

const (
	Slug     = "welink"
	Name     = "WeLink"
	Category = "productivity"

	ToolSend        = welinkmcp.ToolSendNotification
	ToolGetDelivery = welinkmcp.ToolGetDelivery

	ClassRead = "read"
	ClassSend = "send"

	PolicyAllow = "allow"
	PolicyBlock = "block"

	ModeMock = "mock"
	ModeReal = "real"
)

// TxStarter begins the transaction that keeps the recipient rate-limit lock
// and the enqueue atomic.
type TxStarter interface {
	Begin(ctx context.Context) (pgx.Tx, error)
}

// IssueRef is the issue a send links to.
type IssueRef struct {
	ID        string
	Number    int32
	ProjectID pgtype.UUID
}

// IssueResolver checks that a referenced issue belongs to the run's workspace
// and is visible to the initiating member, and builds its canonical link.
type IssueResolver interface {
	ResolveWeLinkIssue(ctx context.Context, workspaceID, userID, ref string) (IssueRef, bool, error)
	WeLinkIssueURL(ctx context.Context, workspaceID, issueID string, number int32) string
}

// Config wires the native app to the existing WeLink business services.
type Config struct {
	DB           welink.DBTX
	Tx           TxStarter
	Box          *secretbox.Box
	SenderConfig welink.Config
	SenderMode   func() string
	Issues       IssueResolver
	AppURL       string
}

// Service is the WeLink native app adapter.
type Service struct {
	cfg Config
}

// New builds the adapter.
func New(cfg Config) *Service { return &Service{cfg: cfg} }

// Enabled reports whether the native app is wired on this server.
func (s *Service) Enabled() bool { return s != nil && s.cfg.DB != nil }

// SenderMode reports the configured upstream gate: mock, real or disabled.
func (s *Service) SenderMode() string {
	if s == nil {
		return "disabled"
	}
	if s.cfg.SenderMode != nil {
		return s.cfg.SenderMode()
	}
	switch s.cfg.SenderConfig.UpstreamMode {
	case welink.ModeReal:
		return ModeReal
	case "", welink.ModeMock:
		return ModeMock
	default:
		return "disabled"
	}
}

// AccountStatus reports whether the member has a usable WeLink binding. It is
// a status only: a member without a binding is not_connected, and the call
// itself reports why it refused.
func (s *Service) AccountStatus(ctx context.Context, userID string) string {
	if s == nil || s.cfg.DB == nil || strings.TrimSpace(userID) == "" {
		return "not_connected"
	}
	binding, err := welink.LoadBinding(ctx, s.cfg.DB, userID)
	if err != nil || binding == nil || binding.Status == welink.BindingStatusUnbound || strings.TrimSpace(binding.WelinkUserID) == "" {
		return "not_connected"
	}
	return "connected"
}

// Tools returns the two tools the app exposes. The schema and strict argument
// parsing are shared with the legacy MCP endpoint so the two never drift.
func (s *Service) Tools() []sdk.Tool {
	defs := welinkmcp.ToolList()
	out := make([]sdk.Tool, 0, len(defs))
	for _, def := range defs {
		slug, _ := def["name"].(string)
		description, _ := def["description"].(string)
		schema, _ := def["inputSchema"].(map[string]any)
		out = append(out, sdk.Tool{
			Slug:            slug,
			Name:            toolName(slug),
			Description:     description,
			InputParameters: schema,
			Toolkit:         sdk.Toolkit{Slug: Slug, Name: Name},
		})
	}
	return out
}

// Tool returns one tool definition.
func (s *Service) Tool(slug string) (sdk.Tool, bool) {
	for _, tool := range s.Tools() {
		if tool.Slug == slug {
			return tool, true
		}
	}
	return sdk.Tool{}, false
}

func toolName(slug string) string {
	switch slug {
	case ToolSend:
		return "Send WeLink notification"
	case ToolGetDelivery:
		return "Get WeLink delivery"
	default:
		return slug
	}
}

// ClassForTool pins each WeLink tool to its action class: the query is read,
// the send is a write-family send.
func ClassForTool(slug string) string {
	if slug == ToolGetDelivery {
		return ClassRead
	}
	return ClassSend
}

// Decide is the WeLink authorization rule. It runs before the shared
// Connected Apps normalisation, because the legacy confirm values must not be
// silently promoted to an explicit send grant:
//   - read is allowed unless the account rule blocks it;
//   - send needs an explicit write grant and no legacy confirm value;
//   - a legacy confirm_writes level or confirm rule refuses send and asks the
//     person to re-authorize;
//   - read-only refuses send.
//
// Other apps keep their own Decide semantics.
func Decide(level, class, rule string) (policy, reason string) {
	if class == ClassRead {
		if rule == "block" {
			return PolicyBlock, "blocked"
		}
		return PolicyAllow, ""
	}
	switch rule {
	case "block":
		return PolicyBlock, "blocked"
	case "confirm":
		return PolicyBlock, "reauthorize"
	}
	switch level {
	case "read":
		return PolicyBlock, "read_only"
	case "write":
		return PolicyAllow, ""
	case "confirm_writes":
		return PolicyBlock, "reauthorize"
	default:
		return PolicyBlock, "reauthorize"
	}
}

// IsTrustedInitiator reports whether the run carries an authorizing human.
// rule_owner, owner_fallback and unattributed runs have no originator; their
// accountable user is audit metadata only and never lends authority. A
// trigger_owner run is authorized by the automation trigger's creator, and its
// recipient basis is reported so the result says the card goes to that person.
func IsTrustedInitiator(source, userID string) (ok bool, basis string) {
	if strings.TrimSpace(userID) == "" {
		return false, ""
	}
	switch strings.TrimSpace(source) {
	case "rule_owner", "owner_fallback", "unattributed":
		return false, ""
	case "trigger_owner":
		return true, "automation_trigger_creator"
	default:
		return true, "run_initiator"
	}
}

// CallInput is the trusted run context for one tool call.
type CallInput struct {
	WorkspaceID      string
	UserID           string
	AgentID          string
	TaskID           string
	OriginatorSource string
}

// Send queues one notification to the initiating member's own bound account.
// It returns the delivery view and the delivery id.
func (s *Service) Send(ctx context.Context, in CallInput, args welinkmcp.SendArgs) (map[string]any, string, error) {
	if s == nil || s.cfg.DB == nil {
		return nil, "", &welinkmcp.ToolError{Code: "welink_unavailable", Message: "WeLink delivery is not available on this server; nothing was queued."}
	}
	switch s.SenderMode() {
	case "disabled":
		return nil, "", &welinkmcp.ToolError{Code: "welink_unavailable", Message: "WeLink delivery is disabled on this server; nothing was queued."}
	case ModeReal:
		if s.cfg.Box == nil {
			return nil, "", &welinkmcp.ToolError{Code: "welink_not_configured", Message: "WeLink app credentials are not configured; nothing was queued."}
		}
		inst, err := welink.LoadInstallation(ctx, s.cfg.DB, s.cfg.Box)
		if err != nil || inst == nil || inst.AppID == "" || inst.AppSecret == "" {
			return nil, "", &welinkmcp.ToolError{Code: "welink_not_configured", Message: "WeLink app credentials are not configured; nothing was queued."}
		}
	}
	if ok, _ := IsTrustedInitiator(in.OriginatorSource, in.UserID); !ok {
		return nil, "", &welinkmcp.ToolError{
			Code:    "initiator_unverified",
			Message: "This run has no trusted initiating member; nothing was queued. The card is never sent to the agent owner on the run's behalf.",
		}
	}
	binding, err := welink.LoadBinding(ctx, s.cfg.DB, in.UserID)
	if err != nil {
		return nil, "", err
	}
	if binding == nil || binding.Status == welink.BindingStatusUnbound || strings.TrimSpace(binding.WelinkUserID) == "" {
		return nil, "", &welinkmcp.ToolError{
			Code:    "welink_not_bound",
			Message: "The initiating member has not bound a WeLink account. Ask them to bind it in Multica (Apps → WeLink); nothing was queued.",
		}
	}
	urlPath := ""
	if args.Issue != "" {
		if s.cfg.Issues == nil {
			return nil, "", &welinkmcp.ToolError{Code: "issue_not_accessible", Message: "Issue references are not available on this server; nothing was queued."}
		}
		issue, ok, err := s.cfg.Issues.ResolveWeLinkIssue(ctx, in.WorkspaceID, in.UserID, args.Issue)
		if err != nil {
			return nil, "", err
		}
		if !ok {
			return nil, "", &welinkmcp.ToolError{
				Code:    "issue_not_accessible",
				Message: "The referenced issue was not found in this workspace or is not visible to the initiating member; nothing was queued.",
			}
		}
		urlPath = s.cfg.Issues.WeLinkIssueURL(ctx, in.WorkspaceID, issue.ID, issue.Number)
	}
	key := args.IdempotencyKey
	if key == "" {
		key = defaultKey(in.TaskID, args)
	}
	enqueue := func(db welink.DBTX) (welink.AgentNotificationResult, error) {
		return welink.EnqueueAgentNotification(ctx, db, s.cfg.SenderConfig, welink.AgentNotificationInput{
			WorkspaceID:     in.WorkspaceID,
			RecipientUserID: in.UserID,
			AgentID:         in.AgentID,
			TaskID:          in.TaskID,
			IdempotencyKey:  key,
			Message:         welink.Message{Title: args.Title, Content: args.Content, URLPath: urlPath},
		})
	}
	var result welink.AgentNotificationResult
	if s.cfg.Tx != nil {
		tx, err := s.cfg.Tx.Begin(ctx)
		if err != nil {
			return nil, "", err
		}
		defer tx.Rollback(ctx)
		result, err = enqueue(tx)
		if err != nil {
			return nil, "", mapEnqueueError(err)
		}
		if err := tx.Commit(ctx); err != nil {
			return nil, "", err
		}
	} else {
		var err error
		result, err = enqueue(s.cfg.DB)
		if err != nil {
			return nil, "", mapEnqueueError(err)
		}
	}
	view := map[string]any{"delivery_id": result.ID, "status": DeliveryStatus(result.Status, 0, "", "")}
	if row, err := welink.GetAgentNotification(ctx, s.cfg.DB, in.WorkspaceID, in.UserID, result.ID); err == nil && row != nil {
		view = DeliveryView(row)
	}
	view["duplicate"] = result.Duplicate
	_, basis := IsTrustedInitiator(in.OriginatorSource, in.UserID)
	view["recipient_basis"] = basis
	if basis == "automation_trigger_creator" {
		view["note"] = "Recipient is the automation trigger creator; the card is sent to that person's own WeLink account."
	}
	return view, result.ID, nil
}

// Get reads one delivery owned by the initiating member in the run's workspace.
func (s *Service) Get(ctx context.Context, in CallInput, deliveryID string) (map[string]any, error) {
	if s == nil || s.cfg.DB == nil {
		return nil, &welinkmcp.ToolError{Code: "welink_unavailable", Message: "WeLink delivery is not available on this server."}
	}
	if ok, _ := IsTrustedInitiator(in.OriginatorSource, in.UserID); !ok {
		return nil, &welinkmcp.ToolError{
			Code:    "initiator_unverified",
			Message: "This run has no trusted initiating member; the delivery cannot be queried for them.",
		}
	}
	binding, err := welink.LoadBinding(ctx, s.cfg.DB, in.UserID)
	if err != nil {
		return nil, err
	}
	if binding == nil || binding.Status == welink.BindingStatusUnbound || strings.TrimSpace(binding.WelinkUserID) == "" {
		return nil, &welinkmcp.ToolError{
			Code:    "welink_not_bound",
			Message: "The initiating member has not bound a WeLink account. Ask them to bind it in Multica (Apps → WeLink).",
		}
	}
	if _, err := util.ParseUUID(deliveryID); err != nil {
		return nil, &welinkmcp.ToolError{Code: "invalid_arguments", Message: "delivery_id must be a UUID returned by welink_send_notification."}
	}
	row, err := welink.GetAgentNotification(ctx, s.cfg.DB, in.WorkspaceID, in.UserID, deliveryID)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, &welinkmcp.ToolError{Code: "delivery_not_found", Message: "No delivery with this id belongs to the initiating member in this workspace."}
	}
	return DeliveryView(row), nil
}

func mapEnqueueError(err error) error {
	if errors.Is(err, welink.ErrAgentNotificationRateLimited) {
		return &welinkmcp.ToolError{Code: "rate_limited", Message: "Too many notifications were sent to this member in the last minute; retry shortly."}
	}
	return err
}

func defaultKey(taskID string, args welinkmcp.SendArgs) string {
	sum := sha256.Sum256([]byte(taskID + "\x00" + args.Issue + "\x00" + args.Title + "\x00" + args.Content))
	return "run:" + hex.EncodeToString(sum[:20])
}

func normalizeMode(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case ModeMock:
		return ModeMock
	case ModeReal:
		return ModeReal
	default:
		return ""
	}
}

// DeliveryStatus maps a queue row and its recorded upstream mode to the
// agent-facing lifecycle. accepted means the real WeLink upstream accepted the
// message (not read); simulated means the mock upstream recorded it locally;
// sent_unknown is a sent row whose mode predates persisted mode recording.
func DeliveryStatus(status string, attempts int, lastError, mode string) string {
	switch status {
	case welink.QueueStatusPending:
		if attempts > 0 || strings.TrimSpace(lastError) != "" {
			return "retrying"
		}
		return "queued"
	case welink.QueueStatusSent:
		switch normalizeMode(mode) {
		case ModeMock:
			return "simulated"
		case ModeReal:
			return "accepted"
		default:
			return "sent_unknown"
		}
	case welink.QueueStatusFailed:
		return "failed"
	case welink.QueueStatusExpired:
		return "expired"
	default:
		return "unknown"
	}
}

// Reason returns a sanitized reason for a non-accepted delivery. Raw upstream
// error text is never returned: it may carry URLs or internal detail.
func Reason(status, code string) (reason, safeCode string) {
	safe := safeCodeOf(code)
	switch status {
	case welink.QueueStatusPending:
		if safe == "48503" {
			return "WeLink frequency limit; retry scheduled", safe
		}
		return "upstream temporarily unavailable; retry scheduled", safe
	case welink.QueueStatusSent:
		return "", ""
	case welink.QueueStatusExpired:
		return "delivery expired before WeLink accepted it", safe
	case welink.QueueStatusFailed:
		switch safe {
		case "51019", "not_followed":
			return "recipient has not followed the WeLink app", safe
		case "unbound":
			return "recipient has not bound a WeLink account", safe
		case "":
			return "WeLink refused the message", ""
		default:
			return "WeLink refused the message", safe
		}
	}
	return "", ""
}

func safeCodeOf(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 24 {
		return ""
	}
	for _, r := range raw {
		if (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') && (r < '0' || r > '9') && r != '_' && r != '-' {
			return ""
		}
	}
	return raw
}

// DeliveryView is the tool-facing view of one delivery. It never includes the
// message body or credentials.
func DeliveryView(row *welink.AgentDelivery) map[string]any {
	mode := normalizeMode(row.Mode)
	status := DeliveryStatus(row.Status, row.Attempts, row.LastError, mode)
	modeLabel := "unknown"
	if mode != "" {
		modeLabel = mode
	}
	out := map[string]any{
		"delivery_id":   row.ID,
		"status":        status,
		"upstream_mode": modeLabel,
		"simulated":     mode == ModeMock,
		"attempts":      row.Attempts,
		"created_at":    row.CreatedAt.UTC().Format(time.RFC3339),
		"updated_at":    row.UpdatedAt.UTC().Format(time.RFC3339),
	}
	if reason, code := Reason(row.Status, row.Code); reason != "" &&
		!(row.Status == welink.QueueStatusPending && row.Attempts == 0 && strings.TrimSpace(row.LastError) == "") {
		out["reason"] = reason
		if code != "" {
			out["reason_code"] = code
		}
	}
	if row.DeliveredAt != nil {
		switch mode {
		case ModeMock:
			out["simulated_at"] = row.DeliveredAt.UTC().Format(time.RFC3339)
		case ModeReal:
			out["accepted_at"] = row.DeliveredAt.UTC().Format(time.RFC3339)
		}
	}
	if row.NextAttemptAt != nil && row.Status == welink.QueueStatusPending {
		out["next_attempt_at"] = row.NextAttemptAt.UTC().Format(time.RFC3339)
	}
	if row.Status == welink.QueueStatusSent {
		switch mode {
		case ModeMock:
			out["note"] = "Mock upstream: the card was recorded locally and was not sent to WeLink."
		case "":
			out["note"] = "The upstream mode was not recorded for this delivery; cannot tell whether it was simulated or accepted."
		}
	}
	return out
}

// CallDelivery is the delivery summary attached to an app_tool_call in the
// task's Apps section.
type CallDelivery struct {
	DeliveryID    string
	Status        string
	UpstreamMode  string
	Attempts      int
	DeliveredAt   *time.Time
	NextAttemptAt *time.Time
	Reason        string
	ReasonCode    string
}

// LookupCallDeliveries joins a set of app_tool_call ids to their WeLink
// deliveries through the custom relation table.
func LookupCallDeliveries(ctx context.Context, db welink.DBTX, workspaceID string, callIDs []string) (map[string]CallDelivery, error) {
	out := map[string]CallDelivery{}
	if db == nil || len(callIDs) == 0 {
		return out, nil
	}
	rows, err := db.Query(ctx, `
		SELECT l.app_tool_call_id::text, l.delivery_id::text, q.status, q.attempts, COALESCE(q.last_error, ''),
		       COALESCE(lg.code, ''), COALESCE(lg.upstream_mode, q.upstream_mode, ''),
		       lg.delivered_at, q.next_attempt_at
		FROM welink_app_call_delivery l
		JOIN welink_push_queue q ON q.id = l.delivery_id AND q.workspace_id = l.workspace_id
		LEFT JOIN LATERAL (
			SELECT code, delivered_at, upstream_mode
			FROM welink_delivery_log dl
			WHERE dl.queue_id = q.id
			ORDER BY dl.created_at DESC, dl.id DESC
			LIMIT 1
		) lg ON true
		WHERE l.workspace_id = $1 AND l.app_tool_call_id::text = ANY($2::text[])`,
		workspaceID, callIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var callID string
		var item CallDelivery
		var lastError, code, mode string
		var deliveredAt, nextAt *time.Time
		if err := rows.Scan(&callID, &item.DeliveryID, &item.Status, &item.Attempts, &lastError, &code, &mode, &deliveredAt, &nextAt); err != nil {
			return nil, err
		}
		item.UpstreamMode = "unknown"
		if m := normalizeMode(mode); m != "" {
			item.UpstreamMode = m
		}
		item.Reason, item.ReasonCode = Reason(item.Status, code)
		if item.Status == welink.QueueStatusPending && strings.TrimSpace(lastError) == "" && item.Attempts == 0 {
			item.Reason, item.ReasonCode = "", ""
		}
		item.Status = DeliveryStatus(item.Status, item.Attempts, lastError, mode)
		item.DeliveredAt = deliveredAt
		item.NextAttemptAt = nextAt
		out[callID] = item
	}
	return out, rows.Err()
}
