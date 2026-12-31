package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/welinklog"
	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/util"
)

// WeLink notification settings (VTX-329 A-1).
//
// A-1 is the configuration surface only: the platform administrator role, the
// per-workspace notification policy and the "not connected" installation
// state. The sender, the delivery queue and the event hooks belong to A-2;
// this file never claims a delivery happened.

const (
	welinkEventOpsAlert    = "ops_alert"
	welinkEventBlockedTask = "blocked_task"

	welinkChannelNotificationCenter = "notification_center"

	welinkInstallationNotConnected = "not_connected"
	welinkInstallationActive       = "active"

	welinkBindingBound       = "bound"
	welinkBindingUnbound     = "unbound"
	welinkBindingNeedsFollow = "needs_follow"

	// welinkAccessWrite is the access level for a caller who may change the
	// target workspace's notification settings: a platform administrator, or
	// the target workspace's owner / admin. welinkAccessRead is a caller who
	// may only view them.
	welinkAccessWrite = "write"
	welinkAccessRead  = "read"
)

// welinkDefaultMinLevel is the alert level a policy filters at when the
// caller sends none: "warning and above".
const welinkDefaultMinLevel = "warning"

var welinkAlertLevels = map[string]bool{
	"critical": true,
	"warning":  true,
	"info":     true,
}

// WelinkNotifyWorkspaceRef names a workspace in the page's workspace selector.
type WelinkNotifyWorkspaceRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Slug string `json:"slug"`
}

// WelinkNotifyInstallation is the instance-wide WeLink app state. Status comes
// from welink_installation (A-1 never sets active; VTX-410 B does after real
// credentials and a connection test pass). Sender is the explicit upstream
// gate in effect: "mock" (the inert A-2 default), "real" or "disabled".
type WelinkNotifyInstallation struct {
	Status string `json:"status"`
	Sender string `json:"sender"`
	// AppID is the stored instance-wide app id (not a secret); HasSecret
	// reports whether an app secret is stored. The secret itself is never
	// returned.
	AppID     string `json:"app_id"`
	HasSecret bool   `json:"has_secret"`
}

// WelinkNotifyPolicy is one notification policy in a workspace. A workspace
// may hold several policies for the same event; they are tried in sort_order
// and the first matching condition wins.
type WelinkNotifyPolicy struct {
	ID                string           `json:"id"`
	Event             string           `json:"event"`
	Condition         welink.Condition `json:"condition"`
	Frequency         welink.Frequency `json:"frequency"`
	RecipientGroupIDs []string         `json:"recipient_group_ids"`
	Enabled           bool             `json:"enabled"`
	SortOrder         int              `json:"sort_order"`
	// Legacy mirrors for the pre-rebuild page: min_level is the level of the
	// condition when it filters by level; recipient_ids expands the selected
	// groups into member ids.
	MinLevel     *string  `json:"min_level"`
	RecipientIDs []string `json:"recipient_ids"`
}

// WelinkNotifyGroup is a named set of workspace members a policy delivers to.
// A member belongs to one group; saving a conflict moves the member. A group
// with a webhook_url is a WeLink group robot that receives notifications
// through that group assistant webhook instead of workspace members. A group
// robot may also carry an uploaded roster and the accounts to @ in messages.
type WelinkNotifyGroup struct {
	ID         string                `json:"id"`
	Name       string                `json:"name"`
	MemberIDs  []string              `json:"member_ids"`
	WebhookURL string                `json:"webhook_url"`
	Roster     []welink.RosterMember `json:"roster"`
	AtAccounts []string              `json:"at_accounts"`
}

// WelinkNotifyTemplate is an event's effective notification template: the
// catalog default unless the workspace saved its own title/body or disabled
// the event.
type WelinkNotifyTemplate struct {
	Event     string   `json:"event"`
	Title     string   `json:"title"`
	Body      []string `json:"body"`
	Variables []string `json:"variables"`
}

// SaveWelinkNotifyTemplatesRequest is PUT /api/welink/notify/templates.
type SaveWelinkNotifyTemplatesRequest struct {
	WorkspaceID string                    `json:"workspace_id"`
	Templates   []WelinkNotifyTemplateInp `json:"templates"`
}

// WelinkNotifyTemplateInp is one template in a save request.
type WelinkNotifyTemplateInp struct {
	Event string   `json:"event"`
	Title string   `json:"title"`
	Body  []string `json:"body"`
}

// WelinkNotifyMember is a member of the selected workspace with the WeLink
// binding state the recipient chip shows.
type WelinkNotifyMember struct {
	UserID        string `json:"user_id"`
	Name          string `json:"name"`
	Email         string `json:"email"`
	Role          string `json:"role"`
	BindingStatus string `json:"binding_status"`
}

// WelinkNotifyDelivery is one row of the delivery log, read from the push
// queue's real state: pending / sent / failed / expired. It carries the
// attempt count and last_error (the page's sub-row shows "第 N 次尝试 · 时间 ·
// 错误码"). code and message keep the latest delivery-log detail for the
// pre-rebuild page.
type WelinkNotifyDelivery = welinklog.Delivery

// WelinkNotifyConfigResponse is GET /api/welink/notify/config.
type WelinkNotifyConfigResponse struct {
	// Access is "write" for a platform administrator or the target workspace's
	// owner / admin, "read" for a caller who may only view the settings.
	Access                string                     `json:"access"`
	IsGlobalAdmin         bool                       `json:"is_global_admin"`
	CanManageGlobalAdmins bool                       `json:"can_manage_global_admins"`
	Installation          WelinkNotifyInstallation   `json:"installation"`
	Workspaces            []WelinkNotifyWorkspaceRef `json:"workspaces"`
	Policies              []WelinkNotifyPolicy       `json:"policies"`
	Groups                []WelinkNotifyGroup        `json:"groups"`
	Events                []welink.EventDefinition   `json:"events"`
	Templates             []WelinkNotifyTemplate     `json:"templates"`
	Members               []WelinkNotifyMember       `json:"members"`
	Deliveries            []WelinkNotifyDelivery     `json:"deliveries"`
}

// WelinkNotifyPolicyInput is one policy in a save request. The legacy
// min_level / recipient_ids pair is accepted from the pre-rebuild page and
// translated into a condition and single-member groups.
type WelinkNotifyPolicyInput struct {
	ID                string            `json:"id,omitempty"`
	Event             string            `json:"event"`
	Condition         welink.Condition  `json:"condition,omitempty"`
	Frequency         *welink.Frequency `json:"frequency,omitempty"`
	RecipientGroupIDs []string          `json:"recipient_group_ids,omitempty"`
	Enabled           *bool             `json:"enabled,omitempty"`
	SortOrder         *int              `json:"sort_order,omitempty"`
	MinLevel          *string           `json:"min_level,omitempty"`
	RecipientIDs      []string          `json:"recipient_ids,omitempty"`
}

// SaveWelinkNotifyPoliciesRequest is PUT /api/welink/notify/policies.
type SaveWelinkNotifyPoliciesRequest struct {
	WorkspaceID string                    `json:"workspace_id"`
	Policies    []WelinkNotifyPolicyInput `json:"policies"`
}

// WelinkNotifyPolicyWriteRequest is the body of POST /policies and
// PUT /policies/{policyId}: one policy plus its workspace.
type WelinkNotifyPolicyWriteRequest struct {
	WorkspaceID string `json:"workspace_id"`
	WelinkNotifyPolicyInput
}

// WelinkNotifyGroupInput is one group in a group save request.
type WelinkNotifyGroupInput struct {
	ID         string                `json:"id,omitempty"`
	Name       string                `json:"name"`
	MemberIDs  []string              `json:"member_ids"`
	WebhookURL string                `json:"webhook_url,omitempty"`
	Roster     []welink.RosterMember `json:"roster,omitempty"`
	AtAccounts []string              `json:"at_accounts,omitempty"`
}

// SaveWelinkNotifyGroupsRequest is PUT /api/welink/notify/groups.
type SaveWelinkNotifyGroupsRequest struct {
	WorkspaceID string                   `json:"workspace_id"`
	Groups      []WelinkNotifyGroupInput `json:"groups"`
}

// WelinkNotifyGroupWriteRequest is the body of POST /groups and
// PUT /groups/{groupId}.
type WelinkNotifyGroupWriteRequest struct {
	WorkspaceID string                `json:"workspace_id"`
	Name        string                `json:"name"`
	MemberIDs   []string              `json:"member_ids"`
	WebhookURL  string                `json:"webhook_url,omitempty"`
	Roster      []welink.RosterMember `json:"roster,omitempty"`
	AtAccounts  []string              `json:"at_accounts,omitempty"`
}

type welinkNotifyAccess struct {
	CanRead                 bool
	CanWrite                bool
	IsPlatformAdmin         bool
	CanManagePlatformAdmins bool
}

// welinkNotifyAccess resolves what the caller may do with a workspace's
// WeLink notification config: a platform administrator may read and write any
// workspace; the target workspace's owner or admin may read and write that
// workspace only; everyone else (plain members, guests, non-members) is
// refused. The workspace role is checked against the requested target
// workspace, so a role held in another workspace grants nothing here.
func (h *Handler) welinkNotifyAccess(r *http.Request, workspaceID string) (welinkNotifyAccess, error) {
	var access welinkNotifyAccess
	userID := requestUserID(r)
	if userID == "" || workspaceID == "" {
		return access, nil
	}
	ctx := r.Context()
	store := h.platformAdminStore()
	platformAdmin, err := store.IsPlatformAdmin(ctx, userID)
	if err != nil {
		return access, err
	}
	access.IsPlatformAdmin = platformAdmin
	access.CanManagePlatformAdmins = store.CanManage(userID)
	if platformAdmin {
		access.CanRead = true
		access.CanWrite = true
		return access, nil
	}
	member, err := h.getWorkspaceMember(ctx, userID, workspaceID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return access, nil
		}
		return access, err
	}
	access.CanRead = roleAllowed(member.Role, "owner", "admin")
	access.CanWrite = access.CanRead
	return access, nil
}

// decodeWelinkStringArray reads a JSONB string array column, tolerating NULL
// or malformed values as an empty list.
func decodeWelinkStringArray(raw []byte) []string {
	out := []string{}
	if len(raw) == 0 {
		return out
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return []string{}
	}
	if out == nil {
		return []string{}
	}
	return out
}

// welinkPolicyCondition turns a policy input into a validated condition. A
// missing condition falls back to the legacy min_level (defaulting ops_alert
// to "warning and above"); an explicit empty condition means no filter.
func welinkPolicyCondition(def welink.EventDefinition, input WelinkNotifyPolicyInput) (welink.Condition, error) {
	cond := welink.Condition{}
	if input.Condition != nil {
		for field, expr := range input.Condition {
			cond[field] = expr
		}
	} else {
		level := ""
		if input.MinLevel != nil {
			level = strings.TrimSpace(*input.MinLevel)
		}
		if level == "" && def.Event == welinkEventOpsAlert {
			level = welinkDefaultMinLevel
		}
		if level != "" {
			cond["level"] = welink.ConditionExpr{Op: welink.ConditionOpGte, Val: level}
		}
	}
	if err := welink.ValidateCondition(def, cond); err != nil {
		return nil, err
	}
	return cond, nil
}

func welinkPolicyFrequency(event string, input WelinkNotifyPolicyInput) (welink.Frequency, error) {
	freq := welink.Frequency{}
	if input.Frequency != nil {
		freq = *input.Frequency
	}
	return welink.NormalizeFrequency(event, freq)
}

func normalizeWelinkIDs(rawIDs []string) ([]string, error) {
	out := make([]string, 0, len(rawIDs))
	seen := map[string]bool{}
	for _, raw := range rawIDs {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, err := util.ParseUUID(id); err != nil {
			return nil, errors.New("invalid id")
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out, nil
}

func welinkEnsureMembers(ctx context.Context, tx pgx.Tx, workspaceID string, userIDs []string) error {
	if len(userIDs) == 0 {
		return nil
	}
	rows, err := tx.Query(ctx, `
		SELECT user_id::text FROM member
		WHERE workspace_id = $1 AND user_id = ANY($2::uuid[])`, workspaceID, userIDs)
	if err != nil {
		return err
	}
	defer rows.Close()
	found := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		found[id] = true
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range userIDs {
		if !found[id] {
			return errors.New("recipient is not a member of this workspace")
		}
	}
	return nil
}

// welinkEnsureSingleMemberGroups maps legacy recipient ids to groups: an
// existing group containing the member is reused (one member belongs to one
// group); otherwise a single-member group named after the user is created.
func welinkEnsureSingleMemberGroups(ctx context.Context, tx pgx.Tx, workspaceID string, userIDs []string) ([]string, error) {
	out := make([]string, 0, len(userIDs))
	for _, userID := range userIDs {
		var groupID string
		err := tx.QueryRow(ctx, `
			SELECT group_id::text FROM welink_notify_group
			WHERE workspace_id = $1 AND member_ids @> jsonb_build_array($2::text)
			ORDER BY created_at ASC, group_id ASC LIMIT 1`, workspaceID, userID).Scan(&groupID)
		if err == nil {
			out = append(out, groupID)
			continue
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
		name := userID
		var userName, userEmail *string
		err = tx.QueryRow(ctx, `SELECT name, email FROM "user" WHERE id::text = $1`, userID).Scan(&userName, &userEmail)
		if err == nil {
			if userName != nil && strings.TrimSpace(*userName) != "" {
				name = strings.TrimSpace(*userName)
			} else if userEmail != nil && strings.TrimSpace(*userEmail) != "" {
				name = strings.TrimSpace(*userEmail)
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
		if err := tx.QueryRow(ctx, `
			INSERT INTO welink_notify_group (workspace_id, name, member_ids)
			VALUES ($1, $2, jsonb_build_array($3::text))
			RETURNING group_id::text`, workspaceID, name, userID).Scan(&groupID); err != nil {
			return nil, err
		}
		out = append(out, groupID)
	}
	return out, nil
}

// welinkValidatedPolicy is a policy input after schema, frequency and group
// validation, ready to be stored.
type welinkValidatedPolicy struct {
	Event             string
	Condition         welink.Condition
	Frequency         welink.Frequency
	RecipientGroupIDs []string
	Enabled           bool
	SortOrder         int
	// Legacy mirrors written for the pre-rebuild page: min_level when the
	// condition filters level at ">=", and recipient_ids as the expanded
	// group members.
	LegacyMinLevel     *string
	LegacyRecipientIDs []string
}

func (h *Handler) welinkPreparePolicy(ctx context.Context, tx pgx.Tx, workspaceID string, input WelinkNotifyPolicyInput, defaultOrder int) (welinkValidatedPolicy, error) {
	def, ok := welink.LookupEvent(input.Event)
	if !ok {
		return welinkValidatedPolicy{}, errors.New("unknown event: " + input.Event)
	}
	cond, err := welinkPolicyCondition(def, input)
	if err != nil {
		return welinkValidatedPolicy{}, err
	}
	freq, err := welinkPolicyFrequency(input.Event, input)
	if err != nil {
		return welinkValidatedPolicy{}, err
	}
	groupIDs, err := normalizeWelinkIDs(input.RecipientGroupIDs)
	if err != nil {
		return welinkValidatedPolicy{}, errors.New("recipient group is not a valid group id")
	}
	if len(groupIDs) > 0 {
		rows, err := tx.Query(ctx, `
			SELECT group_id::text FROM welink_notify_group
			WHERE workspace_id = $1 AND group_id::text = ANY($2::text[])`, workspaceID, groupIDs)
		if err != nil {
			return welinkValidatedPolicy{}, err
		}
		found := map[string]bool{}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return welinkValidatedPolicy{}, err
			}
			found[id] = true
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return welinkValidatedPolicy{}, err
		}
		for _, id := range groupIDs {
			if !found[id] {
				return welinkValidatedPolicy{}, errors.New("recipient group does not belong to this workspace")
			}
		}
	}
	if len(groupIDs) == 0 && len(input.RecipientIDs) > 0 {
		recipients, err := normalizeWelinkIDs(input.RecipientIDs)
		if err != nil {
			return welinkValidatedPolicy{}, errors.New("recipient is not a valid user id")
		}
		if err := welinkEnsureMembers(ctx, tx, workspaceID, recipients); err != nil {
			return welinkValidatedPolicy{}, err
		}
		groupIDs, err = welinkEnsureSingleMemberGroups(ctx, tx, workspaceID, recipients)
		if err != nil {
			return welinkValidatedPolicy{}, err
		}
	}
	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	sortOrder := defaultOrder
	if input.SortOrder != nil {
		sortOrder = *input.SortOrder
	}
	var legacyMin *string
	if expr, ok := cond["level"]; ok && strings.TrimSpace(expr.Op) == welink.ConditionOpGte {
		val := strings.TrimSpace(expr.Val)
		legacyMin = &val
	}
	legacyRecipients := []string{}
	if len(groupIDs) > 0 {
		groups, err := welinkLoadGroups(ctx, tx, workspaceID)
		if err != nil {
			return welinkValidatedPolicy{}, err
		}
		legacyRecipients = welink.ExpandGroupMembers(groups, groupIDs)
	} else if len(input.RecipientIDs) > 0 {
		legacyRecipients = input.RecipientIDs
	}
	return welinkValidatedPolicy{
		Event:              input.Event,
		Condition:          cond,
		Frequency:          freq,
		RecipientGroupIDs:  groupIDs,
		Enabled:            enabled,
		SortOrder:          sortOrder,
		LegacyMinLevel:     legacyMin,
		LegacyRecipientIDs: legacyRecipients,
	}, nil
}

func welinkInsertPolicy(ctx context.Context, tx pgx.Tx, workspaceID, updatedBy string, p welinkValidatedPolicy) (string, error) {
	condRaw, err := json.Marshal(p.Condition)
	if err != nil {
		return "", err
	}
	freqRaw, err := json.Marshal(p.Frequency)
	if err != nil {
		return "", err
	}
	groupsRaw, err := json.Marshal(p.RecipientGroupIDs)
	if err != nil {
		return "", err
	}
	recipientsRaw, err := json.Marshal(p.LegacyRecipientIDs)
	if err != nil {
		return "", err
	}
	var id string
	err = tx.QueryRow(ctx, `
		INSERT INTO welink_notify_policy
			(workspace_id, event, condition, frequency, recipient_group_ids, enabled, sort_order,
			 min_level, recipient_ids, channel, updated_by, updated_at)
		VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6, $7, $8, $9::jsonb, $10, $11, now())
		RETURNING id::text`,
		workspaceID, p.Event, string(condRaw), string(freqRaw), string(groupsRaw),
		p.Enabled, p.SortOrder, p.LegacyMinLevel, string(recipientsRaw),
		welinkChannelNotificationCenter, updatedBy).Scan(&id)
	return id, err
}

func welinkUpdatePolicy(ctx context.Context, tx pgx.Tx, workspaceID, policyID, updatedBy string, p welinkValidatedPolicy) error {
	condRaw, err := json.Marshal(p.Condition)
	if err != nil {
		return err
	}
	freqRaw, err := json.Marshal(p.Frequency)
	if err != nil {
		return err
	}
	groupsRaw, err := json.Marshal(p.RecipientGroupIDs)
	if err != nil {
		return err
	}
	recipientsRaw, err := json.Marshal(p.LegacyRecipientIDs)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `
		UPDATE welink_notify_policy SET
			event = $3, condition = $4::jsonb, frequency = $5::jsonb,
			recipient_group_ids = $6::jsonb, enabled = $7, sort_order = $8,
			min_level = $9, recipient_ids = $10::jsonb,
			updated_by = $11, updated_at = now()
		WHERE workspace_id = $1 AND id = $2`,
		workspaceID, policyID, p.Event, string(condRaw), string(freqRaw), string(groupsRaw),
		p.Enabled, p.SortOrder, p.LegacyMinLevel, string(recipientsRaw), updatedBy)
	return err
}

// welinkLoadGroups reads the workspace's groups in a transaction-friendly way.
func welinkLoadGroups(ctx context.Context, tx pgx.Tx, workspaceID string) ([]welink.Group, error) {
	rows, err := tx.Query(ctx, `
		SELECT group_id::text, name, member_ids, webhook_url, roster, at_accounts
		FROM welink_notify_group
		WHERE workspace_id = $1
		ORDER BY created_at ASC, group_id ASC`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	groups := []welink.Group{}
	for rows.Next() {
		var group welink.Group
		var rawMembers, rawRoster, rawAt []byte
		if err := rows.Scan(&group.ID, &group.Name, &rawMembers, &group.WebhookURL, &rawRoster, &rawAt); err != nil {
			return nil, err
		}
		group.MemberIDs = decodeWelinkStringArray(rawMembers)
		group.Roster = decodeWelinkRoster(rawRoster)
		group.AtAccounts = decodeWelinkStringArray(rawAt)
		groups = append(groups, group)
	}
	return groups, rows.Err()
}

// welinkValidateGroupInput validates a group save: a name is required and a
// group needs at least one member or a WeLink group robot webhook. A webhook
// URL is validated to be a WeLink group assistant webhook carrying a token;
// a group robot may also carry a roster and the accounts to @.
func welinkValidateGroupInput(ctx context.Context, tx pgx.Tx, workspaceID, rawName string, rawMembers []string, rawWebhook string, rawRoster []welink.RosterMember, rawAt []string) (string, []string, string, []welink.RosterMember, []string, error) {
	name := strings.TrimSpace(rawName)
	if name == "" {
		return "", nil, "", nil, nil, errors.New("group name is required")
	}
	members, err := normalizeWelinkIDs(rawMembers)
	if err != nil {
		return "", nil, "", nil, nil, errors.New("group member is not a valid user id")
	}
	webhookURL := strings.TrimSpace(rawWebhook)
	if webhookURL != "" {
		if _, err := welink.ParseWebhookURL(webhookURL); err != nil {
			return "", nil, "", nil, nil, err
		}
	}
	if webhookURL == "" && len(members) == 0 {
		return "", nil, "", nil, nil, errors.New("group requires at least one member or a webhook url")
	}
	roster, atAccounts, err := welink.ValidateGroupRoster(webhookURL, rawRoster, rawAt)
	if err != nil {
		return "", nil, "", nil, nil, err
	}
	if err := welinkEnsureMembers(ctx, tx, workspaceID, members); err != nil {
		return "", nil, "", nil, nil, err
	}
	return name, members, webhookURL, roster, atAccounts, nil
}

func welinkPersistGroupMembers(ctx context.Context, tx pgx.Tx, workspaceID string, groups []welink.Group) error {
	for _, group := range groups {
		rawMembers, err := json.Marshal(group.MemberIDs)
		if err != nil {
			return err
		}
		roster := group.Roster
		if roster == nil {
			roster = []welink.RosterMember{}
		}
		rawRoster, err := json.Marshal(roster)
		if err != nil {
			return err
		}
		atAccounts := group.AtAccounts
		if atAccounts == nil {
			atAccounts = []string{}
		}
		rawAt, err := json.Marshal(atAccounts)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			UPDATE welink_notify_group
			SET member_ids = $3::jsonb, webhook_url = $4, roster = $5::jsonb, at_accounts = $6::jsonb, updated_at = now()
			WHERE workspace_id = $1 AND group_id::text = $2`,
			workspaceID, group.ID, string(rawMembers), strings.TrimSpace(group.WebhookURL), string(rawRoster), string(rawAt)); err != nil {
			return err
		}
	}
	return nil
}

func decodeWelinkRoster(raw []byte) []welink.RosterMember {
	out := []welink.RosterMember{}
	if len(raw) == 0 {
		return out
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return []welink.RosterMember{}
	}
	return out
}

// GetWelinkNotifyConfig returns everything the WeLink notification page needs
// for one workspace: the caller's access, the workspace selector (every
// workspace for a platform administrator, the requested one otherwise), the
// saved policies, the members with their binding state and the (empty, in
// A-1) delivery log. 403 when the caller may not read it at all.
func (h *Handler) GetWelinkNotifyConfig(w http.ResponseWriter, r *http.Request) {
	workspaceID := r.URL.Query().Get("workspace_id")
	if workspaceID == "" {
		workspaceID = h.resolveWorkspaceID(r)
	}
	if workspaceID == "" {
		writeError(w, http.StatusBadRequest, "workspace_id is required")
		return
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	ctx := r.Context()
	access, err := h.welinkNotifyAccess(r, workspaceID)
	if err != nil {
		slog.Warn("welink notify access unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to check weLink notification access")
		return
	}
	if !access.CanRead {
		writeError(w, http.StatusForbidden, "weLink notification configuration is not available")
		return
	}

	if welinklog.ServePage(w, r, h.DB, workspaceID) {
		return
	}
	ws, err := h.Queries.GetWorkspace(ctx, wsUUID)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "workspace not found")
			return
		}
		slog.Warn("welink notify workspace unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load workspace")
		return
	}

	resp := WelinkNotifyConfigResponse{
		Access:                welinkAccessRead,
		IsGlobalAdmin:         access.IsPlatformAdmin,
		CanManageGlobalAdmins: access.CanManagePlatformAdmins,
		Installation:          WelinkNotifyInstallation{Status: welinkInstallationNotConnected},
		Workspaces:            []WelinkNotifyWorkspaceRef{},
		Policies:              []WelinkNotifyPolicy{},
		Groups:                []WelinkNotifyGroup{},
		Events:                welink.EventCatalog(),
		Templates:             []WelinkNotifyTemplate{},
		Members:               []WelinkNotifyMember{},
		Deliveries:            []WelinkNotifyDelivery{},
	}
	if access.CanWrite {
		resp.Access = welinkAccessWrite
	}

	if install, err := h.welinkInstallationState(ctx); err != nil {
		slog.Warn("welink installation unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink installation")
		return
	} else {
		install.Sender = h.welinkSenderMode()
		resp.Installation = install
	}

	// Only a platform administrator may enumerate every workspace; a
	// workspace owner / admin sees the one workspace they were granted access
	// to. Write access alone does not widen the workspace list.
	if access.IsPlatformAdmin {
		workspaces, err := h.listWelinkNotifyWorkspaces(ctx)
		if err != nil {
			if writeQueryCancellation(w, r, err) {
				return
			}
			slog.Warn("welink notify workspaces unavailable", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to load workspaces")
			return
		}
		resp.Workspaces = workspaces
		if len(resp.Workspaces) == 0 {
			resp.Workspaces = []WelinkNotifyWorkspaceRef{{ID: uuidToString(ws.ID), Name: ws.Name, Slug: ws.Slug}}
		}
	} else {
		resp.Workspaces = []WelinkNotifyWorkspaceRef{{ID: uuidToString(ws.ID), Name: ws.Name, Slug: ws.Slug}}
	}

	policies, err := h.welinkNotifyPolicies(ctx, workspaceID)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("welink notify policies unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink notification policies")
		return
	}
	resp.Policies = policies

	groups, err := h.welinkNotifyGroups(ctx, workspaceID)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("welink notify groups unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink notification groups")
		return
	}
	resp.Groups = groups

	templates, err := h.welinkNotifyTemplates(ctx, workspaceID)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("welink notify templates unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink notification templates")
		return
	}
	resp.Templates = templates

	members, err := h.welinkNotifyMembers(ctx, workspaceID)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("welink notify members unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load workspace members")
		return
	}
	resp.Members = members

	deliveries, err := h.welinkNotifyDeliveries(ctx, workspaceID)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("welink notify delivery log unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink delivery log")
		return
	}
	resp.Deliveries = deliveries

	writeJSON(w, http.StatusOK, resp)
}

// welinkNotifyDeliveries reads the delivery log from the push queue's real
// state. Only the queue's own statuses are exposed (pending / sent / failed /
// expired); rows carry attempts and last_error so the page can show the last
// failure honestly. code/message come from the latest delivery_log entry for
// the queue row.
func (h *Handler) welinkNotifyDeliveries(ctx context.Context, workspaceID string) ([]WelinkNotifyDelivery, error) {
	return welinklog.Recent(ctx, h.DB, workspaceID)
}

func (h *Handler) welinkInstallationState(ctx context.Context) (WelinkNotifyInstallation, error) {
	out := WelinkNotifyInstallation{Status: welinkInstallationNotConnected}
	var status string
	var appID *string
	var hasSecret bool
	err := h.DB.QueryRow(ctx, `
		SELECT status, app_id, (app_secret_encrypted IS NOT NULL AND length(app_secret_encrypted) > 0)
		FROM welink_installation ORDER BY created_at ASC LIMIT 1`).Scan(&status, &appID, &hasSecret)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	if appID != nil {
		out.AppID = strings.TrimSpace(*appID)
	}
	out.HasSecret = hasSecret
	if status == welinkInstallationActive {
		out.Status = status
	}
	return out, nil
}

func (h *Handler) listWelinkNotifyWorkspaces(ctx context.Context) ([]WelinkNotifyWorkspaceRef, error) {
	rows, err := h.DB.Query(ctx, `SELECT id, name, slug FROM workspace ORDER BY name ASC, created_at ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	workspaces := []WelinkNotifyWorkspaceRef{}
	for rows.Next() {
		var id pgtype.UUID
		var name, slug string
		if err := rows.Scan(&id, &name, &slug); err != nil {
			return nil, err
		}
		workspaces = append(workspaces, WelinkNotifyWorkspaceRef{
			ID:   uuidToString(id),
			Name: name,
			Slug: slug,
		})
	}
	return workspaces, rows.Err()
}

func (h *Handler) welinkNotifyPolicies(ctx context.Context, workspaceID string) ([]WelinkNotifyPolicy, error) {
	rows, err := h.DB.Query(ctx, `
		SELECT id::text, event, condition, frequency, recipient_group_ids,
		       enabled, sort_order, min_level, recipient_ids
		FROM welink_notify_policy
		WHERE workspace_id = $1
		ORDER BY event ASC, sort_order ASC, created_at ASC, id ASC`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	groups, err := h.welinkNotifyGroups(ctx, workspaceID)
	if err != nil {
		rows.Close()
		return nil, err
	}
	groupModels := make([]welink.Group, 0, len(groups))
	for _, g := range groups {
		groupModels = append(groupModels, welink.Group{
			ID:         g.ID,
			Name:       g.Name,
			MemberIDs:  g.MemberIDs,
			WebhookURL: g.WebhookURL,
			Roster:     g.Roster,
			AtAccounts: g.AtAccounts,
		})
	}
	policies := []WelinkNotifyPolicy{}
	for rows.Next() {
		var item WelinkNotifyPolicy
		var rawCondition, rawFrequency, rawGroups, rawRecipients []byte
		if err := rows.Scan(&item.ID, &item.Event, &rawCondition, &rawFrequency, &rawGroups,
			&item.Enabled, &item.SortOrder, &item.MinLevel, &rawRecipients); err != nil {
			return nil, err
		}
		cond, err := welink.ParseCondition(rawCondition)
		if err != nil {
			cond = welink.Condition{}
		}
		freq, err := welink.ParseFrequency(rawFrequency)
		if err != nil {
			freq = welink.Frequency{}
		}
		item.Condition = cond
		item.Frequency = freq
		item.RecipientGroupIDs = decodeWelinkStringArray(rawGroups)
		item.RecipientIDs = decodeWelinkStringArray(rawRecipients)
		if len(item.RecipientIDs) == 0 && len(item.RecipientGroupIDs) > 0 {
			item.RecipientIDs = welink.ExpandGroupMembers(groupModels, item.RecipientGroupIDs)
		}
		policies = append(policies, item)
	}
	return policies, rows.Err()
}

func (h *Handler) welinkNotifyGroups(ctx context.Context, workspaceID string) ([]WelinkNotifyGroup, error) {
	rows, err := h.DB.Query(ctx, `
		SELECT group_id::text, name, member_ids, webhook_url, roster, at_accounts
		FROM welink_notify_group
		WHERE workspace_id = $1
		ORDER BY created_at ASC, group_id ASC`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	groups := []WelinkNotifyGroup{}
	for rows.Next() {
		var item WelinkNotifyGroup
		var rawMembers, rawRoster, rawAt []byte
		if err := rows.Scan(&item.ID, &item.Name, &rawMembers, &item.WebhookURL, &rawRoster, &rawAt); err != nil {
			return nil, err
		}
		item.MemberIDs = decodeWelinkStringArray(rawMembers)
		item.Roster = decodeWelinkRoster(rawRoster)
		item.AtAccounts = decodeWelinkStringArray(rawAt)
		groups = append(groups, item)
	}
	return groups, rows.Err()
}

func (h *Handler) welinkNotifyMembers(ctx context.Context, workspaceID string) ([]WelinkNotifyMember, error) {
	rows, err := h.DB.Query(ctx, `
		SELECT m.user_id, u.name, u.email, m.role, COALESCE(b.status, 'unbound')
		FROM member m
		JOIN "user" u ON u.id = m.user_id
		LEFT JOIN welink_user_binding b ON b.user_id = m.user_id
		WHERE m.workspace_id = $1
		ORDER BY u.name ASC, u.email ASC`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	members := []WelinkNotifyMember{}
	for rows.Next() {
		var userID pgtype.UUID
		var name, email, role, binding string
		if err := rows.Scan(&userID, &name, &email, &role, &binding); err != nil {
			return nil, err
		}
		switch binding {
		case welinkBindingBound, welinkBindingNeedsFollow:
		default:
			binding = welinkBindingUnbound
		}
		members = append(members, WelinkNotifyMember{
			UserID:        uuidToString(userID),
			Name:          name,
			Email:         email,
			Role:          role,
			BindingStatus: binding,
		})
	}
	return members, rows.Err()
}

// SaveWelinkNotifyPolicies replaces a workspace's policies: every submitted
// policy row is inserted (keeping its id when given), rows left out are
// removed. An empty row list clears the workspace's policies. A platform
// administrator or the workspace's owner / admin may write. A policy id that
// does not belong to the target workspace is refused so a save can never
// touch another workspace's rows. Legacy min_level / recipient_ids rows from
// the pre-rebuild page are translated into a condition and single-member
// groups.
func (h *Handler) SaveWelinkNotifyPolicies(w http.ResponseWriter, r *http.Request) {
	var req SaveWelinkNotifyPoliciesRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	workspaceID, ok := parseUUIDOrBadRequest(w, req.WorkspaceID, "workspace_id")
	if !ok {
		return
	}
	ctx := r.Context()
	if !h.welinkNotifyCanWrite(w, r, req.WorkspaceID) {
		return
	}
	if _, err := h.Queries.GetWorkspace(ctx, workspaceID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "workspace not found")
			return
		}
		slog.Warn("welink notify workspace unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load workspace")
		return
	}

	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
		return
	}
	defer tx.Rollback(ctx)

	validated := make([]welinkValidatedPolicy, 0, len(req.Policies))
	keepIDs := make([]string, 0, len(req.Policies))
	for i, input := range req.Policies {
		policy, err := h.welinkPreparePolicy(ctx, tx, req.WorkspaceID, input, i)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		validated = append(validated, policy)
		if strings.TrimSpace(input.ID) != "" {
			if _, err := util.ParseUUID(input.ID); err != nil {
				writeError(w, http.StatusBadRequest, "policy id is not a valid uuid")
				return
			}
			keepIDs = append(keepIDs, input.ID)
		}
	}
	// Every submitted id must already belong to the target workspace; an id
	// from another workspace would otherwise update nothing and be dropped
	// silently.
	if len(keepIDs) > 0 {
		rows, err := tx.Query(ctx, `
			SELECT id::text FROM welink_notify_policy
			WHERE workspace_id = $1 AND id::text = ANY($2::text[])`, req.WorkspaceID, keepIDs)
		if err != nil {
			slog.Warn("welink notify policies unavailable", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
			return
		}
		found := map[string]bool{}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
				return
			}
			found[id] = true
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
			return
		}
		for _, id := range keepIDs {
			if !found[id] {
				writeError(w, http.StatusNotFound, "policy not found")
				return
			}
		}
	}
	// Rows left out of the request are removed; submitted rows keep their
	// existing id and are updated in place (deleting them first would make
	// the update touch nothing and silently drop the policy).
	if _, err := tx.Exec(ctx, `
		DELETE FROM welink_notify_policy WHERE workspace_id = $1 AND NOT (id::text = ANY($2::text[]))`,
		req.WorkspaceID, keepIDs); err != nil {
		slog.Warn("welink notify policy cleanup failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
		return
	}
	userID := requestUserID(r)
	for i, policy := range validated {
		inputID := ""
		if i < len(req.Policies) {
			inputID = strings.TrimSpace(req.Policies[i].ID)
		}
		if inputID != "" {
			if err := welinkUpdatePolicy(ctx, tx, req.WorkspaceID, inputID, userID, policy); err != nil {
				slog.Warn("welink notify policy save failed", append(logger.RequestAttrs(r), "error", err)...)
				writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
				return
			}
			continue
		}
		if _, err := welinkInsertPolicy(ctx, tx, req.WorkspaceID, userID, policy); err != nil {
			slog.Warn("welink notify policy save failed", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
		return
	}

	policies, err := h.welinkNotifyPolicies(ctx, req.WorkspaceID)
	if err != nil {
		slog.Warn("welink notify policies unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink notification policies")
		return
	}
	groups, err := h.welinkNotifyGroups(ctx, req.WorkspaceID)
	if err != nil {
		slog.Warn("welink notify groups unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink notification groups")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"policies": policies, "groups": groups})
}

func (h *Handler) welinkNotifyCanWrite(w http.ResponseWriter, r *http.Request, workspaceID string) bool {
	access, err := h.welinkNotifyAccess(r, workspaceID)
	if err != nil {
		slog.Warn("welink notify access unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to check weLink notification access")
		return false
	}
	if !access.CanWrite {
		writeError(w, http.StatusForbidden, "only a platform administrator or a workspace owner or administrator may change weLink notification settings")
		return false
	}
	return true
}

func (h *Handler) welinkNotifyWorkspaceExists(w http.ResponseWriter, r *http.Request, workspaceID string) bool {
	if _, err := h.Queries.GetWorkspace(r.Context(), parseUUID(workspaceID)); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "workspace not found")
			return false
		}
		slog.Warn("welink notify workspace unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load workspace")
		return false
	}
	return true
}

// CreateWelinkNotifyPolicy handles POST /api/welink/notify/policies: insert one
// policy row and return it.
func (h *Handler) CreateWelinkNotifyPolicy(w http.ResponseWriter, r *http.Request) {
	var req WelinkNotifyPolicyWriteRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if _, ok := parseUUIDOrBadRequest(w, req.WorkspaceID, "workspace_id"); !ok {
		return
	}
	if !h.welinkNotifyCanWrite(w, r, req.WorkspaceID) {
		return
	}
	ctx := r.Context()
	if !h.welinkNotifyWorkspaceExists(w, r, req.WorkspaceID) {
		return
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policy")
		return
	}
	defer tx.Rollback(ctx)
	policy, err := h.welinkPreparePolicy(ctx, tx, req.WorkspaceID, req.WelinkNotifyPolicyInput, 0)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	id, err := welinkInsertPolicy(ctx, tx, req.WorkspaceID, requestUserID(r), policy)
	if err != nil {
		slog.Warn("welink notify policy save failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policy")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policy")
		return
	}
	h.welinkWritePolicyResponse(w, r, req.WorkspaceID, id, http.StatusCreated)
}

// UpdateWelinkNotifyPolicy handles PUT /api/welink/notify/policies/{policyId}.
func (h *Handler) UpdateWelinkNotifyPolicy(w http.ResponseWriter, r *http.Request) {
	policyID := chi.URLParam(r, "policyId")
	if _, ok := parseUUIDOrBadRequest(w, policyID, "policy_id"); !ok {
		return
	}
	var req WelinkNotifyPolicyWriteRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if _, ok := parseUUIDOrBadRequest(w, req.WorkspaceID, "workspace_id"); !ok {
		return
	}
	if !h.welinkNotifyCanWrite(w, r, req.WorkspaceID) {
		return
	}
	ctx := r.Context()
	if !h.welinkNotifyWorkspaceExists(w, r, req.WorkspaceID) {
		return
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policy")
		return
	}
	defer tx.Rollback(ctx)
	policy, err := h.welinkPreparePolicy(ctx, tx, req.WorkspaceID, req.WelinkNotifyPolicyInput, 0)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	tag, err := tx.Exec(ctx, `DELETE FROM welink_notify_policy WHERE workspace_id = $1 AND id = $2`, req.WorkspaceID, policyID)
	if err != nil {
		slog.Warn("welink notify policy update failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policy")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "policy not found")
		return
	}
	condRaw, _ := json.Marshal(policy.Condition)
	freqRaw, _ := json.Marshal(policy.Frequency)
	groupsRaw, _ := json.Marshal(policy.RecipientGroupIDs)
	recipientsRaw, _ := json.Marshal(policy.LegacyRecipientIDs)
	if _, err := tx.Exec(ctx, `
		INSERT INTO welink_notify_policy
			(id, workspace_id, event, condition, frequency, recipient_group_ids, enabled, sort_order,
			 min_level, recipient_ids, channel, updated_by, updated_at)
		VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8, $9, $10::jsonb, $11, $12, now())`,
		policyID, req.WorkspaceID, policy.Event, string(condRaw), string(freqRaw), string(groupsRaw),
		policy.Enabled, policy.SortOrder, policy.LegacyMinLevel, string(recipientsRaw),
		welinkChannelNotificationCenter, requestUserID(r)); err != nil {
		slog.Warn("welink notify policy update failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policy")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policy")
		return
	}
	h.welinkWritePolicyResponse(w, r, req.WorkspaceID, policyID, http.StatusOK)
}

// DeleteWelinkNotifyPolicy handles DELETE /api/welink/notify/policies/{policyId}.
func (h *Handler) DeleteWelinkNotifyPolicy(w http.ResponseWriter, r *http.Request) {
	policyID := chi.URLParam(r, "policyId")
	if _, ok := parseUUIDOrBadRequest(w, policyID, "policy_id"); !ok {
		return
	}
	workspaceID := r.URL.Query().Get("workspace_id")
	if workspaceID == "" {
		workspaceID = h.resolveWorkspaceID(r)
	}
	if workspaceID == "" {
		writeError(w, http.StatusBadRequest, "workspace_id is required")
		return
	}
	if _, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id"); !ok {
		return
	}
	if !h.welinkNotifyCanWrite(w, r, workspaceID) {
		return
	}
	tag, err := h.DB.Exec(r.Context(), `
		DELETE FROM welink_notify_policy WHERE workspace_id = $1 AND id = $2`, workspaceID, policyID)
	if err != nil {
		slog.Warn("welink notify policy delete failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to delete weLink notification policy")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "policy not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (h *Handler) welinkWritePolicyResponse(w http.ResponseWriter, r *http.Request, workspaceID, policyID string, status int) {
	policies, err := h.welinkNotifyPolicies(r.Context(), workspaceID)
	if err != nil {
		slog.Warn("welink notify policies unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink notification policies")
		return
	}
	for _, policy := range policies {
		if policy.ID == policyID {
			writeJSON(w, status, policy)
			return
		}
	}
	writeError(w, http.StatusInternalServerError, "failed to load weLink notification policy")
}

// SaveWelinkNotifyGroups replaces a workspace's recipient groups. Member
// exclusivity is enforced by moving a member out of any other group when a
// later group claims them (a conflict moves the member rather than rejecting
// the save).
func (h *Handler) SaveWelinkNotifyGroups(w http.ResponseWriter, r *http.Request) {
	var req SaveWelinkNotifyGroupsRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if _, ok := parseUUIDOrBadRequest(w, req.WorkspaceID, "workspace_id"); !ok {
		return
	}
	if !h.welinkNotifyCanWrite(w, r, req.WorkspaceID) {
		return
	}
	ctx := r.Context()
	if !h.welinkNotifyWorkspaceExists(w, r, req.WorkspaceID) {
		return
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification groups")
		return
	}
	defer tx.Rollback(ctx)

	existing, err := welinkLoadGroups(ctx, tx, req.WorkspaceID)
	if err != nil {
		slog.Warn("welink notify groups unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification groups")
		return
	}
	existingIDs := map[string]bool{}
	for _, group := range existing {
		existingIDs[group.ID] = true
	}

	type preparedGroup struct {
		id      string
		name    string
		members []string
		webhook string
		roster  []welink.RosterMember
		at      []string
	}
	prepared := make([]preparedGroup, 0, len(req.Groups))
	keepIDs := make([]string, 0, len(req.Groups))
	for _, input := range req.Groups {
		name, members, webhook, roster, atAccounts, err := welinkValidateGroupInput(ctx, tx, req.WorkspaceID, input.Name, input.MemberIDs, input.WebhookURL, input.Roster, input.AtAccounts)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		id := strings.TrimSpace(input.ID)
		if id != "" {
			if _, err := util.ParseUUID(id); err != nil {
				writeError(w, http.StatusBadRequest, "group id is not a valid uuid")
				return
			}
			if !existingIDs[id] {
				writeError(w, http.StatusNotFound, "group not found")
				return
			}
		}
		prepared = append(prepared, preparedGroup{id: id, name: name, members: members, webhook: webhook, roster: roster, at: atAccounts})
		if id != "" {
			keepIDs = append(keepIDs, id)
		}
	}
	if _, err := tx.Exec(ctx, `
		DELETE FROM welink_notify_group WHERE workspace_id = $1 AND NOT (group_id::text = ANY($2::text[]))`,
		req.WorkspaceID, keepIDs); err != nil {
		slog.Warn("welink notify group cleanup failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification groups")
		return
	}
	// Build the resulting group set in memory so exclusivity is applied across
	// every group in the save before persisting.
	current := make([]welink.Group, 0, len(prepared))
	for _, group := range prepared {
		if group.id != "" {
			current = append(current, welink.Group{ID: group.id, Name: group.name, MemberIDs: group.members, WebhookURL: group.webhook, Roster: group.roster, AtAccounts: group.at})
		}
	}
	// New groups get ids first in the DB transaction so MoveMembers sees them.
	idByPrep := make([]string, len(prepared))
	for i, group := range prepared {
		if group.id != "" {
			idByPrep[i] = group.id
			continue
		}
		rawRoster, _ := json.Marshal(group.roster)
		if group.roster == nil {
			rawRoster = []byte("[]")
		}
		rawAt, _ := json.Marshal(group.at)
		if group.at == nil {
			rawAt = []byte("[]")
		}
		var newID string
		if err := tx.QueryRow(ctx, `
			INSERT INTO welink_notify_group (workspace_id, name, member_ids, webhook_url, roster, at_accounts)
			VALUES ($1, $2, '[]'::jsonb, $3, $4::jsonb, $5::jsonb)
			RETURNING group_id::text`, req.WorkspaceID, group.name, group.webhook, string(rawRoster), string(rawAt)).Scan(&newID); err != nil {
			slog.Warn("welink notify group save failed", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification groups")
			return
		}
		idByPrep[i] = newID
		current = append(current, welink.Group{ID: newID, Name: group.name, WebhookURL: group.webhook, Roster: group.roster, AtAccounts: group.at})
	}
	for i, group := range prepared {
		current = welink.MoveMembers(current, idByPrep[i], group.members)
	}
	for i, group := range prepared {
		for j := range current {
			if current[j].ID == idByPrep[i] {
				current[j].Name = group.name
				current[j].WebhookURL = group.webhook
				current[j].Roster = group.roster
				current[j].AtAccounts = group.at
			}
		}
	}
	for _, group := range current {
		raw, err := json.Marshal(group.MemberIDs)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification groups")
			return
		}
		roster := group.Roster
		if roster == nil {
			roster = []welink.RosterMember{}
		}
		rawRoster, err := json.Marshal(roster)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification groups")
			return
		}
		atAccounts := group.AtAccounts
		if atAccounts == nil {
			atAccounts = []string{}
		}
		rawAt, err := json.Marshal(atAccounts)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification groups")
			return
		}
		if _, err := tx.Exec(ctx, `
			UPDATE welink_notify_group
			SET name = $3, member_ids = $4::jsonb, webhook_url = $5, roster = $6::jsonb, at_accounts = $7::jsonb, updated_at = now()
			WHERE workspace_id = $1 AND group_id = $2`,
			req.WorkspaceID, group.ID, group.Name, string(raw), strings.TrimSpace(group.WebhookURL), string(rawRoster), string(rawAt)); err != nil {
			slog.Warn("welink notify group save failed", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification groups")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification groups")
		return
	}
	groups, err := h.welinkNotifyGroups(ctx, req.WorkspaceID)
	if err != nil {
		slog.Warn("welink notify groups unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink notification groups")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": groups})
}

// CreateWelinkNotifyGroup handles POST /api/welink/notify/groups.
func (h *Handler) CreateWelinkNotifyGroup(w http.ResponseWriter, r *http.Request) {
	var req WelinkNotifyGroupWriteRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if _, ok := parseUUIDOrBadRequest(w, req.WorkspaceID, "workspace_id"); !ok {
		return
	}
	if !h.welinkNotifyCanWrite(w, r, req.WorkspaceID) {
		return
	}
	ctx := r.Context()
	if !h.welinkNotifyWorkspaceExists(w, r, req.WorkspaceID) {
		return
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification group")
		return
	}
	defer tx.Rollback(ctx)
	name, members, webhook, roster, atAccounts, err := welinkValidateGroupInput(ctx, tx, req.WorkspaceID, req.Name, req.MemberIDs, req.WebhookURL, req.Roster, req.AtAccounts)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	rawRoster, _ := json.Marshal(roster)
	if roster == nil {
		rawRoster = []byte("[]")
	}
	rawAt, _ := json.Marshal(atAccounts)
	if atAccounts == nil {
		rawAt = []byte("[]")
	}
	var groupID string
	if err := tx.QueryRow(ctx, `
		INSERT INTO welink_notify_group (workspace_id, name, member_ids, webhook_url, roster, at_accounts)
		VALUES ($1, $2, '[]'::jsonb, $3, $4::jsonb, $5::jsonb)
		RETURNING group_id::text`, req.WorkspaceID, name, webhook, string(rawRoster), string(rawAt)).Scan(&groupID); err != nil {
		slog.Warn("welink notify group save failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification group")
		return
	}
	groups, err := welinkLoadGroups(ctx, tx, req.WorkspaceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification group")
		return
	}
	groups = welink.MoveMembers(groups, groupID, members)
	if err := welinkPersistGroupMembers(ctx, tx, req.WorkspaceID, groups); err != nil {
		slog.Warn("welink notify group save failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification group")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification group")
		return
	}
	h.welinkWriteGroupResponse(w, r, req.WorkspaceID, groupID, http.StatusCreated)
}

// UpdateWelinkNotifyGroup handles PUT /api/welink/notify/groups/{groupId}.
func (h *Handler) UpdateWelinkNotifyGroup(w http.ResponseWriter, r *http.Request) {
	groupID := chi.URLParam(r, "groupId")
	if _, ok := parseUUIDOrBadRequest(w, groupID, "group_id"); !ok {
		return
	}
	var req WelinkNotifyGroupWriteRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if _, ok := parseUUIDOrBadRequest(w, req.WorkspaceID, "workspace_id"); !ok {
		return
	}
	if !h.welinkNotifyCanWrite(w, r, req.WorkspaceID) {
		return
	}
	ctx := r.Context()
	if !h.welinkNotifyWorkspaceExists(w, r, req.WorkspaceID) {
		return
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification group")
		return
	}
	defer tx.Rollback(ctx)
	name, members, webhook, roster, atAccounts, err := welinkValidateGroupInput(ctx, tx, req.WorkspaceID, req.Name, req.MemberIDs, req.WebhookURL, req.Roster, req.AtAccounts)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	groups, err := welinkLoadGroups(ctx, tx, req.WorkspaceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification group")
		return
	}
	found := false
	for _, group := range groups {
		if group.ID == groupID {
			found = true
			break
		}
	}
	if !found {
		writeError(w, http.StatusNotFound, "group not found")
		return
	}
	groups = welink.MoveMembers(groups, groupID, members)
	for i := range groups {
		if groups[i].ID == groupID {
			groups[i].Name = name
			groups[i].WebhookURL = webhook
			groups[i].Roster = roster
			groups[i].AtAccounts = atAccounts
		}
	}
	if err := welinkPersistGroupMembers(ctx, tx, req.WorkspaceID, groups); err != nil {
		slog.Warn("welink notify group save failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification group")
		return
	}
	if _, err := tx.Exec(ctx, `
		UPDATE welink_notify_group SET name = $3, updated_at = now()
		WHERE workspace_id = $1 AND group_id = $2`, req.WorkspaceID, groupID, name); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification group")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification group")
		return
	}
	h.welinkWriteGroupResponse(w, r, req.WorkspaceID, groupID, http.StatusOK)
}

// DeleteWelinkNotifyGroup handles DELETE /api/welink/notify/groups/{groupId}.
func (h *Handler) DeleteWelinkNotifyGroup(w http.ResponseWriter, r *http.Request) {
	groupID := chi.URLParam(r, "groupId")
	if _, ok := parseUUIDOrBadRequest(w, groupID, "group_id"); !ok {
		return
	}
	workspaceID := r.URL.Query().Get("workspace_id")
	if workspaceID == "" {
		workspaceID = h.resolveWorkspaceID(r)
	}
	if workspaceID == "" {
		writeError(w, http.StatusBadRequest, "workspace_id is required")
		return
	}
	if _, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id"); !ok {
		return
	}
	if !h.welinkNotifyCanWrite(w, r, workspaceID) {
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete weLink notification group")
		return
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `
		DELETE FROM welink_notify_group WHERE workspace_id = $1 AND group_id = $2`, workspaceID, groupID)
	if err != nil {
		slog.Warn("welink notify group delete failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to delete weLink notification group")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "group not found")
		return
	}
	// Drop the group from every policy that referenced it.
	rows, err := tx.Query(ctx, `
		SELECT id::text, recipient_group_ids FROM welink_notify_policy
		WHERE workspace_id = $1 AND recipient_group_ids @> jsonb_build_array($2::text)`, workspaceID, groupID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete weLink notification group")
		return
	}
	type policyRef struct {
		id     string
		groups []string
	}
	refs := []policyRef{}
	for rows.Next() {
		var ref policyRef
		var raw []byte
		if err := rows.Scan(&ref.id, &raw); err != nil {
			rows.Close()
			writeError(w, http.StatusInternalServerError, "failed to delete weLink notification group")
			return
		}
		ref.groups = decodeWelinkStringArray(raw)
		refs = append(refs, ref)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete weLink notification group")
		return
	}
	for _, ref := range refs {
		kept := make([]string, 0, len(ref.groups))
		for _, id := range ref.groups {
			if id != groupID {
				kept = append(kept, id)
			}
		}
		raw, _ := json.Marshal(kept)
		if _, err := tx.Exec(ctx, `
			UPDATE welink_notify_policy SET recipient_group_ids = $3::jsonb, updated_at = now()
			WHERE workspace_id = $1 AND id = $2`, workspaceID, ref.id, string(raw)); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to delete weLink notification group")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete weLink notification group")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (h *Handler) welinkWriteGroupResponse(w http.ResponseWriter, r *http.Request, workspaceID, groupID string, status int) {
	groups, err := h.welinkNotifyGroups(r.Context(), workspaceID)
	if err != nil {
		slog.Warn("welink notify groups unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink notification groups")
		return
	}
	for _, group := range groups {
		if group.ID == groupID {
			writeJSON(w, status, group)
			return
		}
	}
	writeError(w, http.StatusInternalServerError, "failed to load weLink notification group")
}

// welinkNotifyTemplates returns each catalog event's effective template: the
// catalog default with the workspace's saved overrides applied.
func (h *Handler) welinkNotifyTemplates(ctx context.Context, workspaceID string) ([]WelinkNotifyTemplate, error) {
	catalog := welink.EventCatalog()
	overrides := map[string]WelinkNotifyTemplate{}
	rows, err := h.DB.Query(ctx, `
		SELECT event, title, body
		FROM welink_notify_template
		WHERE workspace_id = $1`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var item WelinkNotifyTemplate
		var rawBody []byte
		if err := rows.Scan(&item.Event, &item.Title, &rawBody); err != nil {
			return nil, err
		}
		body := []string{}
		if len(rawBody) > 0 {
			if err := json.Unmarshal(rawBody, &body); err != nil {
				body = []string{}
			}
		}
		item.Body = body
		overrides[item.Event] = item
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]WelinkNotifyTemplate, 0, len(catalog))
	for _, def := range catalog {
		item := WelinkNotifyTemplate{
			Event:     def.Event,
			Title:     def.Template.Title,
			Body:      append([]string{}, def.Template.Body...),
			Variables: append([]string{}, def.Template.Variables...),
		}
		if override, ok := overrides[def.Event]; ok {
			if strings.TrimSpace(override.Title) != "" {
				item.Title = override.Title
			}
			if len(override.Body) > 0 {
				item.Body = override.Body
			}
		}
		out = append(out, item)
	}
	return out, nil
}

// SaveWelinkNotifyTemplates saves per-workspace notification templates. A
// platform administrator or the workspace's owner / admin may write; events
// come from the code catalog.
func (h *Handler) SaveWelinkNotifyTemplates(w http.ResponseWriter, r *http.Request) {
	var req SaveWelinkNotifyTemplatesRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if _, ok := parseUUIDOrBadRequest(w, req.WorkspaceID, "workspace_id"); !ok {
		return
	}
	if !h.welinkNotifyCanWrite(w, r, req.WorkspaceID) {
		return
	}
	if !h.welinkNotifyWorkspaceExists(w, r, req.WorkspaceID) {
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification templates")
		return
	}
	defer tx.Rollback(ctx)
	for _, input := range req.Templates {
		if _, ok := welink.LookupEvent(input.Event); !ok {
			writeError(w, http.StatusBadRequest, "unknown event: "+input.Event)
			return
		}
		body := input.Body
		if body == nil {
			body = []string{}
		}
		raw, err := json.Marshal(body)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification templates")
			return
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO welink_notify_template (workspace_id, event, title, body, updated_at)
			VALUES ($1, $2, $3, $4::jsonb, now())
			ON CONFLICT (workspace_id, event) DO UPDATE SET
				title = EXCLUDED.title,
				body = EXCLUDED.body,
				updated_at = now()`,
			req.WorkspaceID, input.Event, strings.TrimSpace(input.Title), string(raw)); err != nil {
			slog.Warn("welink notify template save failed", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification templates")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification templates")
		return
	}
	templates, err := h.welinkNotifyTemplates(ctx, req.WorkspaceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load weLink notification templates")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"templates": templates})
}

// deleteWelinkNotifyWorkspaceData removes the workspace-owned WeLink rows
// during workspace teardown: the policies, recipient groups and, from A-2, the
// push queue and delivery log (workspaceDeletionManifest). global_admin,
// welink_installation and welink_user_binding are instance- or user-scoped and
// stay.
func deleteWelinkNotifyWorkspaceData(ctx context.Context, tx pgx.Tx, workspaceID pgtype.UUID) error {
	if _, err := tx.Exec(ctx, `DELETE FROM welink_delivery_log WHERE workspace_id = $1`, workspaceID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM welink_push_queue WHERE workspace_id = $1`, workspaceID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM welink_notify_group WHERE workspace_id = $1`, workspaceID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM welink_notify_template WHERE workspace_id = $1`, workspaceID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `DELETE FROM welink_notify_policy WHERE workspace_id = $1`, workspaceID)
	return err
}
