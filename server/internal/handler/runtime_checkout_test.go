package handler

import (
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"net/http"
	"testing"
	"time"
)

func TestRuntimeCheckoutScope(t *testing.T) {
	eachRuntimeDirectoryStore(t, func(t *testing.T, b runtimeDirectoryBackend) {
		rt := db.AgentRuntime{ID: parseUUID(uuid.NewString()), WorkspaceID: parseUUID(uuid.NewString())}
		job := &RuntimeCheckout{WorkspaceID: rt.WorkspaceID, Repository: "group/app", Branch: "dev", UserID: parseUUID(uuid.NewString())}
		req, err := b.store.CreateCheckout(t.Context(), rt.ID.String(), "/work", job)
		if err != nil {
			t.Fatal(err)
		}
		if checkoutAllows(req, rt, "fetch", job.Repository) {
			t.Fatal("unclaimed request")
		}
		claimed := mustClaimDirectoryRequests(t, b.store, rt.ID.String())
		if len(claimed) != 1 || claimed[0].Checkout == nil || claimed[0].Checkout.UserID != job.UserID {
			t.Fatal("lost checkout binding")
		}
		req = mustGetDirectoryRequest(t, b.store, req.ID)
		other := rt
		other.ID = parseUUID(uuid.NewString())
		if !checkoutAllows(req, rt, "fetch", job.Repository) || !checkoutAllows(req, rt, "discover_fetch", job.Repository) || checkoutAllows(req, rt, "push", job.Repository) || checkoutAllows(req, rt, "fetch", "group/other") || checkoutAllows(req, other, "fetch", job.Repository) {
			t.Fatal("checkout access scope")
		}
		other = rt
		other.WorkspaceID = parseUUID(uuid.NewString())
		if checkoutAllows(req, other, "fetch", job.Repository) {
			t.Fatal("wrong workspace")
		}
		b.rewind(t, req.ID, func(r *RuntimeDirectoryRequest) { then := time.Now().Add(-time.Minute); r.ClaimedAt = &then })
		if mustGetDirectoryRequest(t, b.store, req.ID).Status != runtimeDirectoryRunning {
			t.Fatal("ended a long transfer early")
		}
		if _, err = b.store.Report(t.Context(), req.RuntimeID, req.ID, &RuntimeDirectoryListing{}, ""); err != nil {
			t.Fatal(err)
		}
		req = mustGetDirectoryRequest(t, b.store, req.ID)
		if req.Status != runtimeDirectoryFailed || checkoutAllows(req, rt, "fetch", job.Repository) {
			t.Fatal("legacy listing counted as a checkout or access outlived transfer")
		}
		if req.ErrorCode != runtimeDirectoryErrorMachineUpdateRequired {
			t.Fatalf("legacy listing error_code = %q, want %q", req.ErrorCode, runtimeDirectoryErrorMachineUpdateRequired)
		}
	})
}

func TestRuntimeCheckoutWebAndLegacyDaemon(t *testing.T) {
	if testPool == nil {
		t.Skip("database not available")
	}
	conn := dbfx.Insert(t, "vcs_connection", testutil.Cols{
		"workspace_id": testWorkspaceID, "provider": "gitlab", "instance_url": "https://" + uuid.NewString() + ".example.test:8443", "auth_mode": "personal", "access_token_encrypted": "", "webhook_secret_encrypted": "fixture", "account_login": "", "connected_by_id": testUserID,
	})
	rt := directoryRuntime(t, testutil.Cols{"runtime_mode": "local", "daemon_id": "group-test", "visibility": "public"})
	submit := func(user, repo, id string) *http.Request {
		return withURLParam(newRequestAs(user, http.MethodPost, "/", map[string]any{"connection_id": id, "repository": repo, "branch": "dev", "path": "/work"}), "runtimeId", rt)
	}
	for _, source := range []string{"task_token", "mcp"} {
		machine := submit(testUserID, "team/app", conn)
		machine.Header.Set("X-Actor-Source", source)
		testutil.Call(t, testHandler.InitiateRuntimeCheckout, machine).Want(http.StatusForbidden)
	}
	member := plainMember(t, "checkout-viewer")
	testutil.Call(t, testHandler.InitiateRuntimeCheckout, submit(member, "team/app", conn)).Want(http.StatusForbidden)
	testutil.Call(t, testHandler.InitiateRuntimeCheckout, submit(testUserID, "team/../app", conn)).Want(http.StatusBadRequest)
	testutil.Call(t, testHandler.InitiateRuntimeCheckout, submit(testUserID, "team/app", uuid.NewString())).Want(http.StatusNotFound)
	var job RuntimeDirectoryRequest
	testutil.Call(t, testHandler.InitiateRuntimeCheckout, submit(testUserID, "team/app", conn)).Want(http.StatusAccepted).JSON(&job)
	if job.Checkout == nil || job.Checkout.UserID.String() != testUserID {
		t.Fatal("missing requesting user")
	}
	get := withURLParams(newRequestAs(member, http.MethodGet, "/", nil), "runtimeId", rt, "requestId", job.ID)
	testutil.Call(t, testHandler.GetRuntimeDirectoryRequest, get).Want(http.StatusNotFound)
	var claimed claimRuntimeDirectoryResponse
	old := withURLParam(newOwnerDaemonRequest(http.MethodPost, "/", nil), "runtimeId", rt)
	testutil.Call(t, testHandler.ClaimRuntimeDirectoryRequests, old).Want(http.StatusOK).JSON(&claimed)
	ended := mustGetDirectoryRequest(t, testHandler.RuntimeDirectoryStore, job.ID)
	if len(claimed.Requests) != 0 || ended.Status != runtimeDirectoryFailed {
		t.Fatal("legacy daemon received a checkout")
	}
	if ended.ErrorCode != runtimeDirectoryErrorMachineUpdateRequired {
		t.Fatalf("legacy daemon error_code = %q, want %q", ended.ErrorCode, runtimeDirectoryErrorMachineUpdateRequired)
	}
}
