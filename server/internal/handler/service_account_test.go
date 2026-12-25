package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type serviceAccountTestEnv struct {
	workspaceID string
	admin       string
	member      string
	router      http.Handler
}

func newServiceAccountTestEnv(t *testing.T) serviceAccountTestEnv {
	t.Helper()
	if testHandler == nil {
		t.Skip("database not available")
	}
	suffix := uuid.NewString()[:8]
	ws := dbfx.Workspace(t, "Service account tests", "handler-tests-svc-"+suffix)
	// Runs after the fixture rows above are gone (cleanups are LIFO), so it
	// also catches an account a test left enabled.
	t.Cleanup(func() { cleanupServiceAccountFixture(t, ws) })
	dbfx.Member(t, ws, testUserID, "owner")
	admin := dbfx.User(t, "Service admin", "svc-admin-"+suffix+"@multica.test")
	dbfx.Member(t, ws, admin, "admin")
	member := dbfx.User(t, "Service member", "svc-member-"+suffix+"@multica.test")
	dbfx.Member(t, ws, member, "member")

	router := chi.NewRouter()
	router.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Group(func(r chi.Router) {
			r.Use(middleware.RequireWorkspaceMemberFromURL(testHandler.Queries, "id"))
			r.Get("/members", testHandler.ListMembersWithUser)
			r.Post("/leave", testHandler.LeaveWorkspace)
		})
		r.Group(func(r chi.Router) {
			r.Use(middleware.RequireWorkspaceRoleFromURL(testHandler.Queries, "id", "owner", "admin"))
			r.Patch("/members/{memberId}", testHandler.UpdateMember)
			r.Delete("/members/{memberId}", testHandler.DeleteMember)
			testHandler.RegisterServiceAccountRoutes(r)
		})
	})
	return serviceAccountTestEnv{workspaceID: ws, admin: admin, member: member, router: router}
}

func cleanupServiceAccountFixture(t *testing.T, ws string) {
	t.Helper()
	ctx := context.Background()
	rows, err := testPool.Query(ctx, `SELECT id FROM "user" WHERE kind = 'service' AND (email = $1 OR id IN (SELECT user_id FROM workspace_service_account WHERE workspace_id = $2) OR id IN (SELECT user_id FROM member WHERE workspace_id = $2))`,
		"svc-"+ws+"@"+serviceAccountEmailDomain, ws)
	if err != nil {
		t.Errorf("cleanup: %v", err)
		return
	}
	var ids []pgtype.UUID
	for rows.Next() {
		var id pgtype.UUID
		if err := rows.Scan(&id); err == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()
	// Tombstoned accounts from a disable keep their row; find them by the
	// setting history the test left in personal_access_token/daemon tables.
	for _, stmt := range []string{
		`DELETE FROM workspace_service_account WHERE workspace_id = $1`,
		`DELETE FROM member WHERE workspace_id = $1`,
		`DELETE FROM agent_runtime WHERE workspace_id = $1`,
	} {
		if _, err := testPool.Exec(ctx, stmt, ws); err != nil {
			t.Errorf("cleanup %q: %v", stmt, err)
		}
	}
	for _, id := range ids {
		for _, stmt := range []string{
			`DELETE FROM personal_access_token WHERE user_id = $1`,
			`DELETE FROM daemon_credential WHERE user_id = $1`,
			`DELETE FROM "user" WHERE id = $1`,
		} {
			if _, err := testPool.Exec(ctx, stmt, id); err != nil {
				t.Errorf("cleanup %q: %v", stmt, err)
			}
		}
	}
}

func (e serviceAccountTestEnv) do(t *testing.T, userID, method, path string, body any, want int) []byte {
	t.Helper()
	req := newRequest(method, "/api/workspaces/"+e.workspaceID+path, body)
	req.Header.Set("X-User-ID", userID)
	req.Header.Set("X-Workspace-ID", e.workspaceID)
	w := httptest.NewRecorder()
	e.router.ServeHTTP(w, req)
	if w.Code != want {
		t.Fatalf("%s %s as %s: got %d want %d: %s", method, path, userID, w.Code, want, w.Body.String())
	}
	return w.Body.Bytes()
}

func (e serviceAccountTestEnv) enable(t *testing.T) workspaceServiceAccountResponse {
	t.Helper()
	var out workspaceServiceAccountResponse
	if err := json.Unmarshal(e.do(t, e.admin, http.MethodPut, "/service-account", nil, http.StatusCreated), &out); err != nil {
		t.Fatal(err)
	}
	if !out.Enabled || out.Account == nil {
		t.Fatalf("enable response: %+v", out)
	}
	return out
}

func TestEnableWorkspaceServiceAccount(t *testing.T) {
	env := newServiceAccountTestEnv(t)

	// Plain members cannot turn it on, and nothing is created.
	env.do(t, env.member, http.MethodPut, "/service-account", nil, http.StatusForbidden)
	var state workspaceServiceAccountResponse
	if err := json.Unmarshal(env.do(t, env.admin, http.MethodGet, "/service-account", nil, http.StatusOK), &state); err != nil {
		t.Fatal(err)
	}
	if state.Enabled || state.Account != nil {
		t.Fatalf("fresh workspace: %+v", state)
	}

	out := env.enable(t)
	if out.Account.Email != serviceAccountEmail(parseUUID(env.workspaceID)) || out.Account.Name != "Self-hosted cloud · Service account tests" {
		t.Fatalf("account: %+v", out.Account)
	}
	if out.Impact == nil || *out.Impact != (serviceAccountImpactResponse{}) {
		t.Fatalf("impact of a fresh account: %+v", out.Impact)
	}

	var kind, role string
	var onboarded bool
	dbfx.QueryRow(t, `SELECT u.kind, m.role, u.onboarded_at IS NOT NULL FROM "user" u JOIN member m ON m.user_id = u.id
		WHERE u.id = $1 AND m.workspace_id = $2`, out.Account.UserID, env.workspaceID).Scan(&kind, &role, &onboarded)
	if kind != userKindService || role != serviceAccountRole || !onboarded {
		t.Fatalf("account row: kind=%s role=%s onboarded=%v", kind, role, onboarded)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM user_password WHERE user_id = $1`, out.Account.UserID); n != 0 {
		t.Fatal("service account got a password row")
	}

	// Enabling again changes nothing.
	env.do(t, env.admin, http.MethodPut, "/service-account", nil, http.StatusOK)
	if n := dbfx.Count(t, `SELECT count(*) FROM member m JOIN "user" u ON u.id = m.user_id WHERE m.workspace_id = $1 AND u.kind = 'service'`, env.workspaceID); n != 1 {
		t.Fatalf("service members after a second enable: %d", n)
	}

	// The member list marks the account.
	var members []MemberWithUserResponse
	if err := json.Unmarshal(env.do(t, env.member, http.MethodGet, "/members", nil, http.StatusOK), &members); err != nil {
		t.Fatal(err)
	}
	kinds := map[string]string{}
	for _, m := range members {
		kinds[m.UserID] = m.Kind
	}
	if kinds[out.Account.UserID] != userKindService || kinds[env.member] != userKindHuman {
		t.Fatalf("member kinds: %v", kinds)
	}
}

func TestEnableWorkspaceServiceAccountConcurrently(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	var wg sync.WaitGroup
	codes := make([]int, 6)
	for i := range codes {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			req := newRequest(http.MethodPut, "/api/workspaces/"+env.workspaceID+"/service-account", nil)
			req.Header.Set("X-User-ID", env.admin)
			req.Header.Set("X-Workspace-ID", env.workspaceID)
			w := httptest.NewRecorder()
			env.router.ServeHTTP(w, req)
			codes[i] = w.Code
		}(i)
	}
	wg.Wait()
	created := 0
	for _, code := range codes {
		switch code {
		case http.StatusCreated:
			created++
		case http.StatusOK:
		default:
			t.Fatalf("concurrent enable answered %d", code)
		}
	}
	if created != 1 {
		t.Fatalf("%d enables created an account, want 1", created)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM "user" WHERE email = $1`, serviceAccountEmail(parseUUID(env.workspaceID))); n != 1 {
		t.Fatalf("service users: %d", n)
	}
}

func TestServiceAccountMemberManagementConflicts(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	out := env.enable(t)
	var memberID string
	dbfx.QueryRow(t, `SELECT id FROM member WHERE workspace_id = $1 AND user_id = $2`, env.workspaceID, out.Account.UserID).Scan(&memberID)

	env.do(t, testUserID, http.MethodPatch, "/members/"+memberID, map[string]any{"role": "admin"}, http.StatusConflict)
	env.do(t, testUserID, http.MethodDelete, "/members/"+memberID, nil, http.StatusConflict)
	env.do(t, out.Account.UserID, http.MethodPost, "/leave", nil, http.StatusConflict)
	var role string
	dbfx.QueryRow(t, `SELECT role FROM member WHERE id = $1`, memberID).Scan(&role)
	if role != serviceAccountRole {
		t.Fatalf("role changed to %s", role)
	}
}

func TestServiceAccountBootstrapTokenAndDaemonCredentials(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	env.do(t, env.admin, http.MethodPost, "/service-account/bootstrap-token", nil, http.StatusNotFound)
	out := env.enable(t)

	env.do(t, env.member, http.MethodPost, "/service-account/bootstrap-token", nil, http.StatusForbidden)
	var tok serviceAccountBootstrapTokenResponse
	if err := json.Unmarshal(env.do(t, env.admin, http.MethodPost, "/service-account/bootstrap-token", nil, http.StatusCreated), &tok); err != nil {
		t.Fatal(err)
	}
	pat, err := testHandler.Queries.GetPersonalAccessTokenByHash(context.Background(), auth.HashToken(tok.Token))
	if err != nil {
		t.Fatalf("bootstrap token not stored: %v", err)
	}
	if uuidToString(pat.UserID) != out.Account.UserID || uuidToString(pat.WorkspaceID) != env.workspaceID {
		t.Fatalf("token bound to %s / %s", uuidToString(pat.UserID), uuidToString(pat.WorkspaceID))
	}
	if ttl := time.Until(pat.ExpiresAt.Time); !pat.ExpiresAt.Valid || ttl > serviceAccountBootstrapTTL || ttl < serviceAccountBootstrapTTL-time.Minute {
		t.Fatalf("token expiry %v", pat.ExpiresAt)
	}

	// Daemon credentials of the account are listed and revocable; another
	// user's credential is not reachable through this route.
	credential := dbfx.Insert(t, "daemon_credential", testutil.Cols{
		"user_id": out.Account.UserID, "daemon_id": "svc-daemon", "profile": "self-hosted", "token_hash": "svc-hash-" + uuid.NewString(),
	})
	foreign := dbfx.Insert(t, "daemon_credential", testutil.Cols{
		"user_id": env.member, "daemon_id": "member-daemon", "profile": "", "token_hash": "member-hash-" + uuid.NewString(),
	})
	var creds []DaemonCredentialResponse
	if err := json.Unmarshal(env.do(t, env.admin, http.MethodGet, "/service-account/daemon-credentials", nil, http.StatusOK), &creds); err != nil {
		t.Fatal(err)
	}
	if len(creds) != 1 || creds[0].ID != credential || creds[0].Profile != "self-hosted" {
		t.Fatalf("credentials: %+v", creds)
	}
	env.do(t, env.member, http.MethodDelete, "/service-account/daemon-credentials/"+credential, nil, http.StatusForbidden)
	env.do(t, env.admin, http.MethodDelete, "/service-account/daemon-credentials/"+foreign, nil, http.StatusNoContent)
	if n := dbfx.Count(t, `SELECT count(*) FROM daemon_credential WHERE id = $1`, foreign); n != 1 {
		t.Fatal("revoked another user's daemon credential")
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM personal_access_token WHERE user_id = $1`, out.Account.UserID); n != 1 {
		t.Fatalf("a refused revoke touched the login tokens: %d left", n)
	}
	env.do(t, env.admin, http.MethodDelete, "/service-account/daemon-credentials/"+credential, nil, http.StatusNoContent)
	if n := dbfx.Count(t, `SELECT count(*) FROM daemon_credential WHERE id = $1`, credential); n != 0 {
		t.Fatal("daemon credential survived revoke")
	}
	// The daemon keeps its login token; it must not trade it for a new
	// credential after the revoke.
	if n := dbfx.Count(t, `SELECT count(*) FROM personal_access_token WHERE user_id = $1`, out.Account.UserID); n != 0 {
		t.Fatalf("%d login tokens survived the revoke", n)
	}
}

func TestServiceAccountRevokeInvalidatesTokenCache(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	out := env.enable(t)
	cache := auth.NewPATCache(newRedisTestClient(t))
	prev := testHandler.PATCache
	testHandler.PATCache = cache
	t.Cleanup(func() { testHandler.PATCache = prev })

	hash := "svc-cached-" + uuid.NewString()
	credential := dbfx.Insert(t, "daemon_credential", testutil.Cols{
		"user_id": out.Account.UserID, "daemon_id": "svc-daemon", "profile": "", "token_hash": hash,
	})
	ctx := context.Background()
	cache.Set(ctx, hash, out.Account.UserID, time.Minute)
	env.do(t, env.admin, http.MethodDelete, "/service-account/daemon-credentials/"+credential, nil, http.StatusNoContent)
	if _, ok := cache.Get(ctx, hash); ok {
		t.Fatal("revoked daemon credential still cached")
	}
}

func TestDisableWorkspaceServiceAccount(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	out := env.enable(t)
	svc := out.Account.UserID

	rt := dbfx.Runtime(t, "Service runtime", testutil.Cols{
		"workspace_id": env.workspaceID, "daemon_id": "svc-daemon-" + uuid.NewString()[:8],
		"runtime_mode": "local", "owner_id": svc, "visibility": "public",
	})
	agent := dbfx.Agent(t, "Service agent", rt, testutil.Cols{"workspace_id": env.workspaceID, "owner_id": env.member})
	task := dbfx.Task(t, agent, testutil.Cols{"runtime_id": rt, "status": "queued"})
	var tok serviceAccountBootstrapTokenResponse
	if err := json.Unmarshal(env.do(t, env.admin, http.MethodPost, "/service-account/bootstrap-token", nil, http.StatusCreated), &tok); err != nil {
		t.Fatal(err)
	}
	dbfx.Insert(t, "daemon_credential", testutil.Cols{
		"user_id": svc, "daemon_id": "svc-daemon", "profile": "", "token_hash": "svc-disable-" + uuid.NewString(),
	})

	// The machine is inferred as self-hosted while the account owns it.
	for _, r := range listRuntimesAs(t, machineTestEnv{workspaceID: env.workspaceID}, env.admin) {
		if r.ID == rt && (r.Machine == nil || r.Machine.Kind != machineKindSelfHosted || r.Machine.KindSource != machineKindSourceServiceAccount) {
			t.Fatalf("service runtime machine: %+v", r.Machine)
		}
	}

	// Without confirmation nothing changes and the impact comes back.
	var conflict struct {
		Code   string                       `json:"code"`
		Impact serviceAccountImpactResponse `json:"impact"`
	}
	if err := json.Unmarshal(env.do(t, env.admin, http.MethodDelete, "/service-account", nil, http.StatusConflict), &conflict); err != nil {
		t.Fatal(err)
	}
	if conflict.Code != "confirmation_required" || conflict.Impact != (serviceAccountImpactResponse{Runtimes: 1, Agents: 1, DaemonCredentials: 1}) {
		t.Fatalf("unconfirmed disable: %+v", conflict)
	}
	env.do(t, env.member, http.MethodDelete, "/service-account", map[string]any{"confirm": true}, http.StatusForbidden)
	if n := dbfx.Count(t, `SELECT count(*) FROM workspace_service_account WHERE workspace_id = $1`, env.workspaceID); n != 1 {
		t.Fatal("disable without confirmation removed the setting")
	}

	env.do(t, env.admin, http.MethodDelete, "/service-account", map[string]any{"confirm": true}, http.StatusNoContent)

	checks := map[string]int{
		`SELECT count(*) FROM workspace_service_account WHERE workspace_id = $1`:                                            0,
		`SELECT count(*) FROM member WHERE workspace_id = $1 AND user_id = '` + svc + `'`:                                   0,
		`SELECT count(*) FROM agent WHERE workspace_id = $1 AND id = '` + agent + `' AND archived_at IS NOT NULL`:           1,
		`SELECT count(*) FROM agent_task_queue WHERE id = '` + task + `' AND status = 'cancelled' AND $1::uuid IS NOT NULL`: 1,
	}
	for query, want := range checks {
		if n := dbfx.Count(t, query, env.workspaceID); n != want {
			t.Errorf("%s: got %d want %d", query, n, want)
		}
	}
	for _, query := range []string{
		`SELECT count(*) FROM personal_access_token WHERE user_id = $1`,
		`SELECT count(*) FROM daemon_credential WHERE user_id = $1`,
		`SELECT count(*) FROM "user" WHERE id = $1 AND deleted_at IS NULL`,
	} {
		if n := dbfx.Count(t, query, svc); n != 0 {
			t.Errorf("%s: %d left", query, n)
		}
	}

	// Disabling again is a no-op, and enabling afterwards creates a new
	// account at the same address.
	env.do(t, env.admin, http.MethodDelete, "/service-account", map[string]any{"confirm": true}, http.StatusNoContent)
	again := env.enable(t)
	if again.Account.UserID == svc || again.Account.Email != out.Account.Email {
		t.Fatalf("re-enabled account: %+v", again.Account)
	}
	dbfx.Cleanup(t, `DELETE FROM "user" WHERE id = $1`, svc)
}

// Issuing a bootstrap token while the setting is being turned off must never
// leave a live token of a retired account. The issue holds the setting row
// FOR SHARE until its token commits; the retirement deletes that row before
// the tokens, so it waits and then deletes the new token too.
func TestServiceAccountBootstrapHoldsSettingAgainstDisable(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	out := env.enable(t)
	ctx := t.Context()

	// Play the issuing transaction by hand, paused after its lock.
	issuer, err := testPool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer issuer.Rollback(ctx)
	qi := testHandler.Queries.WithTx(issuer)
	row, err := qi.LockWorkspaceServiceAccount(ctx, parseUUID(env.workspaceID))
	if err != nil {
		t.Fatal(err)
	}

	done := make(chan int, 1)
	go func() {
		req := newRequest(http.MethodDelete, "/api/workspaces/"+env.workspaceID+"/service-account", map[string]any{"confirm": true})
		req.Header.Set("X-User-ID", env.admin)
		w := httptest.NewRecorder()
		env.router.ServeHTTP(w, req)
		done <- w.Code
	}()
	select {
	case code := <-done:
		t.Fatalf("disable finished (%d) while a token was being issued", code)
	case <-time.After(300 * time.Millisecond):
	}

	if _, err := qi.CreatePersonalAccessToken(ctx, db.CreatePersonalAccessTokenParams{
		UserID: row.UserID, Name: serviceAccountBootstrapTokenName, TokenHash: "svc-race-" + uuid.NewString(),
		TokenPrefix: "mul_race", ExpiresAt: pgtype.Timestamptz{Time: time.Now().Add(time.Hour), Valid: true},
		WorkspaceID: parseUUID(env.workspaceID), Source: "cli",
	}); err != nil {
		t.Fatal(err)
	}
	if err := issuer.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if code := <-done; code != http.StatusNoContent {
		t.Fatalf("disable answered %d", code)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM personal_access_token WHERE user_id = $1`, out.Account.UserID); n != 0 {
		t.Fatalf("%d tokens of the retired account survived", n)
	}
	dbfx.Cleanup(t, `DELETE FROM "user" WHERE id = $1`, out.Account.UserID)

	// Once the setting is gone, issuing finds nothing to issue for.
	env.do(t, env.admin, http.MethodPost, "/service-account/bootstrap-token", nil, http.StatusNotFound)
}

func TestDeleteWorkspaceRetiresServiceAccount(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	out := env.enable(t)
	dbfx.Cleanup(t, `DELETE FROM "user" WHERE id = $1`, out.Account.UserID)
	env.do(t, env.admin, http.MethodPost, "/service-account/bootstrap-token", nil, http.StatusCreated)

	// A daemon credential is not workspace-bound, so only the service-account
	// retirement can drop it from the token cache.
	cache := auth.NewPATCache(newRedisTestClient(t))
	prev := testHandler.PATCache
	testHandler.PATCache = cache
	t.Cleanup(func() { testHandler.PATCache = prev })
	hash := "svc-ws-delete-" + uuid.NewString()
	dbfx.Insert(t, "daemon_credential", testutil.Cols{
		"user_id": out.Account.UserID, "daemon_id": "svc-daemon", "profile": "", "token_hash": hash,
	})
	ctx := context.Background()
	cache.Set(ctx, hash, out.Account.UserID, time.Minute)

	req := newRequest(http.MethodDelete, "/api/workspaces/"+env.workspaceID, nil)
	req = withURLParam(req, "id", env.workspaceID)
	w := httptest.NewRecorder()
	testHandler.DeleteWorkspace(w, req)
	if w.Code != http.StatusNoContent {
		t.Fatalf("DeleteWorkspace: %d %s", w.Code, w.Body.String())
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM workspace_service_account WHERE workspace_id = $1`, env.workspaceID); n != 0 {
		t.Fatal("setting row survived workspace delete")
	}
	for _, query := range []string{
		`SELECT count(*) FROM personal_access_token WHERE user_id = $1`,
		`SELECT count(*) FROM "user" WHERE id = $1 AND deleted_at IS NULL`,
	} {
		if n := dbfx.Count(t, query, out.Account.UserID); n != 0 {
			t.Errorf("%s: %d left", query, n)
		}
	}
	if _, ok := cache.Get(ctx, hash); ok {
		t.Fatal("daemon credential of the retired account still cached")
	}
}
