package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestDeleteWorkspaceIsolatesRepositoryDataAndIssueLinks(t *testing.T) {
	if testPool == nil {
		t.Skip("database not available")
	}

	remove := createDeleteLockTestWorkspace(t, "handler-delete-repo-and-links")
	keep := createDeleteLockTestWorkspace(t, "handler-keep-repo-and-links")
	tables := []string{"repository_activity_snapshots", "repository_code_author_binding", "issue_relation_link"}
	for _, ws := range []string{remove, keep} {
		for _, table := range tables {
			dbfx.Cleanup(t, "DELETE FROM "+table+" WHERE workspace_id = $1", ws)
		}
		dbfx.Exec(t, `
INSERT INTO repository_activity_snapshots
    (workspace_id, repository_id, cache_scope, window_kind, since_at, until_at, history)
VALUES ($1, 'example', 'workspace', 'day', now() - interval '1 day', now(), '{}')`, ws)
		dbfx.Exec(t, `
INSERT INTO repository_code_author_binding (workspace_id, author_key, user_id)
VALUES ($1, 'author', $2)`, ws, testUserID)
		dbfx.Exec(t, `
INSERT INTO issue_relation_link (workspace_id, issue_id, target_issue_id, relation_type, source, created_by_type, created_by_id)
VALUES ($1, gen_random_uuid(), gen_random_uuid(), 'related', 'manual', 'member', $2)`, ws, testUserID)
	}

	req := withURLParam(newRequest(http.MethodDelete, "/api/workspaces/"+remove, nil), "id", remove)
	testutil.Call(t, testHandler.DeleteWorkspace, req).Want(http.StatusNoContent)
	for _, table := range tables {
		for ws, want := range map[string]int{remove: 0, keep: 1} {
			if n := dbfx.Count(t, "SELECT count(*) FROM "+table+" WHERE workspace_id = $1", ws); n != want {
				t.Errorf("%s in workspace %s has %d rows after deletion, want %d", table, ws, n, want)
			}
		}
	}
}
