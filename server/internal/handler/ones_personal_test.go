package handler

import (
	"encoding/json"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/testutil"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOnesPersonalRequiresVerifiedOwner(t *testing.T) {
	for _, tc := range []struct {
		email, id string
		ok        bool
	}{{"ALICE@example.test", "a123", true}, {"bob@example.test", "b123", false}, {"", "a123", false}, {"alice@example.test", "x' OR 1", false}} {
		if onesIdentityMatches("alice@example.test", tc.email, tc.id) != tc.ok {
			t.Fatal("unexpected identity match")
		}
	}
	for _, method := range []string{"GET", "PUT", "DELETE", "POST"} {
		r := httptest.NewRequest(method, "https://example.test/", nil)
		r.Header.Set("Authorization", "Bearer fixture")
		w := httptest.NewRecorder()
		testHandler.PersonalOnesAuthorization(w, r)
		if w.Code != 403 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("browser session required")
		}
	}
}

func TestOnesPersonalVerification(t *testing.T) {
	for _, tc := range []struct {
		detail string
		ok     bool
	}{{`{"result":"SUCCESS","data":{"id":"i1","title":"hello"}}`, true}, {`{"result":"SUCCESS","data":{"id":"i2","title":"hello"}}`, false}, {`{"result":"FAILURE"}`, false}} {
		n := 0
		got, err := checkOnesIssue("user-1", func(name string, args map[string]string, out any) error {
			n++
			raw := `{"result":"grammar"}`
			switch name {
			case "get_onesql_grammar_help":
				if n != 1 {
					t.Fatal("missing grammar")
				}
			case "query_issues_by_onesql":
				if n != 2 || !strings.Contains(args["query"], "field004 = 'user-1'") || !strings.HasSuffix(args["query"], "LIMIT 1, 1") {
					t.Fatal("bad query")
				}
				raw = `{"data":[{"item":{"uuid":"i1","field001":"hello"}}]}`
			case "get_issue_details":
				if n != 3 || args["issueID"] != "i1" {
					t.Fatal("bad detail request")
				}
				raw = tc.detail
			default:
				t.Fatal("unexpected tool")
			}
			return json.Unmarshal([]byte(raw), out)
		})
		if n != 3 || got != tc.ok || (err == nil) != tc.ok {
			t.Fatal("incorrect work item verification")
		}
	}
}

func TestOnesPersonalBrowserBinding(t *testing.T) {
	ctx := t.Context()
	oldSessions, oldAccounts := testHandler.RelaySessions, testHandler.PoissonAccounts
	t.Cleanup(func() { testHandler.RelaySessions, testHandler.PoissonAccounts = oldSessions, oldAccounts })
	t.Setenv("APP_ENV", "production")
	t.Setenv("FRONTEND_ORIGIN", relayTestOrigin)
	t.Setenv("JWT_SECRET", strings.Repeat("s", 32))
	t.Setenv("SMTP_HOST", "smtp.example.test")
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", strings.Repeat("ab", 32))
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
	testHandler.RelaySessions = relay.NewSessions(testPool)
	store := poissonaccount.FromEnv(testPool, relayTestOrigin, relayTestOrigin)
	testHandler.PoissonAccounts = store
	u := dbfx.User(t, "Member", "ones-test@example.test")
	dbfx.Member(t, testWorkspaceID, u, "member")
	owner, err := testHandler.Queries.GetUser(ctx, parseUUID(u))
	if err != nil {
		t.Fatal(err)
	}
	if err = store.Set(ctx, u, "fixture", "fixture-secret"); err != nil {
		t.Fatal(err)
	}
	defer store.Delete(ctx, u)
	hash := auth.HashToken(uuid.NewString())
	station := dbfx.Insert(t, "workspace_relay", testutil.Cols{"id": uuid.NewString(), "workspace_id": testWorkspaceID, "name": "personal-test", "platform": "linux", "credential_hash": hash})
	adapter := dbfx.Insert(t, "workspace_mcp_server", testutil.Cols{"workspace_id": testWorkspaceID, "relay_id": station, "name": "personal-test", "config": `{"type":"relay-adapter","adapter":"ones"}`, "personal_auth": true})
	token, err := testHandler.issueJWT(owner, true)
	if err != nil {
		t.Fatal(err)
	}
	cookies := httptest.NewRecorder()
	if err = auth.SetAuthCookies(cookies, token); err != nil {
		t.Fatal(err)
	}
	send := func(method, id string, csrf bool) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, relayTestOrigin+"/?relay_id="+id, strings.NewReader(`{"token":"fixture-grant"}`))
		r.Header.Set("X-User-ID", u)
		for _, cookie := range cookies.Result().Cookies() {
			r.AddCookie(cookie)
			if csrf && cookie.Name == auth.SessionCSRFCookieName {
				r.Header.Set(auth.CSRFHeaderName, cookie.Value)
			}
		}
		w := httptest.NewRecorder()
		testHandler.PersonalOnesAuthorization(w, withURLParams(r, "id", testWorkspaceID, "serverId", adapter))
		return w
	}
	if w := send("PUT", station, false); w.Code != 403 {
		t.Fatalf("missing CSRF check: %d", w.Code)
	}
	if w := send("PUT", uuid.NewString(), true); w.Code != 409 {
		t.Fatalf("station changed: %d", w.Code)
	}
	exchange := relayTestCall(t, station, hash)
	for _, tc := range []struct {
		email string
		code  int
	}{{"other@example.test", 502}, {owner.Email, 204}} {
		w, meta := exchange(adapter, func() *httptest.ResponseRecorder { return send("PUT", station, true) }, 200, `{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"uuid":"user1","email":"`+tc.email+`"}}}`)
		if w.Code != tc.code || meta.Auth.PAT != "fixture-grant" || meta.Auth.Secret != "" || strings.Contains(w.Body.String(), "fixture-grant") {
			t.Fatalf("bad binding response %d", w.Code)
		}
		if got, err := store.Token(ctx, u, onesService(station, adapter), "fixture"); err != nil || (got != "") != (tc.code == 204) {
			t.Fatal("incorrect grant persisted")
		}
	}
	if w := send("GET", station, true); w.Code != 200 || strings.TrimSpace(w.Body.String()) != `{"configured":true}` {
		t.Fatal("incorrect personal status")
	}
	if w := send("DELETE", station, true); w.Code != 204 {
		t.Fatal("removal failed")
	}
	if got, err := store.Token(ctx, u, onesService(station, adapter), "fixture"); err != nil || got != "" {
		t.Fatal("grant remained after removal")
	}
}
