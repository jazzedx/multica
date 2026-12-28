package service

// Fork-specific task-service logic. Code added by the Vertex fork lives here
// instead of task.go so upstream changes to task.go stop colliding with it.
// Keep upstream code out of this file: new fork additions to task.go belong
// here.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/attribution"
	"github.com/multica-ai/multica/server/internal/inbox"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

// attributionForIssueTask resolves the full attribution for an issue-backed
// enqueue. Comment-triggered runs keep the comment-chain semantics; direct
// assignment/creation falls back to the issue's member creator; agent-created
// quick-create issues inherit the origin task's human as a delegation. The
// accountable-human value is byte-identical to resolveOriginatorForIssueTask,
// which now delegates here — so there is a single source of truth and
// authorization is unaffected. agentAuthoredSource labels the agent-authored
// trigger comment case (see attributionFromTriggerComment).
// RunInitiator is the member whose own action starts a run: the acting
// member, else the member who wrote the trigger comment. Agent and system
// comments start runs on nobody's personal credentials.
func (s *TaskService) RunInitiator(ctx context.Context, workspaceID, actorUserID, triggerCommentID pgtype.UUID) pgtype.UUID {
	if actorUserID.Valid || !triggerCommentID.Valid || s == nil || s.Queries == nil {
		return actorUserID
	}
	comment, err := s.Queries.GetCommentInWorkspace(ctx, db.GetCommentInWorkspaceParams{ID: triggerCommentID, WorkspaceID: workspaceID})
	if err != nil || comment.AuthorType != "member" {
		return pgtype.UUID{}
	}
	return comment.AuthorID
}

// enqueueInitiator is RunInitiator for an enqueue plan that may be a workflow
// handoff. When the previous step's agent moved the issue, the handoff has
// neither an acting member nor a trigger comment, so RunInitiator is empty
// while the direct_human originator still names the member the run is
// attributed to. Claim-time personal Git/MCP authorization requires the
// initiator to be that member (it must equal the originator), so the handoff
// names the originator; without it every repository is dropped from the claim.
func (s *TaskService) enqueueInitiator(ctx context.Context, issue db.Issue, actorUserID, triggerCommentID pgtype.UUID, attr attribution.Result, workflowHandoff bool) pgtype.UUID {
	initiator := s.RunInitiator(ctx, issue.WorkspaceID, actorUserID, triggerCommentID)
	if workflowHandoff && !initiator.Valid && attr.Source == attribution.SourceDirectHuman {
		return attr.UserID
	}
	return initiator
}

// SquadDefinitionSource identifies a shared roster slot independently of
// ordinary worker tasks that also carry a squad ID.
func SquadDefinitionSource(task db.AgentTaskQueue) pgtype.UUID {
	if !task.SquadID.Valid {
		return pgtype.UUID{}
	}
	var meta struct {
		ID string `json:"squad_definition_id"`
	}
	if json.Unmarshal(task.Context, &meta) != nil || meta.ID == "" {
		return pgtype.UUID{}
	}
	id, _ := util.ParseUUID(meta.ID)
	return id
}

// EnqueueTaskForSquadDefinition preserves the roster context through claim and
// retry. Like EnqueueAcceptedComment it consumes an accepted comment input, so
// attribution comes from the accepted actor and the write holds that input.
func (s *TaskService) EnqueueTaskForSquadDefinition(ctx context.Context, issue db.Issue, accepted db.CommentDeliveryObligation, squadID pgtype.UUID) (db.AgentTaskQueue, error) {
	if accepted.WorkspaceID != issue.WorkspaceID || accepted.IssueID != issue.ID {
		return db.AgentTaskQueue{}, fmt.Errorf("accepted comment scope does not match issue")
	}
	return s.enqueueMentionTaskWithCommentPlan(ctx, issue, accepted.AgentID, accepted.CommentID, nil, false, squadID, false, "", pgtype.UUID{}, pgtype.UUID{}, OriginNamed, false, false, &accepted)
}

type privateQuerySenderKey struct{}

// WithPrivateQuerySender carries the authenticated interactive chat sender into
// the same transaction that creates the direct task and seals its input.
func WithPrivateQuerySender(ctx context.Context, userID string) context.Context {
	return context.WithValue(ctx, privateQuerySenderKey{}, userID)
}

func (s *TaskService) quickCreateCommitted(ctx context.Context, task db.AgentTaskQueue, qc QuickCreateContext) (bool, error) {
	if qc.CreatedIssueID != "" {
		return true, nil
	}
	workspaceID, workspaceErr := util.ParseUUID(qc.WorkspaceID)
	if workspaceErr != nil {
		return false, workspaceErr
	}
	if qc.SourceContextID == "" {
		// A previous server version could have committed before the upgrade.
		_, err := s.Queries.GetIssueByOrigin(ctx, db.GetIssueByOriginParams{
			WorkspaceID: workspaceID, OriginType: pgtype.Text{String: QuickCreateContextType, Valid: true}, OriginID: task.ID,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return err == nil, err
	}
	contextID, contextErr := util.ParseUUID(qc.SourceContextID)
	if contextErr != nil {
		return false, nil
	}
	row, err := s.Queries.GetIssueSourceContextByID(ctx, db.GetIssueSourceContextByIDParams{
		WorkspaceID: workspaceID,
		ID:          contextID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return row.State == "attached" && row.IssueID.Valid && row.OriginTaskID == task.ID, nil
}

func deliverQuickCreateDone(ctx context.Context, q *db.Queries, pub inbox.Publisher, task db.AgentTaskQueue, qc QuickCreateContext, issue db.Issue, requesterID pgtype.UUID) error {
	ws, err := q.GetWorkspace(ctx, issue.WorkspaceID)
	if err != nil {
		return err
	}
	prefix := ws.IssuePrefix
	identifier := fmt.Sprintf("%s-%d", prefix, issue.Number)
	details, _ := json.Marshal(map[string]any{
		"task_id":         util.UUIDToString(task.ID),
		"agent_id":        util.UUIDToString(task.AgentID),
		"issue_id":        util.UUIDToString(issue.ID),
		"identifier":      identifier,
		"original_prompt": qc.Prompt,
	})
	_, _, err = inbox.Deliver(ctx, q, pub, inbox.Notification{
		Params: db.CreateInboxItemParams{
			ID:            dbid.NewV7(),
			WorkspaceID:   issue.WorkspaceID,
			RecipientType: "member",
			RecipientID:   requesterID,
			Type:          "quick_create_done",
			Severity:      "info",
			IssueID:       issue.ID,
			Title:         issue.Title,
			Body:          pgtype.Text{},
			ActorType:     pgtype.Text{String: "agent", Valid: true},
			ActorID:       task.AgentID,
			Details:       details,
		},
		IssueStatus: &issue.Status,
	})
	return err
}

// EnqueueQuickCreateTaskForFeedback is EnqueueQuickCreateTask with the
// optional experience feedback the created issue must link back to, plus an
// optional source-context capture. The feedback UUID was validated by the
// handler; the issue transaction links it atomically with the issue.
func (s *TaskService) EnqueueQuickCreateTaskForFeedback(ctx context.Context, workspaceID, requesterID pgtype.UUID, agentID, squadID pgtype.UUID, prompt, priority, dueDate string, projectID, parentIssueID, feedbackID pgtype.UUID, attachmentIDs []pgtype.UUID, linkIssueID pgtype.UUID, relationType string, capture *SourceContextCapture) (db.AgentTaskQueue, error) {
	return s.enqueueQuickCreateTask(ctx, workspaceID, requesterID, agentID, squadID, prompt, priority, dueDate, projectID, parentIssueID, feedbackID, attachmentIDs, linkIssueID, relationType, capture)
}
