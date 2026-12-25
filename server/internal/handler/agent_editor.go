package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/agentinvoke"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func editableOriginal(a db.Agent) bool {
	return a.Kind == "user" && a.OwnerID.Valid && !a.SystemKey.Valid && !a.DefinitionSourceID.Valid && !a.ArchivedAt.Valid
}

func (h *Handler) humanAgentEditor(r *http.Request, a db.Agent) bool {
	actor, _ := h.resolveActor(r, requestUserID(r), uuidToString(a.WorkspaceID))
	return !actsAsAgent(r, actor) && editableOriginal(a)
}

func editorIDs(ctx context.Context, q *db.Queries, a db.Agent) ([]pgtype.UUID, error) {
	return q.ListAgentEditorIDs(ctx, db.ListAgentEditorIDsParams{WorkspaceID: a.WorkspaceID, AgentID: a.ID, OwnerID: a.OwnerID})
}

// Allowed checks membership and the original share targets, including for
// shared definitions. Editing never changes where or as whom those run.
func editorInAudience(ctx context.Context, q *db.Queries, a db.Agent, user pgtype.UUID) bool {
	return a.PermissionMode == permissionModePublicTo && user != a.OwnerID &&
		agentinvoke.Allowed(ctx, q, a, "member", uuidToString(user), "", uuidToString(a.WorkspaceID))
}

// Lock the agent first so revocation, audience changes and edits are ordered.
// Always authorize against the locked row, including its current owner.
func (h *Handler) lockAgentEdit(w http.ResponseWriter, r *http.Request, a db.Agent) (pgx.Tx, db.Agent, bool) {
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, 500, "failed to start agent update")
		return nil, db.Agent{}, false
	}
	locked, err := h.Queries.WithTx(tx).GetAgentForUpdate(r.Context(), a.ID)
	if err != nil || locked.WorkspaceID != a.WorkspaceID || locked.OwnerID != a.OwnerID || locked.Kind != "user" {
		tx.Rollback(r.Context())
		writeError(w, 409, "agent changed, reload and try again")
		return nil, db.Agent{}, false
	}
	return tx, locked, true
}

// Only the three text fields and workspace skill bindings use this gate.
// Other settings, credentials and lifecycle operations keep canManageAgent.
func (h *Handler) beginAgentContentEdit(w http.ResponseWriter, r *http.Request, a db.Agent) (pgx.Tx, db.Agent, bool) {
	m, ok := h.requireWorkspaceRole(w, r, uuidToString(a.WorkspaceID), "agent not found", "owner", "admin", "member")
	if !ok {
		return nil, a, false
	}
	if h.hasAgentManagementRole(r, a, m) {
		return nil, a, true
	}
	if !h.humanAgentEditor(r, a) || a.PermissionMode != permissionModePublicTo {
		writeError(w, 403, "only the agent owner can manage this agent")
		return nil, a, false
	}
	tx, locked, ok := h.lockAgentEdit(w, r, a)
	if !ok {
		return nil, a, false
	}
	q := h.Queries.WithTx(tx)
	ids, err := editorIDs(r.Context(), q, locked)
	if err != nil || !editableOriginal(locked) || !slices.Contains(ids, m.UserID) || !editorInAudience(r.Context(), q, locked, m.UserID) {
		tx.Rollback(r.Context())
		writeError(w, 403, "only the agent owner can manage this agent")
		return nil, a, false
	}
	return tx, locked, true
}

// ListOwnedAgentEditors keeps the owner-only roster out of shared agent
// responses, broadcasts and per-row requests. Never accept an owner ID as input.
func (h *Handler) ListOwnedAgentEditors(w http.ResponseWriter, r *http.Request) {
	ws := h.resolveWorkspaceID(r)
	m, ok := h.requireWorkspaceRole(w, r, ws, "workspace not found", "owner", "admin", "member")
	if !ok {
		return
	}
	actor, _ := h.resolveActor(r, requestUserID(r), ws)
	if actsAsAgent(r, actor) || !h.requestIsUser(r, m.UserID) {
		writeError(w, http.StatusForbidden, "only a person can view their agent editors")
		return
	}
	rows, err := h.Queries.ListOwnedAgentEditors(r.Context(), db.ListOwnedAgentEditorsParams{
		WorkspaceID: m.WorkspaceID, OwnerID: m.UserID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load agent editors")
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, map[string]any{"editors": rows})
}

func (h *Handler) GetAgentEditors(w http.ResponseWriter, r *http.Request) {
	a, ok := h.loadAgentForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	ws := uuidToString(a.WorkspaceID)
	m, ok := h.requireWorkspaceRole(w, r, ws, "agent not found", "owner", "admin", "member")
	if !ok {
		return
	}
	if !h.humanAgentEditor(r, a) || !h.canAccessPrivateAgent(r.Context(), a, "member", requestUserID(r), ws) {
		writeError(w, 403, "agent editors unavailable")
		return
	}
	ids, err := editorIDs(r.Context(), h.Queries, a)
	if err != nil {
		writeError(w, 500, "failed to read editors")
		return
	}
	// Never disclose the roster or edit history to another member.
	if !h.requestIsUser(r, a.OwnerID) {
		writeJSON(w, 200, map[string]any{"can_edit": slices.Contains(ids, m.UserID) && editorInAudience(r.Context(), h.Queries, a, m.UserID)})
		return
	}
	history, err := h.Queries.ListAgentEditorRevisions(r.Context(), db.ListAgentEditorRevisionsParams{WorkspaceID: a.WorkspaceID, AgentID: a.ID, OwnerID: a.OwnerID})
	if err != nil {
		writeError(w, 500, "failed to read edit history")
		return
	}
	writeJSON(w, 200, map[string]any{"can_edit": true, "editor_ids": ids, "history": history})
}

func (h *Handler) beginOwnerEdit(w http.ResponseWriter, r *http.Request) (pgx.Tx, db.Agent, bool) {
	a, ok := h.loadAgentForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return nil, a, false
	}
	if _, ok := h.requireWorkspaceRole(w, r, uuidToString(a.WorkspaceID), "agent not found", "owner", "admin", "member"); !ok {
		return nil, a, false
	}
	if !h.humanAgentEditor(r, a) || !h.requestIsUser(r, a.OwnerID) {
		writeError(w, 403, "only the agent owner may manage editors")
		return nil, a, false
	}
	tx, a, ok := h.lockAgentEdit(w, r, a)
	if !ok {
		return nil, a, false
	}
	if !editableOriginal(a) {
		tx.Rollback(r.Context())
		writeError(w, 403, "cannot edit this agent")
		return nil, a, false
	}
	return tx, a, true
}

func (h *Handler) SetAgentEditor(w http.ResponseWriter, r *http.Request) {
	uid, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "userID"), "user_id")
	if !ok {
		return
	}
	var req struct {
		Enabled *bool `json:"enabled"`
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil || req.Enabled == nil {
		writeError(w, 400, "enabled is required")
		return
	}
	tx, a, ok := h.beginOwnerEdit(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	defer tx.Rollback(ctx)
	q := h.Queries.WithTx(tx)
	if *req.Enabled {
		if !editorInAudience(ctx, q, a, uid) {
			writeError(w, 403, "share the agent with this member first")
			return
		}
		rows, err := q.GrantAgentEditor(ctx, db.GrantAgentEditorParams{AgentID: a.ID, WorkspaceID: a.WorkspaceID, OwnerID: a.OwnerID, UserID: uid})
		if err != nil {
			writeError(w, 500, "failed to save editor")
			return
		}
		if rows != 1 {
			writeError(w, 400, "choose a regular workspace member")
			return
		}
	} else if err := q.RevokeAgentEditor(ctx, db.RevokeAgentEditorParams{WorkspaceID: a.WorkspaceID, AgentID: a.ID, UserID: uid}); err != nil {
		writeError(w, 500, "failed to revoke editor")
		return
	}
	if tx.Commit(ctx) != nil {
		writeError(w, 500, "failed to save editors")
		return
	}
	h.publishAgentEditorChange(a)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) publishAgentEditorChange(a db.Agent) {
	h.publish(protocol.EventAgentStatus, uuidToString(a.WorkspaceID), "member", uuidToString(a.OwnerID), map[string]any{"agent_id": uuidToString(a.ID)})
}

type agentEditorSnapshot struct {
	Name         *string                          `json:"name,omitempty"`
	Description  *string                          `json:"description,omitempty"`
	Instructions *string                          `json:"instructions,omitempty"`
	Skills       *[]db.ListEditorSkillBindingsRow `json:"skills,omitempty"`
}

// Save only the fields touched by the operation. Undoing an instruction edit
// must not roll back a later rename, a skill change or any access decisions.
func recordAgentEdit(w http.ResponseWriter, r *http.Request, q *db.Queries, a db.Agent, fields []string) bool {
	ctx := r.Context()
	var before agentEditorSnapshot
	for _, key := range fields {
		switch key {
		case "name":
			before.Name = &a.Name
		case "description":
			before.Description = &a.Description
		case "instructions":
			before.Instructions = &a.Instructions
		case "skills":
			skills, err := q.ListEditorSkillBindings(ctx, a.ID)
			if err != nil {
				writeError(w, 500, "failed to read agent skills")
				return false
			}
			before.Skills = &skills
		default:
			writeError(w, 403, "editors can only change name, description, instructions and skills")
			return false
		}
	}
	snapshot, err := json.Marshal(before)
	if err == nil {
		err = q.RecordAgentEditorRevision(ctx, db.RecordAgentEditorRevisionParams{
			WorkspaceID: a.WorkspaceID, AgentID: a.ID, OwnerID: a.OwnerID,
			ActorID: parseUUID(requestUserID(r)), Fields: fields, Previous: snapshot,
		})
	}
	if err == nil {
		err = q.TrimAgentEditorRevisions(ctx, db.TrimAgentEditorRevisionsParams{WorkspaceID: a.WorkspaceID, AgentID: a.ID})
	}
	if err != nil {
		writeError(w, 500, "failed to save edit history")
		return false
	}
	return true
}

func (h *Handler) RestoreAgentEditorRevision(w http.ResponseWriter, r *http.Request) {
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "revisionID"), "revision_id")
	if !ok {
		return
	}
	tx, a, ok := h.beginOwnerEdit(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	defer tx.Rollback(ctx)
	q := h.Queries.WithTx(tx)
	revision, err := q.GetAgentEditorRevision(ctx, db.GetAgentEditorRevisionParams{ID: id, WorkspaceID: a.WorkspaceID, AgentID: a.ID, OwnerID: a.OwnerID})
	if err != nil {
		writeError(w, 404, "revision not found")
		return
	}
	var previous agentEditorSnapshot
	if json.Unmarshal(revision.Previous, &previous) != nil {
		writeError(w, 500, "invalid revision")
		return
	}
	if !recordAgentEdit(w, r, q, a, revision.Fields) {
		return
	}
	if previous.Skills != nil {
		bindings := *previous.Skills
		ids := make([]pgtype.UUID, 0, len(bindings))
		for _, s := range bindings {
			ids = append(ids, s.SkillID)
		}
		m, err := q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{WorkspaceID: a.WorkspaceID, UserID: a.OwnerID})
		if err != nil {
			writeError(w, 403, "workspace membership required")
			return
		}
		viewer := skillViewer{userID: a.OwnerID, admin: roleAllowed(m.Role, "admin", "owner")}
		if !validateAgentSkillIDsInWorkspace(q, w, r, a, ids, viewer) || rejectAgentSkillOverrides(q, w, r, a, len(ids)) {
			return
		}
		if q.RemoveAgentSkillsNotIn(ctx, db.RemoveAgentSkillsNotInParams{AgentID: a.ID, KeepSkillIds: ids}) != nil {
			writeError(w, 500, "failed to restore skills")
			return
		}
		for _, s := range bindings {
			if q.AddAgentSkill(ctx, db.AddAgentSkillParams{AgentID: a.ID, SkillID: s.SkillID}) != nil {
				writeError(w, 500, "failed to restore skill")
				return
			}
			if _, err := q.SetAgentSkillEnabled(ctx, db.SetAgentSkillEnabledParams{AgentID: a.ID, SkillID: s.SkillID, Enabled: s.Enabled}); err != nil {
				writeError(w, 500, "failed to restore skill state")
				return
			}
		}
	} else {
		params := db.UpdateAgentParams{ID: a.ID}
		if previous.Name != nil {
			params.Name = pgtype.Text{Valid: true, String: *previous.Name}
		}
		if previous.Description != nil {
			params.Description = pgtype.Text{Valid: true, String: *previous.Description}
		}
		if previous.Instructions != nil {
			params.Instructions = pgtype.Text{Valid: true, String: *previous.Instructions}
		}
		if _, err := q.UpdateAgent(ctx, params); err != nil {
			if isAgentNameConflict(err) {
				writeError(w, 409, "agent name already in use")
				return
			}
			writeError(w, 500, "failed to restore agent")
			return
		}
	}
	if tx.Commit(ctx) != nil {
		writeError(w, 500, "failed to restore revision")
		return
	}
	h.publishAgentEditorChange(a)
	w.WriteHeader(http.StatusNoContent)
}

// Serialize binding changes with restores, and validate the locked agent's
// runtime using the same connection as the binding update.
func (h *Handler) beginAgentSkillEdit(w http.ResponseWriter, r *http.Request, a db.Agent) (pgx.Tx, db.Agent, bool) {
	tx, a, ok := h.beginAgentContentEdit(w, r, a)
	if !ok {
		return nil, a, false
	}
	if tx == nil {
		return h.lockAgentEdit(w, r, a)
	}
	if !recordAgentEdit(w, r, h.Queries.WithTx(tx), a, []string{"skills"}) {
		tx.Rollback(r.Context())
		return nil, a, false
	}
	return tx, a, true
}

func rejectAgentSkillOverrides(q *db.Queries, w http.ResponseWriter, r *http.Request, a db.Agent, count int) bool {
	if count == 0 || !a.RuntimeID.Valid {
		return false
	}
	rt, err := q.GetAgentRuntimeForWorkspace(r.Context(), db.GetAgentRuntimeForWorkspaceParams{ID: a.RuntimeID, WorkspaceID: a.WorkspaceID})
	if err != nil {
		writeError(w, 400, "cannot resolve agent runtime")
		return true
	}
	if rt.Provider == "qoder_cloud" {
		if err := (qoderOverrides{skills: count}).validate(); err != nil {
			writeError(w, 400, err.Error())
			return true
		}
	}
	return false
}
