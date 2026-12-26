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
)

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

// WelinkNotifyPolicy is one event's policy in a workspace.
type WelinkNotifyPolicy struct {
	Event        string   `json:"event"`
	MinLevel     *string  `json:"min_level"`
	RecipientIDs []string `json:"recipient_ids"`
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
}

// WelinkNotifyPolicyInput is one policy in a save request.
type WelinkNotifyPolicyInput struct {
	Event        string   `json:"event"`
	MinLevel     *string  `json:"min_level"`
	RecipientIDs []string `json:"recipient_ids"`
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
		SELECT event, min_level, recipient_ids
		FROM welink_notify_policy
		WHERE workspace_id = $1
		ORDER BY event ASC`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	policies := []WelinkNotifyPolicy{}
	for rows.Next() {
		var event string
		var minLevel *string
		var raw []byte
		if err := rows.Scan(&event, &minLevel, &raw); err != nil {
			return nil, err
		}
		recipients := []string{}
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &recipients); err != nil {
				recipients = []string{}
			}
		}
		policies = append(policies, WelinkNotifyPolicy{
			Event:        event,
			MinLevel:     minLevel,
			RecipientIDs: recipients,
		})
	}
	return policies, rows.Err()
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
// event is upserted, events left out are removed. Only a platform
// administrator may write. Every recipient must be a member of the workspace;
// a member without a WeLink binding may still be chosen (the page warns about
// it).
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

	type validatedPolicy struct {
		event        string
		minLevel     *string
		recipientIDs []string
	}
	validated := make([]validatedPolicy, 0, len(req.Policies))
	seen := map[string]bool{}
	for _, input := range req.Policies {
		if !welinkEvents[input.Event] {
			writeError(w, http.StatusBadRequest, "unknown event: "+input.Event)
			return
		}
		if seen[input.Event] {
			writeError(w, http.StatusBadRequest, "duplicate event: "+input.Event)
			return
		}
		seen[input.Event] = true
		level, err := welinkPolicyDefaults(input.Event, input.MinLevel)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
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
		validated = append(validated, validatedPolicy{event: input.Event, minLevel: level, recipientIDs: recipients})
	}

	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
		return
	}
	defer tx.Rollback(ctx)

	for _, policy := range validated {
		encoded, err := json.Marshal(policy.recipientIDs)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
			return
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO welink_notify_policy (workspace_id, event, min_level, recipient_ids, channel, updated_by, updated_at)
			VALUES ($1, $2, $3, $4::jsonb, $5, $6, now())
			ON CONFLICT (workspace_id, event) DO UPDATE SET
				min_level = EXCLUDED.min_level,
				recipient_ids = EXCLUDED.recipient_ids,
				channel = EXCLUDED.channel,
				updated_by = EXCLUDED.updated_by,
				updated_at = now()`,
			req.WorkspaceID, policy.event, policy.minLevel, string(encoded), welinkChannelNotificationCenter, requestUserID(r)); err != nil {
			slog.Warn("welink notify policy save failed", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
			return
		}
	}
	events := make([]string, 0, len(validated))
	for _, policy := range validated {
		events = append(events, policy.event)
	}
	if _, err := tx.Exec(ctx, `
		DELETE FROM welink_notify_policy
		WHERE workspace_id = $1 AND NOT (event = ANY($2::text[]))`, req.WorkspaceID, events); err != nil {
		slog.Warn("welink notify policy cleanup failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save weLink notification policies")
		return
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
	_, err := tx.Exec(ctx, `DELETE FROM welink_notify_policy WHERE workspace_id = $1`, workspaceID)
	return err
}
