package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestEffectiveMachineKind(t *testing.T) {
	cases := []struct {
		name       string
		override   pgtype.Text
		service    bool
		kind, from string
	}{
		{"default", pgtype.Text{}, false, machineKindPersonal, machineKindSourceDefault},
		{"service account", pgtype.Text{}, true, machineKindSelfHosted, machineKindSourceServiceAccount},
		{"override self-hosted", pgtype.Text{String: machineKindSelfHosted, Valid: true}, false, machineKindSelfHosted, machineKindSourceOverride},
		{"override beats service account", pgtype.Text{String: machineKindPersonal, Valid: true}, true, machineKindPersonal, machineKindSourceOverride},
		{"unknown stored value ignored", pgtype.Text{String: "cloud", Valid: true}, false, machineKindPersonal, machineKindSourceDefault},
	}
	for _, tc := range cases {
		kind, from := effectiveMachineKind(tc.override, tc.service)
		if kind != tc.kind || from != tc.from {
			t.Errorf("%s: got (%s, %s), want (%s, %s)", tc.name, kind, from, tc.kind, tc.from)
		}
	}
}

func TestNormalizeMachineLabels(t *testing.T) {
	got, msg := normalizeMachineLabels([]string{"  ci ", "", "Windows", "CI", "windows", "调度", "   "})
	if msg != "" {
		t.Fatalf("unexpected error %q", msg)
	}
	if want := []string{"ci", "Windows", "调度"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}

	if got, msg := normalizeMachineLabels(nil); msg != "" || got == nil || len(got) != 0 {
		t.Fatalf("nil input: got %v %q, want empty non-nil slice", got, msg)
	}

	if _, msg := normalizeMachineLabels([]string{strings.Repeat("标", maxMachineLabelLength)}); msg != "" {
		t.Fatalf("label at the rune limit rejected: %q", msg)
	}
	if _, msg := normalizeMachineLabels([]string{strings.Repeat("x", maxMachineLabelLength+1)}); msg == "" {
		t.Fatal("over-long label accepted")
	}
	if _, msg := normalizeMachineLabels([]string{"bad\nlabel"}); msg == "" {
		t.Fatal("label with control characters accepted")
	}

	atLimit := make([]string, 0, maxMachineLabels+5)
	for i := range maxMachineLabels {
		atLimit = append(atLimit, "label-"+string(rune('a'+i)))
	}
	// Duplicates do not count towards the limit.
	atLimit = append(atLimit, "LABEL-A", " label-b ")
	if got, msg := normalizeMachineLabels(atLimit); msg != "" || len(got) != maxMachineLabels {
		t.Fatalf("limit with duplicates: got %d labels, %q", len(got), msg)
	}
	if _, msg := normalizeMachineLabels(append(atLimit, "one-more")); msg == "" {
		t.Fatal("label count over the limit accepted")
	}
}

type machineTestEnv struct {
	workspaceID  string
	daemonID     string
	admin        string
	runtimeOwner string
	otherMember  string
	router       http.Handler
}

func newMachineTestEnv(t *testing.T) machineTestEnv {
	t.Helper()
	if testHandler == nil {
		t.Skip("database not available")
	}
	suffix := uuid.NewString()[:8]
	ws := dbfx.Workspace(t, "Machine tests", "handler-tests-machine-"+suffix)
	dbfx.Cleanup(t, `DELETE FROM workspace_machine WHERE workspace_id = $1`, ws)
	dbfx.Member(t, ws, testUserID, "owner")
	admin := dbfx.User(t, "Machine admin", "machine-admin-"+suffix+"@multica.test")
	dbfx.Member(t, ws, admin, "admin")
	owner := dbfx.User(t, "Machine owner", "machine-owner-"+suffix+"@multica.test")
	dbfx.Member(t, ws, owner, "member")
	other := dbfx.User(t, "Machine other", "machine-other-"+suffix+"@multica.test")
	dbfx.Member(t, ws, other, "member")

	daemonID := "machine-test-daemon-" + suffix
	for _, provider := range []string{"claude", "codex"} {
		dbfx.Runtime(t, "Machine runtime "+provider, testutil.Cols{
			"workspace_id": ws,
			"daemon_id":    daemonID,
			"runtime_mode": "local",
			"provider":     provider,
			"owner_id":     owner,
		})
	}

	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(testHandler.Queries, "id"))
		r.Put("/machines/{daemonId}", testHandler.UpdateWorkspaceMachine)
	})
	return machineTestEnv{workspaceID: ws, daemonID: daemonID, admin: admin, runtimeOwner: owner, otherMember: other, router: router}
}

func (e machineTestEnv) put(t *testing.T, userID, daemonID string, body any, want int) workspaceMachineResponse {
	t.Helper()
	req := newRequest(http.MethodPut, "/api/workspaces/"+e.workspaceID+"/machines/"+daemonID, body)
	req.Header.Set("X-User-ID", userID)
	req.Header.Set("X-Workspace-ID", e.workspaceID)
	w := httptest.NewRecorder()
	e.router.ServeHTTP(w, req)
	if w.Code != want {
		t.Fatalf("PUT machine as %s: got %d want %d: %s", userID, w.Code, want, w.Body.String())
	}
	var out workspaceMachineResponse
	if want == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode: %v", err)
		}
	}
	return out
}

func TestUpdateWorkspaceMachinePermissions(t *testing.T) {
	env := newMachineTestEnv(t)

	// Labels: the runtime owner may edit, another member may not.
	env.put(t, env.otherMember, env.daemonID, map[string]any{"labels": []string{"ci"}}, http.StatusForbidden)
	got := env.put(t, env.runtimeOwner, env.daemonID, map[string]any{"labels": []string{" ci ", "CI", "linux"}}, http.StatusOK)
	if got.DaemonID != env.daemonID || got.Kind != machineKindPersonal || got.KindSource != machineKindSourceDefault ||
		!reflect.DeepEqual(got.Labels, []string{"ci", "linux"}) {
		t.Fatalf("owner label update: %+v", got)
	}

	// Kind: only owners and admins.
	env.put(t, env.runtimeOwner, env.daemonID, map[string]any{"kind": "self_hosted"}, http.StatusForbidden)
	env.put(t, env.otherMember, env.daemonID, map[string]any{"kind": "self_hosted"}, http.StatusForbidden)
	got = env.put(t, env.admin, env.daemonID, map[string]any{"kind": "self_hosted"}, http.StatusOK)
	if got.Kind != machineKindSelfHosted || got.KindSource != machineKindSourceOverride || !reflect.DeepEqual(got.Labels, []string{"ci", "linux"}) {
		t.Fatalf("admin kind update must keep labels: %+v", got)
	}

	// A request that sets kind without permission writes nothing, even when
	// it also carries labels the caller could edit alone.
	env.put(t, env.runtimeOwner, env.daemonID, map[string]any{"kind": nil, "labels": []string{}}, http.StatusForbidden)

	// Workspace owner clears the override and the labels in one request.
	got = env.put(t, testUserID, env.daemonID, map[string]any{"kind": nil, "labels": []string{}}, http.StatusOK)
	if got.Kind != machineKindPersonal || got.KindSource != machineKindSourceDefault || got.Labels == nil || len(got.Labels) != 0 {
		t.Fatalf("clear: %+v", got)
	}

	// Validation.
	env.put(t, env.admin, env.daemonID, map[string]any{"kind": "cloud"}, http.StatusBadRequest)
	env.put(t, env.admin, env.daemonID, map[string]any{"kind": 1}, http.StatusBadRequest)
	env.put(t, env.admin, env.daemonID, map[string]any{}, http.StatusBadRequest)
	env.put(t, env.admin, env.daemonID, map[string]any{"labels": []string{strings.Repeat("x", maxMachineLabelLength+1)}}, http.StatusBadRequest)
	env.put(t, env.admin, "no-such-daemon", map[string]any{"labels": []string{"ci"}}, http.StatusNotFound)

	// A daemon in another workspace is not this workspace's machine.
	foreignDaemon := "machine-test-foreign-" + uuid.NewString()[:8]
	dbfx.Runtime(t, "Machine test foreign runtime", testutil.Cols{"daemon_id": foreignDaemon, "runtime_mode": "local"})
	env.put(t, env.admin, foreignDaemon, map[string]any{"kind": "self_hosted"}, http.StatusNotFound)
	if n := dbfx.Count(t, `SELECT count(*) FROM workspace_machine WHERE workspace_id = $1 AND daemon_id <> $2`, env.workspaceID, env.daemonID); n != 0 {
		t.Fatalf("rejected requests wrote %d rows", n)
	}
}

func TestUpdateWorkspaceMachineUnescapesDaemonID(t *testing.T) {
	env := newMachineTestEnv(t)
	// encodeURIComponent escapes ':' and '@', which Go leaves alone, so chi
	// hands the handler the escaped segment.
	daemonID := "ci:runner@" + uuid.NewString()[:8]
	dbfx.Runtime(t, "Machine test escaped runtime", testutil.Cols{
		"workspace_id": env.workspaceID,
		"daemon_id":    daemonID,
		"runtime_mode": "local",
		"owner_id":     env.runtimeOwner,
	})
	escaped := strings.NewReplacer(":", "%3A", "@", "%40").Replace(daemonID)
	got := env.put(t, env.admin, escaped, map[string]any{"labels": []string{"ci"}}, http.StatusOK)
	if got.DaemonID != daemonID {
		t.Fatalf("daemon id: got %q want %q", got.DaemonID, daemonID)
	}
}

func TestUpdateWorkspaceMachineRefusesVendorHostedRuntimes(t *testing.T) {
	env := newMachineTestEnv(t)
	cloudDaemon := "machine-test-cloud-" + uuid.NewString()[:8]
	cloudRuntime := dbfx.Runtime(t, "Machine test cloud runtime", testutil.Cols{
		"workspace_id": env.workspaceID,
		"daemon_id":    cloudDaemon,
		"runtime_mode": "cloud",
		"owner_id":     env.runtimeOwner,
	})
	env.put(t, env.admin, cloudDaemon, map[string]any{"kind": "self_hosted"}, http.StatusNotFound)
	env.put(t, env.runtimeOwner, cloudDaemon, map[string]any{"labels": []string{"ci"}}, http.StatusNotFound)
	if n := dbfx.Count(t, `SELECT count(*) FROM workspace_machine WHERE workspace_id = $1 AND daemon_id = $2`, env.workspaceID, cloudDaemon); n != 0 {
		t.Fatalf("vendor-hosted daemon got a settings row")
	}

	// A settings row stored for the daemon anyway never changes a
	// vendor-hosted runtime's kind.
	dbfx.Exec(t, `INSERT INTO workspace_machine (workspace_id, daemon_id, kind, labels) VALUES ($1, $2, 'self_hosted', '{gpu}')`, env.workspaceID, cloudDaemon)
	for _, rt := range listRuntimesAs(t, env, env.admin) {
		if rt.ID != cloudRuntime {
			continue
		}
		want := RuntimeMachineResponse{Kind: machineKindPersonal, KindSource: machineKindSourceDefault, Labels: []string{}}
		if rt.Machine == nil || !reflect.DeepEqual(*rt.Machine, want) {
			t.Fatalf("vendor-hosted runtime machine: %+v", rt.Machine)
		}
		return
	}
	t.Fatal("vendor-hosted fixture runtime not listed")
}

func listRuntimesAs(t *testing.T, env machineTestEnv, userID string) []AgentRuntimeResponse {
	t.Helper()
	req := newRequest(http.MethodGet, "/api/runtimes?workspace_id="+env.workspaceID, nil)
	req.Header.Set("X-User-ID", userID)
	req.Header.Set("X-Workspace-ID", env.workspaceID)
	w := httptest.NewRecorder()
	testHandler.ListAgentRuntimes(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("list: %d %s", w.Code, w.Body.String())
	}
	var runtimes []AgentRuntimeResponse
	if err := json.Unmarshal(w.Body.Bytes(), &runtimes); err != nil {
		t.Fatal(err)
	}
	return runtimes
}

func TestUpdateWorkspaceMachineRejectsAgentActors(t *testing.T) {
	env := newMachineTestEnv(t)
	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(testHandler.Queries, "id"))
		r.With(RequireHumanActor).Put("/machines/{daemonId}", testHandler.UpdateWorkspaceMachine)
	})
	req := newRequest(http.MethodPut, "/api/workspaces/"+env.workspaceID+"/machines/"+env.daemonID, map[string]any{"labels": []string{"ci"}})
	req.Header.Set("X-User-ID", env.admin)
	req.Header.Set("X-Actor-Source", "task_token")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("agent actor: got %d want 403: %s", w.Code, w.Body.String())
	}
}

func TestListAgentRuntimesIncludesMachine(t *testing.T) {
	env := newMachineTestEnv(t)
	noDaemon := dbfx.Runtime(t, "Machine test vendor runtime", testutil.Cols{"workspace_id": env.workspaceID, "owner_id": env.runtimeOwner})
	env.put(t, env.admin, env.daemonID, map[string]any{"kind": "self_hosted", "labels": []string{"gpu"}}, http.StatusOK)

	seen := 0
	for _, rt := range listRuntimesAs(t, env, env.admin) {
		if rt.Machine == nil {
			t.Fatalf("runtime %s has no machine", rt.ID)
		}
		switch {
		case rt.ID == noDaemon:
			if rt.Machine.Kind != machineKindPersonal || len(rt.Machine.Labels) != 0 {
				t.Fatalf("daemon-less runtime machine: %+v", rt.Machine)
			}
			seen++
		case rt.DaemonID != nil && *rt.DaemonID == env.daemonID:
			want := RuntimeMachineResponse{Kind: machineKindSelfHosted, KindSource: machineKindSourceOverride, Labels: []string{"gpu"}}
			if !reflect.DeepEqual(*rt.Machine, want) {
				t.Fatalf("machine: %+v", rt.Machine)
			}
			seen++
		}
	}
	if seen != 3 {
		t.Fatalf("saw %d fixture runtimes, want 3", seen)
	}
}

func TestDeleteWorkspaceRemovesMachineSettings(t *testing.T) {
	env := newMachineTestEnv(t)
	env.put(t, env.admin, env.daemonID, map[string]any{"labels": []string{"ci"}}, http.StatusOK)

	req := newRequest(http.MethodDelete, "/api/workspaces/"+env.workspaceID, nil)
	req = withURLParam(req, "id", env.workspaceID)
	w := httptest.NewRecorder()
	testHandler.DeleteWorkspace(w, req)
	if w.Code != http.StatusNoContent {
		t.Fatalf("DeleteWorkspace: %d %s", w.Code, w.Body.String())
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM workspace_machine WHERE workspace_id = $1`, env.workspaceID); n != 0 {
		t.Fatalf("workspace_machine rows survived workspace delete: %d", n)
	}
}
