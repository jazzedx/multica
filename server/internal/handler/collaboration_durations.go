package handler

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// CollaborationIssueDuration is time spent in the four bands the task board
// stats page draws. Milliseconds keep JSON integers exact.
type CollaborationIssueDuration struct {
	AgentMs   int64 `json:"agent_ms"`
	HumanMs   int64 `json:"human_ms"`
	RuntimeMs int64 `json:"runtime_ms"`
	QueueMs   int64 `json:"queue_ms"`
}

var collaborationQueuedStatuses = map[string]bool{
	"queued": true, "deferred": true, "waiting_local_directory": true,
}

var collaborationRunningStatuses = map[string]bool{
	"running": true, "dispatched": true,
}

func collaborationRunMillis(status string, created, started, completed pgtype.Timestamptz, now time.Time) (agent, runtime, queue int64) {
	if !started.Valid {
		if collaborationQueuedStatuses[status] && created.Valid {
			queue = max64(0, now.Sub(created.Time).Milliseconds())
		}
		return 0, 0, queue
	}
	if created.Valid {
		runtime = max64(0, started.Time.Sub(created.Time).Milliseconds())
	}
	end := now
	if completed.Valid {
		end = completed.Time
	} else if !collaborationRunningStatuses[status] && collaborationQueuedStatuses[status] {
		end = started.Time
	}
	if started.Valid {
		agent = max64(0, end.Sub(started.Time).Milliseconds())
	}
	return agent, runtime, queue
}

func waitsForHumanConfirm(ctx context.Context, queries *db.Queries, resolver *issuestatus.Resolver, statusKey string) bool {
	if statusKey == "" {
		return false
	}
	category := resolver.Category(ctx, queries, statusKey)
	return issuestatus.WireCategory(statusKey, category) == issuestatus.InReview
}

func humanWaitMillis(
	ctx context.Context,
	queries *db.Queries,
	resolver *issuestatus.Resolver,
	issueCreated pgtype.Timestamptz,
	currentStatus string,
	moves []db.ListStatusMovesByIssuesRow,
	now time.Time,
) int64 {
	if !issueCreated.Valid {
		return 0
	}
	created := issueCreated.Time
	var total int64
	if len(moves) == 0 {
		if waitsForHumanConfirm(ctx, queries, resolver, currentStatus) {
			return max64(0, now.Sub(created).Milliseconds())
		}
		return 0
	}
	first := moves[0]
	if waitsForHumanConfirm(ctx, queries, resolver, first.FromStatus) {
		total += max64(0, first.CreatedAt.Time.Sub(created).Milliseconds())
	}
	for i, move := range moves {
		if !waitsForHumanConfirm(ctx, queries, resolver, move.ToStatus) {
			continue
		}
		start := move.CreatedAt.Time
		var end time.Time
		if i+1 < len(moves) {
			end = moves[i+1].CreatedAt.Time
		} else {
			end = now
		}
		total += max64(0, end.Sub(start).Milliseconds())
	}
	return total
}

func max64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

func (h *Handler) collaborationIssueDurations(
	ctx context.Context,
	workspaceID pgtype.UUID,
	issues []db.ListCollaborationIssuesRow,
	runs []db.ListCollaborationRunsRow,
	visible map[pgtype.UUID]int,
	now time.Time,
) (map[string]CollaborationIssueDuration, error) {
	if len(visible) == 0 {
		return map[string]CollaborationIssueDuration{}, nil
	}
	visibleIDs := make([]pgtype.UUID, 0, len(visible))
	for id := range visible {
		visibleIDs = append(visibleIDs, id)
	}

	moves, err := h.Queries.ListStatusMovesByIssues(ctx, visibleIDs)
	if err != nil {
		return nil, err
	}
	movesByIssue := map[pgtype.UUID][]db.ListStatusMovesByIssuesRow{}
	for _, move := range moves {
		movesByIssue[move.IssueID] = append(movesByIssue[move.IssueID], move)
	}

	runsByIssue := map[pgtype.UUID][]db.ListCollaborationRunsRow{}
	for _, run := range runs {
		if _, ok := visible[run.IssueID]; !ok {
			continue
		}
		runsByIssue[run.IssueID] = append(runsByIssue[run.IssueID], run)
	}

	resolver := issuestatus.NewResolver(workspaceID)
	out := make(map[string]CollaborationIssueDuration, len(visible))
	for _, issue := range issues {
		if _, ok := visible[issue.ID]; !ok {
			continue
		}
		id := issue.ID
		var duration CollaborationIssueDuration
		for _, run := range runsByIssue[id] {
			if run.IsLeaderTask {
				continue
			}
			agent, runtime, queue := collaborationRunMillis(run.Status, run.CreatedAt, run.StartedAt, run.CompletedAt, now)
			duration.AgentMs += agent
			duration.RuntimeMs += runtime
			duration.QueueMs += queue
		}
		duration.HumanMs = humanWaitMillis(ctx, h.Queries, resolver, issue.CreatedAt, issue.Status, movesByIssue[id], now)
		out[uuidToString(id)] = duration
	}
	return out, nil
}