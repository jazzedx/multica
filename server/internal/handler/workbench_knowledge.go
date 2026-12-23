package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type knowledgeEntryWriteRequest struct {
	ProjectID        string                              `json:"projectId"`
	CategoryKey      string                              `json:"categoryKey"`
	DocID            string                              `json:"docId"`
	BaseRevision     int64                               `json:"baseRevision"`
	Action           string                              `json:"action"`
	Entry            *knowledgebase.KnowledgeEntryInput  `json:"entry"`
	Entries          []knowledgebase.KnowledgeEntryInput `json:"entries"`
	EntryID          string                              `json:"entryId"`
	Decision         string                              `json:"decision"`
	DecisionCode     string                              `json:"decisionCode"`
	ConfirmOverwrite bool                                `json:"confirmOverwrite"`
	Message          string                              `json:"message"`
}

func (h *Handler) knowledgeActor(r *http.Request, userID string, userUUID pgtype.UUID, workspaceID string) knowledgebase.WriteActor {
	actorType, actorID := h.resolveActor(r, userID, workspaceID)
	human := !isMachineCredentialActor(r) && actorType == "member"
	name := actorID
	if human {
		if user, err := h.Queries.GetUser(r.Context(), userUUID); err == nil && strings.TrimSpace(user.Name) != "" {
			name = user.Name
		}
	}
	return knowledgebase.WriteActor{Type: actorType, ID: actorID, Name: name, Human: human}
}

func writeKnowledgeWriteError(w http.ResponseWriter, err error) {
	var writeErr *knowledgebase.WriteError
	if errors.As(err, &writeErr) {
		body := map[string]any{"error": writeErr.Message}
		if writeErr.Code != "" {
			body["code"] = writeErr.Code
		}
		if writeErr.DocID != "" {
			body["doc_id"] = writeErr.DocID
			body["current_revision"] = writeErr.CurrentRevision
		}
		writeJSON(w, writeErr.Status, body)
		return
	}
	writeError(w, http.StatusInternalServerError, "failed to write project knowledge base")
}

// WorkbenchKnowledgeEntries validates and applies a knowledge-entry write for
// the research workbench. Only a person can confirm, unconfirm, deprecate or
// arbitrate an entry; non-human callers may only add/edit 待确认 entries and
// are rejected when they touch an existing 已确认 entry. Every write goes
// through the doc version/revision tables inside one transaction.
func (h *Handler) WorkbenchKnowledgeEntries(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return
	}
	workspaceID := h.resolveWorkspaceID(r)
	workspaceUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
	if _, err := h.Queries.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
		UserID: userUUID, WorkspaceID: workspaceUUID,
	}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusForbidden, "not a member of this workspace")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to verify workspace membership")
		return
	}

	var request knowledgeEntryWriteRequest
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	request.ProjectID = strings.TrimSpace(request.ProjectID)
	if request.ProjectID == "" {
		writeError(w, http.StatusBadRequest, "projectId is required")
		return
	}
	projectUUID, err := util.ParseUUID(request.ProjectID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "projectId must be a UUID")
		return
	}
	project, err := h.Queries.GetProjectInWorkspace(r.Context(), db.GetProjectInWorkspaceParams{
		ID: projectUUID, WorkspaceID: workspaceUUID,
	})
	if err != nil {
		writeError(w, http.StatusNotFound, "project not found")
		return
	}
	if !h.requireProjectVisible(w, r, workspaceID, project.ID, http.StatusNotFound, "project not found") {
		return
	}

	entries := make([]knowledgebase.KnowledgeEntryInput, 0, len(request.Entries)+1)
	if request.Entry != nil {
		entries = append(entries, *request.Entry)
	}
	entries = append(entries, request.Entries...)

	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to write knowledge entry")
		return
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)
	result, err := knowledgebase.WriteEntries(ctx, qtx, knowledgebase.WriteInput{
		WorkspaceID:      workspaceUUID,
		ProjectID:        project.ID,
		ProjectName:      project.Title,
		CategoryKey:      request.CategoryKey,
		DocID:            request.DocID,
		BaseRevision:     request.BaseRevision,
		Action:           request.Action,
		Entries:          entries,
		EntryID:          request.EntryID,
		Decision:         request.Decision,
		DecisionCode:     request.DecisionCode,
		ConfirmOverwrite: request.ConfirmOverwrite,
		Message:          request.Message,
		Actor:            h.knowledgeActor(r, userID, userUUID, workspaceID),
	})
	if err != nil {
		writeKnowledgeWriteError(w, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to write knowledge entry")
		return
	}
	writeJSON(w, http.StatusOK, result)
}

// WriteProjectKnowledgeConfirmationSheet idempotently writes the project's
// confirmation sheet into `04 复盘归档` and returns the doc summary.
func (h *Handler) WriteProjectKnowledgeConfirmationSheet(w http.ResponseWriter, r *http.Request) {
	userID, wsUUID, workspaceID, project, ok := h.loadKnowledgeBaseProject(w, r)
	if !ok {
		return
	}
	var request struct {
		LockedOnly bool   `json:"lockedOnly"`
		Message    string `json:"message"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil && !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	userUUID, err := util.ParseUUID(userID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to export confirmation sheet")
		return
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)
	result, err := knowledgebase.WriteConfirmationSheet(ctx, qtx, knowledgebase.ConfirmationSheetInput{
		WorkspaceID: wsUUID,
		ProjectID:   project.ID,
		ProjectName: project.Title,
		LockedOnly:  request.LockedOnly,
		Message:     request.Message,
		Actor:       h.knowledgeActor(r, userID, userUUID, workspaceID),
	})
	if err != nil {
		writeKnowledgeWriteError(w, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to export confirmation sheet")
		return
	}
	writeJSON(w, http.StatusOK, result)
}

// GetProjectKnowledgeChanges compares each knowledge document against its
// previous saved version so the client diff lens reads revision history
// instead of classifying entries heuristically.
func (h *Handler) GetProjectKnowledgeChanges(w http.ResponseWriter, r *http.Request) {
	_, wsUUID, _, project, ok := h.loadKnowledgeBaseProject(w, r)
	if !ok {
		return
	}
	changes, err := knowledgebase.LoadChanges(r.Context(), h.Queries, wsUUID, uuidToString(project.ID), project.Title)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load project knowledge changes")
		return
	}
	writeJSON(w, http.StatusOK, changes)
}
