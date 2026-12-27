package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/custom/workbench"
	"github.com/multica-ai/multica/server/internal/util"
)

const researchReviewBodyLimit = 4 << 20

type researchReviewResponse struct {
	ProjectID string                        `json:"project_id"`
	Revision  int64                         `json:"revision"`
	UpdatedAt string                        `json:"updated_at"`
	UpdatedBy string                        `json:"updated_by"`
	Store     workbench.ReviewState         `json:"store"`
	Applied   *workbench.ExtractionResult   `json:"applied,omitempty"`
	Record    *workbench.ReviewRecord       `json:"record,omitempty"`
	Imported  *workbench.LegacyImportResult `json:"imported,omitempty"`
}

func (h *Handler) researchReviewActor(r *http.Request, userID, workspaceID string) workbench.ReviewActor {
	userUUID, err := util.ParseUUID(userID)
	if err != nil {
		return workbench.ReviewActor{Type: "member", ID: userID, Human: false}
	}
	actor := h.knowledgeActor(r, userID, userUUID, workspaceID)
	return workbench.ReviewActor{Type: actor.Type, ID: actor.ID, Name: actor.Name, Human: actor.Human}
}

func (h *Handler) researchReviewUpdatedByName(r *http.Request, doc workbench.ReviewDocument, fallback string) string {
	if name := strings.TrimSpace(fallback); name != "" {
		return name
	}
	if doc.UpdatedByID == "" {
		return ""
	}
	userUUID, err := util.ParseUUID(doc.UpdatedByID)
	if err != nil {
		return doc.UpdatedByID
	}
	if user, err := h.Queries.GetUser(r.Context(), userUUID); err == nil && strings.TrimSpace(user.Name) != "" {
		return user.Name
	}
	return doc.UpdatedByID
}

func researchReviewUpdatedAt(at time.Time) string {
	if at.IsZero() {
		return ""
	}
	return at.UTC().Format(time.RFC3339)
}

func researchReviewResponseFor(
	r *http.Request,
	h *Handler,
	doc workbench.ReviewDocument,
	updatedByName string,
	applied *workbench.ExtractionResult,
	record *workbench.ReviewRecord,
	imported *workbench.LegacyImportResult,
) researchReviewResponse {
	return researchReviewResponse{
		ProjectID: doc.ProjectID,
		Revision:  doc.Revision,
		UpdatedAt: researchReviewUpdatedAt(doc.UpdatedAt),
		UpdatedBy: h.researchReviewUpdatedByName(r, doc, updatedByName),
		Store:     doc.Store,
		Applied:   applied,
		Record:    record,
		Imported:  imported,
	}
}

func writeResearchReviewError(w http.ResponseWriter, err error, fallback string) {
	var writeErr *knowledgebase.WriteError
	if errors.As(err, &writeErr) {
		writeKnowledgeWriteError(w, err)
		return
	}
	var conflict *workbench.ReviewRevisionConflictError
	if errors.As(err, &conflict) {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error":            "审核队列已被更新，请刷新后重试",
			"code":             "revision_conflict",
			"current_revision": conflict.CurrentRevision,
		})
		return
	}
	var validation *workbench.ReviewValidationError
	if errors.As(err, &validation) {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error": validation.Message,
			"code":  "invalid_request",
		})
		return
	}
	if errors.Is(err, workbench.ErrReviewProposalNotPending) {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error": "提案已处理或不在待审核状态，请刷新后重试",
			"code":  "proposal_not_pending",
		})
		return
	}
	if errors.Is(err, workbench.ErrReviewProposalNotFound) {
		writeError(w, http.StatusNotFound, "待审核提案不存在")
		return
	}
	if errors.Is(err, workbench.ErrReviewHumanOnly) {
		writeError(w, http.StatusForbidden, humanActorOnlyMessage)
		return
	}
	writeError(w, http.StatusInternalServerError, fallback)
}

func decodeResearchReviewBody(w http.ResponseWriter, r *http.Request, target any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, researchReviewBodyLimit)
	if err := json.NewDecoder(r.Body).Decode(target); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{
				"error": "request body too large",
				"code":  "request_too_large",
			})
			return false
		}
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error": "invalid JSON body",
			"code":  "invalid_request",
		})
		return false
	}
	return true
}

// GetResearchReview returns the project's persisted review queue, decisions
// and arbitration records. A project with no data answers revision 0 and an
// empty store.
func (h *Handler) GetResearchReview(w http.ResponseWriter, r *http.Request) {
	_, wsUUID, _, project, ok := h.loadKnowledgeBaseProject(w, r)
	if !ok {
		return
	}
	doc, err := workbench.GetReviewDocument(r.Context(), h.Queries, wsUUID, project.ID)
	if err != nil {
		writeResearchReviewError(w, err, "failed to load research review")
		return
	}
	writeJSON(w, http.StatusOK, researchReviewResponseFor(r, h, doc, "", nil, nil, nil))
}

// CommitResearchReviewExtraction merges one extraction batch (candidates and
// merge proposals) into the project's persisted review queue.
func (h *Handler) CommitResearchReviewExtraction(w http.ResponseWriter, r *http.Request) {
	userID, wsUUID, workspaceID, project, ok := h.loadKnowledgeBaseProject(w, r)
	if !ok {
		return
	}
	actor := h.researchReviewActor(r, userID, workspaceID)
	if !actor.Human {
		writeError(w, http.StatusForbidden, humanActorOnlyMessage)
		return
	}
	var request workbench.ExtractionInput
	if !decodeResearchReviewBody(w, r, &request) {
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save research review extraction")
		return
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)
	doc, applied, err := workbench.CommitReviewExtraction(ctx, qtx, wsUUID, project.ID, request, actor, time.Now().UTC())
	if err != nil {
		writeResearchReviewError(w, err, "failed to save research review extraction")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save research review extraction")
		return
	}
	writeJSON(w, http.StatusOK, researchReviewResponseFor(r, h, doc, actor.Name, &applied, nil, nil))
}

// CommitResearchReviewDecision applies one review or arbitration decision and
// its knowledge-page writes in a single transaction.
func (h *Handler) CommitResearchReviewDecision(w http.ResponseWriter, r *http.Request) {
	userID, wsUUID, workspaceID, project, ok := h.loadKnowledgeBaseProject(w, r)
	if !ok {
		return
	}
	actor := h.researchReviewActor(r, userID, workspaceID)
	if !actor.Human {
		writeError(w, http.StatusForbidden, humanActorOnlyMessage)
		return
	}
	var request workbench.DecisionInput
	if !decodeResearchReviewBody(w, r, &request) {
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to commit research review decision")
		return
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)
	doc, record, err := workbench.CommitReviewDecision(ctx, qtx, wsUUID, project.ID, project.Title, request, actor, time.Now().UTC())
	if err != nil {
		writeResearchReviewError(w, err, "failed to commit research review decision")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to commit research review decision")
		return
	}
	writeJSON(w, http.StatusOK, researchReviewResponseFor(r, h, doc, actor.Name, nil, &record, nil))
}

// ImportLegacyResearchReview idempotently merges a browser's legacy
// localStorage review store into the project document.
func (h *Handler) ImportLegacyResearchReview(w http.ResponseWriter, r *http.Request) {
	userID, wsUUID, workspaceID, project, ok := h.loadKnowledgeBaseProject(w, r)
	if !ok {
		return
	}
	actor := h.researchReviewActor(r, userID, workspaceID)
	if !actor.Human {
		writeError(w, http.StatusForbidden, humanActorOnlyMessage)
		return
	}
	var request workbench.LegacyImportInput
	if !decodeResearchReviewBody(w, r, &request) {
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to import legacy research review")
		return
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)
	doc, imported, err := workbench.ImportLegacyReview(ctx, qtx, wsUUID, project.ID, request, actor, time.Now().UTC())
	if err != nil {
		writeResearchReviewError(w, err, "failed to import legacy research review")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to import legacy research review")
		return
	}
	writeJSON(w, http.StatusOK, researchReviewResponseFor(r, h, doc, actor.Name, nil, nil, &imported))
}
