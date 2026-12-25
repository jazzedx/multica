package agentinvoke

// Which agent runs, and for whom.
//
// A shared agent (share_definition) is a definition: its author runs it
// directly, everybody else runs a personal copy of it on their own computer.
// Squads and workflow steps store the definition. An entry that starts work
// first decides the PERSON the run is for, then asks ResolveExecutor which
// agent runs for that person. No entry may queue the stored agent as is.
//
// The person is decided by these five rules, the same for every entry:
//
//  1. A member's own request is for that member.
//  2. A request made by an agent run is for the human behind that run (its
//     originator), never for the issue's creator or the agent's owner.
//  3. A system event (sub-issues or blockers done; a sub-issue blocked,
//     cancelled or reopened; failure recovery; a scheduled check-in) on an
//     issue assigned to a squad is for the originator of that squad's latest
//     leader run on the issue, else the issue's requester, else its member
//     creator. See SquadEventPerson.
//  4. A system event on an issue assigned directly to a personal copy is for
//     the copy's owner, as long as the grant is live and the owner can still
//     see the issue's project. See CopyEventPerson.
//  5. A system event on an issue assigned directly to a shared source is for
//     its author, the only person who can run it, under the same conditions.
//     See SourceEventPerson.
//
// Rules 1 and 2 need the authenticated request and stay with the callers:
// nothing in this file knows about actors or HTTP.

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// The refusals of ResolveExecutor, CopyEventPerson and SourceEventPerson. Any other error means
// the answer is unknown (a lookup failed), not that the run is refused.
var (
	// ErrNotAllowed: there is no person, the person is a guest or not a
	// member, the copy is somebody else's, or the agent has no such role in
	// the squad.
	ErrNotAllowed = errors.New("the person may not run this agent")
	// ErrSetupRequired: the person may use the shared agent but has no copy,
	// or no computer of their own bound to it.
	ErrSetupRequired = errors.New("the person has no copy of the shared agent on their own computer")
	// ErrBindingConflict: the person has more than one active copy, so there
	// is no telling which computer to use.
	ErrBindingConflict = ErrSquadBindingConflict
	// ErrDefinitionUnavailable: the definition is no longer shared, is
	// archived, or grants this person nothing.
	ErrDefinitionUnavailable = errors.New("the shared agent is not available to the person")
)

// ExecutorRequest asks which agent runs Target for Person.
type ExecutorRequest struct {
	WorkspaceID pgtype.UUID
	// Target is the agent the work names: a shared source, a personal copy or
	// an ordinary agent.
	Target db.Agent
	// Squad is set when the run fills a role of that squad.
	Squad *db.Squad
	// Person is the human the run is for, decided by the rules above.
	Person pgtype.UUID
}

// Executor is the agent to queue the run on.
type Executor struct {
	Agent db.Agent
	// Source is the shared definition Agent runs. It is the zero agent for an
	// ordinary agent, and Agent itself for the author.
	Source db.Agent
	// DefinitionID goes into the task context as squad_definition_id. It is
	// invalid when the run must not carry one: outside a squad, for ordinary
	// agents, and for the author leading with the original.
	DefinitionID pgtype.UUID
	// IsLeader reports whether Agent acts as the squad's leader.
	IsLeader bool
}

// ResolveExecutor answers which agent runs the target for the person.
//
// An ordinary agent passes through untouched, without a permission check: the
// caller's own gate decides that. For a shared source or a personal copy the
// answer includes the live grant. One ordinary agent is refused: a squad leader
// that is no longer shared, for a person who owns a copy of it. The copy cannot
// run, and the author's agent does not take its place.
//
// A named source and any squad role need the person's single copy (or, for the
// author, the original) on a computer the person owns. A copy named directly,
// outside a squad, only needs some computer bound, which is also what the claim
// demands of it. An offline computer is not an error: the queue waits for it.
func ResolveExecutor(ctx context.Context, q *db.Queries, req ExecutorRequest) (Executor, error) {
	target := req.Target
	if target.WorkspaceID != req.WorkspaceID || (req.Squad != nil && req.Squad.WorkspaceID != req.WorkspaceID) {
		return Executor{}, ErrNotAllowed
	}
	leads := req.Squad != nil && IsLeaderOrCopy(*req.Squad, target)
	if !target.ShareDefinition && !target.DefinitionSourceID.Valid {
		if req.Squad != nil && !leads {
			// A roster slot marked personal stays personal after its
			// definition stopped being shared.
			personal, err := q.HasSquadDefinition(ctx, db.HasSquadDefinitionParams{SquadID: req.Squad.ID, WorkspaceID: req.WorkspaceID, MemberID: target.ID})
			if err != nil {
				return Executor{}, err
			}
			if personal {
				return Executor{}, ErrDefinitionUnavailable
			}
		}
		if leads && req.Person.Valid && req.Person != target.OwnerID {
			used, err := q.HasDefinitionCopy(ctx, db.HasDefinitionCopyParams{WorkspaceID: req.WorkspaceID, OwnerID: req.Person, SourceID: target.ID})
			if err != nil {
				return Executor{}, err
			}
			if used {
				return Executor{}, ErrDefinitionUnavailable
			}
		}
		return Executor{Agent: target, IsLeader: leads}, nil
	}

	if target.DefinitionSourceID.Valid && target.OwnerID != req.Person {
		return Executor{}, ErrNotAllowed
	}
	if active, err := activeMember(ctx, q, req.Person, req.WorkspaceID); err != nil {
		return Executor{}, err
	} else if !active {
		return Executor{}, ErrNotAllowed
	}
	source := target
	if target.DefinitionSourceID.Valid {
		var err error
		source, err = q.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: target.DefinitionSourceID, WorkspaceID: req.WorkspaceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return Executor{}, ErrDefinitionUnavailable
		}
		if err != nil {
			return Executor{}, err
		}
	}
	if usable, err := definitionUsable(ctx, q, source, req.Person); err != nil {
		return Executor{}, err
	} else if !usable {
		return Executor{}, ErrDefinitionUnavailable
	}
	if req.Squad != nil {
		if req.Squad.ArchivedAt.Valid {
			return Executor{}, ErrDefinitionUnavailable
		}
		if !leads {
			onRoster, err := q.HasSquadDefinition(ctx, db.HasSquadDefinitionParams{SquadID: req.Squad.ID, WorkspaceID: req.WorkspaceID, MemberID: source.ID})
			if err != nil {
				return Executor{}, err
			}
			if !onRoster {
				return Executor{}, ErrNotAllowed
			}
		}
	}

	if target.DefinitionSourceID.Valid && req.Squad == nil {
		if target.ArchivedAt.Valid || !target.RuntimeID.Valid {
			return Executor{}, ErrSetupRequired
		}
		return Executor{Agent: target, Source: source}, nil
	}
	agent, bound, err := PersonalSquadAgent(ctx, q, source, req.Person)
	if err != nil {
		return Executor{}, err
	}
	if !bound || (target.DefinitionSourceID.Valid && agent.ID != target.ID) {
		return Executor{}, ErrSetupRequired
	}
	executor := Executor{Agent: agent, Source: source, IsLeader: leads}
	if req.Squad != nil && (!leads || agent.ID != source.ID) {
		executor.DefinitionID = source.ID
	}
	return executor, nil
}

// IsLeaderOrCopy reports whether agent is the squad's leader or a personal copy
// of it. It says nothing about who may run the agent.
func IsLeaderOrCopy(squad db.Squad, agent db.Agent) bool {
	return squad.LeaderID.Valid && (agent.ID == squad.LeaderID || agent.DefinitionSourceID == squad.LeaderID)
}

// InvocableBy is Invocable for a run on behalf of one person, with "we could
// not tell" (an error) kept apart from "no" (false, nil), for callers that
// retry the first and refuse the second.
func InvocableBy(ctx context.Context, q *db.Queries, agent db.Agent, userID pgtype.UUID) (bool, error) {
	if active, err := activeMember(ctx, q, userID, agent.WorkspaceID); err != nil || !active {
		return false, err
	}
	owner := agent.OwnerID == userID
	if agent.ShareDefinition && !owner {
		return false, nil
	}
	if agent.DefinitionSourceID.Valid {
		if !owner {
			return false, nil
		}
		return grantLive(ctx, q, agent)
	}
	if owner {
		return true, nil
	}
	if agent.PermissionMode != "public_to" {
		return false, nil
	}
	return targetsPerson(ctx, q, agent.ID, userID)
}

// SquadEventPerson is rule 3: the person a system event on an issue assigned to
// the squad is for. The result is invalid when the issue names nobody.
func SquadEventPerson(ctx context.Context, q *db.Queries, issue db.Issue, squadID pgtype.UUID) (pgtype.UUID, error) {
	person, err := q.GetLatestSquadLeaderOriginator(ctx, db.GetLatestSquadLeaderOriginatorParams{IssueID: issue.ID, SquadID: squadID})
	if err == nil {
		return person, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return pgtype.UUID{}, err
	}
	if issue.RequesterUserID.Valid {
		return issue.RequesterUserID, nil
	}
	if issue.CreatorType == "member" {
		return issue.CreatorID, nil
	}
	return pgtype.UUID{}, nil
}

// CopyEventPerson is rule 4: the person a system event on an issue assigned to
// a personal copy is for. It returns the copy's owner, ErrNotAllowed when the
// agent is no copy or its owner is not an active member or cannot see the
// issue's project, and ErrDefinitionUnavailable when the grant is gone.
func CopyEventPerson(ctx context.Context, q *db.Queries, issue db.Issue, agent db.Agent) (pgtype.UUID, error) {
	if !agent.DefinitionSourceID.Valid || agent.WorkspaceID != issue.WorkspaceID {
		return pgtype.UUID{}, ErrNotAllowed
	}
	if active, err := activeMember(ctx, q, agent.OwnerID, issue.WorkspaceID); err != nil {
		return pgtype.UUID{}, err
	} else if !active {
		return pgtype.UUID{}, ErrNotAllowed
	}
	if live, err := grantLive(ctx, q, agent); err != nil {
		return pgtype.UUID{}, err
	} else if !live {
		return pgtype.UUID{}, ErrDefinitionUnavailable
	}
	return ownerSeesProject(ctx, q, issue, agent)
}

// SourceEventPerson is rule 5: the person a system event on an issue assigned
// to a shared source is for. It returns the author, ErrDefinitionUnavailable
// when the agent is archived, and ErrNotAllowed when the author is not an
// active member or cannot see the issue's project.
func SourceEventPerson(ctx context.Context, q *db.Queries, issue db.Issue, agent db.Agent) (pgtype.UUID, error) {
	if !agent.ShareDefinition || agent.WorkspaceID != issue.WorkspaceID {
		return pgtype.UUID{}, ErrNotAllowed
	}
	if active, err := activeMember(ctx, q, agent.OwnerID, issue.WorkspaceID); err != nil {
		return pgtype.UUID{}, err
	} else if !active {
		return pgtype.UUID{}, ErrNotAllowed
	}
	if agent.ArchivedAt.Valid {
		return pgtype.UUID{}, ErrDefinitionUnavailable
	}
	return ownerSeesProject(ctx, q, issue, agent)
}

// ownerSeesProject returns the agent's owner, or ErrNotAllowed when the issue
// sits in a project they cannot see.
func ownerSeesProject(ctx context.Context, q *db.Queries, issue db.Issue, agent db.Agent) (pgtype.UUID, error) {
	hidden, err := projectaccess.ForPrincipals(ctx, q, issue.WorkspaceID, agent.OwnerID)
	if err != nil {
		return pgtype.UUID{}, err
	}
	if !hidden.CanSeeProject(issue.ProjectID) {
		return pgtype.UUID{}, ErrNotAllowed
	}
	return agent.OwnerID, nil
}

// activeMember reports whether the user is a member who may run agents at all.
// Guests may not (MUL-9420).
func activeMember(ctx context.Context, q *db.Queries, userID, workspaceID pgtype.UUID) (bool, error) {
	if !userID.Valid {
		return false, nil
	}
	m, err := member(ctx, q, util.UUIDToString(userID), util.UUIDToString(workspaceID))
	if errors.Is(err, pgx.ErrNoRows) || errors.Is(err, middleware.ErrTaskRunPersonNotMember) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return !projectaccess.IsGuestRole(m.Role), nil
}

// grantLive is SharedDefinition's verdict for a copy whose owner is known to be
// an active member, with lookup failures returned.
func grantLive(ctx context.Context, q *db.Queries, personal db.Agent) (bool, error) {
	source, err := q.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: personal.DefinitionSourceID, WorkspaceID: personal.WorkspaceID})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil || !sharesDefinitionWith(source, personal) {
		return false, err
	}
	return targetsPerson(ctx, q, source.ID, personal.OwnerID)
}

// definitionUsable reports whether an active member may use the definition: its
// author, or somebody it is shared with.
func definitionUsable(ctx context.Context, q *db.Queries, source db.Agent, person pgtype.UUID) (bool, error) {
	if !source.ShareDefinition || source.ArchivedAt.Valid || source.DefinitionSourceID.Valid || source.PermissionMode != "public_to" || !source.OwnerID.Valid {
		return false, nil
	}
	if source.OwnerID == person {
		return true, nil
	}
	return targetsPerson(ctx, q, source.ID, person)
}

// targetsPerson reads an agent's allow-list for an active member.
func targetsPerson(ctx context.Context, q *db.Queries, agentID, person pgtype.UUID) (bool, error) {
	targets, err := q.ListAgentInvocationTargets(ctx, agentID)
	if err != nil {
		return false, err
	}
	for _, t := range targets {
		if t.TargetType == "workspace" || (t.TargetType == "member" && t.TargetID == person) {
			return true, nil
		}
	}
	return false, nil
}

// Refused reports whether err is one of ResolveExecutor's refusals, as opposed
// to a lookup that failed.
func Refused(err error) bool {
	return errors.Is(err, ErrNotAllowed) || errors.Is(err, ErrSetupRequired) ||
		errors.Is(err, ErrBindingConflict) || errors.Is(err, ErrDefinitionUnavailable)
}
