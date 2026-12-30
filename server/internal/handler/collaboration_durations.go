package handler

import (
	"context"
	"sort"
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

// CollaborationIssueStageSpan is one continuous stay in a status, with its
// calendar start and end. A status an issue returned to has several spans;
// their durations add up to the stage's duration_ms.
type CollaborationIssueStageSpan struct {
	StartedAt  string `json:"started_at"`
	EndedAt    string `json:"ended_at"`
	DurationMs int64  `json:"duration_ms"`
	InProgress bool   `json:"in_progress"`
}

// CollaborationIssueStage is the time one visible issue spent in one status
// it visited. A status the issue is still in has no left_at and counts up to
// the snapshot; the four reason bands split that time by what was happening.
// They never overlap, and what they leave of duration_ms is time that no run
// in the snapshot and no review wait explains.
type CollaborationIssueStage struct {
	StatusKey  string  `json:"status_key"`
	EnteredAt  string  `json:"entered_at"`
	LeftAt     *string `json:"left_at"`
	DurationMs int64   `json:"duration_ms"`
	AgentMs    int64   `json:"agent_ms"`
	HumanMs    int64   `json:"human_ms"`
	RuntimeMs  int64   `json:"runtime_ms"`
	QueueMs    int64   `json:"queue_ms"`
	Visits     int     `json:"visits"`
	InProgress bool    `json:"in_progress"`
	// Spans keeps each visit's calendar interval, for the Gantt timeline.
	Spans []CollaborationIssueStageSpan `json:"spans,omitempty"`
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

// collaborationTerminalStatus reports whether a status ends an issue's
// delivery. Time spent there is after delivery and not part of any stage.
func collaborationTerminalStatus(ctx context.Context, queries *db.Queries, resolver *issuestatus.Resolver, statusKey string) bool {
	if statusKey == "" {
		return false
	}
	category := resolver.Category(ctx, queries, statusKey)
	wire := issuestatus.WireCategory(statusKey, category)
	return wire == issuestatus.Done || wire == issuestatus.Cancelled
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

// collaborationStageSpan is one continuous stay in a status.
type collaborationStageSpan struct {
	statusKey string
	start     time.Time
	end       time.Time
}

// collaborationStageSpans walks an issue's recorded status moves from its
// creation to now. The first move names the status the issue was created in;
// a move with no `from` leaves the time before it unattributed rather than
// guessing.
func collaborationStageSpans(
	issueCreated pgtype.Timestamptz,
	currentStatus string,
	moves []db.ListStatusMovesByIssuesRow,
	now time.Time,
) []collaborationStageSpan {
	if !issueCreated.Valid {
		return nil
	}
	cursor := issueCreated.Time
	status := currentStatus
	if len(moves) > 0 {
		status = moves[0].FromStatus
	}
	spans := make([]collaborationStageSpan, 0, len(moves)+1)
	add := func(key string, start, end time.Time) {
		if key == "" || !end.After(start) {
			return
		}
		spans = append(spans, collaborationStageSpan{statusKey: key, start: start, end: end})
	}
	for _, move := range moves {
		end := move.CreatedAt.Time
		if end.After(cursor) {
			add(status, cursor, end)
			cursor = end
		}
		status = move.ToStatus
	}
	if now.After(cursor) {
		add(status, cursor, now)
	}
	return spans
}

// timeSpan is a half-open interval [start, end).
type timeSpan struct {
	start time.Time
	end   time.Time
}

type collaborationReasonSpans struct {
	agent   []timeSpan
	runtime []timeSpan
	queue   []timeSpan
}

func (r collaborationReasonSpans) add(spans []timeSpan, start, end time.Time) []timeSpan {
	if !end.After(start) {
		return spans
	}
	return append(spans, timeSpan{start: start, end: end})
}

func collaborationIssueReasonSpans(runs []db.ListCollaborationRunsRow, now time.Time) collaborationReasonSpans {
	var out collaborationReasonSpans
	for _, run := range runs {
		if run.IsLeaderTask {
			continue
		}
		if run.CreatedAt.Valid && run.StartedAt.Valid {
			out.runtime = out.add(out.runtime, run.CreatedAt.Time, run.StartedAt.Time)
		}
		if run.StartedAt.Valid {
			end := now
			if run.CompletedAt.Valid {
				end = run.CompletedAt.Time
			} else if !collaborationRunningStatuses[run.Status] && collaborationQueuedStatuses[run.Status] {
				end = run.StartedAt.Time
			}
			out.agent = out.add(out.agent, run.StartedAt.Time, end)
		} else if collaborationQueuedStatuses[run.Status] && run.CreatedAt.Valid {
			out.queue = out.add(out.queue, run.CreatedAt.Time, now)
		}
	}
	out.agent = mergeTimeSpans(out.agent)
	out.runtime = mergeTimeSpans(out.runtime)
	out.queue = mergeTimeSpans(out.queue)
	return out
}

// mergeTimeSpans sorts spans and joins the ones that overlap or touch, so time
// shared by two runs is held once.
func mergeTimeSpans(spans []timeSpan) []timeSpan {
	sorted := append([]timeSpan(nil), spans...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].start.Before(sorted[j].start) })
	out := make([]timeSpan, 0, len(sorted))
	for _, span := range sorted {
		if last := len(out) - 1; last >= 0 && !span.start.After(out[last].end) {
			if span.end.After(out[last].end) {
				out[last].end = span.end
			}
			continue
		}
		out = append(out, span)
	}
	return out
}

// takeCovered splits free by the time spans cover: how much is covered, and
// the free time that is left. Both inputs are sorted and do not overlap, as
// mergeTimeSpans returns them, and so is the result.
func takeCovered(free, spans []timeSpan) (time.Duration, []timeSpan) {
	var covered time.Duration
	left := make([]timeSpan, 0, len(free))
	next := 0
	for _, slot := range free {
		for next < len(spans) && !spans[next].end.After(slot.start) {
			next++
		}
		cursor := slot.start
		for i := next; i < len(spans) && spans[i].start.Before(slot.end); i++ {
			start, end := spans[i].start, spans[i].end
			if start.Before(cursor) {
				start = cursor
			}
			if end.After(slot.end) {
				end = slot.end
			}
			if start.After(cursor) {
				left = append(left, timeSpan{start: cursor, end: start})
			}
			covered += end.Sub(start)
			cursor = end
		}
		if slot.end.After(cursor) {
			left = append(left, timeSpan{start: cursor, end: slot.end})
		}
	}
	return covered, left
}

// splitStageSpan gives every moment of a stay to at most one reason, so the
// reasons never add up to more than the stay. What a run was doing comes
// first (working, then waiting for a runtime, then queued); a review status
// only means waiting for a person while no run explains the time.
func splitStageSpan(span collaborationStageSpan, reasons collaborationReasonSpans, waitsForHuman bool) (agent, human, runtime, queue int64) {
	free := []timeSpan{{start: span.start, end: span.end}}
	take := func(spans []timeSpan) int64 {
		var covered time.Duration
		covered, free = takeCovered(free, spans)
		return covered.Milliseconds()
	}
	agent = take(reasons.agent)
	runtime = take(reasons.runtime)
	queue = take(reasons.queue)
	if waitsForHuman {
		human = take([]timeSpan{{start: span.start, end: span.end}})
	}
	return agent, human, runtime, queue
}

type collaborationStageAcc struct {
	enteredAt time.Time
	leftAt    time.Time
	duration  int64
	agent     int64
	human     int64
	runtime   int64
	queue     int64
	visits    int
}

// collaborationIssueStages folds an issue's stage spans into one entry per
// status, with the time of each split across the four reason bands.
func collaborationIssueStages(
	ctx context.Context,
	queries *db.Queries,
	resolver *issuestatus.Resolver,
	issueCreated pgtype.Timestamptz,
	currentStatus string,
	moves []db.ListStatusMovesByIssuesRow,
	runs []db.ListCollaborationRunsRow,
	now time.Time,
) []CollaborationIssueStage {
	spans := collaborationStageSpans(issueCreated, currentStatus, moves, now)
	if len(spans) == 0 {
		return []CollaborationIssueStage{}
	}
	reasons := collaborationIssueReasonSpans(runs, now)
	acc := map[string]*collaborationStageAcc{}
	spansByKey := map[string][]CollaborationIssueStageSpan{}
	order := make([]string, 0)
	active := !collaborationTerminalStatus(ctx, queries, resolver, currentStatus)
	for _, span := range spans {
		if collaborationTerminalStatus(ctx, queries, resolver, span.statusKey) {
			continue
		}
		spansByKey[span.statusKey] = append(spansByKey[span.statusKey], CollaborationIssueStageSpan{
			StartedAt:  span.start.UTC().Format(time.RFC3339),
			EndedAt:    span.end.UTC().Format(time.RFC3339),
			DurationMs: span.end.Sub(span.start).Milliseconds(),
			InProgress: active && span.statusKey == currentStatus && span.end.Equal(now),
		})
		entry, ok := acc[span.statusKey]
		if !ok {
			entry = &collaborationStageAcc{enteredAt: span.start, leftAt: span.end}
			acc[span.statusKey] = entry
			order = append(order, span.statusKey)
		}
		if span.start.Before(entry.enteredAt) {
			entry.enteredAt = span.start
		}
		if span.end.After(entry.leftAt) {
			entry.leftAt = span.end
		}
		entry.duration += span.end.Sub(span.start).Milliseconds()
		agent, human, runtime, queue := splitStageSpan(span, reasons, waitsForHumanConfirm(ctx, queries, resolver, span.statusKey))
		entry.agent += agent
		entry.human += human
		entry.runtime += runtime
		entry.queue += queue
		entry.visits++
	}
	out := make([]CollaborationIssueStage, 0, len(order))
	for _, key := range order {
		entry := acc[key]
		stage := CollaborationIssueStage{
			StatusKey:  key,
			EnteredAt:  entry.enteredAt.UTC().Format(time.RFC3339),
			DurationMs: entry.duration,
			AgentMs:    entry.agent,
			HumanMs:    entry.human,
			RuntimeMs:  entry.runtime,
			QueueMs:    entry.queue,
			Visits:     entry.visits,
			InProgress: active && key == currentStatus,
			Spans:      spansByKey[key],
		}
		if !stage.InProgress {
			left := entry.leftAt.UTC().Format(time.RFC3339)
			stage.LeftAt = &left
		}
		out = append(out, stage)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].EnteredAt != out[j].EnteredAt {
			return out[i].EnteredAt < out[j].EnteredAt
		}
		return out[i].StatusKey < out[j].StatusKey
	})
	return out
}

// collaborationIssueCompletedAt is the last time an issue entered a status of
// the done category, or nil when its recorded history never did. Cancelled and
// closed statuses are not completion; an issue created already done has no
// recorded move and so no completion time.
func collaborationIssueCompletedAt(
	ctx context.Context,
	queries *db.Queries,
	resolver *issuestatus.Resolver,
	moves []db.ListStatusMovesByIssuesRow,
) *string {
	var latest time.Time
	var found bool
	for _, move := range moves {
		if move.ToStatus == "" || resolver.Category(ctx, queries, move.ToStatus) != issuestatus.CategoryDone {
			continue
		}
		if !move.CreatedAt.Valid {
			continue
		}
		if !found || move.CreatedAt.Time.After(latest) {
			latest = move.CreatedAt.Time
			found = true
		}
	}
	if !found {
		return nil
	}
	at := latest.UTC().Format(time.RFC3339)
	return &at
}

func (h *Handler) collaborationIssueDurations(
	ctx context.Context,
	workspaceID pgtype.UUID,
	issues []db.ListCollaborationIssuesRow,
	runs []db.ListCollaborationRunsRow,
	visible map[pgtype.UUID]int,
	now time.Time,
) (map[string]CollaborationIssueDuration, map[string][]CollaborationIssueStage, map[string]*string, error) {
	if len(visible) == 0 {
		return map[string]CollaborationIssueDuration{}, map[string][]CollaborationIssueStage{}, map[string]*string{}, nil
	}
	visibleIDs := make([]pgtype.UUID, 0, len(visible))
	for id := range visible {
		visibleIDs = append(visibleIDs, id)
	}

	moves, err := h.Queries.ListStatusMovesByIssues(ctx, visibleIDs)
	if err != nil {
		return nil, nil, nil, err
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
	durations := make(map[string]CollaborationIssueDuration, len(visible))
	stages := make(map[string][]CollaborationIssueStage, len(visible))
	completed := make(map[string]*string, len(visible))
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
		key := uuidToString(id)
		durations[key] = duration
		stages[key] = collaborationIssueStages(ctx, h.Queries, resolver, issue.CreatedAt, issue.Status, movesByIssue[id], runsByIssue[id], now)
		completed[key] = collaborationIssueCompletedAt(ctx, h.Queries, resolver, movesByIssue[id])
	}
	return durations, stages, completed, nil
}
