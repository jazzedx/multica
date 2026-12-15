package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// selfHostedManagementEnv is a workspace with the service account on and one
// machine of each kind:
//   - serviceRuntime: owned by the service account (inferred self-hosted)
//   - overrideRuntime: owned by a member, set to self-hosted by an admin
//   - personalRuntime: owned by the same member, a personal computer
//   - demotedRuntime: owned by the service account, set to personal
type selfHostedManagementEnv struct {
	serviceAccountTestEnv
	serviceUserID   string
	serviceRuntime  string
	overrideRuntime string
	personalRuntime string
	demotedRuntime  string
}

func newSelfHostedManagementEnv(t *testing.T) selfHostedManagementEnv {
	t.Helper()
	env := newServiceAccountTestEnv(t)
	out := env.enable(t)
	dbfx.Cleanup(t, `DELETE FROM workspace_machine WHERE workspace_id = $1`, env.workspaceID)
	dbfx.Cleanup(t, `DELETE FROM agent WHERE workspace_id = $1`, env.workspaceID)

	suffix := uuid.NewString()[:8]
	runtime := func(name, owner, daemonID string) string {
		return dbfx.Runtime(t, name, testutil.Cols{
			"workspace_id": env.workspaceID,
			"owner_id":     owner,
			"daemon_id":    daemonID,
			"runtime_mode": "local",
			"visibility":   "public",
		})
	}
	setKind := func(daemonID, kind string) {
		dbfx.Exec(t, `INSERT INTO workspace_machine (workspace_id, daemon_id, kind, updated_by) VALUES ($1, $2, $3, $4)`,
			env.workspaceID, daemonID, kind, env.admin)
	}

	e := selfHostedManagementEnv{serviceAccountTestEnv: env, serviceUserID: out.Account.UserID}
	e.serviceRuntime = runtime("Service runtime", out.Account.UserID, "svc-mgmt-service-"+suffix)
	e.overrideRuntime = runtime("Override runtime", env.member, "svc-mgmt-override-"+suffix)
	setKind("svc-mgmt-override-"+suffix, machineKindSelfHosted)
	e.personalRuntime = runtime("Personal runtime", env.member, "svc-mgmt-personal-"+suffix)
	e.demotedRuntime = runtime("Demoted runtime", out.Account.UserID, "svc-mgmt-demoted-"+suffix)
	setKind("svc-mgmt-demoted-"+suffix, machineKindPersonal)
	return e
}

func (e selfHostedManagementEnv) memberRow(t *testing.T, userID string) db.Member {
	t.Helper()
	m, err := testHandler.Queries.GetMemberByUserAndWorkspace(context.Background(), db.GetMemberByUserAndWorkspaceParams{
		UserID:      parseUUID(userID),
		WorkspaceID: parseUUID(e.workspaceID),
	})
	if err != nil {
		t.Fatalf("load member %s: %v", userID, err)
	}
	return m
}

func (e selfHostedManagementEnv) runtime(t *testing.T, id string) db.AgentRuntime {
	t.Helper()
	rt, err := testHandler.Queries.GetAgentRuntime(context.Background(), parseUUID(id))
	if err != nil {
		t.Fatalf("load runtime %s: %v", id, err)
	}
	return rt
}

func (e selfHostedManagementEnv) request(userID, method, path string, body any) *http.Request {
	req := newRequest(method, path, body)
	req.Header.Set("X-User-ID", userID)
	req.Header.Set("X-Workspace-ID", e.workspaceID)
	return req
}

// TestCanManageRuntimeAsOwner is the truth table of the shared rule: the
// runtime owner always; a workspace owner/admin only on a self-hosted
// machine; a plain member never on someone else's runtime.
func TestCanManageRuntimeAsOwner(t *testing.T) {
	e := newSelfHostedManagementEnv(t)
	vendorRuntime := dbfx.Runtime(t, "Vendor runtime", testutil.Cols{
		"workspace_id": e.workspaceID, "owner_id": e.serviceUserID, "visibility": "public",
	})
	plain := dbfx.User(t, "Plain member", "svc-mgmt-plain-"+uuid.NewString()[:8]+"@multica.test")
	dbfx.Member(t, e.workspaceID, plain, "member")

	cases := []struct {
		name    string
		user    string
		runtime string
		want    bool
	}{
		{"admin on service-account machine", e.admin, e.serviceRuntime, true},
		{"workspace owner on service-account machine", testUserID, e.serviceRuntime, true},
		{"plain member on service-account machine", plain, e.serviceRuntime, false},
		{"admin on machine set to self-hosted", e.admin, e.overrideRuntime, true},
		{"runtime owner on machine set to self-hosted", e.member, e.overrideRuntime, true},
		{"admin on personal computer", e.admin, e.personalRuntime, false},
		{"workspace owner on personal computer", testUserID, e.personalRuntime, false},
		{"runtime owner on personal computer", e.member, e.personalRuntime, true},
		{"admin on service-account machine set to personal", e.admin, e.demotedRuntime, false},
		{"admin on vendor-hosted runtime", e.admin, vendorRuntime, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := e.request(tc.user, http.MethodGet, "/", nil)
			got := testHandler.canManageRuntimeAsOwner(req, e.memberRow(t, tc.user), e.runtime(t, tc.runtime))
			if got != tc.want {
				t.Fatalf("canManageRuntimeAsOwner = %v, want %v", got, tc.want)
			}
		})
	}

	// A request that does not act as the admin alone (an agent run) never
	// borrows the admin's authority.
	if testHandler.managesRuntimeAsOwner(context.Background(), e.memberRow(t, e.admin), false, e.runtime(t, e.serviceRuntime)) {
		t.Fatal("admin authority applied to a request that does not act as the admin")
	}
	// An admin of another workspace gets nothing here.
	foreign := e.memberRow(t, e.admin)
	foreign.WorkspaceID = parseUUID(testWorkspaceID)
	if testHandler.managesRuntimeAsOwner(context.Background(), foreign, true, e.runtime(t, e.serviceRuntime)) {
		t.Fatal("admin of another workspace manages this workspace's machine")
	}
}

// Visibility is the clearest owner-only operation: an admin may change it on
// a self-hosted machine and nowhere else.
func TestUpdateRuntimeVisibilityOnSelfHostedMachine(t *testing.T) {
	e := newSelfHostedManagementEnv(t)
	patch := func(userID, runtimeID, visibility string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		req := withURLParam(e.request(userID, http.MethodPatch, "/api/runtimes/"+runtimeID, map[string]any{"visibility": visibility}), "runtimeId", runtimeID)
		testHandler.UpdateAgentRuntime(w, req)
		if w.Code != want {
			t.Fatalf("PATCH %s visibility=%s as %s: got %d want %d: %s", runtimeID, visibility, userID, w.Code, want, w.Body.String())
		}
	}

	patch(e.admin, e.serviceRuntime, "private", http.StatusOK)
	if rt := e.runtime(t, e.serviceRuntime); rt.Visibility != "private" {
		t.Fatalf("service runtime visibility %s, want private", rt.Visibility)
	}
	patch(e.admin, e.serviceRuntime, "public", http.StatusOK)
	patch(e.admin, e.overrideRuntime, "private", http.StatusOK)

	patch(e.admin, e.personalRuntime, "private", http.StatusForbidden)
	patch(testUserID, e.personalRuntime, "private", http.StatusForbidden)
	patch(e.admin, e.demotedRuntime, "private", http.StatusForbidden)
	if rt := e.runtime(t, e.personalRuntime); rt.Visibility != "public" {
		t.Fatalf("personal runtime visibility changed to %s", rt.Visibility)
	}
	// The personal computer's owner keeps today's rights.
	patch(e.member, e.personalRuntime, "private", http.StatusOK)
}

// The confirmed revoke path shares the visibility gate.
func TestRevokeRuntimeAccessOnSelfHostedMachine(t *testing.T) {
	e := newSelfHostedManagementEnv(t)
	revoke := func(userID, runtimeID string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		req := withURLParam(e.request(userID, http.MethodPost, "/api/runtimes/"+runtimeID+"/revoke-workspace-access", map[string]any{
			"expected_nonowner_agent_ids": []string{},
			"expected_task_ids":           []string{},
		}), "runtimeId", runtimeID)
		testHandler.RevokeRuntimeWorkspaceAccess(w, req)
		if w.Code != want {
			t.Fatalf("revoke %s as %s: got %d want %d: %s", runtimeID, userID, w.Code, want, w.Body.String())
		}
	}
	revoke(e.admin, e.personalRuntime, http.StatusForbidden)
	revoke(e.admin, e.serviceRuntime, http.StatusOK)
	if rt := e.runtime(t, e.serviceRuntime); rt.Visibility != "private" {
		t.Fatalf("service runtime visibility %s, want private", rt.Visibility)
	}
}

// Admins manage who may invoke an agent bound to a self-hosted machine;
// on a personal computer access stays with the agent owner.
func TestUpdateAgentInvocationAccessOnSelfHostedMachine(t *testing.T) {
	e := newSelfHostedManagementEnv(t)
	agent := func(name, runtimeID string) string {
		return dbfx.Agent(t, name+" "+uuid.NewString()[:8], runtimeID, testutil.Cols{
			"workspace_id": e.workspaceID, "owner_id": e.member, "runtime_mode": "local",
		})
	}
	selfHostedAgent := agent("Self-hosted agent", e.serviceRuntime)
	personalAgent := agent("Personal agent", e.personalRuntime)
	unboundAgent := dbfx.Agent(t, "Unbound agent "+uuid.NewString()[:8], "", testutil.Cols{
		"workspace_id": e.workspaceID, "owner_id": e.member, "runtime_mode": "local",
	})

	update := func(userID, agentID string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		req := withURLParam(e.request(userID, http.MethodPut, "/api/agents/"+agentID, map[string]any{
			"permission_mode":    "public_to",
			"invocation_targets": []map[string]any{{"target_type": "workspace"}},
		}), "id", agentID)
		testHandler.UpdateAgent(w, req)
		if w.Code != want {
			t.Fatalf("update access of %s as %s: got %d want %d: %s", agentID, userID, w.Code, want, w.Body.String())
		}
	}
	mode := func(agentID string) string {
		var m string
		if err := testPool.QueryRow(context.Background(), `SELECT permission_mode FROM agent WHERE id = $1`, agentID).Scan(&m); err != nil {
			t.Fatal(err)
		}
		return m
	}

	update(e.admin, selfHostedAgent, http.StatusOK)
	if got := mode(selfHostedAgent); got != "public_to" {
		t.Fatalf("self-hosted agent permission_mode %s, want public_to", got)
	}
	update(e.admin, personalAgent, http.StatusForbidden)
	update(e.admin, unboundAgent, http.StatusForbidden)
	if got := mode(personalAgent); got != "private" {
		t.Fatalf("personal agent permission_mode changed to %s", got)
	}
	update(e.member, personalAgent, http.StatusOK)
}

// An admin's access change is judged on both the runtime the agent leaves
// and the one it lands on, so one request can neither carry admin-chosen
// access onto a personal computer nor pull an agent off one with it.
func TestUpdateAgentInvocationAccessWithRuntimeChange(t *testing.T) {
	e := newSelfHostedManagementEnv(t)
	agent := func(name, runtimeID string) string {
		return dbfx.Agent(t, name+" "+uuid.NewString()[:8], runtimeID, testutil.Cols{
			"workspace_id": e.workspaceID, "owner_id": e.member, "runtime_mode": "local",
		})
	}
	update := func(agentID, runtimeID string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		req := withURLParam(e.request(e.admin, http.MethodPut, "/api/agents/"+agentID, map[string]any{
			"runtime_id":         runtimeID,
			"permission_mode":    "public_to",
			"invocation_targets": []map[string]any{{"target_type": "workspace"}},
		}), "id", agentID)
		testHandler.UpdateAgent(w, req)
		if w.Code != want {
			t.Fatalf("move %s to %s with access: got %d want %d: %s", agentID, runtimeID, w.Code, want, w.Body.String())
		}
	}
	state := func(agentID string) (string, string) {
		var mode, runtimeID string
		if err := testPool.QueryRow(context.Background(), `SELECT permission_mode, runtime_id::text FROM agent WHERE id = $1`, agentID).Scan(&mode, &runtimeID); err != nil {
			t.Fatal(err)
		}
		return mode, runtimeID
	}

	leaving := agent("Leaving self-hosted", e.serviceRuntime)
	update(leaving, e.personalRuntime, http.StatusForbidden)
	if mode, rt := state(leaving); mode != "private" || rt != e.serviceRuntime {
		t.Fatalf("rejected update still wrote: mode %s runtime %s", mode, rt)
	}

	arriving := agent("Arriving self-hosted", e.personalRuntime)
	update(arriving, e.serviceRuntime, http.StatusForbidden)

	staying := agent("Staying self-hosted", e.serviceRuntime)
	update(staying, e.overrideRuntime, http.StatusOK)
	if mode, rt := state(staying); mode != "public_to" || rt != e.overrideRuntime {
		t.Fatalf("self-hosted move: mode %s runtime %s", mode, rt)
	}
}

// The Composio overlay mounts the agent owner's own connection for whoever
// may invoke the agent, so an agent with an allowlist stays owner-only even
// on a self-hosted machine, whether or not Composio apps are on. The admin
// gets a 403 with a machine-readable code the UI can explain.
func TestAgentInvocationAccessKeepsComposioOverlayWithOwner(t *testing.T) {
	for _, flagOn := range []bool{true, false} {
		t.Run(map[bool]string{true: "flag_on", false: "flag_off"}[flagOn], func(t *testing.T) {
			e := newSelfHostedManagementEnv(t)
			withComposioMCPAppsFlag(t, testHandler, flagOn)
			composioAgent := func(name, runtimeID string) string {
				id := dbfx.Agent(t, name+" "+uuid.NewString()[:8], runtimeID, testutil.Cols{
					"workspace_id": e.workspaceID, "owner_id": e.member, "runtime_mode": "local",
				})
				dbfx.Exec(t, `UPDATE agent SET composio_toolkit_allowlist = ARRAY['github'] WHERE id = $1`, id)
				return id
			}
			selfHostedAgent := composioAgent("Composio agent", e.serviceRuntime)
			personalAgent := composioAgent("Composio personal agent", e.personalRuntime)

			agent, err := testHandler.Queries.GetAgent(context.Background(), parseUUID(selfHostedAgent))
			if err != nil {
				t.Fatal(err)
			}
			if got := testHandler.canSetAgentInvocationAccess(e.request(e.admin, http.MethodPut, "/", nil), agent, agent.RuntimeID); got != agentAccessComposioOwnerOnly {
				t.Fatalf("admin decision on an agent that mounts its owner's Composio apps: %v", got)
			}
			if got := testHandler.canSetAgentInvocationAccess(e.request(e.member, http.MethodPut, "/", nil), agent, agent.RuntimeID); got != agentAccessAllowed {
				t.Fatalf("agent owner decision: %v", got)
			}

			update := func(userID, agentID string) (int, map[string]string) {
				t.Helper()
				w := httptest.NewRecorder()
				req := withURLParam(e.request(userID, http.MethodPut, "/api/agents/"+agentID, map[string]any{
					"permission_mode":    "public_to",
					"invocation_targets": []map[string]any{{"target_type": "workspace"}},
				}), "id", agentID)
				testHandler.UpdateAgent(w, req)
				var body map[string]string
				_ = json.Unmarshal(w.Body.Bytes(), &body)
				return w.Code, body
			}
			if code, body := update(e.admin, selfHostedAgent); code != http.StatusForbidden || body["code"] != agentAccessComposioOwnerOnlyCode {
				t.Fatalf("admin update of a Composio agent on a self-hosted machine: %d %v", code, body)
			}
			// On a personal computer the admin is refused for the machine,
			// not for Composio, so no Composio code.
			if code, body := update(e.admin, personalAgent); code != http.StatusForbidden || body["code"] != "" {
				t.Fatalf("admin update of a Composio agent on a personal computer: %d %v", code, body)
			}
			if code, body := update(e.member, selfHostedAgent); code != http.StatusOK {
				t.Fatalf("owner update of own Composio agent: %d %v", code, body)
			}
		})
	}
}

// Companion CLI tools and local skill import were owner-only on private
// runtimes; on a self-hosted machine admins manage them too.
func TestRuntimeToolsAndSkillImportOnSelfHostedMachine(t *testing.T) {
	e := newSelfHostedManagementEnv(t)
	dbfx.Exec(t, `UPDATE agent_runtime SET visibility = 'private' WHERE id = ANY($1::uuid[])`,
		[]string{e.serviceRuntime, e.personalRuntime})

	cli := func(userID, runtimeID string) bool {
		return testHandler.canManageRuntimeCLITool(e.request(userID, http.MethodPost, "/", nil), e.memberRow(t, userID), e.runtime(t, runtimeID))
	}
	if !cli(e.admin, e.serviceRuntime) {
		t.Error("admin cannot manage CLI tools of a private self-hosted runtime")
	}
	if cli(e.admin, e.personalRuntime) {
		t.Error("admin manages CLI tools of a member's private personal runtime")
	}
	if !cli(e.member, e.personalRuntime) {
		t.Error("runtime owner cannot manage CLI tools of their own runtime")
	}

	// Import needs read access first, which public runtimes give everyone.
	dbfx.Exec(t, `UPDATE agent_runtime SET visibility = 'public' WHERE id = ANY($1::uuid[])`,
		[]string{e.serviceRuntime, e.personalRuntime})
	importAccess := func(userID, runtimeID string) int {
		w := httptest.NewRecorder()
		req := e.request(userID, http.MethodPost, "/api/runtimes/"+runtimeID+"/local-skills/import", nil)
		if _, ok := testHandler.requireRuntimeLocalSkillAccess(w, req, "test", runtimeID); ok {
			return http.StatusOK
		}
		return w.Code
	}
	if got := importAccess(e.admin, e.serviceRuntime); got != http.StatusOK {
		t.Errorf("admin import from self-hosted runtime: %d", got)
	}
	if got := importAccess(e.admin, e.personalRuntime); got != http.StatusForbidden {
		t.Errorf("admin import from a member's personal runtime: %d, want 403", got)
	}
	if got := importAccess(e.member, e.personalRuntime); got != http.StatusOK {
		t.Errorf("owner import from own runtime: %d", got)
	}

	// Use still follows sharing: an admin left out of a private self-hosted
	// runtime's member list cannot reach it to manage it.
	dbfx.Exec(t, `UPDATE agent_runtime SET visibility = 'private' WHERE id = $1`, e.serviceRuntime)
	if got := importAccess(e.admin, e.serviceRuntime); got != http.StatusNotFound {
		t.Errorf("admin import from a private self-hosted runtime not shared with them: %d, want 404", got)
	}
}

// Owning the runtime does not let a member (or an admin) change access of a
// teammate's agent on a personal computer.
func TestAgentInvocationAccessIgnoresRuntimeOwnership(t *testing.T) {
	e := newSelfHostedManagementEnv(t)
	adminRuntime := dbfx.Runtime(t, "Admin personal runtime", testutil.Cols{
		"workspace_id": e.workspaceID, "owner_id": e.admin, "daemon_id": "svc-mgmt-admin-" + uuid.NewString()[:8],
		"runtime_mode": "local", "visibility": "public",
	})
	agentID := dbfx.Agent(t, "Agent on admin runtime "+uuid.NewString()[:8], adminRuntime, testutil.Cols{
		"workspace_id": e.workspaceID, "owner_id": e.member, "runtime_mode": "local",
	})
	agent, err := testHandler.Queries.GetAgent(context.Background(), parseUUID(agentID))
	if err != nil {
		t.Fatal(err)
	}
	if testHandler.canSetAgentInvocationAccess(e.request(e.admin, http.MethodPut, "/", nil), agent, agent.RuntimeID) != agentAccessDenied {
		t.Fatal("runtime owner changes access of a teammate's agent on a personal computer")
	}
}
