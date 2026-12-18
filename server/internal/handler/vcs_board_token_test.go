package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// The board service token is stored write-only, checked against the code host
// before it is saved, and reported to the client by state only.
func TestSetVCSBoardToken(t *testing.T) {
	t.Cleanup(allowLoopbackVCSInstances(t))
	var calls atomic.Int32
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/api/v1/user" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "token board-token-endpoint" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"login":"board-reader"}`))
	}))
	defer host.Close()

	withVCSBox(t)
	t.Cleanup(func() { cleanupVCS(context.Background(), "") })
	connID := seedVCSConnection(t, context.Background(), testHandler.VCSSecretBox, "gitea", host.URL)

	call := func(method string, body any) *testutil.Response {
		t.Helper()
		return testutil.Call(t, testHandler.SetVCSBoardToken, vcsHandlerRequest(method,
			"/api/workspaces/"+testWorkspaceID+"/vcs/connections/"+connID+"/board-token", body, connID))
	}

	// A rejected token is refused and nothing is stored.
	call(http.MethodPut, map[string]any{"token": "not-the-token"}).Want(http.StatusBadRequest)
	var stored string
	if err := testPool.QueryRow(context.Background(),
		`SELECT board_token_encrypted FROM vcs_connection WHERE id = $1`, connID).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != "" {
		t.Fatal("a rejected token must not be stored")
	}

	var saved VCSConnectionResponse
	call(http.MethodPut, map[string]any{"token": "board-token-endpoint"}).Want(http.StatusOK).JSON(&saved)
	if !saved.BoardTokenSet || saved.BoardAccountLogin != "board-reader" {
		t.Fatalf("response does not report the stored board token: %+v", saved)
	}

	// The secret is stored sealed: reading it back cannot match the plaintext.
	var sealed string
	if err := testPool.QueryRow(context.Background(),
		`SELECT board_token_encrypted FROM vcs_connection WHERE id = $1`, connID).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if sealed == "" || strings.Contains(sealed, "board-token-endpoint") {
		t.Fatal("the board token was not sealed before storage")
	}

	// Clearing removes it, and the client learns that.
	var cleared VCSConnectionResponse
	call(http.MethodDelete, nil).Want(http.StatusOK).JSON(&cleared)
	if cleared.BoardTokenSet || cleared.BoardAccountLogin != "" {
		t.Fatalf("cleared board token still reported: %+v", cleared)
	}
	if err := testPool.QueryRow(context.Background(),
		`SELECT board_token_encrypted FROM vcs_connection WHERE id = $1`, connID).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != "" {
		t.Fatal("clearing must remove the stored board token")
	}
}
