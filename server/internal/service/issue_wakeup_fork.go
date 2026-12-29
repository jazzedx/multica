package service

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/agentinvoke"
	"github.com/multica-ai/multica/server/internal/attribution"
	"github.com/multica-ai/multica/server/internal/dispatch"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// publishWithdrawnRuns tells clients about queued runs a wakeup change took
// back. Call it only after the withdrawal has committed. The rows are already
// cancelled, so a caller's disconnect or the dispatch deadline must not lose
// the event.
func (s *IssueWakeupService) publishWithdrawnRuns(ctx context.Context, tasks []db.AgentTaskQueue) {
	ctx = context.WithoutCancel(ctx)
	for _, task := range tasks {
		s.Tasks.broadcastTaskEvent(ctx, protocol.EventTaskCancelled, task)
	}
}

// sharedWake is what a system event on an issue handled by a shared agent
// resolved to. It stays zero for ordinary agents and members.
type sharedWake struct {
	// Person is who the run is for.
	Person pgtype.UUID
	// DefinitionID is stamped into the run's context for the claim.
	DefinitionID pgtype.UUID
	// Refusal is the agentinvoke error that left the target without an agent.
	Refusal error
}

// refusalReason is the structured reason recorded when nobody was woken.
func (t sharedWake) refusalReason() dispatch.ReasonCode {
	switch {
	case t.Refusal == nil:
		return ""
	case errors.Is(t.Refusal, agentinvoke.ErrSetupRequired), errors.Is(t.Refusal, agentinvoke.ErrBindingConflict):
		return dispatch.ReasonAgentRuntimeRequired
	case errors.Is(t.Refusal, agentinvoke.ErrDefinitionUnavailable):
		return dispatch.ReasonTargetUnavailable
	}
	return dispatch.ReasonInvocationNotAllowed
}

func isExecutorRefusal(err error) bool {
	return errors.Is(err, agentinvoke.ErrNotAllowed) || errors.Is(err, agentinvoke.ErrSetupRequired) ||
		errors.Is(err, agentinvoke.ErrBindingConflict) || errors.Is(err, agentinvoke.ErrDefinitionUnavailable)
}

// resolveShared completes a target whose stored agent is a shared agent or a
// personal copy, or leads the assigned squad, which is then given. The
// person follows the system-event rules of agentinvoke. Without a usable copy
// the target keeps no agent and says why; an error means the lookup failed.
func (t wakeTarget) resolveShared(ctx context.Context, q *db.Queries, issue db.Issue, stored db.Agent, squad *db.Squad) (wakeTarget, error) {
	t.Assigned = stored
	var err error
	switch {
	case squad != nil:
		t.Person, err = agentinvoke.SquadEventPerson(ctx, q, issue, squad.ID)
	case stored.DefinitionSourceID.Valid:
		t.Person, err = agentinvoke.CopyEventPerson(ctx, q, issue, stored)
	default:
		// The original is assigned directly. ResolveExecutor would demand a
		// computer the author owns, which nothing else asks of this run.
		t.Person, err = agentinvoke.SourceEventPerson(ctx, q, issue, stored)
		if err == nil && !stored.RuntimeID.Valid {
			err = agentinvoke.ErrSetupRequired
		}
		if err != nil && !isExecutorRefusal(err) {
			return t, err
		}
		if t.Refusal = err; err == nil {
			t.Agent = stored
		}
		return t, nil
	}
	var executor agentinvoke.Executor
	if err == nil {
		executor, err = agentinvoke.ResolveExecutor(ctx, q, agentinvoke.ExecutorRequest{
			WorkspaceID: issue.WorkspaceID, Target: stored, Squad: squad, Person: t.Person,
		})
	}
	if err == nil && squad == nil {
		// The copy is named, but the claim still refuses an owner with two of
		// them. Where the single copy is bound is not judged here.
		if _, dup := agentinvoke.ResolveExecutor(ctx, q, agentinvoke.ExecutorRequest{
			WorkspaceID: issue.WorkspaceID, Target: executor.Source, Person: t.Person,
		}); errors.Is(dup, agentinvoke.ErrBindingConflict) {
			err = dup
		}
	}
	if isExecutorRefusal(err) {
		t.Refusal = err
		return t, nil
	}
	if err != nil {
		return t, err
	}
	if !executor.Source.ID.Valid {
		// An ordinary leader: the run keeps the issue's own attribution.
		t.Person = pgtype.UUID{}
		if stored.RuntimeID.Valid && !stored.ArchivedAt.Valid {
			t.Agent = stored
		}
		return t, nil
	}
	t.Agent, t.DefinitionID = executor.Agent, executor.DefinitionID
	return t, nil
}

// pendingSystemRun finds the rule's unstarted run that takes a new event
// along. A shared agent's event joins only the run of the same copy for the
// same person; another person's waiting run stays theirs.
func pendingSystemRun(ctx context.Context, q *db.Queries, w db.IssueWakeup, target wakeTarget) (db.AgentTaskQueue, error) {
	if !target.Person.Valid {
		return q.FindPendingWakeupTask(ctx, util.UUIDToString(w.ID))
	}
	return q.FindPendingWakeupTaskFor(ctx, db.FindPendingWakeupTaskForParams{
		WakeupID: util.UUIDToString(w.ID), AgentID: target.Agent.ID, OriginatorUserID: target.Person,
	})
}

// pendingRuleRun is the rule's unstarted run that a new firing would join now.
// For a platform rule that depends on who the issue's work is for.
func pendingRuleRun(ctx context.Context, q *db.Queries, issue db.Issue, w db.IssueWakeup) (db.AgentTaskQueue, error) {
	if !w.SystemRule.Valid {
		return q.FindPendingWakeupTask(ctx, util.UUIDToString(w.ID))
	}
	target, err := resolveWakeTarget(ctx, q, issue)
	if err != nil {
		return db.AgentTaskQueue{}, err
	}
	return pendingSystemRun(ctx, q, w, target)
}

type systemEventPersonKey struct{}

type systemEventFor struct{ issue, person pgtype.UUID }

// withSystemEventPerson names the person a system event on this one issue is
// for, so that every enqueue path records the same person the agent was chosen
// for. The caller must have resolved them; an acting member or a trigger
// comment still takes precedence.
func withSystemEventPerson(ctx context.Context, issue, person pgtype.UUID) context.Context {
	return context.WithValue(ctx, systemEventPersonKey{}, systemEventFor{issue, person})
}

// SystemEventPerson is the person set by ResolveSystemEvent for this issue.
func SystemEventPerson(ctx context.Context, issue pgtype.UUID) pgtype.UUID {
	if event, _ := ctx.Value(systemEventPersonKey{}).(systemEventFor); event.issue == issue {
		return event.person
	}
	return pgtype.UUID{}
}

// systemEventAttribution returns the attribution of a run started under
// withSystemEventPerson, and false for every other run. The issue's own
// attribution is kept when it already names that person.
func (s *TaskService) systemEventAttribution(ctx context.Context, issue db.Issue) (attribution.Result, bool) {
	person := SystemEventPerson(ctx, issue.ID)
	if !person.Valid {
		return attribution.Result{}, false
	}
	plain := withSystemEventPerson(ctx, issue.ID, pgtype.UUID{})
	if own := s.attributionForIssueTask(plain, issue, pgtype.UUID{}, attribution.SourceDelegation, pgtype.UUID{}); own.UserID == person {
		return own, true
	}
	return attribution.SystemEvent(person, issue.ID), true
}

// wakeRunAs is childDoneRunAs for a resolved target: a shared agent's run is
// for the person its copy was chosen for.
func (s *IssueWakeupService) wakeRunAs(ctx context.Context, issue db.Issue, target wakeTarget) (attribution.Result, error) {
	return s.childDoneRunAs(withSystemEventPerson(ctx, issue.ID, target.Person), issue, target.Agent)
}

// stampSquadDefinition records the shared definition a run executes, where the
// claim and the briefing look for it.
func stampSquadDefinition(values map[string]any, definitionID pgtype.UUID) map[string]any {
	if definitionID.Valid {
		values["squad_definition_id"] = util.UUIDToString(definitionID)
	}
	return values
}

// wakeupLeaderRole returns the squad a member's own rule wakes its agent as the
// leader of, and the definition to stamp when that agent is a personal copy.
// Both are invalid for an ordinary turn. The person is the rule's creator, whom
// its runs are for: a leader that is no longer shared is refused to them with
// ErrDefinitionUnavailable when they hold a copy of it. For every other agent
// this only names the role: the claim rechecks the grant and that the copy is
// the one the squad would start.
func wakeupLeaderRole(ctx context.Context, q *db.Queries, squad db.Squad, agent db.Agent, person pgtype.UUID) (squadID, definitionID pgtype.UUID, err error) {
	if squad.ArchivedAt.Valid || !agentinvoke.IsLeaderOrCopy(squad, agent) {
		return pgtype.UUID{}, pgtype.UUID{}, nil
	}
	if agent.ID != squad.LeaderID {
		return squad.ID, squad.LeaderID, nil
	}
	if !agent.ShareDefinition && !agent.DefinitionSourceID.Valid {
		if _, err := agentinvoke.ResolveExecutor(ctx, q, agentinvoke.ExecutorRequest{WorkspaceID: squad.WorkspaceID, Target: agent, Squad: &squad, Person: person}); err != nil {
			return pgtype.UUID{}, pgtype.UUID{}, err
		}
	}
	return squad.ID, pgtype.UUID{}, nil
}

// unsharedLeaderMadePrivate reports whether the one reason the rule's creator
// may not run the agent is that its owner stopped sharing it and made it
// private, while it leads the squad that holds the issue and the creator has a
// copy of it. The firing is then refused by wakeupLeaderRole, as for a leader
// that kept its open access. The caller has established that authorizeRun
// refused the agent.
func (s *IssueWakeupService) unsharedLeaderMadePrivate(ctx context.Context, q *db.Queries, issue db.Issue, w db.IssueWakeup, agent db.Agent) (bool, error) {
	if agent.ArchivedAt.Valid || !agent.RuntimeID.Valid || issue.AssigneeType.String != "squad" || !issue.AssigneeID.Valid ||
		(w.Mode == "once" && w.LastTaskID.Valid) { // it has already fired
		return false, nil
	}
	squad, err := q.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: issue.AssigneeID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return false, ignoreNoRows(err)
	}
	if _, _, err = wakeupLeaderRole(ctx, q, squad, agent, w.CreatedBy); !errors.Is(err, agentinvoke.ErrDefinitionUnavailable) {
		if isExecutorRefusal(err) {
			err = nil
		}
		return false, err
	}
	member, err := q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: w.CreatedBy, WorkspaceID: issue.WorkspaceID})
	if err != nil || projectaccess.IsGuestRole(member.Role) {
		return false, ignoreNoRows(err)
	}
	err = s.Tasks.guardRunProjectAccess(ctx, issue, agent, w.CreatedBy, w.CreatedBy)
	if errors.Is(err, ErrProjectAccessDenied) {
		return false, nil
	}
	return err == nil, err
}

// wakeupRefusal is a firing of a member's rule whose agent was refused.
type wakeupRefusal struct {
	cause    error // the agentinvoke error
	receipts []db.IssueWakeupReceipt
	enabled  bool // the rule after this firing
	next     pgtype.Timestamptz
	timedOut bool
	manual   bool // somebody pressed "wake now"
}

// refuseLeaderWakeup uses up the firing without a run and says why in the
// timeline, like a platform rule that woke nobody. A rule that keeps firing says
// it once until it runs again or is changed; "wake now" is always answered. The
// caller holds the rule's row lock, commits, and publishes the entries.
func refuseLeaderWakeup(ctx context.Context, q *db.Queries, w db.IssueWakeup, r wakeupRefusal) ([]wakeupActivity, error) {
	if err := q.ConsumeWakeupReceipts(ctx, db.ConsumeWakeupReceiptsParams{Ids: receiptIDs(r.receipts)}); err != nil {
		return nil, err
	}
	if err := q.AdvanceIssueWakeup(ctx, db.AdvanceIssueWakeupParams{ID: w.ID, Enabled: r.enabled, NextFireAt: r.next}); err != nil {
		return nil, err
	}
	var out []wakeupActivity
	note := func(action string, details map[string]any) error {
		a, err := recordWakeupActivity(ctx, q, w, action, "system", pgtype.UUID{}, details)
		if err == nil {
			out = append(out, a)
		}
		return err
	}
	if r.timedOut {
		if err := q.MarkWakeupTimedOut(ctx, w.ID); err != nil {
			return nil, err
		}
		if err := note(wakeupActivityTimedOut, map[string]any{"woke": false}); err != nil {
			return nil, err
		}
	}
	if !r.manual {
		said, err := q.HasWakeupRefusalSinceRun(ctx, db.HasWakeupRefusalSinceRunParams{
			IssueID: w.IssueID, WakeupID: util.UUIDToString(w.ID), Revision: w.Revision, LastTaskID: w.LastTaskID,
		})
		if err != nil || said {
			return out, err
		}
	}
	details := wakeupTriggerDetails(db.AgentTaskQueue{}, r.receipts)
	delete(details, "task_id")
	details["outcome"], details["reason"] = "none", string(sharedWake{Refusal: r.cause}.refusalReason())
	details["target_type"], details["target_id"] = "agent", util.UUIDToString(w.AgentID)
	details["revision"] = w.Revision
	return out, note(wakeupActivityTriggered, details)
}

// SystemEventRun is how a system event outside the wakeup rules asks
// WillEnqueueRun for a run on the issue's assignee.
type SystemEventRun struct {
	Probe IssueTriggerProbe
	// Person is who a shared agent's run is for; invalid for ordinary agents.
	Person pgtype.UUID
	// Refusal is the agentinvoke error when the person has no usable copy.
	Refusal error
	Reason  dispatch.ReasonCode
}

// Shared reports whether the parent's agent is a shared agent or a copy of one.
func (r SystemEventRun) Shared() bool { return r.Refusal != nil || r.Person.Valid }

// SystemRuleChildStuck names a blocked, cancelled or reopened sub-issue in the
// parent's timeline. It is no stored wakeup rule.
const SystemRuleChildStuck = "child_stuck"

// RecordEscalationNotStarted writes the timeline entry of a stuck sub-issue
// that woke nobody, in the format of the entries for finished sub-issues. It
// does not name the sub-issue: a reader of the parent may not see its project.
func (s *IssueWakeupService) RecordEscalationNotStarted(ctx context.Context, parent db.Issue, reason dispatch.ReasonCode) error {
	raw, _ := json.Marshal(map[string]any{
		"rule": SystemRuleChildStuck, "outcome": "none", "reason": string(reason),
		"target_type": parent.AssigneeType.String, "target_id": util.UUIDToString(parent.AssigneeID),
	})
	row, err := s.Tasks.Queries.CreateActivity(ctx, db.CreateActivityParams{
		ID: dbid.NewV7(), WorkspaceID: parent.WorkspaceID, IssueID: parent.ID,
		ActorType: pgtype.Text{String: "system", Valid: true}, Action: wakeupActivityTriggered, Details: raw,
	})
	if err != nil {
		return err
	}
	s.publishWakeupActivities(wakeupActivity{row: row, actorType: "system", details: raw})
	return nil
}

// ResolveSystemEvent picks the agent with the same rules as the wakeup rules.
// Both WillEnqueueRun and the enqueue must run on the returned context, which
// carries the person into the gate and the run's attribution.
func (s *IssueService) ResolveSystemEvent(ctx context.Context, issue db.Issue) (context.Context, SystemEventRun, error) {
	target, err := resolveWakeTarget(ctx, s.Queries, issue)
	if err != nil {
		return ctx, SystemEventRun{}, err
	}
	return withSystemEventPerson(ctx, issue.ID, target.Person), SystemEventRun{
		Person: target.Person, Refusal: target.Refusal, Reason: target.refusalReason(),
		Probe: IssueTriggerProbe{
			// The caller reads the precise reason from Reason.
			ResolveSharedLeader: func(leader db.Agent) (db.Agent, dispatch.ReasonCode) {
				if target.Refusal == nil && !target.Person.Valid {
					return leader, "" // an ordinary leader, judged by its readiness
				}
				if !target.Agent.ID.Valid {
					return db.Agent{}, dispatch.ReasonInvocationNotAllowed
				}
				return target.Agent, ""
			},
			// No caller stands behind a system event, so ordinary agents are
			// not gated here.
			CanAccessAgent: func(agent db.Agent) bool {
				return target.Refusal == nil || agent.ID == target.Agent.ID
			},
		},
	}, nil
}
