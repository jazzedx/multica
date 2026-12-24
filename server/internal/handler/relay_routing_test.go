package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestRelayRouteAdministration(t *testing.T) {
	ws := dbfx.Workspace(t, "Routing", "routing-"+uuid.NewString())
	other := dbfx.Workspace(t, "Other", "routing-"+uuid.NewString())
	dbfx.Member(t, ws, testUserID, "admin")
	member := dbfx.User(t, "Reader", "reader-"+uuid.NewString()+"@example.test")
	dbfx.Member(t, ws, member, "member")
	station := func(workspace string) string {
		return dbfx.Insert(t, "workspace_relay", testutil.Cols{"workspace_id": workspace, "id": uuid.NewString(), "name": "test", "credential_hash": "fixture", "platform": "linux", "last_seen_at": testutil.Raw("now()"), "session_id": uuid.NewString()})
	}
	a, b, foreign := station(ws), station(ws), station(other)
	resource := dbfx.Insert(t, "vcs_connection", testutil.Cols{"workspace_id": ws, "relay_id": a, "provider": "gitlab", "instance_url": "https://code.example.test", "auth_mode": "personal", "access_token_encrypted": "", "board_token_encrypted": "fixture", "webhook_secret_encrypted": "fixture", "account_login": "", "connected_by_id": testUserID})
	h := &Handler{relayMonitor: &relayMonitor{}, DB: testPool, TxStarter: testPool, Queries: testHandler.Queries}
	dbfx.Cleanup(t, "DELETE FROM workspace_relay_pool WHERE workspace_id=$1", ws)
	setPool := func(primary string, backups ...string) {
		t.Helper()
		params := db.UpsertWorkspaceRelayPoolParams{WorkspaceID: parseUUID(ws), PrimaryRelayID: parseUUID(primary)}
		for _, id := range backups {
			params.BackupRelayIds = append(params.BackupRelayIds, parseUUID(id))
		}
		if _, err := h.Queries.UpsertWorkspaceRelayPool(t.Context(), params); err != nil {
			t.Fatal(err)
		}
	}
	mux := chi.NewRouter()
	mux.Handle("/workspaces/{id}/relay-routing", http.HandlerFunc(h.RelayRouting))
	call := func(user, method string, input any, want int) routeView {
		t.Helper()
		req := newRequest(method, "/workspaces/"+ws+"/relay-routing", input)
		req.TLS = httptest.NewRequest("GET", "https://example.test/", nil).TLS
		req.Header.Set("X-User-ID", user)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s: want %d got %d: %s", method, want, w.Code, w.Body.String())
		}
		if method == "GET" && want == 200 {
			var got struct {
				Resources []routeView `json:"resources"`
			}
			if json.Unmarshal(w.Body.Bytes(), &got) != nil || len(got.Resources) != 1 {
				t.Fatalf("unexpected inventory %s", w.Body.String())
			}
			return got.Resources[0]
		}
		return routeView{}
	}
	call(member, "GET", nil, 403)
	call(member, "PUT", nil, 403)
	current := call(testUserID, "GET", nil, 200)
	if current.Primary != a || current.Resource != resource || len(current.Fallbacks) > 0 || current.Revision == "" {
		t.Fatal("existing station not pinned")
	}
	for _, ids := range [][]string{{foreign}, {b, b}, {a}, nil} {
		input := current.routeSettings
		input.Fallbacks = ids
		call(testUserID, "PUT", input, 400)
	}
	input := current.routeSettings
	input.Fallbacks = []string{b}
	call(testUserID, "PUT", input, 200)
	call(testUserID, "PUT", input, 409)
	active := call(testUserID, "GET", nil, 200)
	if !slices.Equal(active.Fallbacks, input.Fallbacks) || len(active.Health) != 2 {
		t.Fatal("backup not saved")
	}
	setPool(a, b)
	refs, err := h.Queries.CountWorkspaceRelayReferences(t.Context(), db.CountWorkspaceRelayReferencesParams{WorkspaceID: parseUUID(ws), RelayID: parseUUID(b)})
	if err != nil || refs.Git != 1 {
		t.Fatal("backup not protected from record deletion", err)
	}
	host, err := h.Queries.GetVCSConnectionByID(t.Context(), parseUUID(resource))
	if err != nil {
		t.Fatal(err)
	}
	r := relayRoute{Workspace: ws, Kind: "vcs", Resource: resource, Primary: a, ReadOnly: true, UpdatedAt: host.UpdatedAt.Time}
	// Promotions reorder existing stations, without creating a new grant
	// or discarding the original identity. Pinned callers can still use it.
	swap := func(view routeView, target string) any {
		return struct {
			routeSettings
			Promote string `json:"promote_id"`
		}{view.routeSettings, target}
	}
	refresh := func() routeView {
		t.Helper()
		live, err := h.Queries.GetVCSConnectionByID(t.Context(), parseUUID(resource))
		if err != nil || live.RelayID.String() != a || !slices.Equal(live.RelayFallbackIds, host.RelayFallbackIds) {
			t.Fatal("changed the original grant", err)
		}
		r.UpdatedAt = live.UpdatedAt.Time
		return call(testUserID, "GET", nil, 200)
	}
	checkUse := func(want string, status int) {
		t.Helper()
		got := ""
		res, err := h.dispatchRouted(t.Context(), r, func(_ context.Context, id string) (*http.Response, error) {
			got = id
			return &http.Response{StatusCode: status, Body: http.NoBody}, nil
		})
		if err != nil || res.StatusCode != status || got != want {
			t.Fatalf("expected %s, got %s: %v", want, got, err)
		}
		res.Body.Close()
	}
	if active.LastUsed != nil {
		t.Fatal("untried primary shown as used")
	}
	checkUse(a, 200)
	active = refresh()
	if active.LastUsed == nil || active.LastUsed.ID != a || active.LastUsed.At.IsZero() || active.LastSwitch != nil {
		t.Fatal("first use incorrectly reported")
	}
	call(member, "PUT", swap(active, b), 403)
	call(testUserID, "PUT", swap(active, foreign), 400)
	call(testUserID, "PUT", swap(active, a), 400)
	pause := func(paused bool) {
		dbfx.Exec(t, "UPDATE workspace_relay SET paused=$2 WHERE id=$1", b, paused)
	}
	pause(true)
	call(testUserID, "PUT", swap(active, b), 400)
	pause(false)
	call(testUserID, "PUT", swap(active, b), 200)
	call(testUserID, "PUT", swap(active, b), 409)
	promoted := refresh()
	if promoted.Primary != b || promoted.Bound != a || !slices.Equal(promoted.Fallbacks, []string{a}) || promoted.LastUsed == nil || *promoted.LastUsed != *active.LastUsed {
		t.Fatalf("promotion corrupted bindings or history: %+v", promoted)
	}
	setPool(b, a)
	invalid := promoted.routeSettings
	invalid.Fallbacks = []string{}
	call(testUserID, "PUT", invalid, 400)
	invalid.Fallbacks = []string{a, a}
	call(testUserID, "PUT", invalid, 400)
	checkUse(b, 200)

	if used := refresh().LastUsed; used == nil || used.ID != b {
		t.Fatal("promotion did not route to backup")
	}
	pause(true)
	if refresh().Health[0].Status != "paused" {
		t.Fatal("missing pause")
	}
	usedBefore := refresh().LastUsed
	checkUse(a, 403)
	if used := refresh().LastUsed; used == nil || *used != *usedBefore {
		t.Fatal("denial incorrectly recorded as use")
	}
	checkUse(a, 200)
	r.Allowed = func(id string) bool { return id == a }
	pause(false)
	checkUse(a, 200)
	r.Allowed = nil
	call(testUserID, "PUT", swap(promoted, a), 200)
	active = refresh()
	if active.Primary != a || active.Bound != "" || !slices.Equal(active.Fallbacks, []string{b}) {
		t.Fatal("failed to restore original primary")
	}
	setPool(a, b)
	// A transport failure on an online station must switch over on this read.
	var attempts []string
	send := func(ctx context.Context, id string) (*http.Response, error) {
		attempts = append(attempts, id)
		if id == a {
			return &http.Response{StatusCode: 502, Body: http.NoBody}, nil
		}
		return &http.Response{StatusCode: 200, Body: http.NoBody}, nil
	}
	res, err := h.dispatchRouted(t.Context(), r, send)
	if err != nil || res.StatusCode != 200 || !slices.Equal(attempts, []string{a, b}) {
		t.Fatalf("read: %v %v", attempts, err)
	}
	res.Body.Close()
	active = call(testUserID, "GET", nil, 200)
	if active.LastSwitch == nil || active.LastSwitch.From != a || active.LastSwitch.To != b || active.Health[0].Status != "unavailable" || active.Health[1].Status != "healthy" {
		t.Fatalf("missing health: %+v", active)
	}
	attempts = nil
	res, err = h.dispatchRouted(t.Context(), r, send)
	if err != nil || !slices.Equal(attempts, []string{b}) {
		t.Fatal("failed path not cooled down", attempts, err)
	}
	res.Body.Close()

	// Changing the policy while a request is outstanding fences its retry.
	h2 := &Handler{DB: testPool, Queries: testHandler.Queries}
	attempts = nil
	_, err = h2.dispatchRouted(t.Context(), r, func(ctx context.Context, id string) (*http.Response, error) {
		attempts = append(attempts, id)
		active.Fallbacks = []string{}
		call(testUserID, "PUT", active.routeSettings, 200)
		if _, err := testPool.Exec(ctx, `UPDATE workspace_relay_pool SET backup_relay_ids='{}' WHERE workspace_id=$1`, ws); err != nil {
			t.Error(err)
		}
		return nil, relay.ErrOffline
	})
	if !errors.Is(err, relay.ErrOffline) || len(attempts) != 1 {
		t.Fatalf("stale grant: %v %v", attempts, err)
	}
	active = call(testUserID, "GET", nil, 200)
	if active.LastSwitch != nil || len(active.Fallbacks) != 0 {
		t.Fatal("old configuration survived")
	}
	active.Fallbacks = []string{b}
	call(testUserID, "PUT", active.routeSettings, 200)
	setPool(a, b)
	host, err = h.Queries.GetVCSConnectionByID(t.Context(), parseUUID(resource))
	if err != nil {
		t.Fatal(err)
	}
	r.UpdatedAt = host.UpdatedAt.Time
	for _, status := range []int{400, 401, 403, 404, 409, 422, 429, 500, 501, 502, 503, 504} {
		r.ReadOnly = status < 502
		attempts = nil
		res, err = h.dispatchRouted(t.Context(), r, func(ctx context.Context, id string) (*http.Response, error) {
			attempts = append(attempts, id)
			return &http.Response{StatusCode: status, Body: http.NoBody}, nil
		})
		if err != nil || res.StatusCode != status || len(attempts) != 1 {
			t.Fatalf("replayed %d: %v %v", status, attempts, err)
		}
		res.Body.Close()
	}
	if _, err := testPool.Exec(t.Context(), "UPDATE workspace_relay SET session_id=NULL WHERE workspace_id=$1 AND id=$2", ws, a); err != nil {
		t.Fatal(err)
	}
	attempts = nil
	res, err = h.dispatchRouted(t.Context(), r, send)
	if err != nil || !slices.Equal(attempts, []string{b}) {
		t.Fatal("offline primary", attempts, err)
	}
	res.Body.Close()
	r.Allowed = func(id string) bool { return id == a }
	if _, err := h.dispatchRouted(t.Context(), r, send); !errors.Is(err, relay.ErrOffline) {
		t.Fatal("credential escaped primary", err)
	}
	r.Allowed = nil
	if _, err := h.Queries.RevokeWorkspaceRelay(t.Context(), db.RevokeWorkspaceRelayParams{ID: parseUUID(a), WorkspaceID: parseUUID(ws)}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.dispatchRouted(t.Context(), r, send); !errors.Is(err, relay.ErrOffline) {
		t.Fatal("revocation failed", err)
	}
}

func TestRelayPoolRoutesWithoutSavedPool(t *testing.T) {
	ws := dbfx.Workspace(t, "Routing pool", "routing-pool-"+uuid.NewString())
	station := func(name string) string {
		return dbfx.Insert(t, "workspace_relay", testutil.Cols{"workspace_id": ws, "id": uuid.NewString(), "name": name, "credential_hash": "fixture", "platform": "linux", "last_seen_at": testutil.Raw("now()"), "session_id": uuid.NewString()})
	}
	bound, other := station("bound"), station("other")
	resource := dbfx.Insert(t, "vcs_connection", testutil.Cols{"workspace_id": ws, "relay_id": bound, "connection_mode": "relay", "provider": "gitlab", "instance_url": "https://code.example.test", "auth_mode": "personal", "access_token_encrypted": "", "board_token_encrypted": "fixture", "webhook_secret_encrypted": "fixture", "account_login": "", "connected_by_id": testUserID})
	// A legacy per-resource backup must not bypass the workspace pool.
	dbfx.Exec(t, "UPDATE vcs_connection SET relay_fallback_ids=ARRAY[$3::uuid] WHERE workspace_id=$1 AND id=$2", ws, resource, other)
	dbfx.Cleanup(t, "DELETE FROM workspace_relay_pool WHERE workspace_id=$1", ws)
	h := &Handler{DB: testPool, Queries: testHandler.Queries}
	r := &relayRoute{Workspace: ws, Kind: "vcs", Resource: resource, Primary: bound, ReadOnly: true}
	ids, err := h.onlineRelays(t.Context(), *r)
	if err != nil || !slices.Equal(ids, []string{bound}) {
		t.Fatalf("single-station pool: %v %v", ids, err)
	}
	if _, err := h.Queries.UpsertWorkspaceRelayPool(t.Context(), db.UpsertWorkspaceRelayPoolParams{
		WorkspaceID: parseUUID(ws), PrimaryRelayID: parseUUID(other), BackupRelayIds: []pgtype.UUID{parseUUID(bound)},
	}); err != nil {
		t.Fatal(err)
	}
	ids, err = h.onlineRelays(t.Context(), *r)
	if err != nil || !slices.Equal(ids, []string{other, bound}) {
		t.Fatalf("saved pool order: %v %v", ids, err)
	}
	dbfx.Exec(t, "UPDATE workspace_relay SET paused=true WHERE workspace_id=$1 AND id=$2", ws, other)
	ids, err = h.onlineRelays(t.Context(), *r)
	if err != nil || !slices.Equal(ids, []string{bound}) {
		t.Fatalf("paused primary: %v %v", ids, err)
	}
	dbfx.Exec(t, "UPDATE workspace_relay SET paused=false WHERE workspace_id=$1 AND id=$2", ws, other)
	if _, err := h.Queries.RevokeWorkspaceRelay(t.Context(), db.RevokeWorkspaceRelayParams{ID: parseUUID(bound), WorkspaceID: parseUUID(ws)}); err != nil {
		t.Fatal(err)
	}
	if ids, err = h.onlineRelays(t.Context(), *r); err != nil || len(ids) != 0 {
		t.Fatalf("revoked bound station: %v %v", ids, err)
	}
}

func TestRelayRouteHealthIsolationAndRecovery(t *testing.T) {
	monitor := &relayMonitor{}
	r := relayRoute{Workspace: "one", Kind: "mcp", Resource: "service", Primary: "a", ReadOnly: true}
	ids := []string{"a", "b"}
	now := time.Now()
	if monitor.begin(r, ids, now) != "a" || monitor.begin(r, ids, now) != "b" {
		t.Fatal("idle route not preferred")
	}
	monitor.finish(t.Context(), r, "a", now, true, false)
	monitor.finish(t.Context(), r, "b", now, false, true)
	for _, other := range []relayRoute{{Workspace: "two", Kind: "mcp", Resource: "service"}, {Workspace: "one", Kind: "mcp", Resource: "other"}} {
		if monitor.begin(other, ids, now) != "a" {
			t.Fatal("unrelated route affected")
		}
	}
	later := now.Add(2 * relayRetryDelay)
	r.ReadOnly = false
	if monitor.begin(r, ids, later) != "b" {
		t.Fatal("write used as recovery probe")
	}
	r.ReadOnly = true
	if monitor.begin(r, ids, later) != "a" {
		t.Fatal("no recovery attempt")
	}
	monitor.finish(t.Context(), r, "a", time.Now(), false, true)
	health, change, last := monitor.snapshot(r, ids, nil)
	if last == nil || last.ID != "a" || change == nil || change.To != "a" || health[0].Status != "healthy" {
		t.Fatal("route failed to recover")
	}
}

func TestRelayAttemptTimeoutDoesNotOverrideDenial(t *testing.T) {
	for _, denied := range []bool{true, false} {
		ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
		res, err := relayAttempt(ctx, "station", true, func(child context.Context, station string) (*http.Response, error) {
			<-child.Done()
			if denied {
				return &http.Response{StatusCode: http.StatusForbidden, Body: http.NoBody}, nil
			}
			return nil, child.Err()
		})
		cancel()
		if denied {
			if err != nil || res.StatusCode != http.StatusForbidden || relayTransportFailure(res, err) {
				t.Fatalf("late denial changed to %v", err)
			}
			res.Body.Close()
		} else if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("missing transport timeout: %v", err)
		}
	}
}
