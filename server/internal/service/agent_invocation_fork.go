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

const wakeupHeldError = "Waiting: the shared agent behind this copy is not shared with the wakeup's creator"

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

// holdWakeup leaves a rule on, with its inputs and its due time, while the
// shared agent behind it is unavailable; the next pass asks again. A deadline
// still ends the rule. The caller holds the rule's row lock and commits.
func holdWakeup(ctx context.Context, q *db.Queries, w db.IssueWakeup) ([]wakeupActivity, error) {
	if w.LastError.String != wakeupHeldError {
		if err := q.NoteWakeupFailure(ctx, db.NoteWakeupFailureParams{ID: w.ID, LastError: pgtype.Text{String: wakeupHeldError, Valid: true}}); err != nil {
			return nil, err
		}
	}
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
