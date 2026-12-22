package handler

import (
	"context"
	"errors"
	"net/http"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/agentinvoke"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Shared agents on the comment path: follow-up replies, refused mentions and
// the reasons for a comment that starts nothing. comment.go only calls in here.

// errNoSharedRole: the thread's agent fills no shared role of a squad, so the
// ordinary route decides.
var errNoSharedRole = errors.New("no shared squad role")

// resolveSharedRole answers which agent continues a thread for the member when
// the thread's agent fills a shared role of a squad. The thread may belong to
// the shared agent itself, to the member's copy or to somebody else's copy; the
// answer is always the member's own.
//
// squadID is the squad the thread's run worked for, when it is known. Without
// it the issue's squad is used. role is the squad's stored agent. The error is
// errNoSharedRole, a refusal of agentinvoke.ResolveExecutor or a failed lookup.
func (h *Handler) resolveSharedRole(ctx context.Context, issue db.Issue, owner db.Agent, squadID pgtype.UUID, memberID string) (executor agentinvoke.Executor, squad db.Squad, role db.Agent, err error) {
	person := parseUUIDOrInvalid(memberID)
	role = owner
	shared := owner.ShareDefinition || owner.DefinitionSourceID.Valid
	if squadID.Valid && !shared {
		return executor, squad, role, errNoSharedRole
	}
	if !squadID.Valid {
		// A member's own copy named directly keeps running as named.
		if issue.AssigneeType.String != "squad" || (owner.DefinitionSourceID.Valid && owner.OwnerID == person) {
			return executor, squad, role, errNoSharedRole
		}
		squadID = issue.AssigneeID
	}
	squad, err = h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: squadID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return executor, squad, role, err
	}
	if owner.DefinitionSourceID.Valid {
		role, err = h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: owner.DefinitionSourceID, WorkspaceID: issue.WorkspaceID})
		if err != nil {
			return executor, squad, role, err
		}
		// The definition stopped being shared: its author's agent is no
		// substitute for the copy that held the thread.
		if !role.ShareDefinition {
			return executor, squad, role, agentinvoke.ErrDefinitionUnavailable
		}
	}
	executor, err = agentinvoke.ResolveExecutor(ctx, h.Queries, agentinvoke.ExecutorRequest{WorkspaceID: issue.WorkspaceID, Target: role, Squad: &squad, Person: person})
	if errors.Is(err, agentinvoke.ErrNotAllowed) || (err == nil && !executor.Source.ID.Valid) {
		err = errNoSharedRole
	}
	return executor, squad, role, err
}

// routeSharedRole is the route of a member's reply through resolveSharedRole.
// handled is false when the caller's ordinary route applies.
func (h *Handler) routeSharedRole(ctx context.Context, issue db.Issue, owner db.Agent, squadID pgtype.UUID, memberID string, source commentAgentTriggerSource, opts commentTriggerComputeOptions) (trigger commentAgentTrigger, handled, ok bool) {
	executor, squad, _, err := h.resolveSharedRole(ctx, issue, owner, squadID, memberID)
	if errors.Is(err, errNoSharedRole) {
		return commentAgentTrigger{}, false, false
	}
	if err != nil || !h.canInvokeAgent(ctx, executor.Agent, "member", memberID, memberID, uuidToString(issue.WorkspaceID)) {
		return commentAgentTrigger{}, true, false
	}
	pending, err := h.hasPendingTaskForIssueAndAgent(ctx, issue.ID, executor.Agent.ID, opts)
	if err != nil {
		return commentAgentTrigger{}, true, false
	}
	trigger = commentAgentTrigger{Agent: executor.Agent, Source: source, AlreadyPending: pending}
	if executor.IsLeader {
		trigger.Squad = &squad
	} else {
		trigger.DefinitionSquadID = squad.ID
	}
	return trigger, true, true
}

// routeReplyToSharedAgent is a member's reply to a comment written by a run of a
// shared agent, or of a copy of one, that filled a role of a squad. The squad is
// the one that run worked for. Somebody else's agent is answered by the
// replier's own copy; the replier's own copy keeps its role on whichever computer
// it is bound to now. The role of a leader that runs as itself is restored by
// squadLeaderRoleOfAuthoringTask.
func (h *Handler) routeReplyToSharedAgent(ctx context.Context, issue db.Issue, parent db.Comment, agent db.Agent, authorType, authorID string, opts commentTriggerComputeOptions) (trigger commentAgentTrigger, handled, ok bool) {
	if authorType != "member" || !parent.SourceTaskID.Valid || (!agent.ShareDefinition && !agent.DefinitionSourceID.Valid) {
		return commentAgentTrigger{}, false, false
	}
	task, err := h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: parent.SourceTaskID, WorkspaceID: issue.WorkspaceID})
	if err != nil || task.IssueID != issue.ID || task.AgentID != agent.ID || !task.SquadID.Valid {
		return commentAgentTrigger{}, false, false
	}
	own := uuidToString(agent.OwnerID) == authorID
	if own && task.IsLeaderTask {
		squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: task.SquadID, WorkspaceID: issue.WorkspaceID})
		if err != nil || !agent.DefinitionSourceID.Valid || squad.LeaderID != agent.DefinitionSourceID {
			return commentAgentTrigger{}, false, false
		}
	}
	if own {
		// A role that is gone, with its squad for one, leaves a plain agent that
		// still answers its owner.
		if _, _, _, err := h.resolveSharedRole(ctx, issue, agent, task.SquadID, authorID); errors.Is(err, agentinvoke.ErrDefinitionUnavailable) {
			return commentAgentTrigger{}, false, false
		}
	}
	return h.routeSharedRole(ctx, issue, agent, task.SquadID, authorID, commentTriggerSourceThreadParent, opts)
}

// replaysQuestionDiscussion reports whether a replayed reply was discussion
// under an open question when it was written. The reply records only the agent
// that asked (suppressOpenQuestionAsker), while its route leads to the
// replier's own copy, which has to stay quiet for the same reason. A deleted
// comment no longer says that it was a question; the reply's record does. A
// reply that cannot be read starts nothing.
func (h *Handler) replaysQuestionDiscussion(ctx context.Context, issue db.Issue, parent *db.Comment, opts commentTriggerComputeOptions) bool {
	if opts.FreshReply || opts.QuestionAnswer || !opts.ExcludeTriggerCommentID.Valid ||
		parent == nil || parent.AuthorType != "agent" || (parent.Question == nil && !parent.DeletedAt.Valid) {
		return false
	}
	reply, err := h.Queries.GetCommentInWorkspace(ctx, db.GetCommentInWorkspaceParams{ID: opts.ExcludeTriggerCommentID, WorkspaceID: issue.WorkspaceID})
	return err != nil || slices.Contains(reply.SuppressedAgentIds, parent.AuthorID)
}

// addCommentTrigger keeps one trigger per agent: two owners of a thread can
// resolve to the same copy of the replier.
func addCommentTrigger(triggers []commentAgentTrigger, trigger commentAgentTrigger) []commentAgentTrigger {
	for _, t := range triggers {
		if t.Agent.ID == trigger.Agent.ID {
			return triggers
		}
	}
	return append(triggers, trigger)
}

// leaderMentionRefusal is the outcome of a mention that squadCommentLeader
// refused. A person who may use the squad but has no usable copy is told to set
// one up; a failed lookup is not reported as a missing permission.
func leaderMentionRefusal(targetType, targetID string, source db.Agent, err error, actorType, actorID string, opts commentTriggerComputeOptions) commentMentionTarget {
	target := commentMentionTarget{TargetType: targetType, TargetID: targetID, Status: DispatchBlocked}
	switch {
	case errors.Is(err, errWorkflowSquadSetup):
		person := opts.OriginatorUserID
		if actorType == "member" {
			person = actorID
		}
		target.ReasonCode = ReasonAgentRuntimeRequired
		target.setup = &definitionSetup{parseUUIDOrInvalid(person), source}
	case errors.Is(err, errWorkflowSquadAccess):
		target.ReasonCode = ReasonInvocationNotAllowed
	default:
		target.ReasonCode = ReasonInternalError
	}
	return target
}

// callingRunForPerson reports whether the request comes from a running run of
// the calling agent that works for a person. The run may belong to any issue of
// the workspace: a leader starts the next sub-issue from its parent's run.
func (h *Handler) callingRunForPerson(r *http.Request, workspaceID pgtype.UUID, actorID string) bool {
	taskID, err := util.ParseUUID(r.Header.Get("X-Task-ID"))
	if err != nil {
		return false
	}
	run, err := h.Queries.GetAgentTaskInWorkspace(r.Context(), db.GetAgentTaskInWorkspaceParams{ID: taskID, WorkspaceID: workspaceID})
	return err == nil && run.Status == "running" && uuidToString(run.AgentID) == actorID && run.OriginatorUserID.Valid
}
