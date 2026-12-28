package service

import (
	"encoding/json"

	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

// completeTaskOutcomeBytes decodes the structured outcome carried on a
// completion payload (the daemon's TaskCompleteRequest, already marshalled as
// the task's result JSONB) and returns its normalized JSON for the task row.
// Absent or unreadable outcomes return nil, leaving the column NULL rather
// than inventing a completed classification.
func completeTaskOutcomeBytes(result []byte) []byte {
	if len(result) == 0 {
		return nil
	}
	var payload struct {
		Outcome *runoutcome.Outcome `json:"outcome"`
	}
	if err := json.Unmarshal(result, &payload); err != nil || payload.Outcome == nil {
		return nil
	}
	runoutcome.Normalize(payload.Outcome, "completed", "")
	encoded, err := json.Marshal(payload.Outcome)
	if err != nil {
		return nil
	}
	return encoded
}

// failTaskOutcomeBytes normalizes the outcome carried on a failure report.
func failTaskOutcomeBytes(report protocol.TaskFailRequest, errMsg string) []byte {
	if report.Outcome == nil {
		return nil
	}
	outcome := *report.Outcome
	status := "failed"
	if report.FailureReason == "cancelled" {
		status = "cancelled"
	}
	runoutcome.Normalize(&outcome, status, errMsg)
	encoded, err := json.Marshal(&outcome)
	if err != nil {
		return nil
	}
	return encoded
}

// taskOutcomeEventFields projects the persisted outcome onto the terminal task
// event payload so live clients and wakeup consumers receive the stop reason
// without a second read. Empty when the row carries no outcome.
func taskOutcomeEventFields(task db.AgentTaskQueue) map[string]any {
	if len(task.Outcome) == 0 {
		return nil
	}
	var outcome runoutcome.Outcome
	if err := json.Unmarshal(task.Outcome, &outcome); err != nil {
		return nil
	}
	runoutcome.Normalize(&outcome, task.Status, textValue(task.Error))
	fields := map[string]any{}
	if outcome.StopReason != "" {
		fields["stop_reason"] = outcome.StopReason
	}
	if outcome.StopReasonClass != "" {
		fields["stop_reason_class"] = string(outcome.StopReasonClass)
	}
	if outcome.ResumeStatus != "" {
		fields["resume_status"] = string(outcome.ResumeStatus)
	}
	if outcome.ResumeReason != "" {
		fields["resume_reason"] = outcome.ResumeReason
	}
	if outcome.ResumeRequested != nil {
		fields["resume_requested"] = *outcome.ResumeRequested
	}
	if outcome.Resumed != nil {
		fields["resumed"] = *outcome.Resumed
	}
	if outcome.ResumeRejected != nil {
		fields["resume_rejected"] = *outcome.ResumeRejected
	}
	if outcome.WorkDirMatches != nil {
		fields["work_dir_matches"] = *outcome.WorkDirMatches
	}
	if outcome.Diagnostics != nil {
		fields["diagnostics"] = outcome.Diagnostics
	}
	return fields
}

func textValue(t pgtype.Text) string {
	if t.Valid {
		return t.String
	}
	return ""
}
