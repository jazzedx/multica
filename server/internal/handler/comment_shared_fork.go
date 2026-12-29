package handler

import (
	"context"
	"errors"
	"net/http"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/agentinvoke"
	"github.com/multica-ai/multica/server/internal/dispatch"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Shared agents on the comment path: follow-up replies, refused mentions and
// the reasons for a comment that starts nothing. comment.go only calls in here.

const ReasonSharedAgentUnavailable = dispatch.ReasonSharedAgentUnavailable

// errNoSharedRole: the thread's agent fills no shared role of a squad, so the
// ordinary route decides.
var errNoSharedRole = errors.New("no shared squad role")

// resolveSharedRole answers which agent continues a thread for the member when
// the thread's agent fills a shared role of a squad. The thread may belong to
// the shared agent itself, to the member's copy or to somebody else's copy; the
// answer is always the member's own. An agent that is no longer shared is refused
// to a member who holds a copy of it.
//
// squadID is the squad the thread's run worked for, when it is known. Without
// it the squad comes from the runs that answered the thread of the given
// comment (see threadSquadDecides), else from the issue, unless an agent that is
// not shared answered that thread outside any role: then the thread stays with it.
// role is the squad's stored agent. The error is errNoSharedRole, a refusal of
// agentinvoke.ResolveExecutor or a failed lookup.
func (h *Handler) resolveSharedRole(ctx context.Context, issue db.Issue, owner db.Agent, squadID, thread pgtype.UUID, memberID string) (executor agentinvoke.Executor, squad db.Squad, role db.Agent, err error) {
	person := parseUUIDOrInvalid(memberID)
	role = owner
	named := !squadID.Valid
	if named {
		// A member's own copy named directly keeps running as named.
		if owner.DefinitionSourceID.Valid && owner.OwnerID == person {
			return executor, squad, role, errNoSharedRole
		}
		if squadID, err = h.squadOfThread(ctx, issue, thread, owner); err != nil {
			return executor, squad, role, err
		}
		if squadID.Valid {
			if decides, err := h.threadSquadDecides(ctx, issue.WorkspaceID, squadID, owner, person); err != nil {
				return executor, squad, role, err
			} else if !decides {
				squadID = pgtype.UUID{}
			}
		}
		if !squadID.Valid && issue.AssigneeType.String == "squad" {
			squadID = issue.AssigneeID
		}
		if !squadID.Valid {
			return executor, squad, role, errNoSharedRole
		}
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
	if !role.ShareDefinition {
		if role.ID == squad.LeaderID {
			_, err = h.ordinarySquadLeader(ctx, role, person)
		} else if h.isSquadAgentMember(ctx, squad, role.ID) {
			err = h.workerSharingEnded(ctx, role, person)
		}
		if named && errors.Is(err, agentinvoke.ErrDefinitionUnavailable) && h.answeredOutsideRole(ctx, issue, thread, role.ID) {
			err = errNoSharedRole
		}
		if err != nil {
			return executor, squad, role, err
		}
	}
	executor, err = agentinvoke.ResolveExecutor(ctx, h.Queries, agentinvoke.ExecutorRequest{WorkspaceID: issue.WorkspaceID, Target: role, Squad: &squad, Person: person})
	if errors.Is(err, agentinvoke.ErrNotAllowed) || (err == nil && !executor.Source.ID.Valid) {
		err = errNoSharedRole
	}
	return executor, squad, role, err
}

// threadOwners lists the agents whose runs answered the thread of the comment,
// with the squad each worked for.
func (h *Handler) threadOwners(ctx context.Context, issue db.Issue, comment pgtype.UUID) ([]db.ListConversationRootOwnersRow, error) {
	root, err := h.Queries.GetThreadRoot(ctx, db.GetThreadRootParams{CommentID: comment, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return nil, err
	}
	return h.Queries.ListConversationRootOwners(ctx, db.ListConversationRootOwnersParams{IssueID: issue.ID, TriggerCommentID: root.ID})
}

// squadOfThread returns the squad for which the agent answered the thread of the
// comment. While the agent was shared its copies answered in its place, so their
// runs count when it has none of its own there. The result is invalid when no
// run filled a role of a squad.
func (h *Handler) squadOfThread(ctx context.Context, issue db.Issue, comment pgtype.UUID, agent db.Agent) (pgtype.UUID, error) {
	if !comment.Valid {
		return pgtype.UUID{}, nil
	}
	owners, err := h.threadOwners(ctx, issue, comment)
	if errors.Is(err, pgx.ErrNoRows) {
		return pgtype.UUID{}, nil
	}
	if err != nil {
		return pgtype.UUID{}, err
	}
	for _, o := range owners {
		if o.AgentID == agent.ID {
			return o.SquadID, nil
		}
	}
	for _, o := range owners {
		if !o.SquadID.Valid {
			continue
		}
		answered, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: o.AgentID, WorkspaceID: issue.WorkspaceID})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return pgtype.UUID{}, err
		}
		if err == nil && answered.DefinitionSourceID == agent.ID {
			return o.SquadID, nil
		}
	}
	return pgtype.UUID{}, nil
}

// threadSquadDecides reports whether the squad that squadOfThread found still
// says who continues the thread. It does not when it is archived while the
// person can still use the shared agent: nothing was taken from them, so the
// thread goes on as if no squad had been involved. Nor does it when the agent is
// a personal copy that leads the squad itself: such a leader is no copy of a
// shared one, so a colleague's copy does not take its place.
func (h *Handler) threadSquadDecides(ctx context.Context, workspaceID, squadID pgtype.UUID, agent db.Agent, person pgtype.UUID) (bool, error) {
	squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: squadID, WorkspaceID: workspaceID})
	gone := errors.Is(err, pgx.ErrNoRows)
	if err != nil && !gone {
		return false, err
	}
	if !gone && !squad.ArchivedAt.Valid {
		return !agent.DefinitionSourceID.Valid || squad.LeaderID != agent.ID, nil
	}
	role := agent
	if agent.DefinitionSourceID.Valid {
		if !gone && squad.LeaderID == agent.ID {
			return false, nil
		}
		role, err = h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: agent.DefinitionSourceID, WorkspaceID: workspaceID})
		if err != nil {
			return false, err
		}
	}
	if !role.ShareDefinition {
		return true, nil
	}
	_, err = agentinvoke.ResolveExecutor(ctx, h.Queries, agentinvoke.ExecutorRequest{WorkspaceID: workspaceID, Target: role, Person: person})
	if err != nil && !agentinvoke.Refused(err) {
		return false, err
	}
	return errors.Is(err, agentinvoke.ErrDefinitionUnavailable), nil
}

// answeredOutsideRole reports whether the agent itself answered the thread of
// the comment and filled no role of a squad when it did.
func (h *Handler) answeredOutsideRole(ctx context.Context, issue db.Issue, comment, agentID pgtype.UUID) bool {
	owners, err := h.threadOwners(ctx, issue, comment)
	return err == nil && slices.ContainsFunc(owners, func(o db.ListConversationRootOwnersRow) bool {
		return o.AgentID == agentID && !o.SquadID.Valid
	})
}

// workerSharingEnded is ErrDefinitionUnavailable when the person still holds a
// copy of a squad's worker that is no longer shared. Their copy cannot run any
// more, and the author's agent does not take its place: they never chose to work
// with that one. ResolveExecutor holds the same rule for a squad's leader.
func (h *Handler) workerSharingEnded(ctx context.Context, worker db.Agent, person pgtype.UUID) error {
	if worker.DefinitionSourceID.Valid || !person.Valid || worker.OwnerID == person {
		return nil
	}
	copies, err := h.Queries.ListSquadPersonalExecutors(ctx, db.ListSquadPersonalExecutorsParams{OwnerID: person, WorkspaceID: worker.WorkspaceID, SourceID: worker.ID})
	if err == nil && len(copies) > 0 {
		err = agentinvoke.ErrDefinitionUnavailable
	}
	return err
}

// routeSharedRole is the route of a member's reply through resolveSharedRole.
// handled is false when the caller's ordinary route applies.
func (h *Handler) routeSharedRole(ctx context.Context, issue db.Issue, owner db.Agent, squadID pgtype.UUID, memberID string, source commentAgentTriggerSource, opts commentTriggerComputeOptions) (trigger commentAgentTrigger, handled, ok bool) {
	executor, squad, _, err := h.resolveSharedRole(ctx, issue, owner, squadID, opts.ThreadCommentID, memberID)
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
// shared agent, or of a copy of one, that filled a role of a squad. An agent that
// is no longer shared counts for a member who holds a copy of it. The squad is
// the one that run worked for. Somebody else's agent is answered by the
// replier's own copy; the replier's own copy keeps its role on whichever computer
// it is bound to now. The role of a leader that runs as itself is restored by
// squadLeaderRoleOfAuthoringTask.
func (h *Handler) routeReplyToSharedAgent(ctx context.Context, issue db.Issue, parent db.Comment, agent db.Agent, authorType, authorID string, opts commentTriggerComputeOptions) (trigger commentAgentTrigger, handled, ok bool) {
	if authorType != "member" {
		return commentAgentTrigger{}, false, false
	}
	task, ok := h.squadRunOfComment(ctx, issue, parent)
	if !ok {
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
		if _, _, _, err := h.resolveSharedRole(ctx, issue, agent, task.SquadID, pgtype.UUID{}, authorID); errors.Is(err, agentinvoke.ErrDefinitionUnavailable) {
			return commentAgentTrigger{}, false, false
		}
	}
	return h.routeSharedRole(ctx, issue, agent, task.SquadID, authorID, commentTriggerSourceThreadParent, opts)
}

// squadRunOfComment returns the run that wrote the agent comment, when that run
// filled a role of a squad on this issue.
func (h *Handler) squadRunOfComment(ctx context.Context, issue db.Issue, comment db.Comment) (db.AgentTaskQueue, bool) {
	if !comment.SourceTaskID.Valid {
		return db.AgentTaskQueue{}, false
	}
	task, err := h.Queries.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: comment.SourceTaskID, WorkspaceID: issue.WorkspaceID})
	return task, err == nil && task.IssueID == issue.ID && task.AgentID == comment.AuthorID && task.SquadID.Valid
}

// A plain reply can continue an asking agent. A reply under another
// person's private copy, however, is not a request to start a different
// agent on the replier's computer. Explicit mentions still take precedence.
func (h *Handler) otherCopyQuestion(ctx context.Context, parent *db.Comment, memberID string) bool {
	if parent == nil || parent.AuthorType != "agent" || parent.Question == nil || parent.QuestionAnsweredAt.Valid || parent.DeletedAt.Valid {
		return false
	}
	agent, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: parent.AuthorID, WorkspaceID: parent.WorkspaceID})
	return err != nil || (agent.DefinitionSourceID.Valid && uuidToString(agent.OwnerID) != memberID)
}

func (h *Handler) suppressSharedQuestionAsker(ctx context.Context, parent *db.Comment, actorType, actorID, content string, suppress []pgtype.UUID) []pgtype.UUID {
	if actorType == "member" && h.otherCopyQuestion(ctx, parent, actorID) && !hasAgentOrSquadMention(util.ParseMentions(content)) && !slices.Contains(suppress, parent.AuthorID) {
		return append(suppress, parent.AuthorID)
	}
	return suppress
}

func (h *Handler) suppressEditedSharedQuestionAsker(ctx context.Context, existing db.Comment, actorType, actorID, content string, suppress []pgtype.UUID) []pgtype.UUID {
	if actorType != "member" || !existing.ParentID.Valid {
		return suppress
	}
	parent, err := h.Queries.GetCommentInWorkspace(ctx, db.GetCommentInWorkspaceParams{ID: existing.ParentID, WorkspaceID: existing.WorkspaceID})
	if err != nil || parent.IssueID != existing.IssueID {
		return existing.SuppressedAgentIds
	}
	return h.suppressSharedQuestionAsker(ctx, &parent, actorType, actorID, content, suppress)
}

// Replay the saved decision even after the question is closed or deleted.
func (h *Handler) sharedQuestionDiscussion(ctx context.Context, issue db.Issue, parent *db.Comment, memberID string, opts commentTriggerComputeOptions) bool {
	if parent == nil || parent.AuthorType != "agent" || (parent.Question == nil && !parent.DeletedAt.Valid) {
		return false
	}
	if !opts.ExcludeTriggerCommentID.Valid {
		return h.otherCopyQuestion(ctx, parent, memberID)
	}
	reply, err := h.Queries.GetCommentInWorkspace(ctx, db.GetCommentInWorkspaceParams{ID: opts.ExcludeTriggerCommentID, WorkspaceID: issue.WorkspaceID})
	return err != nil || reply.IssueID != issue.ID || slices.Contains(reply.SuppressedAgentIds, parent.AuthorID)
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
// one up; only a failed lookup is an internal error.
func leaderMentionRefusal(targetType, targetID string, source db.Agent, err error, actorType, actorID string, opts commentTriggerComputeOptions) commentMentionTarget {
	target := commentMentionTarget{TargetType: targetType, TargetID: targetID, Status: DispatchBlocked}
	switch {
	case errors.Is(err, errWorkflowSquadSetup), errors.Is(err, agentinvoke.ErrSetupRequired), errors.Is(err, agentinvoke.ErrBindingConflict):
		person := opts.OriginatorUserID
		if actorType == "member" {
			person = actorID
		}
		target.ReasonCode = ReasonAgentRuntimeRequired
		target.setup = &definitionSetup{parseUUIDOrInvalid(person), source}
	case errors.Is(err, errWorkflowSquadAccess), errors.Is(err, agentinvoke.ErrNotAllowed):
		target.ReasonCode = ReasonInvocationNotAllowed
	case errors.Is(err, agentinvoke.ErrDefinitionUnavailable):
		target.ReasonCode = ReasonSharedAgentUnavailable
	default:
		target.ReasonCode = ReasonInternalError
	}
	return target
}

// The functions below explain a member's comment that names nobody and starts
// nothing because of a shared agent. Only two facts are reported: the member's
// own copy lost its definition, and the member still has to set up a copy for a
// squad role they may use. Everything else stays silent, as for ordinary
// agents, so that no private agent is disclosed. No inbox notice is sent: an
// ordinary comment would repeat it every time.

func (h *Handler) refusedAssignee(ctx context.Context, issue db.Issue, memberID string) []commentMentionTarget {
	if issue.TriageState.Valid {
		return nil
	}
	switch issue.AssigneeType.String {
	case "agent":
		return h.refusedOwnCopy(ctx, issue, issue.AssigneeID, memberID)
	case "squad":
		squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: issue.AssigneeID, WorkspaceID: issue.WorkspaceID})
		if err != nil {
			return nil
		}
		return h.refusedThreadAgent(ctx, issue, squad.LeaderID, squad.ID, pgtype.UUID{}, memberID)
	}
	return nil
}

// refusedThreadOwners explains a reply in a thread whose agents were all
// refused. It looks at the agents routeConversationOwnersForRoot tried.
func (h *Handler) refusedThreadOwners(ctx context.Context, issue db.Issue, parent *db.Comment, memberID string) []commentMentionTarget {
	root, err := h.Queries.GetThreadRoot(ctx, db.GetThreadRootParams{CommentID: parent.ID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return nil
	}
	for _, mention := range util.ParseMentions(root.Content) {
		switch mention.Type {
		case "agent":
			return h.refusedThreadAgent(ctx, issue, parseUUIDOrInvalid(mention.ID), pgtype.UUID{}, root.ID, memberID)
		case "squad":
			squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: parseUUIDOrInvalid(mention.ID), WorkspaceID: issue.WorkspaceID})
			if err != nil {
				return nil
			}
			return h.refusedThreadAgent(ctx, issue, squad.LeaderID, squad.ID, root.ID, memberID)
		}
	}
	owners, err := h.Queries.ListConversationRootOwners(ctx, db.ListConversationRootOwnersParams{IssueID: issue.ID, TriggerCommentID: root.ID})
	if err != nil {
		return nil
	}
	var refused []commentMentionTarget
	for _, owner := range owners {
		for _, target := range h.refusedThreadAgent(ctx, issue, owner.AgentID, owner.SquadID, root.ID, memberID) {
			if !slices.Contains(refused, target) {
				refused = append(refused, target)
			}
		}
	}
	return refused
}

func (h *Handler) refusedThreadAgent(ctx context.Context, issue db.Issue, agentID, squadID, thread pgtype.UUID, memberID string) []commentMentionTarget {
	if refused := h.refusedOwnCopy(ctx, issue, agentID, memberID); refused != nil {
		return refused
	}
	agent, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: agentID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return nil
	}
	_, squad, role, err := h.resolveSharedRole(ctx, issue, agent, squadID, thread, memberID)
	if errors.Is(err, agentinvoke.ErrDefinitionUnavailable) {
		// The thread may name the shared agent or somebody else's copy of it;
		// the member is told about their own.
		person := parseUUIDOrInvalid(memberID)
		copies, err := h.Queries.ListSquadPersonalExecutors(ctx, db.ListSquadPersonalExecutorsParams{OwnerID: person, WorkspaceID: issue.WorkspaceID, SourceID: role.ID})
		if err != nil {
			return nil
		}
		if len(copies) > 0 {
			return h.refusedOwnCopy(ctx, issue, copies[0].ID, memberID)
		}
		// They archived their copy of the squad's leader, so the squad is named.
		if role.ID != squad.LeaderID || role.ShareDefinition {
			return nil
		}
		if _, err = h.ordinarySquadLeader(ctx, role, person); !errors.Is(err, agentinvoke.ErrDefinitionUnavailable) {
			return nil
		}
		return []commentMentionTarget{{TargetType: "squad", TargetID: uuidToString(squad.ID), Status: DispatchBlocked, ReasonCode: ReasonSharedAgentUnavailable}}
	}
	if !errors.Is(err, agentinvoke.ErrSetupRequired) && !errors.Is(err, agentinvoke.ErrBindingConflict) {
		return nil
	}
	target := commentMentionTarget{TargetType: "agent", TargetID: uuidToString(role.ID), Status: DispatchBlocked, ReasonCode: ReasonAgentRuntimeRequired}
	if role.ID == squad.LeaderID {
		target.TargetType, target.TargetID = "squad", uuidToString(squad.ID)
	}
	return []commentMentionTarget{target}
}

// refusedReply explains a direct reply to an agent's comment that started
// nothing. It looks at the role routeReplyToSharedAgent tried.
func (h *Handler) refusedReply(ctx context.Context, issue db.Issue, parent db.Comment, memberID string) []commentMentionTarget {
	if task, ok := h.squadRunOfComment(ctx, issue, parent); ok {
		return h.refusedThreadAgent(ctx, issue, parent.AuthorID, task.SquadID, pgtype.UUID{}, memberID)
	}
	return h.refusedOwnCopy(ctx, issue, parent.AuthorID, memberID)
}

// refusedOwnCopy reports the member's own copy when its definition is no longer
// shared with them.
func (h *Handler) refusedOwnCopy(ctx context.Context, issue db.Issue, agentID pgtype.UUID, memberID string) []commentMentionTarget {
	agent, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: agentID, WorkspaceID: issue.WorkspaceID})
	if err != nil || agent.ArchivedAt.Valid || !agent.DefinitionSourceID.Valid || uuidToString(agent.OwnerID) != memberID {
		return nil
	}
	_, err = agentinvoke.ResolveExecutor(ctx, h.Queries, agentinvoke.ExecutorRequest{WorkspaceID: issue.WorkspaceID, Target: agent, Person: agent.OwnerID})
	if !errors.Is(err, agentinvoke.ErrDefinitionUnavailable) {
		return nil
	}
	return []commentMentionTarget{{TargetType: "agent", TargetID: uuidToString(agent.ID), Status: DispatchBlocked, ReasonCode: ReasonSharedAgentUnavailable}}
}

// applyLeaderFallbackOutcomes corrects the outcome of a refused mention when
// the fallback then started the very leader it named, so that the author does
// not hand the work over twice.
func applyLeaderFallbackOutcomes(outcomes []CommentTriggerOutcome, fallback []commentAgentTrigger, enqueued map[string]commentEnqueueResult) {
	for _, trigger := range fallback {
		res, ok := enqueued[uuidToString(trigger.Agent.ID)]
		if !ok || trigger.Squad == nil {
			continue
		}
		for i, o := range outcomes {
			if (o.TargetType == "squad" && o.TargetID == uuidToString(trigger.Squad.ID)) ||
				(o.TargetType == "agent" && o.TargetID == uuidToString(trigger.Squad.LeaderID)) {
				outcomes[i].Status, outcomes[i].ReasonCode = res.status, res.reason
			}
		}
	}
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
