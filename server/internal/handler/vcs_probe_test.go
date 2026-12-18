package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

// A stored code host connection is re-checked with the token it actually
// stores, so an admin can tell a rejected token from an unreachable instance
// without reconnecting the host.
func TestTestVCSConnectionUsesStoredToken(t *testing.T) {
	t.Cleanup(allowLoopbackVCSInstances(t))
	ctx := context.Background()
	box := withVCSBox(t)
	var reject atomic.Bool
	var seenAuth atomic.Value
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/user" {
			http.NotFound(w, r)
			return
		}
		seenAuth.Store(r.Header.Get("Authorization"))
		if reject.Load() {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"login":"vcs-probe-user"}`))
	}))
	defer host.Close()

	connID := seedVCSConnection(t, ctx, box, "forgejo", host.URL)
	t.Cleanup(func() { cleanupVCS(context.Background(), "") })

	test := func() *httptest.ResponseRecorder {
		t.Helper()
		req := vcsHandlerRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/vcs/connections/"+connID+"/test", nil, connID)
		w := httptest.NewRecorder()
		testHandler.TestVCSConnection(w, req)
		return w
	}

	// The seeded connection stores "tok"; the probe must send exactly that.
	w := test()
	if w.Code != http.StatusOK {
		t.Fatalf("test connection: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if got := seenAuth.Load(); got != "token tok" {
		t.Fatalf("probe must use the stored token, got Authorization %q", got)
	}
	var body map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode test connection response: %v", err)
	}
	if body["status"] != "connected" || body["login"] != "vcs-probe-user" {
		t.Fatalf("unexpected test connection response %+v", body)
	}

	reject.Store(true)
	if w := test(); w.Code != http.StatusBadRequest {
		t.Fatalf("rejected token: expected 400, got %d: %s", w.Code, w.Body.String())
	}

	testHandler.cfg.VCSIntegrationEnabled = false
	if w := test(); w.Code != http.StatusNotFound {
		t.Fatalf("disabled deployment: expected 404, got %d: %s", w.Code, w.Body.String())
	}
}

// A connection with no stored credential has nothing to probe and says so
// instead of blaming the network.
func TestTestVCSConnectionWithoutCredential(t *testing.T) {
	ctx := context.Background()
	withVCSBox(t)
	t.Cleanup(func() { cleanupVCS(context.Background(), "") })
	connID := seedVCSConnection(t, ctx, testHandler.VCSSecretBox, "forgejo", "https://forgejo-probe-empty.test")
	if _, err := testPool.Exec(ctx, `UPDATE vcs_connection SET access_token_encrypted = '' WHERE id = $1`, connID); err != nil {
		t.Fatalf("clear stored token: %v", err)
	}
	req := vcsHandlerRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/vcs/connections/"+connID+"/test", nil, connID)
	w := httptest.NewRecorder()
	testHandler.TestVCSConnection(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when no credential is stored, got %d: %s", w.Code, w.Body.String())
	}
}
