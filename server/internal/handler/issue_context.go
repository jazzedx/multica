package handler

import (
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/runfast"
	"github.com/multica-ai/multica/server/internal/issueworkflow"
	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// GetIssueContext returns the aggregated, bounded issue context view used by
// `multica issue context`. It reuses the same access check as GET /api/issues/{id}
// and calls the existing queries; runfast owns parsing, truncation and budgets.
func (h *Handler) GetIssueContext(w http.ResponseWriter, r *http.Request) {
	fields, err := runfast.ParseFields(r.URL.Query().Get("fields"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid fields")
		return
	}
	limit, err := runfast.ParseCommentLimit(r.URL.Query().Get("comment_limit"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid comment_limit")
		return
	}

	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	issue = h.flushIssueDescriptionCollab(r, issue)

	selected := make(map[string]bool, len(fields))
	for _, field := range fields {
		selected[field] = true
	}

	resp := map[string]any{
		"generated_at": time.Now().UTC().Format(time.RFC3339),
	}

	if selected[runfast.FieldIssue] {
		resp[runfast.FieldIssue] = h.issueContextIssue(r, issue)
	}

	if selected[runfast.FieldComments] {
		comments, err := h.issueContextComments(r, issue, limit)
		if err != nil {
			if writeQueryCancellation(w, r, err) {
				return
			}
			slog.Warn("build issue context comments failed",
				append(logger.RequestAttrs(r), "issue_id", uuidToString(issue.ID), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to build issue context")
			return
		}
		resp[runfast.FieldComments] = comments
	}

	if selected[runfast.FieldProject] || selected[runfast.FieldWorkflow] {
		def, project, err := issueworkflow.ForProject(r.Context(), h.Queries, issue.WorkspaceID, issue.ProjectID)
		if err != nil {
			if writeQueryCancellation(w, r, err) {
				return
			}
			slog.Warn("load issue context project failed",
				append(logger.RequestAttrs(r), "issue_id", uuidToString(issue.ID), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to build issue context")
			return
		}
		if selected[runfast.FieldProject] {
			if project.ID.Valid {
				resp[runfast.FieldProject] = projectContextView(project)
			} else {
				resp[runfast.FieldProject] = nil
			}
		}
		if selected[runfast.FieldWorkflow] {
			resp[runfast.FieldWorkflow] = workflowContextView(def, issue.Status)
		}
	}

	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) issueContextIssue(r *http.Request, issue db.Issue) runfast.ContextIssue {
	description := ""
	if issue.Description.Valid {
		description = issue.Description.String
	}
	description, truncated := runfast.TruncateUTF8(description, runfast.DefaultDescriptionBytes)

	labels := []string{}
	if rows := h.labelsByIssue(r.Context(), issue.WorkspaceID, []pgtype.UUID{issue.ID})[uuidToString(issue.ID)]; len(rows) > 0 {
		for _, label := range rows {
			labels = append(labels, label.Name)
		}
	}

	identifier := h.getIssuePrefix(r.Context(), issue.WorkspaceID) + "-" + strconv.Itoa(int(issue.Number))
	return runfast.ContextIssue{
		ID:                   uuidToString(issue.ID),
		Identifier:           identifier,
		Title:                issue.Title,
		Description:          description,
		DescriptionTruncated: truncated,
		Status:               issue.Status,
		Priority:             issue.Priority,
		Labels:               labels,
		AssigneeID:           uuidToPtr(issue.AssigneeID),
		AssigneeType:         textToPtr(issue.AssigneeType),
		ParentIssueID:        uuidToPtr(issue.ParentIssueID),
		Stage:                int4ToPtr(issue.Stage),
		UpdatedAt:            timestampToString(issue.UpdatedAt),
	}
}

func (h *Handler) issueContextComments(r *http.Request, issue db.Issue, limit int) (runfast.ContextComments, error) {
	pinnedRows, err := h.Queries.ListPinnedCommentsForIssue(r.Context(), db.ListPinnedCommentsForIssueParams{
		IssueID:     issue.ID,
		WorkspaceID: issue.WorkspaceID,
	})
	if err != nil {
		return runfast.ContextComments{}, err
	}
	pinnedIDs := make(map[string]bool, len(pinnedRows))
	for _, row := range pinnedRows {
		// The list includes pinned replies too; a root is marked pinned only
		// when the root itself is in this set (a pinned reply does not promote
		// its root).
		pinnedIDs[uuidToString(row.ID)] = true
	}

	rows, err := h.Queries.ListRootCommentsForIssue(r.Context(), db.ListRootCommentsForIssueParams{
		IssueID:     issue.ID,
		WorkspaceID: issue.WorkspaceID,
		RowLimit:    int32(limit + 1),
	})
	if err != nil {
		return runfast.ContextComments{}, err
	}
	hasMore := false
	if len(rows) > limit {
		// The query returns the newest limit+1 roots in chronological order;
		// drop the oldest so the newest limit remain, still oldest-first.
		rows = rows[len(rows)-limit:]
		hasMore = true
	}

	roots := make([]runfast.ContextCommentRoot, 0, len(rows))
	for _, row := range rows {
		excerpt, excerptTruncated := runfast.Excerpt(row.Comment.Content, runfast.DefaultExcerptBytes)
		rootID := uuidToString(row.Comment.ID)
		roots = append(roots, runfast.ContextCommentRoot{
			ID:               rootID,
			AuthorType:       row.Comment.AuthorType,
			AuthorID:         uuidToString(row.Comment.AuthorID),
			CreatedAt:        timestampToString(row.Comment.CreatedAt),
			LastActivityAt:   timestampToString(row.LastActivityAt),
			ReplyCount:       row.ReplyCount,
			Pinned:           pinnedIDs[rootID],
			Excerpt:          excerpt,
			ExcerptTruncated: excerptTruncated,
		})
	}
	budgetTruncated := runfast.ApplyRootBudget(roots, runfast.DefaultExcerptBudgetBytes)
	return runfast.ContextComments{
		Roots:           roots,
		Limit:           limit,
		HasMore:         hasMore,
		BudgetTruncated: budgetTruncated,
	}, nil
}

func projectContextView(project db.Project) runfast.ContextProject {
	description := ""
	if project.Description.Valid {
		description = project.Description.String
	}
	description, truncated := runfast.TruncateUTF8(description, runfast.DefaultProjectDescriptionBytes)
	return runfast.ContextProject{
		ID:                   uuidToString(project.ID),
		Title:                project.Title,
		Description:          description,
		DescriptionTruncated: truncated,
	}
}

func workflowContextView(def *issueworkflow.Definition, status string) *runfast.ContextWorkflow {
	if def == nil {
		return nil
	}
	step, ok := def.Step(status)
	if !ok {
		return nil
	}
	instructions, truncated := runfast.TruncateUTF8(step.Instructions, runfast.DefaultWorkflowInstructionsBytes)
	return &runfast.ContextWorkflow{
		StatusKey:             step.StatusKey,
		NextStatusKey:         step.NextStatusKey,
		BackStatusKey:         step.BackStatusKey,
		Instructions:          instructions,
		InstructionsTruncated: truncated,
	}
}
