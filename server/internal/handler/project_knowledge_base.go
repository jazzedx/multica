package handler

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// loadKnowledgeBaseProject resolves the workspace, project and visibility
// check shared by the project knowledge-base endpoints. Hidden private
// projects answer 404, exactly like a missing project.
func (h *Handler) loadKnowledgeBaseProject(w http.ResponseWriter, r *http.Request) (userID string, wsUUID pgtype.UUID, workspaceID string, project db.Project, ok bool) {
	var wsOK bool
	userID, wsUUID, workspaceID, wsOK = h.docWorkspace(w, r)
	if !wsOK {
		return "", pgtype.UUID{}, "", db.Project{}, false
	}
	projectUUID, parsed := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "project id")
	if !parsed {
		return "", pgtype.UUID{}, "", db.Project{}, false
	}
	project, err := h.Queries.GetProjectInWorkspace(r.Context(), db.GetProjectInWorkspaceParams{
		ID: projectUUID, WorkspaceID: wsUUID,
	})
	if err != nil {
		writeError(w, http.StatusNotFound, "project not found")
		return "", pgtype.UUID{}, "", db.Project{}, false
	}
	if !h.requireProjectVisible(w, r, workspaceID, project.ID, http.StatusNotFound, "project not found") {
		return "", pgtype.UUID{}, "", db.Project{}, false
	}
	return userID, wsUUID, workspaceID, project, true
}

// GetProjectKnowledgeBase locates the project's knowledge-base folder tree and
// parses its materials, knowledge entries and stage docs. It never writes.
func (h *Handler) GetProjectKnowledgeBase(w http.ResponseWriter, r *http.Request) {
	_, wsUUID, _, project, ok := h.loadKnowledgeBaseProject(w, r)
	if !ok {
		return
	}
	catalog, err := knowledgebase.LoadCatalog(r.Context(), h.Queries, wsUUID, uuidToString(project.ID), project.Title)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load project knowledge base")
		return
	}
	writeJSON(w, http.StatusOK, catalog)
}

type ensureProjectKnowledgeBaseResponse struct {
	*knowledgebase.Catalog
	CreatedFolders int `json:"created_folders"`
	CreatedDocs    int `json:"created_docs"`
}

// EnsureProjectKnowledgeBase creates the missing convention folders and the
// six base knowledge docs, then returns the parsed catalog. Re-running is a
// no-op and never rewrites existing docs.
func (h *Handler) EnsureProjectKnowledgeBase(w http.ResponseWriter, r *http.Request) {
	userID, wsUUID, workspaceID, project, ok := h.loadKnowledgeBaseProject(w, r)
	if !ok {
		return
	}
	actorType, actorID := h.resolveActor(r, userID, workspaceID)

	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to ensure project knowledge base")
		return
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)

	result, err := knowledgebase.Ensure(ctx, qtx, knowledgebase.EnsureInput{
		WorkspaceID: wsUUID,
		ProjectID:   project.ID,
		ProjectName: project.Title,
		AuthorType:  actorType,
		AuthorID:    parseUUID(actorID),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to ensure project knowledge base")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to ensure project knowledge base")
		return
	}
	writeJSON(w, http.StatusOK, ensureProjectKnowledgeBaseResponse{
		Catalog:        result.Catalog,
		CreatedFolders: result.CreatedFolders,
		CreatedDocs:    result.CreatedDocs,
	})
}

// GetProjectKnowledgeBaseTrace returns the bidirectional trace graph derived
// from stable IDs and links in the parsed catalog. Nothing is persisted.
func (h *Handler) GetProjectKnowledgeBaseTrace(w http.ResponseWriter, r *http.Request) {
	_, wsUUID, _, project, ok := h.loadKnowledgeBaseProject(w, r)
	if !ok {
		return
	}
	catalog, err := knowledgebase.LoadCatalog(r.Context(), h.Queries, wsUUID, uuidToString(project.ID), project.Title)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load project knowledge base")
		return
	}
	writeJSON(w, http.StatusOK, knowledgebase.BuildTrace(catalog))
}
