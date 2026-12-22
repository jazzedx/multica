package handler

import (
	"context"
	"log/slog"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// logSquadGitWithheld records why a squad run starts without its personal-Git
// repositories. The authorization proof only answers yes or no, so the log
// carries the run facts the proof is built from. It must never include
// repository URLs, tokens or comment text.
func logSquadGitWithheld(ctx context.Context, task db.AgentTaskQueue) {
	squad := task.SquadID
	if !squad.Valid {
		squad = task.UsageSquadID
	}
	if !squad.Valid {
		return
	}
	slog.WarnContext(ctx, "daemon claim: personal Git repositories withheld from squad run",
		"task_id", uuidToString(task.ID),
		"issue_id", uuidToString(task.IssueID),
		"squad_id", uuidToString(squad),
		"originator_source", task.OriginatorSource.String,
		"evidence_kind", task.TriggerEvidenceKind.String,
		"folded_comments", len(task.CoalescedCommentIds),
		"is_rerun", task.RerunOfTaskID.Valid,
		"is_retry", task.RetryOfTaskID.Valid,
	)
}
