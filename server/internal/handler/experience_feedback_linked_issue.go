package handler

import (
	"net/http"
	"slices"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/issuestatus"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// ExperienceFeedbackLinkedIssueDetail is the read-only view of a task linked
// to a feedback item, for viewers outside the hub workspace (VTX-452). It
// carries what the task says without any handle to change it.
type ExperienceFeedbackLinkedIssueDetail struct {
	ID             string          `json:"id"`
	Identifier     string          `json:"identifier"`
	Title          string          `json:"title"`
	Description    string          `json:"description"`
	Status         string          `json:"status"`
	StatusCategory string          `json:"status_category"`
	StatusName     string          `json:"status_name,omitempty"`
	Priority       string          `json:"priority"`
	AssigneeType   string          `json:"assignee_type,omitempty"`
	AssigneeID     string          `json:"assignee_id,omitempty"`
	AssigneeName   string          `json:"assignee_name,omitempty"`
	CreatorType    string          `json:"creator_type,omitempty"`
	CreatorID      string          `json:"creator_id,omitempty"`
	CreatorName    string          `json:"creator_name,omitempty"`
	StartDate      string          `json:"start_date,omitempty"`
	DueDate        string          `json:"due_date,omitempty"`
	CreatedAt      string          `json:"created_at"`
	UpdatedAt      string          `json:"updated_at"`
	Labels         []LabelResponse `json:"labels"`
	ReadOnly       bool            `json:"read_only"`
}

func feedbackActorName(r *http.Request, names map[feedbackActorRef]string, kind string, id pgtype.UUID) string {
	if kind == "" || !id.Valid {
		return ""
	}
	return names[feedbackActorRef{kind, id}]
}

// GetExperienceFeedbackLinkedIssue serves one task linked to a feedback item
// to a viewer outside the hub, without granting access to the hub workspace.
// The viewer must be a member of the request workspace and able to see the
// feedback; the task must be one of its links and visible to the viewer (a
// private project of the hub still hides it).
func (h *Handler) GetExperienceFeedbackLinkedIssue(w http.ResponseWriter, r *http.Request) {
	if !h.requireExperienceFeedbackV1(w, r) {
		return
	}
	workspaceID := chi.URLParam(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	if _, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found"); !ok {
		return
	}
	viewerUserID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	acc, ok := h.requireExperienceFeedbackAccess(w, r, wsUUID, viewerUserID)
	if !ok {
		return
	}
	ref := chi.URLParam(r, "ref")
	row, ok := h.loadExperienceFeedbackForMember(w, r, acc.storageWS, ref)
	if !ok {
		return
	}
	if !acc.canSee(row) {
		writeError(w, http.StatusNotFound, "feedback not found")
		return
	}
	issueID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "issueId"), "issue_id")
	if !ok {
		return
	}
	if !slices.Contains(feedbackLinkIDs(row), issueID) {
		writeError(w, http.StatusNotFound, "issue not found")
		return
	}
	hidden, ok := h.requestHiddenProjects(w, r, uuidToString(acc.storageWS))
	if !ok {
		return
	}
	issue, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
		ID:          issueID,
		WorkspaceID: acc.storageWS,
	})
	if err != nil {
		writeError(w, http.StatusNotFound, "issue not found")
		return
	}
	if !hidden.CanSeeProject(issue.ProjectID) {
		writeError(w, http.StatusNotFound, "issue not found")
		return
	}
	ws, err := h.Queries.GetWorkspace(r.Context(), acc.storageWS)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load issue")
		return
	}
	prefix := IssuePrefixForWorkspace(ws)
	if prefix == "" {
		writeError(w, http.StatusInternalServerError, "failed to load issue")
		return
	}
	names := h.feedbackActorNames(r, []feedbackActorRef{
		{issue.AssigneeType.String, issue.AssigneeID},
		{issue.CreatorType, issue.CreatorID},
	})
	resolver := issuestatus.NewResolver(acc.storageWS)
	labels := h.labelsByIssue(r.Context(), acc.storageWS, []pgtype.UUID{issue.ID})[uuidToString(issue.ID)]
	if labels == nil {
		labels = []LabelResponse{}
	}
	detail := ExperienceFeedbackLinkedIssueDetail{
		ID:             uuidToString(issue.ID),
		Identifier:     prefix + "-" + strconv.Itoa(int(issue.Number)),
		Title:          issue.Title,
		Description:    issue.Description.String,
		Status:         issue.Status,
		StatusCategory: issuestatus.WireCategory(issue.Status, resolver.Category(r.Context(), h.Queries, issue.Status)),
		StatusName:     resolver.Name(r.Context(), h.Queries, issue.Status),
		Priority:       issue.Priority,
		AssigneeType:   issue.AssigneeType.String,
		AssigneeID:     uuidToString(issue.AssigneeID),
		AssigneeName:   feedbackActorName(r, names, issue.AssigneeType.String, issue.AssigneeID),
		CreatorType:    issue.CreatorType,
		CreatorID:      uuidToString(issue.CreatorID),
		CreatorName:    feedbackActorName(r, names, issue.CreatorType, issue.CreatorID),
		StartDate:      stringValue(dateToPtr(issue.StartDate)),
		DueDate:        stringValue(dateToPtr(issue.DueDate)),
		CreatedAt:      timestampToString(issue.CreatedAt),
		UpdatedAt:      timestampToString(issue.UpdatedAt),
		Labels:         labels,
		ReadOnly:       true,
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, detail)
}
