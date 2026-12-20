package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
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
	ID         string
	Owner      pgtype.UUID
	Transport  pgtype.UUID
	Visibility string
	SharedWith []pgtype.UUID
}

func (e selfHostedMachineEnv) runtime(t *testing.T) machineRuntimeState {
	t.Helper()
	var s machineRuntimeState
	dbfx.QueryRow(t, `SELECT id::text, owner_id, transport_owner_id, visibility, shared_with
		FROM agent_runtime WHERE workspace_id = $1 AND daemon_id = $2`, e.workspaceID, e.daemonID).
		Scan(&s.ID, &s.Owner, &s.Transport, &s.Visibility, &s.SharedWith)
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
