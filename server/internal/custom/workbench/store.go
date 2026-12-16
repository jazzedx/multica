package workbench

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/llm"
)

// Store is the slice of the generated query set the assistant reads. Every
// call is scoped to the workspace the caller was authorized against, so
// nothing here can widen access.
type Store interface {
	GetMemberByUserAndWorkspace(ctx context.Context, arg db.GetMemberByUserAndWorkspaceParams) (db.Member, error)
	GetIssueInWorkspace(ctx context.Context, arg db.GetIssueInWorkspaceParams) (db.Issue, error)
	GetProjectInWorkspace(ctx context.Context, arg db.GetProjectInWorkspaceParams) (db.Project, error)
	ListIssueWorkflows(ctx context.Context, workspaceID pgtype.UUID) ([]db.IssueWorkflow, error)
	ListIssueStatusEntries(ctx context.Context, arg db.ListIssueStatusEntriesParams) ([]db.IssueStatus, error)
	ListCommentsForIssue(ctx context.Context, arg db.ListCommentsForIssueParams) ([]db.Comment, error)
	ListAttachmentsByIssue(ctx context.Context, arg db.ListAttachmentsByIssueParams) ([]db.Attachment, error)
	ListChildIssues(ctx context.Context, parentIssueID pgtype.UUID) ([]db.Issue, error)
	ListRecentSquadHandoffs(ctx context.Context, arg db.ListRecentSquadHandoffsParams) ([]db.ActivityLog, error)
	ListAgents(ctx context.Context, workspaceID pgtype.UUID) ([]db.Agent, error)
	ListSquads(ctx context.Context, workspaceID pgtype.UUID) ([]db.Squad, error)
	ListSquadMemberPreviewRows(ctx context.Context, workspaceID pgtype.UUID) ([]db.ListSquadMemberPreviewRowsRow, error)
	ListMembersWithUser(ctx context.Context, workspaceID pgtype.UUID) ([]db.ListMembersWithUserRow, error)
}

var _ Store = (*db.Queries)(nil)

// Model is the server-internal LLM client the endpoint calls. It is an
// interface so tests can drive the endpoint with a fake model and no upstream
// request; *llm.Client is the only production implementation.
type Model interface {
	Enabled() bool
	GenerateJSON(ctx context.Context, model, systemPrompt, userPrompt string, temperature float64, maxCompletionTokens int64) (string, error)
}

var _ Model = (*llm.Client)(nil)
