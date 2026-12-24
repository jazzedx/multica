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

	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/util"
)

// WeLink notification settings (VTX-329 A-1).
//
// A-1 is the configuration surface only: the global administrator role, the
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

	// welinkAccessWrite is the access level for a global administrator (or the
	// owner of the company admin workspace); welinkAccessRead for a workspace
	// admin, who sees only their own workspace.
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

// WelinkNotifyInstallation is the instance-wide WeLink app state. A-1 only
// ever reports not_connected: no credentials are stored yet.
type WelinkNotifyInstallation struct {
	Status string `json:"status"`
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

// WelinkNotifyDelivery is one row of the delivery log. A-1 has no sender, so
// the list is always empty.
type WelinkNotifyDelivery struct {
	ID          string  `json:"id"`
	Event       string  `json:"event"`
	RecipientID string  `json:"recipient_id"`
	Status      string  `json:"status"`
	Message     *string `json:"message"`
	DeliveredAt *string `json:"delivered_at"`
}

// WelinkNotifyConfigResponse is GET /api/welink/notify/config.
type WelinkNotifyConfigResponse struct {
	// Access is "write" for a global administrator or the owner of the company
	// admin workspace, "read" for a workspace admin reading their own workspace.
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

// GlobalAdminsResponse is GET /api/global-admins.
type GlobalAdminsResponse struct {
	GlobalAdminUserIDs []string `json:"global_admin_user_ids"`
	CanManage          bool     `json:"can_manage"`
}

type welinkNotifyAccess struct {
	CanRead               bool
	CanWrite              bool
	IsGlobalAdmin         bool
	IsAdminWorkspaceOwner bool
	// AdminWorkspaceEnabled is false when the configured company admin
	// workspace slug names no workspace; nobody can appoint global admins then.
	AdminWorkspaceEnabled bool
}

// isGlobalAdmin reports whether userID holds the instance-wide global
// administrator role.
func (h *Handler) isGlobalAdmin(ctx context.Context, userID string) (bool, error) {
	if userID == "" {
		return false, nil
	}
	var isAdmin bool
	err := h.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM global_admin WHERE user_id = $1)`, userID).Scan(&isAdmin)
	return isAdmin, err
}

// isAdminWorkspaceOwner reports whether userID owns the company admin
// workspace. The owner is the only person who appoints and removes global
// administrators.
func (h *Handler) isAdminWorkspaceOwner(ctx context.Context, userID string) (bool, bool, error) {
	if userID == "" {
		return false, false, nil
	}
	admin, enabled, err := h.companyAdminWorkspace(ctx)
	if err != nil {
		return false, false, err
	}
	if !enabled {
		return false, false, nil
	}
	member, err := h.getWorkspaceMember(ctx, userID, uuidToString(admin.ID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, true, nil
		}
		return false, true, err
	}
	return member.Role == "owner", true, nil
}

// welinkNotifyAccess resolves what the caller may do with a workspace's
// WeLink notification config: a global administrator or the admin workspace
// owner may read and write any workspace, a workspace admin may read only
// their own workspace, everyone else is refused.
func (h *Handler) welinkNotifyAccess(r *http.Request, workspaceID string) (welinkNotifyAccess, error) {
	var access welinkNotifyAccess
	userID := requestUserID(r)
	if userID == "" || workspaceID == "" {
		return access, nil
	}
	ctx := r.Context()
	globalAdmin, err := h.isGlobalAdmin(ctx, userID)
	if err != nil {
		return access, err
	}
	access.IsGlobalAdmin = globalAdmin
	owner, enabled, err := h.isAdminWorkspaceOwner(ctx, userID)
	if err != nil {
		return access, err
	}
	access.IsAdminWorkspaceOwner = owner
	access.AdminWorkspaceEnabled = enabled
	access.CanWrite = globalAdmin || owner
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

// canManageGlobalAdmins reports whether this request may appoint or remove
// global administrators: the caller owns the company admin workspace and is
// acting inside it.
func (h *Handler) canManageGlobalAdmins(r *http.Request) (bool, error) {
	admin, enabled, err := h.companyAdminWorkspace(r.Context())
	if err != nil || !enabled {
		return false, err
	}
	if h.resolveWorkspaceID(r) != uuidToString(admin.ID) {
		return false, nil
	}
	owner, _, err := h.isAdminWorkspaceOwner(r.Context(), requestUserID(r))
	if err != nil {
		return false, err
	}
	return owner, nil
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
		IsGlobalAdmin:         access.IsGlobalAdmin,
		CanManageGlobalAdmins: access.IsAdminWorkspaceOwner && access.AdminWorkspaceEnabled,
		Installation:          WelinkNotifyInstallation{Status: welinkInstallationNotConnected},
		Workspaces:            []WelinkNotifyWorkspaceRef{},
		Policies:              []WelinkNotifyPolicy{},
		Members:               []WelinkNotifyMember{},
		Deliveries:            []WelinkNotifyDelivery{},
	}
	if access.CanWrite {
		resp.Access = welinkAccessWrite
	}

	if status, err := h.welinkInstallationStatus(ctx); err != nil {
		slog.Warn("welink installation unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink installation")
		return
	} else if status != "" {
		resp.Installation.Status = status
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

	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) welinkInstallationStatus(ctx context.Context) (string, error) {
	var status string
	err := h.DB.QueryRow(ctx, `SELECT status FROM welink_installation ORDER BY created_at ASC LIMIT 1`).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if status != welinkInstallationActive {
		return welinkInstallationNotConnected, nil
	}
	return status, nil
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
// event is upserted, events left out are removed. Only a global administrator
// or the admin workspace owner may write. Every recipient must be a member of
// the workspace; a member without a WeLink binding may still be chosen (the
// page warns about it).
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
		writeError(w, http.StatusForbidden, "only a global administrator may change weLink notification policies")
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

// ListGlobalAdmins returns the global administrator user ids for the member
// badges, and whether the caller may appoint or remove them.
func (h *Handler) ListGlobalAdmins(w http.ResponseWriter, r *http.Request) {
	workspaceID := h.resolveWorkspaceID(r)
	userID := requestUserID(r)
	if workspaceID == "" || userID == "" {
		writeError(w, http.StatusForbidden, "workspace membership required")
		return
	}
	if _, err := h.getWorkspaceMember(r.Context(), userID, workspaceID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusForbidden, "workspace membership required")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load global administrators")
		return
	}
	ids, err := h.globalAdminUserIDs(r.Context())
	if err != nil {
		slog.Warn("global admins unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load global administrators")
		return
	}
	canManage, err := h.canManageGlobalAdmins(r)
	if err != nil {
		slog.Warn("global admin management check failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load global administrators")
		return
	}
	writeJSON(w, http.StatusOK, GlobalAdminsResponse{GlobalAdminUserIDs: ids, CanManage: canManage})
}

func (h *Handler) globalAdminUserIDs(ctx context.Context) ([]string, error) {
	rows, err := h.DB.Query(ctx, `SELECT user_id FROM global_admin ORDER BY created_at ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id pgtype.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, uuidToString(id))
	}
	return ids, rows.Err()
}

// AppointGlobalAdmin makes a member of the company admin workspace a global
// administrator. Only the owner of that workspace may do it.
func (h *Handler) AppointGlobalAdmin(w http.ResponseWriter, r *http.Request) {
	h.changeGlobalAdmin(w, r, true)
}

// RemoveGlobalAdmin removes a global administrator. Only the owner of the
// company admin workspace may do it.
func (h *Handler) RemoveGlobalAdmin(w http.ResponseWriter, r *http.Request) {
	h.changeGlobalAdmin(w, r, false)
}

func (h *Handler) changeGlobalAdmin(w http.ResponseWriter, r *http.Request, appoint bool) {
	targetID := chi.URLParam(r, "userId")
	if _, ok := parseUUIDOrBadRequest(w, targetID, "userId"); !ok {
		return
	}
	ctx := r.Context()
	canManage, err := h.canManageGlobalAdmins(r)
	if err != nil {
		slog.Warn("global admin management check failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to change the global administrator")
		return
	}
	if !canManage {
		writeError(w, http.StatusForbidden, "only the owner of the company admin workspace may change global administrators")
		return
	}
	if appoint {
		admin, enabled, err := h.companyAdminWorkspace(ctx)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to change the global administrator")
			return
		}
		if !enabled {
			writeError(w, http.StatusConflict, "the company admin workspace is not configured")
			return
		}
		if _, err := h.getWorkspaceMember(ctx, targetID, uuidToString(admin.ID)); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusBadRequest, "the user is not a member of the company admin workspace")
				return
			}
			writeError(w, http.StatusInternalServerError, "failed to change the global administrator")
			return
		}
		if _, err := h.DB.Exec(ctx, `
			INSERT INTO global_admin (user_id, appointed_by)
			VALUES ($1, $2)
			ON CONFLICT (user_id) DO NOTHING`, targetID, requestUserID(r)); err != nil {
			slog.Warn("global admin appoint failed", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to change the global administrator")
			return
		}
	} else {
		if _, err := h.DB.Exec(ctx, `DELETE FROM global_admin WHERE user_id = $1`, targetID); err != nil {
			slog.Warn("global admin removal failed", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to change the global administrator")
			return
		}
	}
	ids, err := h.globalAdminUserIDs(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load global administrators")
		return
	}
	writeJSON(w, http.StatusOK, GlobalAdminsResponse{GlobalAdminUserIDs: ids, CanManage: true})
}

// deleteWelinkNotifyWorkspaceData removes the workspace's WeLink notification
// policies during workspace teardown. welink_notify_policy is the only
// workspace-owned WeLink table (workspaceDeletionManifest); global_admin,
// welink_installation and welink_user_binding are instance- or user-scoped
// and stay.
func deleteWelinkNotifyWorkspaceData(ctx context.Context, tx pgx.Tx, workspaceID pgtype.UUID) error {
	_, err := tx.Exec(ctx, `DELETE FROM welink_notify_policy WHERE workspace_id = $1`, workspaceID)
	return err
}
