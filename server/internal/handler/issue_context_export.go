package handler

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/issueexport"
	"github.com/multica-ai/multica/server/internal/custom/runevidence"
	"github.com/multica-ai/multica/server/internal/issueworkflow"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// ExportIssueContext returns the issue's full context as a downloadable
// Markdown handoff document, so the task can be picked up in another Agent
// CLI. Access follows GET /api/issues/{id} through loadIssueForUser; the
// document is a snapshot of the same data the issue page shows (description,
// labels, project, workflow step, sub-issues, comments and recent runs).
//
// GET /api/issues/{id}/context/export?format=markdown
func (h *Handler) ExportIssueContext(w http.ResponseWriter, r *http.Request) {
	if _, err := issueexport.ParseFormat(r.URL.Query().Get("format")); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	issue = h.flushIssueDescriptionCollab(r, issue)

	hidden, ok := h.requestHiddenProjects(w, r, uuidToString(issue.WorkspaceID))
	if !ok {
		return
	}

	doc, err := h.buildIssueExportDocument(r.Context(), issue, hidden)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("build issue export failed",
			append(logger.RequestAttrs(r), "issue_id", uuidToString(issue.ID), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to export issue context")
		return
	}

	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, issueexport.FileName(doc.Issue.Identifier)))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(issueexport.RenderMarkdown(doc)))
}

func (h *Handler) buildIssueExportDocument(ctx context.Context, issue db.Issue, hidden projectaccess.Hidden) (issueexport.Document, error) {
	ws, err := h.getWorkspace(ctx, issue.WorkspaceID)
	if err != nil {
		return issueexport.Document{}, err
	}
	prefix := IssuePrefixForWorkspace(ws)
	identifier := prefix + "-" + strconv.Itoa(int(issue.Number))

	names := map[string]string{}
	nameOf := func(actorType string, actorID pgtype.UUID) string {
		key := actorType + ":" + uuidToString(actorID)
		if name, ok := names[key]; ok {
			return name
		}
		name := ""
		if actorType != "" && actorID.Valid {
			name = h.actorDisplayName(ctx, issue.WorkspaceID, actorType, actorID)
		}
		names[key] = name
		return name
	}

	doc := issueexport.Document{
		GeneratedAt: time.Now().UTC(),
		Issue: issueexport.Issue{
			ID:          uuidToString(issue.ID),
			Identifier:  identifier,
			Title:       issue.Title,
			Description: textValue(issue.Description),
			Status:      issue.Status,
			Priority:    issue.Priority,
			Stage:       int4ToPtr(issue.Stage),
			StartDate:   ptrValue(dateToPtr(issue.StartDate)),
			DueDate:     ptrValue(dateToPtr(issue.DueDate)),
			CreatedAt:   timestampToString(issue.CreatedAt),
			UpdatedAt:   timestampToString(issue.UpdatedAt),
			URL:         h.issueExportURL(ws, identifier),
		},
	}
	if issue.AssigneeType.Valid {
		doc.Issue.Assignee = nameOf(issue.AssigneeType.String, issue.AssigneeID)
	}
	doc.Issue.Creator = nameOf(issue.CreatorType, issue.CreatorID)
	for _, label := range h.labelsByIssue(ctx, issue.WorkspaceID, []pgtype.UUID{issue.ID})[uuidToString(issue.ID)] {
		doc.Issue.Labels = append(doc.Issue.Labels, label.Name)
	}

	if issue.ParentIssueID.Valid {
		parent, err := h.Queries.GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{
			ID:          issue.ParentIssueID,
			WorkspaceID: issue.WorkspaceID,
		})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return issueexport.Document{}, err
		}
		if err == nil && hidden.CanSeeProject(parent.ProjectID) {
			doc.Parent = &issueexport.Ref{
				Identifier: prefix + "-" + strconv.Itoa(int(parent.Number)),
				Title:      parent.Title,
				Status:     parent.Status,
			}
		}
	}

	children, err := h.Queries.ListChildIssues(ctx, issue.ID)
	if err != nil {
		return issueexport.Document{}, err
	}
	for _, child := range filterVisibleIssues(hidden, children) {
		doc.Children = append(doc.Children, issueexport.Ref{
			Identifier: prefix + "-" + strconv.Itoa(int(child.Number)),
			Title:      child.Title,
			Status:     child.Status,
		})
	}

	workflowDef, project, err := issueworkflow.ForProject(ctx, h.Queries, issue.WorkspaceID, issue.ProjectID)
	if err != nil {
		return issueexport.Document{}, err
	}
	if project.ID.Valid {
		doc.Project = &issueexport.Project{
			Title:       project.Title,
			Description: textValue(project.Description),
		}
	}
	if workflowDef != nil {
		if step, ok := workflowDef.Step(issue.Status); ok {
			doc.Workflow = &issueexport.Workflow{
				StatusKey:     step.StatusKey,
				NextStatusKey: step.NextStatusKey,
				BackStatusKey: step.BackStatusKey,
				Instructions:  step.Instructions,
			}
		}
	}

	comments, err := h.fetchCommentsForList(ctx, fetchCommentsArgs{Issue: issue})
	if err != nil {
		return issueexport.Document{}, err
	}
	rows := filterHiddenDelegatedFailureComments(comments.Comments, comments.RootStats, "", false)
	doc.CommentsTruncated = comments.CommentsTruncated
	for _, c := range rows {
		doc.Comments = append(doc.Comments, issueexport.Comment{
			ID:         uuidToString(c.ID),
			ParentID:   ptrValue(uuidToPtr(c.ParentID)),
			Author:     nameOf(c.AuthorType, c.AuthorID),
			AuthorKind: c.AuthorType,
			CreatedAt:  timestampToString(c.CreatedAt),
			Pinned:     c.PinnedAt.Valid,
			Resolved:   c.ResolvedAt.Valid,
			Deleted:    c.DeletedAt.Valid,
			Content:    c.Content,
		})
	}

	tasks, err := h.Queries.ListTasksByIssue(ctx, issue.ID)
	if err != nil {
		return issueexport.Document{}, err
	}
	tasks = visibleTaskHistory(tasks)
	if len(tasks) > issueexport.MaxRuns {
		tasks = tasks[:issueexport.MaxRuns]
		doc.RunsTruncated = true
	}
	for _, task := range tasks {
		doc.Runs = append(doc.Runs, issueexport.Run{
			Agent:       nameOf("agent", task.AgentID),
			Status:      task.Status,
			StartedAt:   timestampToString(task.StartedAt),
			CompletedAt: timestampToString(task.CompletedAt),
			Error:       ptrValue(runevidence.SafeError(task.Error, runevidence.ForRow(task, false))),
			Attempt:     task.Attempt,
		})
	}

	return doc, nil
}

// issueExportURL builds the issue's page link from the configured frontend
// origin. It returns "" when no origin or slug is configured, so the export
// simply omits the URL line instead of emitting a broken link.
func (h *Handler) issueExportURL(ws db.Workspace, identifier string) string {
	base := resolveFrontendAppURL()
	if base == "" {
		base = strings.TrimRight(strings.TrimSpace(h.cfg.PublicURL), "/")
	}
	if base == "" || ws.Slug == "" || identifier == "" {
		return ""
	}
	return base + "/" + ws.Slug + "/issues/" + identifier
}

func textValue(t pgtype.Text) string {
	if !t.Valid {
		return ""
	}
	return t.String
}

func ptrValue(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
