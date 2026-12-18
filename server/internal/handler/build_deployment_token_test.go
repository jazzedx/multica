package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestBuildReportTokenGate(t *testing.T) {
	const (
		workspaceID = "11111111-1111-4111-8111-111111111111"
		token       = "s3cret-report-token"
		startPath   = "/api/workspaces/" + workspaceID + "/build-deployments"
		finishPath  = "/api/workspaces/" + workspaceID + "/build-deployments/22222222-2222-4222-8222-222222222222/finish"
	)

	router := chi.NewRouter()
	h := &Handler{}
	h.RegisterBuildDeploymentReportRoutes(router)

	do := func(method, path, body string, headers map[string]string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}

	t.Run("unset env is disabled", func(t *testing.T) {
		t.Setenv(buildReportTokenEnv, "")
		for _, path := range []string{startPath, finishPath} {
			w := do(http.MethodPost, path, `{"version":"v0.12.1"}`, map[string]string{"Authorization": "Bearer anything"})
			if w.Code != http.StatusServiceUnavailable {
				t.Fatalf("%s status = %d, want 503; body=%s", path, w.Code, w.Body.String())
			}
			if !strings.Contains(w.Body.String(), `"build_report_disabled"`) {
				t.Fatalf("%s body = %s, want build_report_disabled", path, w.Body.String())
			}
		}
	})

	t.Run("token failures are 401", func(t *testing.T) {
		t.Setenv(buildReportTokenEnv, "  "+token+"  ")
		headers := []struct {
			name string
			h    map[string]string
		}{
			{"missing header", nil},
			{"wrong bearer", map[string]string{"Authorization": "Bearer wrong-token"}},
			{"wrong x-build-token", map[string]string{"X-Build-Token": "wrong-token"}},
			{"bearer without token", map[string]string{"Authorization": "Bearer "}},
			{"basic scheme is not accepted", map[string]string{"Authorization": "Basic " + token}},
		}
		for _, tc := range headers {
			t.Run(tc.name, func(t *testing.T) {
				for _, path := range []string{startPath, finishPath} {
					w := do(http.MethodPost, path, `{"version":"v0.12.1"}`, tc.h)
					if w.Code != http.StatusUnauthorized {
						t.Fatalf("%s status = %d, want 401; body=%s", path, w.Code, w.Body.String())
					}
				}
			})
		}
	})

	t.Run("workspace allow-list", func(t *testing.T) {
		t.Setenv(buildReportTokenEnv, token)
		auth := map[string]string{"Authorization": "Bearer " + token}
		t.Setenv(buildReportWorkspacesEnv, "not-a-uuid, 33333333-3333-4333-8333-333333333333")
		for _, path := range []string{startPath, finishPath} {
			w := do(http.MethodPost, path, `{"version":"v1.20","status":"bogus"}`, auth)
			if w.Code != http.StatusForbidden {
				t.Fatalf("%s status = %d, want 403; body=%s", path, w.Code, w.Body.String())
			}
		}
		// A listed workspace reaches validation (400) without touching the DB.
		t.Setenv(buildReportWorkspacesEnv, "33333333-3333-4333-8333-333333333333,"+workspaceID)
		for _, path := range []string{startPath, finishPath} {
			w := do(http.MethodPost, path, `{"version":"v1.20","status":"bogus"}`, auth)
			if w.Code != http.StatusBadRequest {
				t.Fatalf("%s status = %d, want 400; body=%s", path, w.Code, w.Body.String())
			}
		}
	})

	t.Run("correct token passes the gate", func(t *testing.T) {
		t.Setenv(buildReportTokenEnv, "  "+token+"  ")
		accepts := []struct {
			name string
			h    map[string]string
		}{
			{"bearer", map[string]string{"Authorization": "Bearer " + token}},
			{"x-build-token", map[string]string{"X-Build-Token": token}},
			{"case-insensitive bearer scheme", map[string]string{"Authorization": "bearer " + token}},
		}
		for _, tc := range accepts {
			t.Run(tc.name, func(t *testing.T) {
				// An invalid version is rejected by validation (400) before any
				// DB access, proving the request got past the token gate.
				start := do(http.MethodPost, startPath, `{"version":"v1.20"}`, tc.h)
				if start.Code == http.StatusUnauthorized || start.Code == http.StatusServiceUnavailable {
					t.Fatalf("start status = %d, gate rejected a valid token", start.Code)
				}
				if start.Code != http.StatusBadRequest {
					t.Fatalf("start status = %d, want 400; body=%s", start.Code, start.Body.String())
				}
				finish := do(http.MethodPost, finishPath, `{"status":"bogus"}`, tc.h)
				if finish.Code == http.StatusUnauthorized || finish.Code == http.StatusServiceUnavailable {
					t.Fatalf("finish status = %d, gate rejected a valid token", finish.Code)
				}
				if finish.Code != http.StatusBadRequest {
					t.Fatalf("finish status = %d, want 400; body=%s", finish.Code, finish.Body.String())
				}
			})
		}
	})
}
