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
func (h *Handler) feedbackLinks(r *http.Request, rows []db.ExperienceFeedback) map[pgtype.UUID]ExperienceFeedbackLinkedIssueView {
	var ids []pgtype.UUID
	for _, row := range rows {
		ids = append(ids, feedbackLinkIDs(row)...)
	}
	if len(ids) == 0 {
		return nil
	}
	ws := rows[0].WorkspaceID
	hidden, err := h.hiddenProjects(r, uuidToString(ws))
	if err != nil {
		return nil
	}
	issues, err := h.Queries.ListFeedbackLinkedIssues(r.Context(), db.ListFeedbackLinkedIssuesParams{WorkspaceID: ws, Ids: ids})
	if err != nil {
		return nil
	}
	prefix := h.getIssuePrefix(r.Context(), ws)
	if prefix == "" {
		return nil
	}
	resolver := issuestatus.NewResolver(ws)
	result := make(map[pgtype.UUID]ExperienceFeedbackLinkedIssueView, len(issues))
	for _, issue := range issues {
		if !hidden.CanSeeProject(issue.ProjectID) {
			continue
		}
		result[issue.ID] = ExperienceFeedbackLinkedIssueView{
			ID: uuidToString(issue.ID), Identifier: prefix + "-" + strconv.Itoa(int(issue.Number)), Status: issue.Status,
			StatusName:     resolver.Name(r.Context(), h.Queries, issue.Status),
			StatusCategory: issuestatus.WireCategory(issue.Status, resolver.Category(r.Context(), h.Queries, issue.Status)),
		}
	}
	return result
}
