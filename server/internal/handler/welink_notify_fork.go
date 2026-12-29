package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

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

	// welinkAccessWrite is the access level for a platform administrator;
	// welinkAccessRead for a workspace admin, who sees only their own
	// workspace.
	welinkAccessWrite = "write"
	welinkAccessRead  = "read"

	// VTX-524: policy frequency. "once" fires once per occurrence (every
	// event ref); the dedupe_* values suppress a repeat of the same dedupe key
	// inside the window.
	welinkFrequencyOnce      = "once"
	welinkFrequencyDedupe15m = "dedupe_15m"
	welinkFrequencyDedupe30m = "dedupe_30m"
	welinkFrequencyDedupe2h  = "dedupe_2h"
	welinkFrequencyDedupe24h = "dedupe_24h"
	welinkDefaultFrequency   = welinkFrequencyOnce
	welinkConditionTypeEnum  = "enum"
)

var welinkFrequencies = map[string]bool{
	welinkFrequencyOnce:      true,
	welinkFrequencyDedupe15m: true,
	welinkFrequencyDedupe30m: true,
	welinkFrequencyDedupe2h:  true,
	welinkFrequencyDedupe24h: true,
}

// welinkDefaultMinLevel is the alert level a policy filters at when the
// caller sends none: "warning and above".
const welinkDefaultMinLevel = "warning"

var welinkAlertLevels = map[string]bool{
	"critical": true,
	"warning":  true,
	"info":     true,
}

var welinkEvents = map[string]bool{
	welinkEventOpsAlert:    true,
	welinkEventBlockedTask: true,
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

// WelinkNotifyCondition is a policy's trigger condition: which condition
// schema field, operator and value the event must match.
type WelinkNotifyCondition struct {
	Field    string `json:"field"`
	Operator string `json:"operator"`
	Value    string `json:"value"`
}

// WelinkNotifyPolicy is one notification policy in a workspace. A workspace
// may hold several policies for the same event (for example two ops_alert
// policies at different levels).
type WelinkNotifyPolicy struct {
	ID           string                 `json:"id"`
	Event        string                 `json:"event"`
	MinLevel     *string                `json:"min_level"`
	Frequency    string                 `json:"frequency"`
	Enabled      bool                   `json:"enabled"`
	Condition    *WelinkNotifyCondition `json:"condition"`
	RecipientIDs []string               `json:"recipient_ids"`
	GroupIDs     []string               `json:"group_ids"`
}

// WelinkRecipientGroup is a named set of workspace members a policy can
// deliver to.
type WelinkRecipientGroup struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	MemberIDs []string `json:"member_ids"`
}

// WelinkEventCondition is one row of an event's condition schema (the
// read-only part the Events & rules tab edits inline).
type WelinkEventCondition struct {
	Field     string   `json:"field"`
	Label     string   `json:"label"`
	Type      string   `json:"type"`
	Values    []string `json:"values"`
	Operators []string `json:"operators"`
}

// WelinkEventRule is the per-workspace event-level switch, condition schema
// and notification template.
type WelinkEventRule struct {
	Event         string                 `json:"event"`
	Enabled       bool                   `json:"enabled"`
	Conditions    []WelinkEventCondition `json:"conditions"`
	TitleTemplate string                 `json:"title_template"`
	BodyTemplate  string                 `json:"body_template"`
}

func defaultWelinkEventRules() []WelinkEventRule {
	return []WelinkEventRule{
		{
			Event:   welinkEventOpsAlert,
			Enabled: true,
			Conditions: []WelinkEventCondition{
				{
					Field:     "level",
					Label:     "级别",
					Type:      welinkConditionTypeEnum,
					Values:    []string{"info", "warning", "critical"},
					Operators: []string{"gte", "eq"},
				},
			},
			TitleTemplate: "【Multica通知】您有一条{事件名}",
			BodyTemplate:  "{工作区}·{场景}·{对象}{告警项}\n{明细}\n详细请访问：{站点}",
		},
		{
			Event:         welinkEventBlockedTask,
			Enabled:       true,
			Conditions:    []WelinkEventCondition{},
			TitleTemplate: "【Multica通知】您有一条{事件名}",
			BodyTemplate:  "{工作区}·任务 {任务号}·{标题}\n详细请访问：{站点}",
		},
	}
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

// WelinkNotifyDelivery is one row of the per-recipient delivery log: a
// delivery, a scheduled backoff, an expiry or a permanent failure. A-2 fills
// it from welink_delivery_log (mock upstream deliveries are real rows).
type WelinkNotifyDelivery struct {
	ID            string  `json:"id"`
	QueueID       string  `json:"queue_id"`
	Event         string  `json:"event"`
	RecipientID   string  `json:"recipient_id"`
	RecipientName string  `json:"recipient_name"`
	Status        string  `json:"status"`
	Code          string  `json:"code"`
	Message       *string `json:"message"`
	Attempts      int     `json:"attempts"`
	NextAttemptAt *string `json:"next_attempt_at"`
	DeliveredAt   *string `json:"delivered_at"`
	CreatedAt     string  `json:"created_at"`
}

// WelinkNotifyConfigResponse is GET /api/welink/notify/config.
type WelinkNotifyConfigResponse struct {
	// Access is "write" for a platform administrator, "read" for a workspace
	// admin reading their own workspace.
	Access                string                     `json:"access"`
	IsGlobalAdmin         bool                       `json:"is_global_admin"`
	CanManageGlobalAdmins bool                       `json:"can_manage_global_admins"`
	Installation          WelinkNotifyInstallation   `json:"installation"`
	Workspaces            []WelinkNotifyWorkspaceRef `json:"workspaces"`
	Policies              []WelinkNotifyPolicy       `json:"policies"`
	Members               []WelinkNotifyMember       `json:"members"`
	Deliveries            []WelinkNotifyDelivery     `json:"deliveries"`
	Groups                []WelinkRecipientGroup     `json:"groups"`
	EventRules            []WelinkEventRule          `json:"event_rules"`
}

// WelinkNotifyPolicyInput is one policy in a save request.
type WelinkNotifyPolicyInput struct {
	Event        string                 `json:"event"`
	MinLevel     *string                `json:"min_level"`
	Frequency    string                 `json:"frequency"`
	Enabled      *bool                  `json:"enabled"`
	Condition    *WelinkNotifyCondition `json:"condition"`
	RecipientIDs []string               `json:"recipient_ids"`
	GroupIDs     []string               `json:"group_ids"`
}

// SaveWelinkNotifyGroupsRequest is PUT /api/welink/notify/groups.
type SaveWelinkNotifyGroupsRequest struct {
	WorkspaceID string                      `json:"workspace_id"`
	Groups      []WelinkRecipientGroupInput `json:"groups"`
}

// WelinkRecipientGroupInput is one recipient group in a save request.
type WelinkRecipientGroupInput struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	MemberIDs []string `json:"member_ids"`
}

// SaveWelinkNotifyEventRulesRequest is PUT /api/welink/notify/event-rules.
type SaveWelinkNotifyEventRulesRequest struct {
	WorkspaceID string            `json:"workspace_id"`
	Rules       []WelinkEventRule `json:"rules"`
}

// SaveWelinkNotifyPoliciesRequest is PUT /api/welink/notify/policies.
type SaveWelinkNotifyPoliciesRequest struct {
	WorkspaceID string                    `json:"workspace_id"`
	Policies    []WelinkNotifyPolicyInput `json:"policies"`
}

type welinkNotifyAccess struct {
	CanRead                 bool
	CanWrite                bool
	IsPlatformAdmin         bool
	CanManagePlatformAdmins bool
}

// welinkNotifyAccess resolves what the caller may do with a workspace's
// WeLink notification config: a platform administrator may read and write any
// workspace, a workspace admin may read only their own workspace, everyone
// else is refused.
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
	access.CanWrite = platformAdmin
	if access.CanWrite {
		access.CanRead = true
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
	return access, nil
}

func welinkPolicyDefaults(event string, minLevel *string) (*string, error) {
	if event == welinkEventOpsAlert {
		level := welinkDefaultMinLevel
		if minLevel != nil && strings.TrimSpace(*minLevel) != "" {
			level = strings.TrimSpace(*minLevel)
		}
		if !welinkAlertLevels[level] {
			return nil, errors.New("min_level must be one of critical, warning, info")
		}
		return &level, nil
	}
	// Only the operations alert policy filters by level.
	return nil, nil
}

// GetWelinkNotifyConfig returns everything the WeLink notification page needs
// for one workspace: the caller's access, the workspace selector (for a global
// writer), the saved policies, the members with their binding state and the
// (empty, in A-1) delivery log. 403 when the caller may not read it at all.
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
		Members:               []WelinkNotifyMember{},
		Deliveries:            []WelinkNotifyDelivery{},
		Groups:                []WelinkRecipientGroup{},
		EventRules:            defaultWelinkEventRules(),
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

	if access.CanWrite {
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

	groups, err := h.welinkRecipientGroups(ctx, workspaceID)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("welink recipient groups unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink recipient groups")
		return
	}
	resp.Groups = groups

	rules, err := h.welinkEventRules(ctx, workspaceID)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("welink event rules unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink event rules")
		return
	}
	resp.EventRules = rules

	writeJSON(w, http.StatusOK, resp)
}

// welinkNotifyDeliveries reads the newest per-recipient delivery rows for a
// workspace. Retrying rows carry the next attempt time so the page can show
// the backoff truthfully; expired and failed rows are shown as such.
func (h *Handler) welinkNotifyDeliveries(ctx context.Context, workspaceID string) ([]WelinkNotifyDelivery, error) {
	rows, err := h.DB.Query(ctx, `
		SELECT l.id::text, l.queue_id::text, l.event, l.recipient_id, COALESCE(u.name, ''),
		       l.status, COALESCE(l.code, ''), l.err_msg, l.attempts,
		       l.next_attempt_at, l.delivered_at, l.created_at
		FROM welink_delivery_log l
		LEFT JOIN "user" u ON u.id::text = l.recipient_id
		WHERE l.workspace_id = $1
		ORDER BY l.created_at DESC, l.id DESC
		LIMIT 50`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	deliveries := []WelinkNotifyDelivery{}
	for rows.Next() {
		var item WelinkNotifyDelivery
		var nextAt, deliveredAt *time.Time
		var createdAt time.Time
		if err := rows.Scan(&item.ID, &item.QueueID, &item.Event, &item.RecipientID, &item.RecipientName,
			&item.Status, &item.Code, &item.Message, &item.Attempts, &nextAt, &deliveredAt, &createdAt); err != nil {
			return nil, err
		}
		if nextAt != nil {
			s := nextAt.UTC().Format(time.RFC3339)
			item.NextAttemptAt = &s
		}
		if deliveredAt != nil {
			s := deliveredAt.UTC().Format(time.RFC3339)
			item.DeliveredAt = &s
		}
		item.CreatedAt = createdAt.UTC().Format(time.RFC3339)
		deliveries = append(deliveries, item)
	}
	return deliveries, rows.Err()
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
		SELECT id::text, event, min_level, frequency, enabled, condition, recipient_ids, group_ids
		FROM welink_notify_policy
		WHERE workspace_id = $1
		ORDER BY created_at ASC, id ASC`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	policies := []WelinkNotifyPolicy{}
	for rows.Next() {
		var policy WelinkNotifyPolicy
		var rawRecipients, rawGroups, rawCondition []byte
		if err := rows.Scan(&policy.ID, &policy.Event, &policy.MinLevel, &policy.Frequency, &policy.Enabled,
			&rawCondition, &rawRecipients, &rawGroups); err != nil {
			return nil, err
		}
		if policy.Frequency == "" || !welinkFrequencies[policy.Frequency] {
			policy.Frequency = welinkDefaultFrequency
		}
		policy.RecipientIDs = decodeWelinkStringArray(rawRecipients)
		policy.GroupIDs = decodeWelinkStringArray(rawGroups)
		if len(rawCondition) > 0 && string(rawCondition) != "null" {
			var condition WelinkNotifyCondition
			if err := json.Unmarshal(rawCondition, &condition); err != nil && condition.Field != "" {
				return nil, err
			}
			if condition.Field != "" {
				policy.Condition = &condition
			}
		}
		policies = append(policies, policy)
	}
	return policies, rows.Err()
}

func decodeWelinkStringArray(raw []byte) []string {
	out := []string{}
	if len(raw) == 0 {
		return out
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return []string{}
	}
	return out
}

func (h *Handler) welinkRecipientGroups(ctx context.Context, workspaceID string) ([]WelinkRecipientGroup, error) {
	rows, err := h.DB.Query(ctx, `
		SELECT id::text, name, member_ids
		FROM welink_recipient_group
		WHERE workspace_id = $1
		ORDER BY created_at ASC, id ASC`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	groups := []WelinkRecipientGroup{}
	for rows.Next() {
		var group WelinkRecipientGroup
		var rawMembers []byte
		if err := rows.Scan(&group.ID, &group.Name, &rawMembers); err != nil {
			return nil, err
		}
		group.MemberIDs = decodeWelinkStringArray(rawMembers)
		groups = append(groups, group)
	}
	return groups, rows.Err()
}

// welinkEventRules returns the stored per-workspace event rules, filling any
// event without a stored row from the code-maintained defaults.
func (h *Handler) welinkEventRules(ctx context.Context, workspaceID string) ([]WelinkEventRule, error) {
	rules := defaultWelinkEventRules()
	byEvent := map[string]*WelinkEventRule{}
	for i := range rules {
		byEvent[rules[i].Event] = &rules[i]
	}
	rows, err := h.DB.Query(ctx, `
		SELECT event, enabled, conditions, title_template, body_template
		FROM welink_event_rule
		WHERE workspace_id = $1`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var event, title, body string
		var enabled bool
		var rawConditions []byte
		if err := rows.Scan(&event, &enabled, &rawConditions, &title, &body); err != nil {
			return nil, err
		}
		rule, ok := byEvent[event]
		if !ok {
			continue
		}
		rule.Enabled = enabled
		if len(rawConditions) > 0 {
			var conditions []WelinkEventCondition
			if err := json.Unmarshal(rawConditions, &conditions); err == nil {
				if conditions == nil {
					conditions = []WelinkEventCondition{}
				}
				rule.Conditions = conditions
			}
		}
		if strings.TrimSpace(title) != "" {
			rule.TitleTemplate = title
		}
		if strings.TrimSpace(body) != "" {
			rule.BodyTemplate = body
		}
	}
	return rules, rows.Err()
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

// SaveWelinkNotifyPolicies replaces a workspace's policies: the submitted
// list becomes the complete set for the workspace. Only a platform
// administrator may write. Every recipient must be a member of the workspace
// and every group must belong to it; a member without a WeLink binding may
// still be chosen (the page warns about it).
func (h *Handler) SaveWelinkNotifyPolicies(w http.ResponseWriter, r *http.Request) {
	var req SaveWelinkNotifyPoliciesRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if _, ok := parseUUIDOrBadRequest(w, req.WorkspaceID, "workspace_id"); !ok {
		return
	}
	ctx := r.Context()
	access, err := h.welinkNotifyAccess(r, req.WorkspaceID)
	if err != nil {
		slog.Warn("welink notify access unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to check weLink notification access")
		return
	}
	if !access.CanWrite {
		writeError(w, http.StatusForbidden, "only a platform administrator may change weLink notification policies")
		return
	}

	if _, err := h.Queries.GetWorkspace(ctx, parseUUID(req.WorkspaceID)); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "workspace not found")
			return
		}
		slog.Warn("welink notify workspace unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load workspace")
		return
	}

	rules, err := h.welinkEventRules(ctx, req.WorkspaceID)
	if err != nil {
		slog.Warn("welink event rules unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink event rules")
		return
	}
	ruleByEvent := map[string]WelinkEventRule{}
	for _, rule := range rules {
		ruleByEvent[rule.Event] = rule
	}
	groups, err := h.welinkRecipientGroups(ctx, req.WorkspaceID)
	if err != nil {
		slog.Warn("welink recipient groups unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink recipient groups")
		return
	}
	knownGroups := map[string]bool{}
	for _, group := range groups {
		knownGroups[group.ID] = true
	}

	type validatedPolicy struct {
		event        string
		minLevel     *string
		frequency    string
		enabled      bool
		condition    *WelinkNotifyCondition
		recipientIDs []string
		groupIDs     []string
	}
	validated := make([]validatedPolicy, 0, len(req.Policies))
	for _, input := range req.Policies {
		if !welinkEvents[input.Event] {
			writeError(w, http.StatusBadRequest, "unknown event: "+input.Event)
			return
		}
		condition := input.Condition
		if condition != nil && (strings.TrimSpace(condition.Field) == "" || strings.TrimSpace(condition.Value) == "") {
			condition = nil
		}
		if condition != nil {
			if condition.Field != "level" || (condition.Operator != "gte" && condition.Operator != "eq") {
				writeError(w, http.StatusBadRequest, "invalid policy condition")
				return
			}
			if !welinkAlertLevels[strings.TrimSpace(condition.Value)] {
				writeError(w, http.StatusBadRequest, "condition value must be one of critical, warning, info")
				return
			}
			condition = &WelinkNotifyCondition{
				Field:    condition.Field,
				Operator: condition.Operator,
				Value:    strings.TrimSpace(condition.Value),
			}
		}
		// The push sender still reads min_level: keep it in sync with the
		// ops_alert condition (defaulting to warning and above).
		level, err := welinkPolicyDefaults(input.Event, input.MinLevel)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if input.Event == welinkEventOpsAlert && condition != nil && condition.Field == "level" {
			value := condition.Value
			level = &value
		}
		frequency := input.Frequency
		if frequency == "" {
			frequency = welinkDefaultFrequency
		}
		if !welinkFrequencies[frequency] {
			writeError(w, http.StatusBadRequest, "frequency must be one of once, dedupe_15m, dedupe_30m, dedupe_2h, dedupe_24h")
			return
		}
		enabled := true
		if input.Enabled != nil {
			enabled = *input.Enabled
		}
		recipients := make([]string, 0, len(input.RecipientIDs))
		recipientSeen := map[string]bool{}
		for _, id := range input.RecipientIDs {
			if _, err := util.ParseUUID(id); err != nil {
				writeError(w, http.StatusBadRequest, "recipient is not a valid user id")
				return
			}
			if recipientSeen[id] {
				continue
			}
			recipientSeen[id] = true
			recipients = append(recipients, id)
		}
		if len(recipients) > 0 {
			rows, err := h.DB.Query(ctx, `
				SELECT user_id FROM member
				WHERE workspace_id = $1 AND user_id = ANY($2::uuid[])`, req.WorkspaceID, recipients)
			if err != nil {
				slog.Warn("welink notify recipient check failed", append(logger.RequestAttrs(r), "error", err)...)
				writeError(w, http.StatusInternalServerError, "failed to validate recipients")
				return
			}
			found := map[string]bool{}
			for rows.Next() {
				var id pgtype.UUID
				if err := rows.Scan(&id); err != nil {
					rows.Close()
					writeError(w, http.StatusInternalServerError, "failed to validate recipients")
					return
				}
				found[uuidToString(id)] = true
			}
			rows.Close()
			for _, id := range recipients {
				if !found[id] {
					writeError(w, http.StatusBadRequest, "recipient is not a member of this workspace")
					return
				}
			}
		}
		groupIDs := make([]string, 0, len(input.GroupIDs))
		groupSeen := map[string]bool{}
		for _, id := range input.GroupIDs {
			if groupSeen[id] {
				continue
			}
			if !knownGroups[id] {
				writeError(w, http.StatusBadRequest, "recipient group does not belong to this workspace")
				return
			}
			groupSeen[id] = true
			groupIDs = append(groupIDs, id)
		}
		validated = append(validated, validatedPolicy{
			event:        input.Event,
			minLevel:     level,
			frequency:    frequency,
			enabled:      enabled,
			condition:    condition,
			recipientIDs: recipients,
			groupIDs:     groupIDs,
		})
	}

	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
		return
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `DELETE FROM welink_notify_policy WHERE workspace_id = $1`, req.WorkspaceID); err != nil {
		slog.Warn("welink notify policy cleanup failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
		return
	}
	for _, policy := range validated {
		encodedRecipients, err := json.Marshal(policy.recipientIDs)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
			return
		}
		encodedGroups, err := json.Marshal(policy.groupIDs)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
			return
		}
		var encodedCondition any
		if policy.condition != nil {
			raw, err := json.Marshal(policy.condition)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
				return
			}
			encodedCondition = string(raw)
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO welink_notify_policy (workspace_id, event, min_level, frequency, enabled, condition, recipient_ids, group_ids, channel, updated_by, updated_at)
			VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9, $10, now())`,
			req.WorkspaceID, policy.event, policy.minLevel, policy.frequency, policy.enabled,
			encodedCondition, string(encodedRecipients), string(encodedGroups),
			welinkChannelNotificationCenter, requestUserID(r)); err != nil {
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
	writeJSON(w, http.StatusOK, map[string]any{"policies": policies})
}

// SaveWelinkNotifyGroups replaces a workspace's recipient groups. Group ids
// supplied by the caller are kept so policies that reference them stay valid.
func (h *Handler) SaveWelinkNotifyGroups(w http.ResponseWriter, r *http.Request) {
	var req SaveWelinkNotifyGroupsRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if _, ok := parseUUIDOrBadRequest(w, req.WorkspaceID, "workspace_id"); !ok {
		return
	}
	ctx := r.Context()
	access, err := h.welinkNotifyAccess(r, req.WorkspaceID)
	if err != nil {
		slog.Warn("welink notify access unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to check weLink notification access")
		return
	}
	if !access.CanWrite {
		writeError(w, http.StatusForbidden, "only a platform administrator may change weLink recipient groups")
		return
	}
	if _, err := h.Queries.GetWorkspace(ctx, parseUUID(req.WorkspaceID)); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "workspace not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load workspace")
		return
	}

	type validatedGroup struct {
		id        string
		name      string
		memberIDs []string
	}
	validated := make([]validatedGroup, 0, len(req.Groups))
	seenIDs := map[string]bool{}
	seenNames := map[string]bool{}
	for _, input := range req.Groups {
		name := strings.TrimSpace(input.Name)
		if name == "" {
			writeError(w, http.StatusBadRequest, "group name is required")
			return
		}
		if seenNames[name] {
			writeError(w, http.StatusBadRequest, "duplicate group name: "+name)
			return
		}
		seenNames[name] = true
		id := strings.TrimSpace(input.ID)
		if id != "" {
			if _, err := util.ParseUUID(id); err != nil {
				writeError(w, http.StatusBadRequest, "group id is not valid")
				return
			}
			if seenIDs[id] {
				writeError(w, http.StatusBadRequest, "duplicate group id")
				return
			}
			seenIDs[id] = true
		}
		members := make([]string, 0, len(input.MemberIDs))
		memberSeen := map[string]bool{}
		for _, memberID := range input.MemberIDs {
			if _, err := util.ParseUUID(memberID); err != nil {
				writeError(w, http.StatusBadRequest, "group member is not a valid user id")
				return
			}
			if memberSeen[memberID] {
				continue
			}
			memberSeen[memberID] = true
			members = append(members, memberID)
		}
		if len(members) > 0 {
			rows, err := h.DB.Query(ctx, `
				SELECT user_id FROM member
				WHERE workspace_id = $1 AND user_id = ANY($2::uuid[])`, req.WorkspaceID, members)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "failed to validate group members")
				return
			}
			found := map[string]bool{}
			for rows.Next() {
				var id pgtype.UUID
				if err := rows.Scan(&id); err != nil {
					rows.Close()
					writeError(w, http.StatusInternalServerError, "failed to validate group members")
					return
				}
				found[uuidToString(id)] = true
			}
			rows.Close()
			for _, memberID := range members {
				if !found[memberID] {
					writeError(w, http.StatusBadRequest, "group member is not a member of this workspace")
					return
				}
			}
		}
		validated = append(validated, validatedGroup{id: id, name: name, memberIDs: members})
	}

	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink recipient groups")
		return
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `DELETE FROM welink_recipient_group WHERE workspace_id = $1`, req.WorkspaceID); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink recipient groups")
		return
	}
	for _, group := range validated {
		encoded, err := json.Marshal(group.memberIDs)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save weLink recipient groups")
			return
		}
		if group.id != "" {
			if _, err := tx.Exec(ctx, `
				INSERT INTO welink_recipient_group (id, workspace_id, name, member_ids)
				VALUES ($1, $2, $3, $4::jsonb)`, group.id, req.WorkspaceID, group.name, string(encoded)); err != nil {
				writeError(w, http.StatusInternalServerError, "failed to save weLink recipient groups")
				return
			}
			continue
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO welink_recipient_group (workspace_id, name, member_ids)
			VALUES ($1, $2, $3::jsonb)`, req.WorkspaceID, group.name, string(encoded)); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save weLink recipient groups")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink recipient groups")
		return
	}
	groups, err := h.welinkRecipientGroups(ctx, req.WorkspaceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load weLink recipient groups")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": groups})
}

// SaveWelinkNotifyEventRules updates a workspace's event-level switch,
// condition schema and notification template. Events are maintained in code,
// so an unknown event is refused and only existing events may be updated.
func (h *Handler) SaveWelinkNotifyEventRules(w http.ResponseWriter, r *http.Request) {
	var req SaveWelinkNotifyEventRulesRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if _, ok := parseUUIDOrBadRequest(w, req.WorkspaceID, "workspace_id"); !ok {
		return
	}
	ctx := r.Context()
	access, err := h.welinkNotifyAccess(r, req.WorkspaceID)
	if err != nil {
		slog.Warn("welink notify access unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to check weLink notification access")
		return
	}
	if !access.CanWrite {
		writeError(w, http.StatusForbidden, "only a platform administrator may change weLink event rules")
		return
	}
	if _, err := h.Queries.GetWorkspace(ctx, parseUUID(req.WorkspaceID)); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "workspace not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load workspace")
		return
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink event rules")
		return
	}
	defer tx.Rollback(ctx)
	for _, rule := range req.Rules {
		if !welinkEvents[rule.Event] {
			writeError(w, http.StatusBadRequest, "unknown event: "+rule.Event)
			return
		}
		conditions := rule.Conditions
		if conditions == nil {
			conditions = []WelinkEventCondition{}
		}
		encoded, err := json.Marshal(conditions)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save weLink event rules")
			return
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO welink_event_rule (workspace_id, event, enabled, conditions, title_template, body_template, updated_at)
			VALUES ($1, $2, $3, $4::jsonb, $5, $6, now())
			ON CONFLICT (workspace_id, event) DO UPDATE SET
				enabled = EXCLUDED.enabled,
				conditions = EXCLUDED.conditions,
				title_template = EXCLUDED.title_template,
				body_template = EXCLUDED.body_template,
				updated_at = now()`,
			req.WorkspaceID, rule.Event, rule.Enabled, string(encoded), rule.TitleTemplate, rule.BodyTemplate); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save weLink event rules")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink event rules")
		return
	}
	rules, err := h.welinkEventRules(ctx, req.WorkspaceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load weLink event rules")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"event_rules": rules})
}

// deleteWelinkNotifyWorkspaceData removes the workspace-owned WeLink rows
// during workspace teardown: the policies and, from A-2, the push queue and
// delivery log (workspaceDeletionManifest). global_admin, welink_installation
// and welink_user_binding are instance- or user-scoped and stay.
func deleteWelinkNotifyWorkspaceData(ctx context.Context, tx pgx.Tx, workspaceID pgtype.UUID) error {
	if _, err := tx.Exec(ctx, `DELETE FROM welink_delivery_log WHERE workspace_id = $1`, workspaceID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM welink_push_queue WHERE workspace_id = $1`, workspaceID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM welink_event_rule WHERE workspace_id = $1`, workspaceID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM welink_recipient_group WHERE workspace_id = $1`, workspaceID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `DELETE FROM welink_notify_policy WHERE workspace_id = $1`, workspaceID)
	return err
}
