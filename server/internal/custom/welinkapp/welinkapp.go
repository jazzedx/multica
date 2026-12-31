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

// BindingState is the single interpretation of welink_user_binding shared by
// the account overview, the agent overlay, Send and Get.
type BindingState string

const (
	BindingBound       BindingState = "bound"
	BindingUnbound     BindingState = "unbound"
	BindingNeedsFollow BindingState = "needs_follow"
)

// BindingStateOf maps a stored binding row to the shared state.
func BindingStateOf(b *welink.UserBinding) BindingState {
	if b == nil {
		return BindingUnbound
	}
	if b.Status == welink.BindingStatusNeedsFollow {
		return BindingNeedsFollow
	}
	if b.Status != welink.BindingStatusBound || strings.TrimSpace(b.WelinkUserID) == "" {
		return BindingUnbound
	}
	return BindingBound
}

// AccountStatus reports whether the member has a usable WeLink binding. A
// needs_follow binding is reported separately so the page, the overlay and
// the tools never disagree about whether the account is connected.
func (s *Service) AccountStatus(ctx context.Context, userID string) string {
	if s == nil || s.cfg.DB == nil || strings.TrimSpace(userID) == "" {
		return "not_connected"
	}
	binding, err := welink.LoadBinding(ctx, s.cfg.DB, userID)
	if err != nil {
		return "not_connected"
	}
	switch BindingStateOf(binding) {
	case BindingBound:
		return "connected"
	case BindingNeedsFollow:
		return "needs_follow"
	default:
		return "not_connected"
	}
}

// requireBinding loads the member's binding and returns the shared refusal
// for the states that cannot act. allowNeedsFollow lets the read-only delivery
// query still inspect a failed delivery while Send refuses.
func (s *Service) requireBinding(ctx context.Context, userID string, allowNeedsFollow bool) (*welink.UserBinding, error) {
	binding, err := welink.LoadBinding(ctx, s.cfg.DB, userID)
	if err != nil {
		return nil, err
	}
	switch BindingStateOf(binding) {
	case BindingUnbound:
		return nil, &welinkmcp.ToolError{
			Code:    "welink_not_bound",
			Message: "The initiating member has not bound a WeLink account. Ask them to bind it in Multica (Apps → WeLink).",
		}
	case BindingNeedsFollow:
		if !allowNeedsFollow {
			return nil, &welinkmcp.ToolError{
				Code:    "welink_needs_follow",
				Message: "The initiating member's WeLink account was marked as not following the WeLink app after a previous delivery failed. Follow the WeLink app in WeLink or reconnect in Multica (Apps → WeLink), then try again; nothing was queued.",
			}
		}
	}
	return binding, nil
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

// IsTrustedInitiator reports whether an attribution source is one of the
// explicit live sources. Anything else — empty, unknown, rule_owner,
// owner_fallback, unattributed, backfill — fails closed. A trigger_owner run
// is authorized by the automation trigger's creator, and its recipient basis
// is reported so the result says the card goes to that person.
func IsTrustedInitiator(source, userID string) (ok bool, basis string) {
	if strings.TrimSpace(userID) == "" {
		return false, ""
	}
	switch strings.TrimSpace(source) {
	case "direct_human", "delegation", "comment_source":
		return true, "run_initiator"
	case "trigger_owner":
		return true, "automation_trigger_creator"
	default:
		return false, ""
	}
}

// VerifyInitiator re-reads the task row on every call and proves that its
// originator is still a workspace member and, for a trigger_owner run, that
// the originator still matches the trigger or wakeup that created it.
func (s *Service) VerifyInitiator(ctx context.Context, workspaceID, userID, taskID string) (bool, string, error) {
	if s == nil || s.cfg.DB == nil {
		return false, "", nil
	}
	if strings.TrimSpace(workspaceID) == "" || strings.TrimSpace(userID) == "" || strings.TrimSpace(taskID) == "" {
		return false, "", nil
	}
	var originator pgtype.UUID
	var source string
	var autopilotRunID, evidenceRef pgtype.UUID
	var evidenceKind string
	err := s.cfg.DB.QueryRow(ctx, `
		SELECT t.originator_user_id, COALESCE(t.originator_source, ''),
		       t.autopilot_run_id, COALESCE(t.trigger_evidence_kind, ''), t.trigger_evidence_ref_id
		FROM agent_task_queue t
		JOIN agent a ON a.id = t.agent_id
		WHERE t.id = $1::uuid AND a.workspace_id = $2::uuid`,
		taskID, workspaceID).Scan(&originator, &source, &autopilotRunID, &evidenceKind, &evidenceRef)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, "", nil
		}
		return false, "", err
	}
	if !originator.Valid || util.UUIDToString(originator) != userID {
		return false, "", nil
	}
	ok, basis := IsTrustedInitiator(source, userID)
	if !ok {
		return false, "", nil
	}
	var member bool
	if err := s.cfg.DB.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM member WHERE user_id = $1::uuid AND workspace_id = $2::uuid)`,
		userID, workspaceID).Scan(&member); err != nil {
		return false, "", err
	}
	if !member {
		return false, "", nil
	}
	if strings.TrimSpace(source) == "trigger_owner" {
		verified, err := s.verifyTriggerOwner(ctx, workspaceID, userID, autopilotRunID, evidenceKind, evidenceRef)
		if err != nil || !verified {
			return false, "", err
		}
	}
	return true, basis, nil
}

func (s *Service) verifyTriggerOwner(ctx context.Context, workspaceID, userID string, autopilotRunID pgtype.UUID, evidenceKind string, evidenceRef pgtype.UUID) (bool, error) {
	if autopilotRunID.Valid {
		var ok bool
		if err := s.cfg.DB.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1
				FROM autopilot_run r
				JOIN autopilot a ON a.id = r.autopilot_id
				JOIN autopilot_trigger t ON t.id = r.trigger_id AND t.autopilot_id = r.autopilot_id
				WHERE r.id = $1::uuid AND a.workspace_id = $2::uuid
				  AND t.created_by_type = 'member' AND t.created_by_id = $3::uuid
			)`, autopilotRunID, workspaceID, userID).Scan(&ok); err != nil {
			return false, err
		}
		return ok, nil
	}
	if strings.TrimSpace(evidenceKind) == "issue_wakeup" && evidenceRef.Valid {
		var ok bool
		if err := s.cfg.DB.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM issue_wakeup
				WHERE id = $1::uuid AND workspace_id = $2::uuid AND created_by = $3::uuid
			)`, evidenceRef, workspaceID, userID).Scan(&ok); err != nil {
			return false, err
		}
		return ok, nil
	}
	return false, nil
}

// MarkAgent records that an agent has been attached to the native WeLink app.
// The marker survives catalog changes, downgrades and revocations so a migrated
// agent never falls back to the legacy shared-MCP path.
func (s *Service) MarkAgent(ctx context.Context, workspaceID, agentID string) error {
	if s == nil || s.cfg.DB == nil {
		return nil
	}
	return MarkAgentTx(ctx, s.cfg.DB, workspaceID, agentID)
}

// MarkAgentTx writes the migration marker through tx.
func (s *Service) MarkAgentTx(ctx context.Context, tx welink.DBTX, workspaceID, agentID string) error {
	if s == nil {
		return nil
	}
	return MarkAgentTx(ctx, tx, workspaceID, agentID)
}

// MarkAgentTx writes the migration marker through db (a pool or an open
// transaction) so it can commit atomically with the app grant it records.
func MarkAgentTx(ctx context.Context, db welink.DBTX, workspaceID, agentID string) error {
	if db == nil || strings.TrimSpace(workspaceID) == "" || strings.TrimSpace(agentID) == "" {
		return nil
	}
	_, err := db.Exec(ctx, `
		INSERT INTO welink_agent_migration (agent_id, workspace_id)
		VALUES ($1::uuid, $2::uuid)
		ON CONFLICT (agent_id) DO NOTHING`, agentID, workspaceID)
	return err
}

// IsAgentMigrated reports whether an agent has ever used the native app.
func (s *Service) IsAgentMigrated(ctx context.Context, agentID string) (bool, error) {
	if s == nil || s.cfg.DB == nil || strings.TrimSpace(agentID) == "" {
		return false, nil
	}
	var migrated bool
	err := s.cfg.DB.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM welink_agent_migration WHERE agent_id = $1::uuid)`, agentID).Scan(&migrated)
	return migrated, err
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
	trusted, basis, err := s.VerifyInitiator(ctx, in.WorkspaceID, in.UserID, in.TaskID)
	if err != nil {
		return nil, "", err
	}
	if !trusted {
		return nil, "", &welinkmcp.ToolError{
			Code:    "initiator_unverified",
			Message: "This run has no trusted initiating member; nothing was queued. The card is never sent to the agent owner on the run's behalf.",
		}
	}
	if _, err := s.requireBinding(ctx, in.UserID, false); err != nil {
		return nil, "", err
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
	trusted, _, err := s.VerifyInitiator(ctx, in.WorkspaceID, in.UserID, in.TaskID)
	if err != nil {
		return nil, err
	}
	if !trusted {
		return nil, &welinkmcp.ToolError{
			Code:    "initiator_unverified",
			Message: "This run has no trusted initiating member; the delivery cannot be queried for them.",
		}
	}
	binding, err := s.requireBinding(ctx, in.UserID, true)
	if err != nil {
		return nil, err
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
	view := DeliveryView(row)
	if BindingStateOf(binding) == BindingNeedsFollow {
		view["binding_status"] = string(BindingNeedsFollow)
		view["binding_note"] = "This WeLink account is marked as not following the WeLink app; follow the app in WeLink or reconnect in Multica (Apps → WeLink)."
	}
	return view, nil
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
		case ModeReal:
			out["note"] = "WeLink has received the notification; whether the user has read it cannot be determined."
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
	// Best-effort self-heal: a successful send stores the delivery id in
	// app_tool_call.result_ref, so an earlier failed link write can be restored
	// once the relation table is writable again. The fallback query below still
	// resolves the delivery while the heal write is failing.
	_, _ = db.Exec(ctx, `
		INSERT INTO welink_app_call_delivery (app_tool_call_id, workspace_id, delivery_id)
		SELECT c.id, c.workspace_id, c.result_ref::uuid
		FROM app_tool_call c
		WHERE c.workspace_id = $1 AND c.id::text = ANY($2::text[])
		  AND c.result_ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
		  AND NOT EXISTS (SELECT 1 FROM welink_app_call_delivery l WHERE l.app_tool_call_id = c.id)
		  AND EXISTS (SELECT 1 FROM welink_push_queue q WHERE q.id = c.result_ref::uuid AND q.workspace_id = c.workspace_id)
		ON CONFLICT (app_tool_call_id) DO NOTHING`, workspaceID, callIDs)
	rows, err := db.Query(ctx, `
		SELECT c.id::text, q.id::text, q.status, q.attempts, COALESCE(q.last_error, ''),
		       COALESCE(lg.code, ''), COALESCE(lg.upstream_mode, q.upstream_mode, ''),
		       lg.delivered_at, q.next_attempt_at
		FROM app_tool_call c
		JOIN welink_push_queue q ON q.workspace_id = c.workspace_id
		 AND q.id = COALESCE(
			(SELECT l.delivery_id FROM welink_app_call_delivery l WHERE l.app_tool_call_id = c.id),
			CASE WHEN c.result_ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN c.result_ref::uuid END
		 )
		LEFT JOIN LATERAL (
			SELECT code, delivered_at, upstream_mode
			FROM welink_delivery_log dl
			WHERE dl.queue_id = q.id
			ORDER BY dl.created_at DESC, dl.id DESC
			LIMIT 1
		) lg ON true
		WHERE c.workspace_id = $1 AND c.id::text = ANY($2::text[])`,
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
