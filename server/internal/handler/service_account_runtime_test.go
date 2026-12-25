package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestPublishServiceAccountRuntime(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	out := env.enable(t)
	ctx := context.Background()
	q := testHandler.Queries

	load := func(id string) db.AgentRuntime {
		rt, err := q.GetAgentRuntime(ctx, parseUUID(id))
		if err != nil {
			t.Fatal(err)
		}
		return rt
	}
	svcRuntime := dbfx.Runtime(t, "Service private runtime", testutil.Cols{
		"workspace_id": env.workspaceID, "owner_id": out.Account.UserID, "visibility": "private",
		"shared_with": []pgtype.UUID{parseUUID(env.member)},
	})
	humanRuntime := dbfx.Runtime(t, "Human private runtime", testutil.Cols{
		"workspace_id": env.workspaceID, "owner_id": env.member, "visibility": "private",
	})

	// A reconnect keeps whatever visibility an admin chose.
	if got, err := publishServiceAccountRuntime(ctx, q, load(svcRuntime), false); err != nil || got.Visibility != "private" {
		t.Fatalf("reconnect: %v %s", err, got.Visibility)
	}
	got, err := publishServiceAccountRuntime(ctx, q, load(svcRuntime), true)
	if err != nil || got.Visibility != "public" || len(got.SharedWith) != 0 {
		t.Fatalf("first registration: %v %+v", err, got)
	}
	if stored := load(svcRuntime); stored.Visibility != "public" {
		t.Fatalf("stored visibility %s", stored.Visibility)
	}
	if got, err := publishServiceAccountRuntime(ctx, q, load(humanRuntime), true); err != nil || got.Visibility != "private" {
		t.Fatalf("human runtime: %v %s", err, got.Visibility)
	}
}

// Registration publishes a service account's runtime on both paths: the
// runtimes the daemon brought up and the profiles that failed to start.
func TestDaemonRegisterPublishesServiceAccountRuntimes(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	out := env.enable(t)
	daemonID := "svc-publish-" + uuid.NewString()[:8]
	profileID := dbfx.Insert(t, "runtime_profile", testutil.Cols{
		"workspace_id": env.workspaceID, "display_name": "Service failed profile " + uuid.NewString()[:8],
		"protocol_family": "codex", "command_name": "codex", "created_by": env.admin, "daemon_id": daemonID,
	})
	testutil.Call(t, testHandler.DaemonRegister, newRequestAs(out.Account.UserID, http.MethodPost, "/api/daemon/register", map[string]any{
		"workspace_id":    env.workspaceID,
		"daemon_id":       daemonID,
		"device_name":     "svc-host",
		"runtimes":        []map[string]any{{"name": "claude", "type": "claude", "version": "test", "status": "online"}},
		"failed_profiles": []map[string]any{{"profile_id": profileID, "reason": "missing command"}},
	})).Want(http.StatusOK)

	if n := dbfx.Count(t, `SELECT count(*) FROM agent_runtime WHERE workspace_id = $1 AND daemon_id = $2`, env.workspaceID, daemonID); n != 2 {
		t.Fatalf("registered %d runtimes, want 2", n)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM agent_runtime WHERE workspace_id = $1 AND daemon_id = $2 AND visibility <> 'public'`, env.workspaceID, daemonID); n != 0 {
		t.Fatalf("%d service account runtimes left unpublished", n)
	}
}

// Turning the setting off and on again creates a new account. A machine that
// reconnects with a token of the new account keeps its daemon_id and must
// take its old runtimes over instead of hitting the ownership fence.
func TestServiceAccountReenableAdoptsRetiredRuntimes(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	first := env.enable(t)
	daemonID := "svc-adopt-" + uuid.NewString()[:8]
	register := func(userID string, want int) {
		t.Helper()
		testutil.Call(t, testHandler.DaemonRegister, newRequestAs(userID, http.MethodPost, "/api/daemon/register", map[string]any{
			"workspace_id": env.workspaceID,
			"daemon_id":    daemonID,
			"device_name":  "svc-host",
			"runtimes":     []map[string]any{{"name": "claude", "type": "claude", "version": "test", "status": "online"}},
		})).Want(want)
	}
	register(first.Account.UserID, http.StatusOK)
	var runtimeID string
	dbfx.QueryRow(t, `SELECT id FROM agent_runtime WHERE workspace_id = $1 AND daemon_id = $2`, env.workspaceID, daemonID).Scan(&runtimeID)

	env.do(t, env.admin, http.MethodDelete, "/service-account", map[string]any{"confirm": true}, http.StatusNoContent)
	dbfx.Cleanup(t, `DELETE FROM "user" WHERE id = $1`, first.Account.UserID)
	second := env.enable(t)

	// A person still cannot take the machine over.
	register(env.member, http.StatusForbidden)
	register(second.Account.UserID, http.StatusOK)
	if owner := runtimeOwnerOf(t, runtimeID); uuidToString(owner) != second.Account.UserID {
		t.Fatalf("runtime owner %s, want the new service account", uuidToString(owner))
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM agent_runtime WHERE workspace_id = $1 AND daemon_id = $2`, env.workspaceID, daemonID); n != 1 {
		t.Fatalf("%d runtimes for the machine, want 1", n)
	}
}

// A task on a service account's runtime runs with the role of the people
// behind it, as it would on one of their own computers.
func TestTaskRunRoleSkipsServiceAccountRuntimeOwner(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	out := env.enable(t)
	ctx := context.Background()
	q := testHandler.Queries
	svc := parseUUID(out.Account.UserID)
	svcMember, err := q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: svc, WorkspaceID: parseUUID(env.workspaceID)})
	if err != nil {
		t.Fatal(err)
	}
	admin, member := parseUUID(env.admin), parseUUID(env.member)

	cases := []struct {
		name                   string
		agentOwner, originator pgtype.UUID
		want                   string
	}{
		{"admin's agent started by admin", admin, admin, "admin"},
		{"member's agent started by admin", member, admin, "member"},
		{"nobody started it", admin, pgtype.UUID{}, "member"},
	}
	for _, tc := range cases {
		run := middleware.NewTaskRun(svc, tc.agentOwner, tc.originator, pgtype.UUID{})
		capped, err := run.CapRole(ctx, q, svcMember)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if capped.Role != tc.want {
			t.Errorf("%s: role %s want %s", tc.name, capped.Role, tc.want)
		}
	}

	// A person's runtime still caps the run at its owner's role.
	memberRow, err := q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: member, WorkspaceID: parseUUID(env.workspaceID)})
	if err != nil {
		t.Fatal(err)
	}
	capped, err := middleware.NewTaskRun(member, admin, admin, pgtype.UUID{}).CapRole(ctx, q, memberRow)
	if err != nil || capped.Role != "member" {
		t.Fatalf("personal runtime: %v %s", err, capped.Role)
	}
}

// A run on a self-hosted machine wires the agents its people could wire on
// one of their own computers: the service account behind the machine is not
// one of them.
func TestMemberCanWireAgentSkipsServiceAccountRuntimeOwner(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	out := env.enable(t)
	ctx := context.Background()
	q := testHandler.Queries
	svc, member := parseUUID(out.Account.UserID), parseUUID(env.member)
	svcMember, err := q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: svc, WorkspaceID: parseUUID(env.workspaceID)})
	if err != nil {
		t.Fatal(err)
	}
	rt := dbfx.Runtime(t, "Service wiring runtime", testutil.Cols{
		"workspace_id": env.workspaceID, "owner_id": out.Account.UserID, "visibility": "public",
	})
	agentID := dbfx.Agent(t, "Member private agent", rt, testutil.Cols{
		"workspace_id": env.workspaceID, "owner_id": env.member, "permission_mode": "private",
	})
	agent, err := q.GetAgent(ctx, parseUUID(agentID))
	if err != nil {
		t.Fatal(err)
	}
	wire := func(run middleware.TaskRun) bool {
		req := newRequestAs(out.Account.UserID, http.MethodPost, "/", nil)
		req.Header.Set("X-Actor-Source", "task_token")
		req = req.WithContext(middleware.WithTaskRun(req.Context(), run))
		return testHandler.memberCanWireAgent(req, svcMember, agent, env.workspaceID)
	}
	if !wire(middleware.NewTaskRun(svc, member, member, pgtype.UUID{})) {
		t.Fatal("the agent's owner could not wire it from a self-hosted machine")
	}
	// Someone else behind the run still cannot wire a private agent.
	if wire(middleware.NewTaskRun(svc, member, parseUUID(env.admin), pgtype.UUID{})) {
		t.Fatal("a run started by another member wired a private agent")
	}
}

type fakeUserGetter map[pgtype.UUID]db.User

func (f fakeUserGetter) GetUser(_ context.Context, id pgtype.UUID) (db.User, error) {
	if u, ok := f[id]; ok {
		return u, nil
	}
	return db.User{}, context.Canceled
}

func TestBriefRequester(t *testing.T) {
	id := func() pgtype.UUID { return pgtype.UUID{Bytes: uuid.New(), Valid: true} }
	human := db.User{ID: id(), Name: "Owner", Kind: userKindHuman}
	service := db.User{ID: id(), Name: "Self-hosted cloud · Acme", Kind: userKindService}
	originator := db.User{ID: id(), Name: "Originator", Kind: userKindHuman}
	accountable := db.User{ID: id(), Name: "Accountable", Kind: userKindHuman}
	users := fakeUserGetter{originator.ID: originator, accountable.ID: accountable}
	ctx := context.Background()

	if got := briefRequester(ctx, users, human, &db.AgentTaskQueue{OriginatorUserID: originator.ID}); got.Name != "Owner" {
		t.Fatalf("personal runtime names %q", got.Name)
	}
	if got := briefRequester(ctx, users, service, &db.AgentTaskQueue{OriginatorUserID: originator.ID, AccountableUserID: accountable.ID}); got.Name != "Originator" {
		t.Fatalf("service runtime names %q", got.Name)
	}
	if got := briefRequester(ctx, users, service, &db.AgentTaskQueue{AccountableUserID: accountable.ID}); got.Name != "Accountable" {
		t.Fatalf("fallback names %q", got.Name)
	}
	if got := briefRequester(ctx, users, service, &db.AgentTaskQueue{}); got.Name != "" {
		t.Fatalf("nobody behind the run names %q", got.Name)
	}
}
