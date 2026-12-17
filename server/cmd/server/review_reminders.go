package main

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/inbox"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Only the explicitly configured workspace participates. Hold the issue
// locks through delivery so a concurrent review can retire the reminder.
func sweepReviewReminders(ctx context.Context, pool *pgxpool.Pool, bus *events.Bus, ws pgtype.UUID) (int, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)
	q := db.New(tx)
	due, err := q.LockDueReviewReminders(ctx, ws)
	if err != nil {
		return 0, err
	}
	users := make([]pgtype.UUID, 0, len(due))
	for _, i := range due {
		users = append(users, i.UserID)
	}
	prefs := inbox.LoadPreferences(ctx, q, ws, users)
	var pending inbox.Deferred
	count := 0
	for _, i := range due {
		n := issueNotification(events.Event{ActorType: "system"}, "member", util.UUIDToString(i.UserID),
			util.UUIDToString(ws), util.UUIDToString(i.ID), issuestatus.InReview,
			"review_requested", "action_required", i.Title, "", []byte("{}"), prefs)
		_, inserted, err := inbox.Deliver(ctx, q, &pending, n)
		if err != nil {
			return 0, err
		}
		if inserted {
			count++
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, err
	}
	pending.Flush(bus)
	return count, nil
}
