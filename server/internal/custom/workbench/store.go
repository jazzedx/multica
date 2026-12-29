package workbench

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/llm"
)

// assistantModel is fixed server-side: the empty string means the deployment's
// configured default model, chosen by the model client, never by the caller.
const assistantModel = ""

// Model is the server-side LLM surface used as a fallback when a material has
// no locally extracted searchable text and its original attachment must be
// forwarded to an attachment-capable model channel.
type Model interface {
	Enabled() bool
	GenerateJSON(ctx context.Context, model, systemPrompt, userPrompt string, temperature float64, maxCompletionTokens int64) (string, error)
}

var _ Model = (*llm.Client)(nil)

// Store is the slice of the generated query set the assistant reads. Every
// call is scoped to the workspace the caller was authorized against, so
// nothing here can widen access.
type Store interface {
	GetMemberByUserAndWorkspace(ctx context.Context, arg db.GetMemberByUserAndWorkspaceParams) (db.Member, error)
	GetIssueInWorkspace(ctx context.Context, arg db.GetIssueInWorkspaceParams) (db.Issue, error)
	GetProjectInWorkspace(ctx context.Context, arg db.GetProjectInWorkspaceParams) (db.Project, error)
	ListProjectResourcesInWorkspace(ctx context.Context, arg db.ListProjectResourcesInWorkspaceParams) ([]db.ProjectResource, error)
	ListIssueWorkflows(ctx context.Context, workspaceID pgtype.UUID) ([]db.IssueWorkflow, error)
	ListIssueStatusEntries(ctx context.Context, arg db.ListIssueStatusEntriesParams) ([]db.IssueStatus, error)
	ListCommentsForIssue(ctx context.Context, arg db.ListCommentsForIssueParams) ([]db.Comment, error)
	CreateComment(ctx context.Context, arg db.CreateCommentParams) (db.CreateCommentRow, error)
	ListAttachmentsByIssue(ctx context.Context, arg db.ListAttachmentsByIssueParams) ([]db.Attachment, error)
	ListChildIssues(ctx context.Context, parentIssueID pgtype.UUID) ([]db.Issue, error)
	ListRecentSquadHandoffs(ctx context.Context, arg db.ListRecentSquadHandoffsParams) ([]db.ActivityLog, error)
	ListAgents(ctx context.Context, workspaceID pgtype.UUID) ([]db.Agent, error)
	ListSquads(ctx context.Context, workspaceID pgtype.UUID) ([]db.Squad, error)
	ListSquadMemberPreviewRows(ctx context.Context, workspaceID pgtype.UUID) ([]db.ListSquadMemberPreviewRowsRow, error)
	ListMembersWithUser(ctx context.Context, workspaceID pgtype.UUID) ([]db.ListMembersWithUserRow, error)
	// Chat session writes for turns linked to a shared chat session.
	GetChatSessionInWorkspace(ctx context.Context, arg db.GetChatSessionInWorkspaceParams) (db.ChatSession, error)
	CreateChatMessage(ctx context.Context, arg db.CreateChatMessageParams) (db.ChatMessage, error)
	GetChatMessageByTaskAssistant(ctx context.Context, taskID pgtype.UUID) (db.ChatMessage, error)
	TouchChatSession(ctx context.Context, id pgtype.UUID) error
}

var _ Store = (*db.Queries)(nil)
