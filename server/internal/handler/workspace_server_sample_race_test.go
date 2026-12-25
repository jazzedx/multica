package handler

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/serverconn"
)

// When a concurrent collection already stored a newer reading, the slower one
// returns that reading instead of reporting the server as changed.
func TestCollectServerSampleYieldsToNewerConcurrentSample(t *testing.T) {
	ctx := context.Background()
	tx, err := testPool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `CREATE TEMPORARY TABLE workspace_server (LIKE public.workspace_server INCLUDING ALL) ON COMMIT DROP`); err != nil {
		t.Fatal(err)
	}
	ws, id := uuid.NewString(), uuid.NewString()
	target := serverconn.Target{Name: "race", Protocol: "ftp", Host: "203.0.113.10", Port: 21, Username: "viewer", AuthType: "password"}
	// The winner started later, so its reading carries a later sampled_at.
	winner := serverconn.Sample{Status: "available", SampledAt: time.Now().Add(time.Minute).UTC()}
	var updated time.Time
	if err = tx.QueryRow(ctx, `INSERT INTO workspace_server(workspace_id,id,target,credential,sample) VALUES($1,$2,$3,'\x00',$4) RETURNING updated_at`, ws, id, target, winner).Scan(&updated); err != nil {
		t.Fatal(err)
	}
	// Without a credential key the collection yields an unavailable reading
	// that started before the winner's.
	h := &Handler{DB: tx}
	s := savedServer{serverSummary: serverSummary{Workspace: ws, ID: id, Target: target, UpdatedAt: updated}}
	got, err := h.collectServerSample(ctx, s)
	if err != nil || got.Status != "available" || !got.SampledAt.Equal(winner.SampledAt) {
		t.Fatalf("slower collection returned %+v, %v", got, err)
	}

	// An edited server is still a conflict.
	if _, err = tx.Exec(ctx, `UPDATE workspace_server SET updated_at=clock_timestamp() WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
	if _, err = h.collectServerSample(ctx, s); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("edited server returned %v", err)
	}
}
