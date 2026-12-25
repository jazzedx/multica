package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/handler"
	"github.com/multica-ai/multica/server/internal/realtime"
	dbfx "github.com/multica-ai/multica/server/internal/testutil"
)

// Build reports belong to workspaces, independently of project membership.
// Only the reporter may write them, and a deployment ID cannot cross workspaces.
func TestBuildDeploymentWorkspaceAccess(t *testing.T) {
	fx := dbfx.New(testPool, testWorkspaceID, testUserID)
	a := fx.Workspace(t, "Build A", "build-a-"+uuid.NewString())
	b := fx.Workspace(t, "Build B", "build-b-"+uuid.NewString())
	fx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id IN ($1, $2)", a, b)
	email := uuid.NewString() + "@example.test"
	user := fx.User(t, "Reader", email)
	fx.Member(t, a, user, "member")
	member, err := generateTestJWT(user, email, "Reader")
	if err != nil {
		t.Fatal(err)
	}
	reporter := uuid.NewString()
	t.Setenv("MULTICA_BUILD_REPORT_TOKEN", reporter)
	router, _ := NewRouterWithOptions(testPool, realtime.NewHub(), events.New(), analytics.NoopClient{}, nil, RouterOptions{})
	call := func(token, method, workspace, suffix, body string, want int) []byte {
		t.Helper()
		path := "/api/workspaces/" + workspace + "/build-deployments" + suffix
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, rec.Code, want, rec.Body)
		}
		return rec.Body.Bytes()
	}
	call(member, http.MethodPost, a, "", "{}", http.StatusUnauthorized)
	var report handler.BuildDeploymentResponse
	if err := json.Unmarshal(call(reporter, http.MethodPost, a, "", "{}", http.StatusCreated), &report); err != nil {
		t.Fatal(err)
	}
	if report.ID == "" || report.WorkspaceID != a {
		t.Fatalf("unexpected build ID %q or workspace %q", report.ID, report.WorkspaceID)
	}
	call(reporter, http.MethodPost, b, "", "{}", http.StatusCreated)
	finish := "/" + report.ID + "/finish"
	const payload = `{"status":"succeeded"}`
	call(member, http.MethodPost, a, finish, payload, http.StatusUnauthorized)
	call(reporter, http.MethodPost, b, finish, payload, http.StatusNotFound)
	call(reporter, http.MethodPost, a, finish, payload, http.StatusOK)
	call(reporter, http.MethodGet, a, "", "", http.StatusUnauthorized)
	call(member, http.MethodGet, b, "", "", http.StatusNotFound)
	var list struct {
		Reports []handler.BuildDeploymentResponse `json:"build_deployments"`
	}
	if err := json.Unmarshal(call(member, http.MethodGet, a, "", "", http.StatusOK), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Reports) != 1 || list.Reports[0].ID != report.ID || list.Reports[0].Status != "succeeded" {
		t.Fatalf("expected only the completed build in workspace A, got %+v", list.Reports)
	}
}
