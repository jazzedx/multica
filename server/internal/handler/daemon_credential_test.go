package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func daemonRouteStatus(t *testing.T, token string, handler http.HandlerFunc, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/daemon/test", &buf)
	req.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	middleware.DaemonAuth(testHandler.Queries, nil, nil)(handler).ServeHTTP(w, req)
	return w
}

func issueTestDaemonCredential(t *testing.T, login, daemonID string) string {
	t.Helper()
	w := daemonRouteStatus(t, login, testHandler.IssueDaemonCredential, map[string]string{"daemon_id": daemonID, "profile": "acceptance"})
	if w.Code != http.StatusOK {
		t.Fatalf("issue credential: %d %s", w.Code, w.Body.String())
	}
	var resp struct {
		Token string `json:"token"`
	}
	json.NewDecoder(w.Body).Decode(&resp)
	if !strings.HasPrefix(resp.Token, auth.DaemonCredentialPrefix) {
		t.Fatalf("token = %q, want mdc_ prefix", resp.Token)
	}
	return resp.Token
}

func TestDaemonCredentialSurvivesRevokedLogin(t *testing.T) {
	ctx := context.Background()
	daemonID := "daemon-credential-test-" + time.Now().Format("150405.000000")
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM daemon_credential WHERE daemon_id = $1`, daemonID)
	})
	whoami := func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(r.Header.Get("X-User-ID")))
	}

	login, patID := insertTestPAT(t, time.Now().Add(24*time.Hour))
	credential := issueTestDaemonCredential(t, login, daemonID)

	if _, err := testHandler.Queries.RevokePersonalAccessToken(ctx, db.RevokePersonalAccessTokenParams{ID: parseUUID(patID), UserID: parseUUID(testUserID)}); err != nil {
		t.Fatalf("revoke pat: %v", err)
	}
	if w := daemonRouteStatus(t, login, whoami, nil); w.Code != http.StatusUnauthorized {
		t.Fatalf("revoked PAT on daemon route = %d, want 401", w.Code)
	}
	w := daemonRouteStatus(t, credential, whoami, nil)
	if w.Code != http.StatusOK || w.Body.String() != testUserID {
		t.Fatalf("credential after PAT revoke = %d %q, want 200 as %s", w.Code, w.Body.String(), testUserID)
	}

	t.Run("credential cannot mint another credential", func(t *testing.T) {
		w := daemonRouteStatus(t, credential, testHandler.IssueDaemonCredential, map[string]string{"daemon_id": daemonID})
		if w.Code != http.StatusForbidden {
			t.Fatalf("status = %d, want 403", w.Code)
		}
	})

	t.Run("credential is refused outside the daemon routes", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/me", nil)
		req.Header.Set("Authorization", "Bearer "+credential)
		w := httptest.NewRecorder()
		middleware.Auth(testHandler.Queries, nil, nil)(http.HandlerFunc(whoami)).ServeHTTP(w, req)
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("status = %d, want 401", w.Code)
		}
	})

	t.Run("a new login replaces the credential for the same daemon and profile", func(t *testing.T) {
		login2, _ := insertTestPAT(t, time.Now().Add(24*time.Hour))
		replacement := issueTestDaemonCredential(t, login2, daemonID)
		if w := daemonRouteStatus(t, credential, whoami, nil); w.Code != http.StatusUnauthorized {
			t.Fatalf("replaced credential = %d, want 401", w.Code)
		}
		if w := daemonRouteStatus(t, replacement, whoami, nil); w.Code != http.StatusOK {
			t.Fatalf("replacement credential = %d, want 200", w.Code)
		}
	})

	t.Run("websocket guard follows the token", func(t *testing.T) {
		if testHandler.userTokenStillValid(login).Valid() {
			t.Fatal("guard accepts a revoked PAT")
		}
		if testHandler.userTokenStillValid(credential).Valid() {
			t.Fatal("guard accepts a replaced credential")
		}
		live, _ := insertTestPAT(t, time.Now().Add(24*time.Hour))
		if !testHandler.userTokenStillValid(live).Valid() {
			t.Fatal("guard refuses a live PAT")
		}
	})
}
