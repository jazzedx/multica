package handler

import (
	"context"
	"log/slog"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/unifiedpipeline"
	"github.com/multica-ai/multica/server/internal/issueworkflow"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// unifiedArchiveStarter is the thin bridge from the handler's transaction
// starter to the archive writer's own transaction boundary.
type unifiedArchiveStarter struct{ h *Handler }

func (s unifiedArchiveStarter) Begin(ctx context.Context) (unifiedpipeline.ArchiveStore, unifiedpipeline.Tx, error) {
	tx, err := s.h.TxStarter.Begin(ctx)
	if err != nil {
		return nil, nil, err
	}
	return s.h.Queries.WithTx(tx), tx, nil
}

// archiveUnifiedPipelineTerminal delegates the terminal-column side effect to
// the custom package. A failure is reported to the log only: the issue write
// has already committed, and a later write can retry through the idempotent
// title check.
func (h *Handler) archiveUnifiedPipelineTerminal(ctx context.Context, prev, issue db.Issue, actorType, actorID string) {
	if issue.Status != unifiedpipeline.ArchivedStatusKey || prev.Status == issue.Status {
		return
	}
	def, _, err := issueworkflow.ForProject(ctx, h.Queries, issue.WorkspaceID, issue.ProjectID)
	if err != nil || def == nil || def.Name != unifiedpipeline.WorkflowName {
		return
	}
	authorID, err := util.ParseUUID(actorID)
	if err != nil {
		return
	}
	var projectID pgtype.UUID
	var projectTitle string
	if issue.ProjectID.Valid {
		project, projectErr := h.Queries.GetProjectInWorkspace(ctx, db.GetProjectInWorkspaceParams{
			ID: issue.ProjectID, WorkspaceID: issue.WorkspaceID,
		})
		if projectErr == nil {
			projectID = project.ID
			projectTitle = project.Title
		}
	}
	created, err := unifiedpipeline.ArchiveOnTerminal(ctx, unifiedArchiveStarter{h}, unifiedpipeline.ArchiveInput{
		WorkspaceID:  issue.WorkspaceID,
		PrevStatus:   prev.Status,
		Issue:        issue,
		WorkflowName: def.Name,
		IssuePrefix:  h.getIssuePrefix(ctx, issue.WorkspaceID),
		AuthorType:   actorType,
		AuthorID:     authorID,
		ProjectID:    projectID,
		ProjectTitle: projectTitle,
	})
	if err != nil {
		slog.Warn("unified pipeline: archive doc failed",
			"issue_id", util.UUIDToString(issue.ID),
			"workspace_id", util.UUIDToString(issue.WorkspaceID),
			"error", err)
		return
	}
	if created {
		slog.Info("unified pipeline: archive doc created",
			"issue_id", util.UUIDToString(issue.ID),
			"workspace_id", util.UUIDToString(issue.WorkspaceID))
	}
}
