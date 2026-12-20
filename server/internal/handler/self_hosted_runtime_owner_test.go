package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestSelfHostedTransportOwnerAllowed(t *testing.T) {
	a, b := parseUUID(uuid.NewString()), parseUUID(uuid.NewString())
	cases := []struct {
		name        string
		row, caller pgtype.UUID
		want        bool
	}{
		{"same member keeps its binding", a, a, true},
		{"another member is refused", a, b, false},
		{"a member cannot claim a service-run row", pgtype.UUID{}, a, false},
		{"the service account may take over", a, pgtype.UUID{}, true},
		{"the service account keeps its own row", pgtype.UUID{}, pgtype.UUID{}, true},
	}
	for _, tc := range cases {
		if got := selfHostedTransportOwnerAllowed(tc.row, tc.caller); got != tc.want {
			t.Errorf("%s: got %v want %v", tc.name, got, tc.want)
		}
	}
}

type selfHostedMachineEnv struct {
	serviceAccountTestEnv
	otherMember string
	daemonID    string
	machines    http.Handler
}

func newSelfHostedMachineEnv(t *testing.T) selfHostedMachineEnv {
	t.Helper()
	env := newServiceAccountTestEnv(t)
	suffix := uuid.NewString()[:8]
	other := dbfx.User(t, "Self-hosted other member", "svc-other-"+suffix+"@multica.test")
	dbfx.Member(t, env.workspaceID, other, "member")
	dbfx.Cleanup(t, `DELETE FROM workspace_machine WHERE workspace_id = $1`, env.workspaceID)
	dbfx.Cleanup(t, `DELETE FROM agent WHERE workspace_id = $1`, env.workspaceID)

	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceMemberFromURL(testHandler.Queries, "id"))
		r.Put("/machines/{daemonId}", testHandler.UpdateWorkspaceMachine)
	})
	return selfHostedMachineEnv{
		serviceAccountTestEnv: env,
		otherMember:           other,
		daemonID:              "self-hosted-" + suffix,
		machines:              router,
	}
}

func (e selfHostedMachineEnv) register(t *testing.T, userID string, want int) {
	t.Helper()
	testutil.Call(t, testHandler.DaemonRegister, newRequestAs(userID, http.MethodPost, "/api/daemon/register", map[string]any{
		"workspace_id": e.workspaceID,
		"daemon_id":    e.daemonID,
		"device_name":  "self-hosted-host",
		"runtimes":     []map[string]any{{"name": "claude", "type": "claude", "version": "test", "status": "online"}},
	})).Want(want)
}

func (e selfHostedMachineEnv) setKind(t *testing.T, kind any) workspaceMachineResponse {
	t.Helper()
	req := newRequest(http.MethodPut, "/api/workspaces/"+e.workspaceID+"/machines/"+e.daemonID, map[string]any{"kind": kind})
	req.Header.Set("X-User-ID", e.admin)
	req.Header.Set("X-Workspace-ID", e.workspaceID)
	w := httptest.NewRecorder()
	e.machines.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("PUT machine kind %v: got %d: %s", kind, w.Code, w.Body.String())
	}
	var out workspaceMachineResponse
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

type machineRuntimeState struct {
	ID              string
	Owner           pgtype.UUID
	Transport       pgtype.UUID
	Visibility      string
	SharedWith      []pgtype.UUID
	PriorVisibility pgtype.Text
}

func (e selfHostedMachineEnv) runtime(t *testing.T) machineRuntimeState {
	t.Helper()
	var s machineRuntimeState
	dbfx.QueryRow(t, `SELECT id::text, owner_id, transport_owner_id, visibility, shared_with, prior_visibility
		FROM agent_runtime WHERE workspace_id = $1 AND daemon_id = $2`, e.workspaceID, e.daemonID).
		Scan(&s.ID, &s.Owner, &s.Transport, &s.Visibility, &s.SharedWith, &s.PriorVisibility)
	return s
}

// A member's credential on a self-hosted machine resolves to the service
// account like every other member's, so registration must also hold each
// member to the binding it already has: otherwise any member could register
// under another member's daemon_id and take the machine's work over.
func TestSelfHostedRegisterRefusesAnotherMembersMachine(t *testing.T) {
	env := newSelfHostedMachineEnv(t)
	svc := env.enable(t)
	env.register(t, env.member, http.StatusOK)
	env.setKind(t, machineKindSelfHosted)
	env.register(t, env.member, http.StatusOK)
	before := env.runtime(t)
	if uuidToString(before.Owner) != svc.Account.UserID || uuidToString(before.Transport) != env.member {
		t.Fatalf("adopted runtime: owner %s transport %s", uuidToString(before.Owner), uuidToString(before.Transport))
	}

	env.register(t, env.otherMember, http.StatusForbidden)
	if after := env.runtime(t); after.Transport != before.Transport || after.Owner != before.Owner {
		t.Fatalf("refused registration rewrote the binding: %+v", after)
	}

	// Re-bootstrapping the machine with the service account moves the
	// binding onto it, and the member's credential no longer reaches it.
	env.register(t, svc.Account.UserID, http.StatusOK)
	if after := env.runtime(t); after.Transport.Valid {
		t.Fatalf("service account registration kept transport owner %s", uuidToString(after.Transport))
	}
	env.register(t, env.member, http.StatusForbidden)
}

// Marking a machine self-hosted moves it to the service account at once, and
// switching it back restores the member's ownership and access policy.
func TestMachineKindChangeMovesRuntimesAtOnce(t *testing.T) {
	env := newSelfHostedMachineEnv(t)
	env.register(t, env.member, http.StatusOK)
	rt := env.runtime(t)
	sharedWith := []pgtype.UUID{parseUUID(env.otherMember)}
	if _, err := testPool.Exec(t.Context(), `UPDATE agent_runtime SET visibility = 'private', shared_with = $2 WHERE id = $1`, rt.ID, sharedWith); err != nil {
		t.Fatal(err)
	}

	// Without a service account the machine stays with its member, and the
	// response says what is missing.
	got := env.setKind(t, machineKindSelfHosted)
	if !got.ServiceAccountRequired || got.Kind != machineKindSelfHosted {
		t.Fatalf("kind change without service account: %+v", got)
	}
	if s := env.runtime(t); uuidToString(s.Owner) != env.member || s.Transport.Valid {
		t.Fatalf("runtime moved without a service account: %+v", s)
	}

	svc := env.enable(t)
	dbfx.Agent(t, "Shared copy on the machine", rt.ID, testutil.Cols{
		"workspace_id": env.workspaceID, "owner_id": env.member, "runtime_mode": "local",
		"definition_source_id": uuid.NewString(),
	})
	got = env.setKind(t, machineKindSelfHosted)
	if got.ServiceAccountRequired || got.SharedDefinitionAgents != 1 {
		t.Fatalf("kind change with service account: %+v", got)
	}
	s := env.runtime(t)
	if uuidToString(s.Owner) != svc.Account.UserID || uuidToString(s.Transport) != env.member ||
		s.Visibility != "public" || len(s.SharedWith) != 0 || s.PriorVisibility.String != "private" {
		t.Fatalf("adopted runtime: %+v", s)
	}
	// The member's daemon keeps working after the move.
	env.register(t, env.member, http.StatusOK)

	// The runtime list names the member whose login runs the machine.
	stored, err := testHandler.Queries.GetAgentRuntime(t.Context(), parseUUID(rt.ID))
	if err != nil {
		t.Fatal(err)
	}
	listed := []AgentRuntimeResponse{runtimeToResponse(stored)}
	if err := testHandler.decorateRuntimeMachines(t.Context(), parseUUID(env.workspaceID), []db.AgentRuntime{stored}, listed); err != nil {
		t.Fatal(err)
	}
	if listed[0].Machine == nil || listed[0].Machine.ConnectedBy == nil || *listed[0].Machine.ConnectedBy != env.member {
		t.Fatalf("listed machine: %+v", listed[0].Machine)
	}

	// Setting it again changes nothing and has nothing new to warn about.
	if again := env.setKind(t, machineKindSelfHosted); again.SharedDefinitionAgents != 0 {
		t.Fatalf("repeated kind change: %+v", again)
	}

	env.setKind(t, machineKindPersonal)
	s = env.runtime(t)
	if uuidToString(s.Owner) != env.member || s.Transport.Valid || s.Visibility != "private" ||
		!reflect.DeepEqual(s.SharedWith, sharedWith) || s.PriorVisibility.Valid {
		t.Fatalf("reclaimed runtime: %+v", s)
	}
}

// Turning the service account off hands member-run machines back to their
// member instead of archiving their agents, and takes down only machines
// that sign in as the account.
func TestDisableServiceAccountReturnsMemberRunMachines(t *testing.T) {
	env := newSelfHostedMachineEnv(t)
	svc := env.enable(t)
	env.register(t, env.member, http.StatusOK)
	env.setKind(t, machineKindSelfHosted)
	memberRun := env.runtime(t)
	memberAgent := dbfx.Agent(t, "Agent on member-run machine", memberRun.ID, testutil.Cols{
		"workspace_id": env.workspaceID, "owner_id": env.member, "runtime_mode": "local",
	})
	serviceRun := dbfx.Runtime(t, "Service-run machine", testutil.Cols{
		"workspace_id": env.workspaceID, "owner_id": svc.Account.UserID, "daemon_id": "svc-run-" + uuid.NewString()[:8],
		"runtime_mode": "local", "visibility": "public",
	})
	serviceAgent := dbfx.Agent(t, "Agent on service-run machine", serviceRun, testutil.Cols{
		"workspace_id": env.workspaceID, "owner_id": env.member, "runtime_mode": "local",
	})

	var state workspaceServiceAccountResponse
	if err := json.Unmarshal(env.do(t, env.admin, http.MethodGet, "/service-account", nil, http.StatusOK), &state); err != nil {
		t.Fatal(err)
	}
	if state.Impact == nil || state.Impact.Runtimes != 1 || state.Impact.Agents != 1 || state.Impact.ReturnedRuntimes != 1 {
		t.Fatalf("impact: %+v", state.Impact)
	}

	env.do(t, env.admin, http.MethodDelete, "/service-account", map[string]any{"confirm": true}, http.StatusNoContent)

	if s := env.runtime(t); uuidToString(s.Owner) != env.member || s.Transport.Valid || s.Visibility != "private" {
		t.Fatalf("member-run runtime after disable: %+v", s)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM agent WHERE id = $1 AND archived_at IS NULL`, memberAgent); n != 1 {
		t.Fatal("agent on a member-run machine was archived")
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM agent WHERE id = $1 AND archived_at IS NOT NULL`, serviceAgent); n != 1 {
		t.Fatal("agent on a service-run machine was not archived")
	}
	env.register(t, env.member, http.StatusOK)
}

// A machine left on a retired service account before member-run machines
// were handed back reconnects with its member's credential and returns to
// that member.
func TestRegisterReclaimsMachineLeftOnRetiredServiceAccount(t *testing.T) {
	env := newSelfHostedMachineEnv(t)
	suffix := uuid.NewString()[:8]
	retired := dbfx.User(t, "Retired service account", "svc-retired-"+suffix+"@multica.test", testutil.Cols{
		"kind": "service", "deleted_at": testutil.Raw("now()"),
	})
	dbfx.Runtime(t, "Stuck runtime", testutil.Cols{
		"workspace_id": env.workspaceID, "daemon_id": env.daemonID, "runtime_mode": "local", "provider": "claude",
		"owner_id": retired, "transport_owner_id": env.member, "visibility": "public",
		"prior_visibility": "private",
	})

	env.register(t, env.otherMember, http.StatusForbidden)
	env.register(t, env.member, http.StatusOK)
	if s := env.runtime(t); uuidToString(s.Owner) != env.member || s.Transport.Valid || s.Visibility != "private" {
		t.Fatalf("reclaimed runtime: %+v", s)
	}
}

// A member-run self-hosted machine that also runs a custom runtime profile
// keeps its member as the credential owner of every row across registrations;
// otherwise the profile row loses it and the member's daemon is refused on
// its next register. Rows an earlier build wrote without the credential owner
// are repaired for the machine's own member only.
func TestSelfHostedRegisterKeepsProfileRuntimeCredentialOwner(t *testing.T) {
	env := newSelfHostedMachineEnv(t)
	svc := env.enable(t)
	var profileID string
	dbfx.QueryRow(t, `
		INSERT INTO runtime_profile (workspace_id, display_name, protocol_family, command_name, created_by, daemon_id)
		VALUES ($1, 'Self-hosted profile', 'codex', 'self-hosted-codex', $2, $3)
		RETURNING id
	`, env.workspaceID, env.admin, env.daemonID).Scan(&profileID)
	dbfx.Cleanup(t, `DELETE FROM runtime_profile WHERE id = $1`, profileID)
	dbfx.Cleanup(t, `DELETE FROM agent_runtime WHERE workspace_id = $1 AND daemon_id = $2`, env.workspaceID, env.daemonID)

	register := func(userID string, want int) {
		t.Helper()
		testutil.Call(t, testHandler.DaemonRegister, newRequestAs(userID, http.MethodPost, "/api/daemon/register", map[string]any{
			"workspace_id": env.workspaceID,
			"daemon_id":    env.daemonID,
			"device_name":  "self-hosted-host",
			"runtimes": []map[string]any{
				{"name": "claude", "type": "claude", "version": "test", "status": "online"},
				{"name": "custom", "type": "codex", "profile_id": profileID, "version": "test", "status": "online"},
			},
		})).Want(want)
	}
	expectRows := func(step string) string {
		t.Helper()
		rows, err := testPool.Query(t.Context(), `SELECT id::text, profile_id IS NOT NULL, owner_id, transport_owner_id
			FROM agent_runtime WHERE workspace_id = $1 AND daemon_id = $2`, env.workspaceID, env.daemonID)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var profileRuntime string
		n := 0
		for rows.Next() {
			var id string
			var isProfile bool
			var owner, transport pgtype.UUID
			if err := rows.Scan(&id, &isProfile, &owner, &transport); err != nil {
				t.Fatal(err)
			}
			n++
			if isProfile {
				profileRuntime = id
			}
			if uuidToString(owner) != svc.Account.UserID || uuidToString(transport) != env.member {
				t.Fatalf("%s: runtime %s (profile %v) owner %s transport %s", step, id, isProfile,
					uuidToString(owner), uuidToString(transport))
			}
		}
		if n != 2 || profileRuntime == "" {
			t.Fatalf("%s: got %d runtimes, profile runtime %q", step, n, profileRuntime)
		}
		return profileRuntime
	}

	register(env.member, http.StatusOK)
	env.setKind(t, machineKindSelfHosted)
	register(env.member, http.StatusOK)
	expectRows("first register after the move")
	register(env.member, http.StatusOK)
	profileRuntime := expectRows("second register after the move")
	testutil.Call(t, testHandler.DaemonHeartbeat, newRequestAs(env.member, http.MethodPost, "/api/daemon/heartbeat",
		map[string]any{"runtime_id": profileRuntime})).Want(http.StatusOK)

	// A profile row an earlier build left without its credential owner: only
	// the machine's own member gets it back.
	dbfx.Exec(t, `UPDATE agent_runtime SET transport_owner_id = NULL WHERE id = $1`, profileRuntime)
	register(env.otherMember, http.StatusForbidden)
	register(env.member, http.StatusOK)
	expectRows("register after repair")
}

// beforeFirstTxStarter runs fn once, on its own connection, just before the
// first transaction the handler opens.
type beforeFirstTxStarter struct {
	inner txStarter
	once  *sync.Once
	fn    func()
}

func (s beforeFirstTxStarter) Begin(ctx context.Context) (pgx.Tx, error) {
	s.once.Do(s.fn)
	return s.inner.Begin(ctx)
}

// A member's register that lands while the service account is being turned
// off must not let the revocation archive the agents on the machine that was
// just handed back to that member.
func TestDisableServiceAccountReturnIsAtomicWithRevocation(t *testing.T) {
	env := newSelfHostedMachineEnv(t)
	svc := env.enable(t)
	env.register(t, env.member, http.StatusOK)
	env.setKind(t, machineKindSelfHosted)
	memberRun := env.runtime(t)
	memberAgent := dbfx.Agent(t, "Agent on member-run machine", memberRun.ID, testutil.Cols{
		"workspace_id": env.workspaceID, "owner_id": env.member, "runtime_mode": "local",
	})

	// The member's register adopt, run right before the revocation opens its
	// transaction.
	h := *testHandler
	h.TxStarter = beforeFirstTxStarter{inner: testHandler.TxStarter, once: &sync.Once{}, fn: func() {
		if err := testHandler.Queries.AdoptSelfHostedMachineRuntimes(context.Background(), db.AdoptSelfHostedMachineRuntimesParams{
			TransportOwnerID: parseUUID(env.member),
			ServiceAccountID: parseUUID(svc.Account.UserID),
			WorkspaceID:      parseUUID(env.workspaceID),
			DaemonID:         strToText(env.daemonID),
		}); err != nil {
			t.Errorf("concurrent adopt: %v", err)
		}
	}}
	req := withURLParams(newRequestAs(env.admin, http.MethodDelete, "/api/workspaces/"+env.workspaceID+"/service-account",
		map[string]any{"confirm": true}), "id", env.workspaceID)
	testutil.Call(t, h.DisableWorkspaceServiceAccount, req).Want(http.StatusNoContent)

	if n := dbfx.Count(t, `SELECT count(*) FROM agent WHERE id = $1 AND archived_at IS NULL`, memberAgent); n != 1 {
		t.Fatal("agent on a member-run machine was archived")
	}
	if s := env.runtime(t); uuidToString(s.Owner) != env.member || s.Transport.Valid {
		t.Fatalf("member-run runtime after disable: %+v", s)
	}
}
