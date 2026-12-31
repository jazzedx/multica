// Package runevidence projects validated run facts into existing callbacks,
// task rows, events, and issue history without creating another wake-up path.
package runevidence

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/runmetrics"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

func Sanitize(o *runoutcome.Outcome) {
	if o != nil {
		*o = *runmetrics.Clean(o, true)
	}
}

func Capped(o *runoutcome.Outcome) bool { return runmetrics.Capped(o) }

func Truncated(o *runoutcome.Outcome, output, session, workDir, durable, branch, retired string, missing bool) protocol.TaskFailRequest {
	return protocol.TaskFailRequest{
		Error: runmetrics.LimitMessage, FailureReason: taskfailure.ReasonAgentUnknown.String(),
		PartialOutput: output, Outcome: o, SessionID: session, WorkDir: workDir,
		DurableWorkDir: durable, BranchName: branch, RetiredSessionID: retired, SessionRolloutMissing: missing,
	}
}

func PartialResult(report protocol.TaskFailRequest) []byte {
	if report.FailureReason == "cancelled" || report.ProcessCleanupCheck {
		return nil
	}
	partial := runmetrics.Partial(report.Outcome, report.PartialOutput)
	if partial == "" {
		return nil
	}
	result, _ := json.Marshal(map[string]any{"output": partial, "partial": true})
	return result
}

func Failure(report protocol.TaskFailRequest) protocol.TaskFailRequest {
	report.Outcome = runmetrics.Clean(report.Outcome, true)
	// Never discard a genuine process fence, cancellation or deadline.
	switch report.FailureReason {
	case "cancelled", "timeout", "idle_watchdog", taskfailure.ReasonProcessCleanupBlocked.String(), taskfailure.ReasonProcessCleanupUnconfirmed.String():
		return report
	}
	if Capped(report.Outcome) {
		report.Error = runmetrics.LimitMessage
		report.FailureReason = taskfailure.ReasonAgentUnknown.String()
	} else if report.Outcome != nil && report.Outcome.Diagnostics != nil {
		report.Error = runmetrics.DiagnosticSummary(report.Outcome.Diagnostics, report.Error)
	}
	return report
}

func Encode(in *runoutcome.Outcome, status, message, failure string) []byte {
	if in == nil {
		return nil
	}
	b, _ := json.Marshal(runmetrics.Normalize(in, status, message, failure, true))
	return b
}

func ForRow(t db.AgentTaskQueue, details bool) *runoutcome.Outcome {
	if len(t.Outcome) == 0 {
		return nil
	}
	var in *runoutcome.Outcome
	if json.Unmarshal(t.Outcome, &in) != nil || in == nil {
		return nil
	}
	o := runmetrics.Normalize(in, t.Status, t.Error.String, t.FailureReason.String, details)
	if t.RuntimeID.Valid {
		o.RuntimeID = util.UUIDToString(t.RuntimeID)
	}
	return o
}

func SafeError(err pgtype.Text, o *runoutcome.Outcome) *string {
	if !err.Valid {
		return nil
	}
	message := runmetrics.Alarm(o, err.String)
	return &message
}

// A previous server stored the entire daemon callback in result. Use the
// same controlled projection there as in the top-level outcome.
func Result(result any, o *runoutcome.Outcome) any {
	if m, ok := result.(map[string]any); ok {
		delete(m, "requested_session_id")
		delete(m, "actual_session_id")
		delete(m, "session_id")
		delete(m, "retired_session_id")
		if _, exists := m["outcome"]; exists {
			m["outcome"] = o
		}
	}
	return result
}

// A parent must occur in this already authorized issue history. No additional
// access is inferred from a daemon-supplied identifier or an adjacent run.
type VisibleRuns map[pgtype.UUID]struct{}

func Visible(tasks []db.AgentTaskQueue, issue pgtype.UUID) VisibleRuns {
	rows := VisibleRuns{}
	for _, t := range tasks {
		if issue.Valid && t.IssueID == issue && t.ID.Valid {
			rows[t.ID] = struct{}{}
		}
	}
	return rows
}

func (rows VisibleRuns) Relate(o *runoutcome.Outcome, t db.AgentTaskQueue) {
	if o == nil {
		return
	}
	if _, ok := rows[t.ID]; !ok {
		return
	}
	for _, r := range []struct {
		id   pgtype.UUID
		kind string
	}{
		{t.RetryOfTaskID, "retry"}, {t.RerunOfTaskID, "rerun"}, {t.DelegatedFromTaskID, "delegation"}, {t.ParentTaskID, "parent"},
	} {
		if _, ok := rows[r.id]; ok && r.id != t.ID {
			o.RelationKind, o.ParentRunID = r.kind, util.UUIDToString(r.id)
			return
		}
	}
}

func EventFields(t db.AgentTaskQueue, o *runoutcome.Outcome) map[string]any {
	fields := map[string]any{"run_id": util.UUIDToString(t.ID), "outcome": o}
	if o == nil {
		return fields
	}
	if o.RetryAllowed != nil {
		fields["retry_allowed"] = *o.RetryAllowed
	}
	if o.TurnID != "" {
		fields["turn_id"] = o.TurnID
	}
	if o.LimitSource != "" {
		fields["limit_source"] = o.LimitSource
	}
	if o.RuntimeID != "" {
		fields["runtime_id"] = o.RuntimeID
	}
	for key, v := range map[string]*int64{
		"last_turn_output_tokens": o.LastTurnOutputTokens, "run_output_tokens": o.RunOutputTokens,
		"requested_max_output_tokens": o.RequestedMaxOutputTokens, "sent_max_output_tokens": o.SentMaxOutputTokens,
		"effective_max_output_tokens": o.EffectiveMaxOutputTokens, "context_window_tokens": o.ContextWindowTokens,
		"reasoning_tokens": o.ReasoningTokens, "visible_output_tokens": o.VisibleOutputTokens,
	} {
		if v != nil {
			fields[key] = *v
		}
	}
	return fields
}

func Limited(t db.AgentTaskQueue) bool {
	o := ForRow(t, false)
	return o != nil && o.StopReasonClass == runoutcome.ClassOutputLimit
}

func CoordinatorPrompt(t db.AgentTaskQueue) string {
	if !Limited(t) {
		return ""
	}
	return fmt.Sprintf("Delegated run %s reached its output limit and is incomplete. Review existing text, tool receipts and saved files before planning only the remaining work. Do not repeat the entire run or accept a draft as delivery.", util.UUIDToString(t.ID))
}

func CoordinatorComment(t db.AgentTaskQueue, fallback string) string {
	if Limited(t) {
		return "The delegated run reached its output limit. The coordinator was notified to review partial work."
	}
	return fallback
}

// CanSignal additionally checks both ends of the delegation at the moment a
// capped turn would leave a durable signal. An inactive parent must not leave
// an outbox obligation that wakes an unrelated run on a later reopen.
func CanSignal(ctx context.Context, q *db.Queries, failed, source db.AgentTaskQueue, issue db.Issue, stopped bool, active func(context.Context, *db.Queries, db.Issue) (bool, error)) (bool, error) {
	if !Limited(failed) {
		return true, nil
	}
	if stopped || issue.Status == "in_review" || source.Status == "cancelled" || source.Status == "failed" || source.IssueID != issue.ID || !issue.WorkspaceID.Valid || !failed.IssueID.Valid {
		return false, nil
	}
	for _, id := range []pgtype.UUID{failed.ID, source.ID} {
		if _, err := q.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{ID: id, WorkspaceID: issue.WorkspaceID}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return false, nil
			}
			return false, err
		}
	}
	if failed.IssueID != source.IssueID {
		child, err := q.GetIssue(ctx, failed.IssueID)
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		if child.WorkspaceID != issue.WorkspaceID || child.Status == "in_review" {
			return false, nil
		}
		if ok, err := active(ctx, q, child); err != nil || !ok {
			return false, err
		}
	}
	return active(ctx, q, issue)
}
