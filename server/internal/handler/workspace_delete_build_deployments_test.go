package handler

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestDeleteWorkspace_BuildDeployments(t *testing.T) {
	target := dbfx.Workspace(t, "Target", "build-target-"+uuid.NewString())
	other := dbfx.Workspace(t, "Other", "build-other-"+uuid.NewString())
	dbfx.Member(t, target, testUserID, "owner")
	admin := dbfx.User(t, "Admin", uuid.NewString()+"@example.test")
	dbfx.Member(t, target, admin, "admin")
	// Identical versions and commits in both workspaces must remain independent.
	for _, ws := range []string{target, other} {
		for i, status := range []string{"building", "succeeded", "failed"} {
			dbfx.Insert(t, "build_deployments", testutil.Cols{
				"workspace_id": ws, "status": status, "version": fmt.Sprintf("v1.1.%d", i+1),
				"year_offset": 1, "month": 1, "seq": i + 1, "commit_sha": "abc123",
			})
		}
	}
	check := func(ws string, want int) {
		t.Helper()
		var n int
		dbfx.QueryRow(t, "SELECT count(*) FROM build_deployments WHERE workspace_id = $1", ws).Scan(&n)
		if n != want {
			t.Fatalf("workspace %s has %d builds, want %d", ws, n, want)
		}
	}
	remove := func(user string, want int) {
		t.Helper()
		req := newRequestAs(user, http.MethodDelete, "/api/workspaces/"+target, nil)
		testutil.Call(t, testHandler.DeleteWorkspace, withURLParam(req, "id", target)).Want(want)
	}
	remove(admin, http.StatusForbidden)
	check(target, 3)
	check(other, 3)
	remove(testUserID, http.StatusNoContent)
	check(target, 0)
	check(other, 3)
}

func TestBuildReportWaitsForWorkspaceDeletion(t *testing.T) {
	ctx := t.Context()
	ws := dbfx.Workspace(t, "Build race", "build-race-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	token := uuid.NewString()
	t.Setenv(buildReportTokenEnv, token)
	report := func() *http.Request {
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments", map[string]string{})
		req.Header.Set("Authorization", "Bearer "+token)
		return withURLParam(req.WithContext(ctx), "workspaceId", ws)
	}

	tx, err := testPool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	q := db.New(tx)
	if _, err := q.LockWorkspaceForDelete(ctx, parseUUID(ws)); err != nil {
		t.Fatal(err)
	}
	pid := holderBackendPID(t, ctx, tx)
	req := report()
	done := make(chan int, 1)
	go func() {
		w := httptest.NewRecorder()
		testHandler.CreateBuildDeployment(w, req)
		done <- w.Code
	}()
	if !waitForWaiterBlockedBy(t, pid, 10*time.Second) {
		t.Fatal("build report did not wait for the workspace delete lock")
	}
	if err := q.DeleteWorkspace(ctx, parseUUID(ws)); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := <-done; got != http.StatusNotFound {
		t.Fatalf("concurrent build report returned %d, want 404", got)
	}
	testutil.Call(t, testHandler.CreateBuildDeployment, report()).Want(http.StatusNotFound)
	var n int
	dbfx.QueryRow(t, "SELECT count(*) FROM build_deployments WHERE workspace_id = $1", ws).Scan(&n)
	if n != 0 {
		t.Fatalf("%d build reports survived workspace deletion", n)
	}
}
