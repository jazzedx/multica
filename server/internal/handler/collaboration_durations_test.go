package handler

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestCollaborationRunMillis(t *testing.T) {
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	created := pgtype.Timestamptz{Time: now.Add(-2 * time.Hour), Valid: true}
	started := pgtype.Timestamptz{Time: now.Add(-90 * time.Minute), Valid: true}
	completed := pgtype.Timestamptz{Time: now.Add(-30 * time.Minute), Valid: true}

	agent, runtime, queue := collaborationRunMillis("succeeded", created, started, completed, now)
	if queue != 0 {
		t.Fatalf("queue = %d, want 0 for finished run", queue)
	}
	if runtime != 30*time.Minute.Milliseconds() {
		t.Fatalf("runtime = %d, want 30m", runtime)
	}
	if agent != 60*time.Minute.Milliseconds() {
		t.Fatalf("agent = %d, want 60m", agent)
	}

	_, _, queue = collaborationRunMillis("queued", created, pgtype.Timestamptz{}, pgtype.Timestamptz{}, now)
	if queue != 2*time.Hour.Milliseconds() {
		t.Fatalf("queue = %d, want 2h in-flight", queue)
	}
}

func TestHumanWaitMillis_noMovesInReview(t *testing.T) {
	ctx := t.Context()
	ws := parseUUID("00000000-0000-4000-8000-000000000001")
	resolver := issuestatus.NewResolver(ws)
	created := pgtype.Timestamptz{Time: time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC), Valid: true}
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	ms := humanWaitMillis(ctx, nil, resolver, created, issuestatus.InReview, nil, now)
	if ms != 2*time.Hour.Milliseconds() {
		t.Fatalf("ms = %d, want 2h", ms)
	}
}

func TestHumanWaitMillis_moves(t *testing.T) {
	ctx := t.Context()
	ws := parseUUID("00000000-0000-4000-8000-000000000001")
	resolver := issuestatus.NewResolver(ws)
	created := pgtype.Timestamptz{Time: time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC), Valid: true}
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	moves := []db.ListStatusMovesByIssuesRow{
		{
			FromStatus: issuestatus.Todo,
			ToStatus:   issuestatus.InProgress,
			CreatedAt:  pgtype.Timestamptz{Time: time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC), Valid: true},
		},
		{
			FromStatus: issuestatus.InProgress,
			ToStatus:   issuestatus.InReview,
			CreatedAt:  pgtype.Timestamptz{Time: time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC), Valid: true},
		},
		{
			FromStatus: issuestatus.InReview,
			ToStatus:   issuestatus.InProgress,
			CreatedAt:  pgtype.Timestamptz{Time: time.Date(2026, 12, 10, 11, 0, 0, 0, time.UTC), Valid: true},
		},
	}
	ms := humanWaitMillis(ctx, nil, resolver, created, issuestatus.InProgress, moves, now)
	if ms != time.Hour.Milliseconds() {
		t.Fatalf("ms = %d, want 1h in review between 10:00 and 11:00", ms)
	}
}
func TestCollaborationStageSpans(t *testing.T) {
	created := pgtype.Timestamptz{Time: time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC), Valid: true}
	now := time.Date(2026, 12, 10, 14, 0, 0, 0, time.UTC)
	at := func(hour int) pgtype.Timestamptz {
		return pgtype.Timestamptz{Time: time.Date(2026, 12, 10, hour, 0, 0, 0, time.UTC), Valid: true}
	}
	moves := []db.ListStatusMovesByIssuesRow{
		{FromStatus: issuestatus.Todo, ToStatus: issuestatus.InProgress, CreatedAt: at(9)},
		{FromStatus: issuestatus.InProgress, ToStatus: issuestatus.InReview, CreatedAt: at(11)},
		{FromStatus: issuestatus.InReview, ToStatus: issuestatus.Done, CreatedAt: at(12)},
	}
	spans := collaborationStageSpans(created, issuestatus.Done, moves, now)
	if len(spans) != 4 {
		t.Fatalf("spans = %+v, want 4 (todo, in_progress, in_review, done)", spans)
	}
	if spans[0].statusKey != issuestatus.Todo || spans[0].end.Sub(spans[0].start) != time.Hour {
		t.Fatalf("first span = %+v, want 1h in todo", spans[0])
	}
	if spans[1].statusKey != issuestatus.InProgress || spans[1].end.Sub(spans[1].start) != 2*time.Hour {
		t.Fatalf("second span = %+v, want 2h in progress", spans[1])
	}
	if spans[2].statusKey != issuestatus.InReview || spans[2].end.Sub(spans[2].start) != time.Hour {
		t.Fatalf("third span = %+v, want 1h in review", spans[2])
	}
}

func TestCollaborationStageSpansNoMoves(t *testing.T) {
	created := pgtype.Timestamptz{Time: time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC), Valid: true}
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	spans := collaborationStageSpans(created, issuestatus.InProgress, nil, now)
	if len(spans) != 1 || spans[0].statusKey != issuestatus.InProgress || spans[0].end.Sub(spans[0].start) != 2*time.Hour {
		t.Fatalf("spans = %+v, want one 2h in_progress span", spans)
	}
}

func TestCollaborationIssueStagesAggregatesAndReasons(t *testing.T) {
	ctx := t.Context()
	ws := parseUUID("00000000-0000-4000-8000-000000000001")
	resolver := issuestatus.NewResolver(ws)
	created := pgtype.Timestamptz{Time: time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC), Valid: true}
	now := time.Date(2026, 12, 10, 14, 0, 0, 0, time.UTC)
	at := func(hour int) pgtype.Timestamptz {
		return pgtype.Timestamptz{Time: time.Date(2026, 12, 10, hour, 0, 0, 0, time.UTC), Valid: true}
	}
	moves := []db.ListStatusMovesByIssuesRow{
		{FromStatus: issuestatus.Todo, ToStatus: issuestatus.InProgress, CreatedAt: at(9)},
		{FromStatus: issuestatus.InProgress, ToStatus: issuestatus.InReview, CreatedAt: at(11)},
		// Reopened: the review stay is counted, and the second development
		// stay adds to the first.
		{FromStatus: issuestatus.InReview, ToStatus: issuestatus.InProgress, CreatedAt: at(12)},
	}
	runs := []db.ListCollaborationRunsRow{
		{Status: "completed", CreatedAt: at(9), StartedAt: at(10), CompletedAt: at(11)},
	}
	stages := collaborationIssueStages(ctx, nil, resolver, created, issuestatus.InProgress, moves, runs, now)
	byKey := map[string]CollaborationIssueStage{}
	for _, stage := range stages {
		byKey[stage.StatusKey] = stage
	}
	todo := byKey[issuestatus.Todo]
	if todo.DurationMs != time.Hour.Milliseconds() || todo.LeftAt == nil {
		t.Fatalf("todo = %+v, want 1h and left", todo)
	}
	progress := byKey[issuestatus.InProgress]
	if progress.DurationMs != (2*time.Hour+2*time.Hour).Milliseconds() || !progress.InProgress || progress.LeftAt != nil {
		t.Fatalf("in_progress = %+v, want 4h, in progress, no left_at", progress)
	}
	if progress.Visits != 2 {
		t.Fatalf("in_progress visits = %d, want 2", progress.Visits)
	}
	if progress.RuntimeMs != time.Hour.Milliseconds() || progress.AgentMs != time.Hour.Milliseconds() {
		t.Fatalf("in_progress reasons = %+v, want 1h runtime and 1h agent", progress)
	}
	review := byKey[issuestatus.InReview]
	if review.DurationMs != time.Hour.Milliseconds() || review.HumanMs != time.Hour.Milliseconds() {
		t.Fatalf("in_review = %+v, want 1h human wait", review)
	}
	if len(progress.Spans) != 2 {
		t.Fatalf("in_progress spans = %+v, want two visits", progress.Spans)
	}
	if progress.Spans[0].DurationMs != 2*time.Hour.Milliseconds() || progress.Spans[0].InProgress {
		t.Fatalf("first in_progress span = %+v, want 2h finished", progress.Spans[0])
	}
	if progress.Spans[1].DurationMs != 2*time.Hour.Milliseconds() || !progress.Spans[1].InProgress {
		t.Fatalf("second in_progress span = %+v, want 2h in progress", progress.Spans[1])
	}
	if progress.Spans[1].StartedAt != "2026-12-10T12:00:00Z" || progress.Spans[1].EndedAt != "2026-12-10T14:00:00Z" {
		t.Fatalf("second in_progress span dates = %+v, want 12:00 to 14:00 UTC", progress.Spans[1])
	}
	if len(review.Spans) != 1 || review.Spans[0].DurationMs != time.Hour.Milliseconds() || review.Spans[0].InProgress {
		t.Fatalf("in_review spans = %+v, want one finished 1h visit", review.Spans)
	}
}

func TestCollaborationIssueStagesSkipsTerminalStatus(t *testing.T) {
	ctx := t.Context()
	ws := parseUUID("00000000-0000-4000-8000-000000000001")
	resolver := issuestatus.NewResolver(ws)
	created := pgtype.Timestamptz{Time: time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC), Valid: true}
	now := time.Date(2026, 12, 10, 20, 0, 0, 0, time.UTC)
	at := func(hour int) pgtype.Timestamptz {
		return pgtype.Timestamptz{Time: time.Date(2026, 12, 10, hour, 0, 0, 0, time.UTC), Valid: true}
	}
	moves := []db.ListStatusMovesByIssuesRow{
		{FromStatus: issuestatus.InProgress, ToStatus: issuestatus.Done, CreatedAt: at(10)},
	}
	stages := collaborationIssueStages(ctx, nil, resolver, created, issuestatus.Done, moves, nil, now)
	if len(stages) != 1 || stages[0].StatusKey != issuestatus.InProgress {
		t.Fatalf("stages = %+v, want only the in_progress stay", stages)
	}
	if stages[0].DurationMs != 2*time.Hour.Milliseconds() || stages[0].InProgress {
		t.Fatalf("stage = %+v, want 2h finished in_progress", stages[0])
	}
}

func TestCollaborationIssueStagesReasonsNeverOverlap(t *testing.T) {
	ctx := t.Context()
	ws := parseUUID("00000000-0000-4000-8000-000000000001")
	at := func(hour, minute int) pgtype.Timestamptz {
		return pgtype.Timestamptz{Time: time.Date(2026, 12, 10, hour, minute, 0, 0, time.UTC), Valid: true}
	}
	now := at(20, 0).Time
	// In progress 08:00-12:00, in review 12:00-18:00, then done.
	moves := []db.ListStatusMovesByIssuesRow{
		{FromStatus: issuestatus.InProgress, ToStatus: issuestatus.InReview, CreatedAt: at(12, 0)},
		{FromStatus: issuestatus.InReview, ToStatus: issuestatus.Done, CreatedAt: at(18, 0)},
	}
	type split struct{ agent, human, runtime, queue time.Duration }
	cases := []struct {
		name     string
		runs     []db.ListCollaborationRunsRow
		progress split
		review   split
	}{
		{
			name:   "idle time stays unexplained",
			review: split{human: 6 * time.Hour},
		},
		{
			name: "overlapping runs count once",
			runs: []db.ListCollaborationRunsRow{
				{Status: "completed", CreatedAt: at(9, 0), StartedAt: at(9, 0), CompletedAt: at(11, 0)},
				{Status: "completed", CreatedAt: at(8, 30), StartedAt: at(9, 30), CompletedAt: at(10, 0)},
				{Status: "completed", CreatedAt: at(10, 0), StartedAt: at(10, 0), CompletedAt: at(11, 30)},
			},
			// The second run's wait counts only until the first one works.
			progress: split{agent: 150 * time.Minute, runtime: 30 * time.Minute},
			review:   split{human: 6 * time.Hour},
		},
		{
			name: "runs come before the review wait",
			runs: []db.ListCollaborationRunsRow{
				{Status: "completed", CreatedAt: at(13, 0), StartedAt: at(14, 0), CompletedAt: at(15, 0)},
				{Status: "queued", CreatedAt: at(17, 0)},
			},
			review: split{agent: time.Hour, runtime: time.Hour, queue: time.Hour, human: 3 * time.Hour},
		},
		{
			name: "a run across a status change is split between the stages",
			runs: []db.ListCollaborationRunsRow{
				{Status: "completed", CreatedAt: at(11, 0), StartedAt: at(11, 0), CompletedAt: at(19, 0)},
			},
			progress: split{agent: time.Hour},
			review:   split{agent: 6 * time.Hour},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resolver := issuestatus.NewResolver(ws)
			stages := collaborationIssueStages(ctx, nil, resolver, at(8, 0), issuestatus.Done, moves, tc.runs, now)
			got := map[string]split{}
			for _, stage := range stages {
				if sum := stage.AgentMs + stage.HumanMs + stage.RuntimeMs + stage.QueueMs; sum > stage.DurationMs {
					t.Errorf("%s reasons add up to %d ms, more than its %d ms", stage.StatusKey, sum, stage.DurationMs)
				}
				got[stage.StatusKey] = split{
					agent:   time.Duration(stage.AgentMs) * time.Millisecond,
					human:   time.Duration(stage.HumanMs) * time.Millisecond,
					runtime: time.Duration(stage.RuntimeMs) * time.Millisecond,
					queue:   time.Duration(stage.QueueMs) * time.Millisecond,
				}
			}
			if got[issuestatus.InProgress] != tc.progress {
				t.Errorf("in_progress = %+v, want %+v", got[issuestatus.InProgress], tc.progress)
			}
			if got[issuestatus.InReview] != tc.review {
				t.Errorf("in_review = %+v, want %+v", got[issuestatus.InReview], tc.review)
			}
		})
	}
}

func TestCollaborationIssueCompletedAt(t *testing.T) {
	ctx := t.Context()
	resolver := issuestatus.NewResolver(parseUUID("00000000-0000-4000-8000-000000000001"))
	at := func(day, hour int) pgtype.Timestamptz {
		return pgtype.Timestamptz{Time: time.Date(2026, 12, day, hour, 0, 0, 0, time.UTC), Valid: true}
	}
	move := func(from, to string, when pgtype.Timestamptz) db.ListStatusMovesByIssuesRow {
		return db.ListStatusMovesByIssuesRow{FromStatus: from, ToStatus: to, CreatedAt: when}
	}

	if got := collaborationIssueCompletedAt(ctx, nil, resolver, nil); got != nil {
		t.Fatalf("completed at = %q, want nil for an issue with no recorded moves", *got)
	}

	// A done move is the completion; a later cancel is not.
	got := collaborationIssueCompletedAt(ctx, nil, resolver, []db.ListStatusMovesByIssuesRow{
		move(issuestatus.InProgress, issuestatus.Done, at(10, 9)),
		move(issuestatus.Done, issuestatus.Cancelled, at(11, 9)),
	})
	if got == nil || *got != "2026-12-10T09:00:00Z" {
		t.Fatalf("completed at = %v, want 2026-12-10T09:00:00Z", got)
	}

	// Reopened and finished again: the last entry into a done status wins.
	got = collaborationIssueCompletedAt(ctx, nil, resolver, []db.ListStatusMovesByIssuesRow{
		move(issuestatus.InProgress, issuestatus.Done, at(10, 9)),
		move(issuestatus.Done, issuestatus.InProgress, at(11, 9)),
		move(issuestatus.InProgress, issuestatus.Done, at(12, 15)),
	})
	if got == nil || *got != "2026-12-12T15:00:00Z" {
		t.Fatalf("completed at = %v, want 2026-12-12T15:00:00Z", got)
	}

	// Cancelled without ever finishing, and a reopened issue not finished again.
	if got := collaborationIssueCompletedAt(ctx, nil, resolver, []db.ListStatusMovesByIssuesRow{
		move(issuestatus.Todo, issuestatus.Cancelled, at(10, 9)),
	}); got != nil {
		t.Fatalf("completed at = %q, want nil for a cancelled issue", *got)
	}
	got = collaborationIssueCompletedAt(ctx, nil, resolver, []db.ListStatusMovesByIssuesRow{
		move(issuestatus.InProgress, issuestatus.Done, at(10, 9)),
		move(issuestatus.Done, issuestatus.InProgress, at(11, 9)),
	})
	if got == nil || *got != "2026-12-10T09:00:00Z" {
		t.Fatalf("completed at = %v, want the last done move 2026-12-10T09:00:00Z", got)
	}
}
