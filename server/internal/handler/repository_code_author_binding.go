package handler

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
)

// Admin-configurable bindings between a Git author name and a workspace
// member (VTX-438). The code activity page's contributor detail lets an admin
// pin a commit author to a Multica user; the same binding feeds every board
// that counts code by member (workload and platform), so correcting one author
// fixes all of them.

type repositoryCodeAuthorBindingRequest struct {
	Author string `json:"author"`
	UserID string `json:"user_id"`
}

type repositoryCodeAuthorBindingResponse struct {
	Author    string `json:"author"`
	AuthorKey string `json:"author_key"`
	UserID    string `json:"user_id"`
	UserName  string `json:"user_name"`
	Match     string `json:"match"`
	Cleared   bool   `json:"cleared,omitempty"`
}

// SetRepositoryCodeAuthorBinding serves PUT
// /api/workspaces/{id}/repository-activity/author-bindings. Only workspace
// owners and admins may pin a Git author to a member. The binding wins over
// the automatic rules and can be changed or cleared at any time.
func (h *Handler) SetRepositoryCodeAuthorBinding(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id := chi.URLParam(r, "id")
	wsID, ok := parseUUIDOrBadRequest(w, id, "workspace id")
	if !ok {
		return
	}
	member, ok := h.workspaceMember(w, r, id)
	if !ok {
		return
	}
	if !isWorkspaceAdmin(member) {
		writeError(w, http.StatusForbidden, "workspace admin required")
		return
	}
	var req repositoryCodeAuthorBindingRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	author := strings.TrimSpace(req.Author)
	authorKey := normalizeCodeAuthor(author)
	if authorKey == "" {
		writeError(w, http.StatusBadRequest, "author is required")
		return
	}
	userID, ok := parseUUIDOrBadRequest(w, req.UserID, "user id")
	if !ok {
		return
	}
	var isMember bool
	if err := h.DB.QueryRow(r.Context(), `
		SELECT EXISTS (
			SELECT 1 FROM member WHERE workspace_id = $1::uuid AND user_id = $2::uuid
		)`, wsID, userID).Scan(&isMember); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check workspace member")
		return
	}
	if !isMember {
		writeError(w, http.StatusBadRequest, "user is not a workspace member")
		return
	}
	if _, err := h.DB.Exec(r.Context(), `
		INSERT INTO repository_code_author_binding (workspace_id, author_key, author_name, user_id, created_by)
		VALUES ($1::uuid, $2, $3, $4::uuid, $5::uuid)
		ON CONFLICT (workspace_id, author_key) DO UPDATE
		SET author_name = EXCLUDED.author_name,
		    user_id = EXCLUDED.user_id,
		    created_by = EXCLUDED.created_by,
		    updated_at = now()
	`, wsID, authorKey, author, userID, member.UserID); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save author binding")
		return
	}
	var userName string
	if err := h.DB.QueryRow(r.Context(), `SELECT name FROM "user" WHERE id = $1::uuid`, userID).Scan(&userName); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to read bound user")
		return
	}
	writeJSON(w, http.StatusOK, repositoryCodeAuthorBindingResponse{
		Author: author, AuthorKey: authorKey, UserID: uuidToString(userID),
		UserName: userName, Match: "manual",
	})
}

// ClearRepositoryCodeAuthorBinding serves DELETE
// /api/workspaces/{id}/repository-activity/author-bindings?author=... and
// removes the admin's manual pin, letting the automatic rules resolve the
// author again.
func (h *Handler) ClearRepositoryCodeAuthorBinding(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id := chi.URLParam(r, "id")
	wsID, ok := parseUUIDOrBadRequest(w, id, "workspace id")
	if !ok {
		return
	}
	member, ok := h.workspaceMember(w, r, id)
	if !ok {
		return
	}
	if !isWorkspaceAdmin(member) {
		writeError(w, http.StatusForbidden, "workspace admin required")
		return
	}
	author := strings.TrimSpace(r.URL.Query().Get("author"))
	authorKey := normalizeCodeAuthor(author)
	if authorKey == "" {
		writeError(w, http.StatusBadRequest, "author is required")
		return
	}
	if _, err := h.DB.Exec(r.Context(), `
		DELETE FROM repository_code_author_binding
		WHERE workspace_id = $1::uuid AND author_key = $2
	`, wsID, authorKey); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to clear author binding")
		return
	}
	writeJSON(w, http.StatusOK, repositoryCodeAuthorBindingResponse{
		Author: author, AuthorKey: authorKey, Cleared: true,
	})
}
