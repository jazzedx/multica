package handler

import (
	"net/http"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Keep the original primary link stable when adding other work. A replacement
// is never interpreted as evidence of simultaneous work.
func feedbackLinkIDs(row db.ExperienceFeedback) []pgtype.UUID {
	ids := make([]pgtype.UUID, 0, 1+len(row.AdditionalIssueIds))
	if row.LinkedIssueID.Valid {
		ids = append(ids, row.LinkedIssueID)
	}
	return append(ids, row.AdditionalIssueIds...)
}

func changeFeedbackLinks(row db.ExperienceFeedback, action string, id pgtype.UUID) db.SetFeedbackLinksParams {
	ids := feedbackLinkIDs(row)
	switch action {
	case "add_issue":
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	case "remove_issue":
		ids = slices.DeleteFunc(ids, func(v pgtype.UUID) bool { return v == id })
	case "link_issue":
		if !id.Valid {
			ids = nil
		} else if len(ids) == 0 {
			ids = append(ids, id)
		} else {
			ids[0] = id
			ids = append(ids[:1], slices.DeleteFunc(ids[1:], func(v pgtype.UUID) bool { return v == id })...)
		}
	}
	params := db.SetFeedbackLinksParams{ID: row.ID, WorkspaceID: row.WorkspaceID, AdditionalIssueIds: []pgtype.UUID{}}
	if len(ids) > 0 {
		params.LinkedIssueID = ids[0]
		params.AdditionalIssueIds = ids[1:]
	}
	return params
}

// Resolve the whole page at once. A missing or inaccessible issue must never
// expose its number, status or existence through a duplicate-work warning.
func (h *Handler) feedbackLinks(r *http.Request, rows []db.ExperienceFeedback, prefix string, readOnly bool) map[pgtype.UUID]ExperienceFeedbackLinkedIssueView {
	var ids []pgtype.UUID
	for _, row := range rows {
		ids = append(ids, feedbackLinkIDs(row)...)
	}
	if len(ids) == 0 || prefix == "" {
		return nil
	}
	ws := rows[0].WorkspaceID
	resolver := issuestatus.NewResolver(ws)
	issues := h.visibleFeedbackIssues(r, ws, ids)
	refs := make([]feedbackActorRef, 0, len(issues))
	for _, issue := range issues {
		if issue.AssigneeType.Valid && issue.AssigneeID.Valid {
			refs = append(refs, feedbackActorRef{issue.AssigneeType.String, issue.AssigneeID})
		}
	}
	assigneeNames := h.feedbackActorNames(r, refs)
	result := make(map[pgtype.UUID]ExperienceFeedbackLinkedIssueView, len(issues))
	for id, issue := range issues {
		view := ExperienceFeedbackLinkedIssueView{
			ID: uuidToString(id), Identifier: prefix + "-" + strconv.Itoa(int(issue.Number)), Status: issue.Status,
			StatusName:     resolver.Name(r.Context(), h.Queries, issue.Status),
			StatusCategory: issuestatus.WireCategory(issue.Status, resolver.Category(r.Context(), h.Queries, issue.Status)),
			ReadOnly:       readOnly,
		}
		if issue.AssigneeType.Valid && issue.AssigneeID.Valid {
			view.AssigneeType = issue.AssigneeType.String
			view.AssigneeID = uuidToString(issue.AssigneeID)
			view.AssigneeName = assigneeNames[feedbackActorRef{issue.AssigneeType.String, issue.AssigneeID}]
		}
		result[id] = view
	}
	return result
}

// The caller verifies membership in the workspace where the issues live.
func (h *Handler) visibleFeedbackIssues(r *http.Request, ws pgtype.UUID, ids []pgtype.UUID) map[pgtype.UUID]db.ListFeedbackLinkedIssuesRow {
	hidden, err := h.hiddenProjects(r, uuidToString(ws))
	if err != nil {
		return nil
	}
	issues, err := h.Queries.ListFeedbackLinkedIssues(r.Context(), db.ListFeedbackLinkedIssuesParams{WorkspaceID: ws, Ids: ids})
	if err != nil {
		return nil
	}
	result := make(map[pgtype.UUID]db.ListFeedbackLinkedIssuesRow, len(issues))
	for _, issue := range issues {
		if hidden.CanSeeProject(issue.ProjectID) {
			result[issue.ID] = issue
		}
	}
	return result
}

type FeedbackSourceIssueView struct {
	ID            string `json:"id"`
	Identifier    string `json:"identifier"`
	WorkspaceSlug string `json:"workspace_slug"`
}

// The archive stores only opaque IDs. Resolve them on each detail request
// so that removal, changed visibility and revoked membership take effect.
func (h *Handler) feedbackSourceIssues(r *http.Request, row db.ExperienceFeedback, ids []pgtype.UUID) []FeedbackSourceIssueView {
	ws := row.SourceWorkspaceID
	if len(ids) == 0 || ws == row.WorkspaceID || !h.feedbackWorkspaceMember(r, ws) {
		return nil
	}
	source, err := h.Queries.GetWorkspace(r.Context(), ws)
	if err != nil || source.Slug == "" {
		return nil
	}
	prefix := IssuePrefixForWorkspace(source)
	if prefix == "" {
		return nil
	}
	visible := h.visibleFeedbackIssues(r, ws, ids)
	var result []FeedbackSourceIssueView
	for _, id := range ids {
		if issue, ok := visible[id]; ok {
			result = append(result, FeedbackSourceIssueView{
				ID: uuidToString(id), Identifier: prefix + "-" + strconv.Itoa(int(issue.Number)),
				WorkspaceSlug: source.Slug,
			})
		}
	}
	return result
}
