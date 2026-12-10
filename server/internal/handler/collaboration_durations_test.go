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