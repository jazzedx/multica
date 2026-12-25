package service

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/agentinvoke"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// memberMayInvokeSharedAgent answers memberMayInvokeAgent for the two agents a
// shared definition produces: the shared agent itself runs only for its author,
// and a personal copy only for its owner while the grant is live. decided is
// false for every other agent, which the ordinary rule judges. A failed lookup
// is an error, never a denial.
func memberMayInvokeSharedAgent(ctx context.Context, q *db.Queries, agent db.Agent, user pgtype.UUID) (allowed, decided bool, err error) {
	if !agent.ShareDefinition && !agent.DefinitionSourceID.Valid {
		return false, false, nil
	}
	allowed, err = agentinvoke.InvocableBy(ctx, q, agent, user)
	if err != nil {
		return false, true, fmt.Errorf("check shared agent access: %w", err)
	}
	return allowed, true, nil
}

// ErrWakeupSharedAgent is the ErrWakeupAgentNotInvocable case where the agent is
// the creator's own copy and the shared agent behind it cannot be used.
var ErrWakeupSharedAgent = fmt.Errorf("%w: the shared agent behind it is not available to you", ErrWakeupAgentNotInvocable)

// errWakeupDefinitionUnavailable is the ErrWakeupSharedAgent case that may pass:
// the shared agent exists but is not shared with the creator at the moment. The
// rule waits instead of being turned off, so a short interruption does not end
// it for good.
var errWakeupDefinitionUnavailable = fmt.Errorf("%w at the moment", ErrWakeupSharedAgent)

// WakeupHoldSharedAgent says that a wakeup waits for the shared agent behind its
// copy to be shared with its creator again.
const WakeupHoldSharedAgent = "shared_agent_unavailable"

// authorizeWakeupAgent decides whether a wakeup may run the agent for the
// member. Failed lookups are returned as they are, so that they do not turn a
// rule off.
func authorizeWakeupAgent(ctx context.Context, q *db.Queries, ws, user pgtype.UUID, agent db.Agent) error {
	if agent.ArchivedAt.Valid || !agent.RuntimeID.Valid {
		return ErrWakeupAgentNotInvocable
	}
	allowed, err := memberMayInvokeAgent(ctx, q, agent, user, ws)
	if err != nil {
		return err
	}
	if allowed {
		return nil
	}
	if !agent.DefinitionSourceID.Valid || agent.OwnerID != user {
		return ErrWakeupAgentNotInvocable
	}
	member, err := q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: user, WorkspaceID: ws})
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && projectaccess.IsGuestRole(member.Role)) {
		return ErrWakeupAgentNotInvocable
	}
	if err != nil {
		return err
	}
	source, err := q.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: agent.DefinitionSourceID, WorkspaceID: ws})
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && source.ArchivedAt.Valid) {
		// As for an archived agent: the rule is over.
		return ErrWakeupSharedAgent
	}
	if err != nil {
		return err
	}
	return errWakeupDefinitionUnavailable
}

// WakeupHoldReasons returns why the listed wakeups that are on would wait
// instead of starting a run, keyed by wakeup id. It asks the rule that dispatch
// asks, so nothing about the wait has to be stored on the wakeup.
func WakeupHoldReasons(ctx context.Context, q *db.Queries, workspaceID pgtype.UUID, ids []pgtype.UUID) (map[pgtype.UUID]string, error) {
	rows, err := q.ListEnabledWakeupsOnPersonalCopies(ctx, db.ListEnabledWakeupsOnPersonalCopiesParams{WorkspaceID: workspaceID, Ids: ids})
	if err != nil {
		return nil, err
	}
	type runner struct{ agent, member pgtype.UUID }
	held := map[runner]bool{}
	reasons := map[pgtype.UUID]string{}
	for _, row := range rows {
		key := runner{row.Agent.ID, row.CreatedBy}
		waits, known := held[key]
		if !known {
			err := authorizeWakeupAgent(ctx, q, workspaceID, row.CreatedBy, row.Agent)
			if err != nil && !errors.Is(err, ErrWakeupForbidden) {
				return nil, err
			}
			waits = errors.Is(err, errWakeupDefinitionUnavailable)
			held[key] = waits
		}
		if waits {
			reasons[row.ID] = WakeupHoldSharedAgent
		}
	}
	return reasons, nil
}

// holdWakeup leaves a rule on, with its inputs and its due time, while the
// shared agent behind it is unavailable; the next pass asks again. Nothing is
// written as last_error, because no run failed: lists show the wait through
// WakeupHoldReasons. A deadline still ends the rule. The caller holds the rule's row lock and commits.
func holdWakeup(ctx context.Context, q *db.Queries, w db.IssueWakeup) ([]wakeupActivity, error) {
	expired, err := q.WakeupPastDeadline(ctx, w.ID)
	if err != nil || !expired {
		return nil, err
	}
	if err := q.MarkWakeupTimedOut(ctx, w.ID); err != nil {
		return nil, err
	}
	if err := q.DiscardWakeupReceipts(ctx, w.ID); err != nil {
		return nil, err
	}
	act, err := recordWakeupActivity(ctx, q, w, wakeupActivityTimedOut, "system", pgtype.UUID{}, map[string]any{"woke": false})
	if err != nil {
		return nil, err
	}
	return []wakeupActivity{act}, nil
}
