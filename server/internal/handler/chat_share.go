package handler

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type sharedChatText struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type chatSharePreview struct {
	Messages    []sharedChatText `json:"messages"`
	Fingerprint string           `json:"fingerprint"`
}

// Render excerpts as inert text on every surface. Never forward signed URLs,
// attachment metadata, task IDs, tool output, quick actions or channel commands.
func (h *Handler) sharePreview(ctx context.Context, wsID, sessionID pgtype.UUID, ids []pgtype.UUID) (chatSharePreview, error) {
	var preview chatSharePreview
	rows, err := h.Queries.ListChatShareMessages(ctx, db.ListChatShareMessagesParams{WorkspaceID: wsID, ChatSessionID: sessionID, MessageIds: ids})
	if err != nil {
		return preview, err
	}
	// ANY deduplicates, so duplicates, foreign IDs and hidden messages all
	// invalidate the entire selection instead of silently dropping context.
	if len(rows) == 0 || len(rows) != len(ids) {
		return preview, nil
	}
	size := 0
	for _, m := range rows {
		size += len(m.Content)
		if size > 128*1024 {
			return chatSharePreview{}, nil
		}
		text := redactShareText(m.Content)
		if text == "" {
			return chatSharePreview{}, nil
		}
		preview.Messages = append(preview.Messages, sharedChatText{Role: m.Role, Content: text})
	}
	raw, err := json.Marshal(preview.Messages)
	if err != nil {
		return chatSharePreview{}, err
	}
	preview.Fingerprint = fmt.Sprintf("%x", sha256.Sum256(raw))
	return preview, nil
}

func (h *Handler) chatShareMember(w http.ResponseWriter, r *http.Request) (db.Member, bool) {
	w.Header().Set("Cache-Control", "private, no-store")
	ws := h.resolveWorkspaceID(r)
	m, ok := h.requireWorkspaceRole(w, r, ws, "workspace not found", "owner", "admin", "member")
	if !ok {
		return db.Member{}, false
	}
	actor, _ := h.resolveActor(r, requestUserID(r), ws)
	if actsAsAgent(r, actor) || !h.requestIsUser(r, m.UserID) {
		writeError(w, 403, humanActorOnlyMessage)
		return db.Member{}, false
	}
	u, err := h.Queries.GetUser(r.Context(), m.UserID)
	if err != nil || u.Kind != "human" || u.DeletedAt.Valid {
		writeError(w, 403, humanActorOnlyMessage)
		return db.Member{}, false
	}
	return m, true
}

func (h *Handler) ownedShareSession(w http.ResponseWriter, r *http.Request) (db.Member, db.ChatSession, bool) {
	m, ok := h.chatShareMember(w, r)
	if !ok {
		return m, db.ChatSession{}, false
	}
	ws := uuidToString(m.WorkspaceID)
	session, ok := h.gatePublicChatSessionForUser(w, r, uuidToString(m.UserID), ws, chi.URLParam(r, "sessionId"))
	if !ok || !h.requireChatProjectVisible(w, r, ws, session.ProjectID, session.AgentID) {
		return m, session, false
	}
	return m, session, true
}

func (h *Handler) PreviewChatShare(w http.ResponseWriter, r *http.Request) {
	h.prepareChatShare(w, r, false)
}
func (h *Handler) CreateChatShare(w http.ResponseWriter, r *http.Request) {
	h.prepareChatShare(w, r, true)
}

func (h *Handler) prepareChatShare(w http.ResponseWriter, r *http.Request, create bool) {
	m, cs, ok := h.ownedShareSession(w, r)
	if !ok {
		return
	}
	var input struct {
		MessageIDs  []string `json:"message_ids"`
		Fingerprint string   `json:"fingerprint"`
		Days        int32    `json:"days"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil || len(input.MessageIDs) == 0 || len(input.MessageIDs) > 100 ||
		(create && input.Days != 1 && input.Days != 7 && input.Days != 30) {
		writeError(w, 400, "invalid chat share selection or expiration")
		return
	}
	ids := make([]pgtype.UUID, 0, len(input.MessageIDs))
	for _, s := range input.MessageIDs {
		id, ok := parseUUIDOrBadRequest(w, s, "message_id")
		if !ok {
			return
		}
		ids = append(ids, id)
	}
	preview, err := h.sharePreview(r.Context(), m.WorkspaceID, cs.ID, ids)
	if err != nil {
		writeError(w, 500, "could not prepare chat excerpt")
		return
	}
	if len(preview.Messages) == 0 || (create && input.Fingerprint != preview.Fingerprint) {
		writeError(w, 409, "selection unavailable, too large, or changed")
		return
	}
	if !create {
		writeJSON(w, 200, preview)
		return
	}
	share, err := h.Queries.CreateChatShare(r.Context(), db.CreateChatShareParams{
		WorkspaceID: m.WorkspaceID, ChatSessionID: cs.ID, CreatorID: m.UserID, MemberID: m.ID, AgentID: cs.AgentID, ProjectID: cs.ProjectID,
		MessageIds: ids, Fingerprint: preview.Fingerprint, Days: input.Days,
	})
	if err != nil {
		writeError(w, 500, "could not create chat share")
		return
	}
	writeJSON(w, 201, share)
}

func (h *Handler) ListChatShares(w http.ResponseWriter, r *http.Request) {
	m, cs, ok := h.ownedShareSession(w, r)
	if !ok {
		return
	}
	rows, err := h.Queries.ListChatShares(r.Context(), db.ListChatSharesParams{WorkspaceID: m.WorkspaceID, ChatSessionID: cs.ID, CreatorID: m.UserID, MemberID: m.ID})
	if err != nil {
		writeError(w, 500, "could not list chat shares")
		return
	}
	writeJSON(w, 200, rows)
}

func (h *Handler) RevokeChatShare(w http.ResponseWriter, r *http.Request) {
	m, ok := h.chatShareMember(w, r)
	if !ok {
		return
	}
	// A creator can still revoke a link after losing access to the agent.
	cs, ok := h.loadChatSessionForUser(w, r, uuidToString(m.UserID), uuidToString(m.WorkspaceID), chi.URLParam(r, "sessionId"))
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "shareId"), "share_id")
	if !ok {
		return
	}
	rows, err := h.Queries.RevokeChatShare(r.Context(), db.RevokeChatShareParams{WorkspaceID: m.WorkspaceID, ChatSessionID: cs.ID, CreatorID: m.UserID, ID: id})
	if err != nil {
		writeError(w, 500, "could not revoke chat share")
		return
	}
	if rows != 1 {
		writeError(w, 404, "chat share unavailable")
		return
	}
	w.WriteHeader(204)
}

// Reading a share never grants access to the original session or to a run.
// Revalidate the source and both people's current access on every read.
func (h *Handler) ReadChatShare(w http.ResponseWriter, r *http.Request) {
	m, ok := h.chatShareMember(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "shareId"), "share_id")
	if !ok {
		return
	}
	ctx := r.Context()
	s, visible, err := h.liveChatShare(ctx, m.WorkspaceID, id, m.UserID)
	if err != nil {
		writeError(w, 500, "could not read chat share")
		return
	}
	if !visible {
		writeError(w, 404, "chat share unavailable")
		return
	}
	preview, err := h.sharePreview(ctx, s.WorkspaceID, s.ChatSessionID, s.MessageIds)
	if err != nil {
		writeError(w, 500, "could not read chat share")
		return
	}
	if len(preview.Messages) == 0 || preview.Fingerprint != s.Fingerprint {
		writeError(w, 404, "chat share unavailable")
		return
	}
	writeJSON(w, 200, map[string]any{"messages": preview.Messages, "expires_at": s.ExpiresAt, "created_at": s.CreatedAt})
}

// liveChatShare tells a link that is gone or closed to this viewer apart from a
// failed read. Readers treat the first as final and retry the second.
func (h *Handler) liveChatShare(ctx context.Context, ws, id, viewer pgtype.UUID) (db.ChatShare, bool, error) {
	s, err := h.Queries.GetLiveChatShare(ctx, db.GetLiveChatShareParams{WorkspaceID: ws, ID: id})
	if err != nil {
		return s, false, ignoreNoRows(err)
	}
	visible, err := h.chatShareVisible(ctx, s, viewer)
	return s, visible, err
}

func ignoreNoRows(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	return err
}

func (h *Handler) chatShareVisible(ctx context.Context, s db.ChatShare, viewer pgtype.UUID) (bool, error) {
	a, err := h.Queries.GetAgent(ctx, s.AgentID)
	if err != nil || a.WorkspaceID != s.WorkspaceID {
		return false, ignoreNoRows(err)
	}
	for _, uid := range []pgtype.UUID{s.CreatorID, viewer} {
		if !h.canAccessPrivateAgent(ctx, a, "member", uuidToString(uid), uuidToString(s.WorkspaceID)) {
			// The check answers no when its own read was cut short.
			return false, ctx.Err()
		}
	}
	if !s.ProjectID.Valid {
		return true, nil
	}
	if _, err := h.Queries.GetProjectInWorkspace(ctx, db.GetProjectInWorkspaceParams{ID: s.ProjectID, WorkspaceID: s.WorkspaceID}); err != nil {
		return false, ignoreNoRows(err)
	}
	principals := []pgtype.UUID{s.CreatorID, viewer}
	if a.OwnerID.Valid {
		principals = append(principals, a.OwnerID)
	}
	hidden, err := projectaccess.ForPrincipals(ctx, h.Queries, s.WorkspaceID, principals...)
	return err == nil && hidden.CanSeeProject(s.ProjectID), err
}
