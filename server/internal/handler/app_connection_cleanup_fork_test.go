package handler

import (
	"slices"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

var memberAppTables = []string{"site_app_connection", "dingtalk_app_connection", "lark_app_connection", "remote_app_connection"}

// connectMemberApps stores one personal account per native app kind.
func connectMemberApps(t *testing.T, workspaceID, userID string) {
	t.Helper()
	base := testutil.Cols{"scope": "personal", "owner_id": userID, "workspace_id": workspaceID, "connected_by": userID, "status": "active"}
	insert := func(table string, extra testutil.Cols) {
		cols := testutil.Cols{}
		for k, v := range base {
			cols[k] = v
		}
		for k, v := range extra {
			cols[k] = v
		}
		id := dbfx.Insert(t, table, cols)
		t.Cleanup(func() { dbfx.Exec(t, `DELETE FROM `+table+` WHERE id = $1`, id) })
	}
	insert("site_app_connection", testutil.Cols{"app_slug": "ones", "site_url": "https://example.test", "username": "u", "password": []byte("sealed")})
	insert("dingtalk_app_connection", testutil.Cols{"access_token": []byte("sealed")})
	insert("lark_app_connection", testutil.Cols{"app_id": "cli_x", "app_secret": []byte("sealed")})
	insert("remote_app_connection", testutil.Cols{"app_slug": "linear", "oauth_client_id": testutil.Raw("gen_random_uuid()"), "access_token": []byte("sealed")})
}

// connectedAppTables lists the tables that still hold an account of userID.
func connectedAppTables(t *testing.T, workspaceID, userID string) []string {
	t.Helper()
	var left []string
	for _, table := range memberAppTables {
		var n int
		dbfx.QueryRow(t, `SELECT count(*) FROM `+table+` WHERE owner_id = $1 AND workspace_id = $2`, userID, workspaceID).Scan(&n)
		if n > 0 {
			left = append(left, table)
		}
	}
	return left
}

// Deleting an account or a workspace removes every kind of native app account.
func TestAccountAndWorkspaceDeletionRemoveNativeAppAccounts(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	ctx := t.Context()
	user := dbfx.User(t, "App Account Owner", "app-account-owner@multica.test")
	connectMemberApps(t, testWorkspaceID, user)
	if err := testHandler.Queries.DeletePersonalDataByUser(ctx, parseUUID(user)); err != nil {
		t.Fatal(err)
	}
	if left := connectedAppTables(t, testWorkspaceID, user); len(left) != 0 {
		t.Errorf("deleted account still has accounts in %v", left)
	}

	workspace := dbfx.Insert(t, "workspace", testutil.Cols{"name": "App accounts", "slug": "handler-tests-app-accounts", "issue_prefix": "APC"})
	connectMemberApps(t, workspace, user)
	if left := connectedAppTables(t, workspace, user); !slices.Equal(left, memberAppTables) {
		t.Fatalf("seeded accounts = %v", left)
	}
	if err := testHandler.Queries.DeleteWorkspaceLeafData(ctx, parseUUID(workspace)); err != nil {
		t.Fatal(err)
	}
	if left := connectedAppTables(t, workspace, user); len(left) != 0 {
		t.Errorf("deleted workspace still has accounts in %v", left)
	}
}
