package handler

import (
	"context"
	"strings"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

// resumeNoOutputCompletion reports whether a completed task reported through
// /complete is really a resumed session that answered nothing — the VTX-340
// shape an older daemon cannot recognise itself.
//
// The evidence comes from what the task row already holds, so no daemon
// upgrade is needed:
//
//   - the output is empty, the task wrote no task message at all (which also
//     means no tool call — tool calls are task messages), and its recorded
//     output tokens are at most one;
//   - the reported session id is the one an earlier terminal task on the same
//     (agent, issue) already recorded, which is what makes the run a RESUME.
//     A fresh session cannot match: a new session has a new id.
//
// A run that did its work through tool calls has tool messages and output
// tokens and fails the first group; a cold run fails the second. Any lookup
// error fails closed so a transient database problem never turns a real answer
// into a failure.
func (h *Handler) resumeNoOutputCompletion(ctx context.Context, task db.AgentTaskQueue, req *TaskCompleteRequest) bool {
	if strings.TrimSpace(req.Output) != "" {
		return false
	}
	if !task.IssueID.Valid || !task.AgentID.Valid || req.SessionID == "" {
		return false
	}
	hasMessages, err := h.Queries.HasTaskMessages(ctx, task.ID)
	if err != nil || hasMessages {
		return false
	}
	usage, err := h.Queries.GetTaskUsage(ctx, task.ID)
	if err != nil {
		return false
	}
	var outputTokens int64
	for _, row := range usage {
		outputTokens += row.OutputTokens
	}
	prior, err := h.Queries.GetLastTaskSession(ctx, db.GetLastTaskSessionParams{
		AgentID: task.AgentID,
		IssueID: task.IssueID,
	})
	if err != nil {
		return false
	}
	resumed := prior.SessionID.Valid && prior.SessionID.String == req.SessionID
	return taskfailure.ResumeNoOutputCompletion(resumed, 0, 0, req.Output, outputTokens)
}
