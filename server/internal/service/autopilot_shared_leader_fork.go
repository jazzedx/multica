package service

import (
	"context"
	"errors"
	"log/slog"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/agentinvoke"
	"github.com/multica-ai/multica/server/internal/dispatch"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// An autopilot cannot be saved for a squad led by a shared agent, but it can be
// saved once the leader stopped being shared. Its run is for whoever pressed
// "run now", else for the member who created the trigger that fired: the person
// autopilotAdmitInvoke checks and the run is recorded for. The autopilot's
// creator is not asked.

// guardSquadLeaderSharing returns an errDispatchSkipped when the squad's leader
// is no longer shared and the person the run is for holds a copy of it. Any
// other error is a failed lookup. Every other leader is left to the ordinary
// checks.
func (s *AutopilotService) guardSquadLeaderSharing(ctx context.Context, ap db.Autopilot, leader db.Agent, actorUserID, triggerID pgtype.UUID) error {
	if ap.AssigneeType != "squad" || leader.ShareDefinition || leader.DefinitionSourceID.Valid {
		return nil
	}
	person := actorUserID
	if !person.Valid {
		person = ResolveAutopilotTriggerPrincipal(ctx, s.Queries, triggerID, ap.ID, ap.WorkspaceID)
	}
	role := db.Squad{ID: ap.AssigneeID, WorkspaceID: ap.WorkspaceID, LeaderID: leader.ID}
	_, err := agentinvoke.ResolveExecutor(ctx, s.Queries, agentinvoke.ExecutorRequest{WorkspaceID: ap.WorkspaceID, Target: leader, Squad: &role, Person: person})
	if errors.Is(err, agentinvoke.ErrDefinitionUnavailable) {
		return &errDispatchSkipped{
			reason: "the shared agent that leads this squad is no longer available to the person this run is for",
			code:   dispatch.ReasonSharedAgentUnavailable,
		}
	}
	return err
}

// leaderSharingSkip is guardSquadLeaderSharing for the admission check, which
// lets a run through when a lookup fails; guardRunLeaderSharing asks again.
func (s *AutopilotService) leaderSharingSkip(ctx context.Context, ap db.Autopilot, leader db.Agent, actorUserID, triggerID pgtype.UUID) (string, dispatch.ReasonCode, bool) {
	err := s.guardSquadLeaderSharing(ctx, ap, leader, actorUserID, triggerID)
	var skip *errDispatchSkipped
	if errors.As(err, &skip) {
		return skip.reason, skip.code, true
	}
	if err != nil {
		slog.Warn("autopilot admission: failed to check the squad leader's sharing",
			"autopilot_id", util.UUIDToString(ap.ID), "agent_id", util.UUIDToString(leader.ID), "error", err)
	}
	return "", "", false
}

// guardRunLeaderSharing repeats the check for a run that was admitted, before it
// creates an issue or a task.
func (s *AutopilotService) guardRunLeaderSharing(ctx context.Context, ap db.Autopilot, run *db.AutopilotRun, actorUserID pgtype.UUID) error {
	leader, _, err := s.resolveAutopilotLeader(ctx, ap)
	if err != nil {
		return nil // the dispatch itself reports an assignee it cannot resolve
	}
	return s.guardSquadLeaderSharing(ctx, ap, leader, actorUserID, run.TriggerID)
}

// repairWebhookIssueRun is ensureWebhookCreateIssueTask with a refusal stored on
// the run, as an ordinary dispatch stores it. The decision is final: a replay of
// the delivery does not start the run after all. Only a run that still waits for
// its task takes the refusal; one that already ended keeps its own outcome.
func (s *AutopilotService) repairWebhookIssueRun(ctx context.Context, ap db.Autopilot, run *db.AutopilotRun) (*db.AutopilotRun, error) {
	if run.Status == "skipped" && run.ReasonCode.String == string(dispatch.ReasonSharedAgentUnavailable) {
		return run, nil
	}
	err := s.ensureWebhookCreateIssueTask(ctx, ap, *run)
	if run.Status != "issue_created" {
		return run, err
	}
	if skipped, _ := s.handleDispatchSkip(ctx, ap, run, err); skipped != nil {
		return skipped, nil
	}
	return run, err
}

// sharedSkipCode is the reason code to store with a run skipped at admission.
// Only the shared agent's is stored; the others are kept as text, as before.
func sharedSkipCode(code dispatch.ReasonCode) []dispatch.ReasonCode {
	if code != dispatch.ReasonSharedAgentUnavailable {
		return nil
	}
	return []dispatch.ReasonCode{code}
}
