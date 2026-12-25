package handler

import (
	"encoding/json"
	"html"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/integrations/composio"
	"github.com/multica-ai/multica/server/internal/integrations/openconnector"
)

type openConnectorFixture struct {
	h *Handler
	// putStatus and putBody are the runtime's answer to saving credentials.
	putStatus int
	putBody   string
	saved     int
}

func newOpenConnectorFixture(t *testing.T) *openConnectorFixture {
	t.Helper()
	if testHandler == nil {
		t.Skip("database not available")
	}
	f := &openConnectorFixture{putStatus: http.StatusOK, putBody: `{"id":"conn-new"}`}
	reply := func(w http.ResponseWriter, data any) {
		_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": data})
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/providers", func(w http.ResponseWriter, _ *http.Request) {
		reply(w, []map[string]any{{"service": "jira", "displayName": "Jira", "authTypes": []string{"api_key"}}})
	})
	mux.HandleFunc("/v1/providers/jira/setup", func(w http.ResponseWriter, _ *http.Request) {
		reply(w, map[string]any{"service": "jira", "auth": []map[string]any{{"type": "api_key", "fields": []map[string]any{{"key": "token", "label": "Token", "secret": true, "required": true}}}}})
	})
	mux.HandleFunc("/api/connections/jira", func(w http.ResponseWriter, _ *http.Request) {
		f.saved++
		w.WriteHeader(f.putStatus)
		_, _ = w.Write([]byte(f.putBody))
	})
	runtime := httptest.NewServer(mux)
	t.Cleanup(runtime.Close)

	secret := []byte("openconnector-test-secret")
	client, err := openconnector.NewClient(openconnector.Options{BaseURL: runtime.URL, StateSecret: secret, PublicBaseURL: "https://api.multica.test"})
	if err != nil {
		t.Fatal(err)
	}
	svc, err := composio.NewService(client, testHandler.Queries, composio.Config{
		StateSecret: secret, CallbackBaseURL: "https://api.multica.test", FrontendBaseURL: "https://app.multica.test",
	})
	if err != nil {
		t.Fatal(err)
	}
	h := *testHandler
	h.Composio, h.OpenConnector = svc, client
	withComposioMCPAppsFlag(t, &h, true)
	f.h = &h
	return f
}

func (f *openConnectorFixture) link(t *testing.T, team bool) string {
	t.Helper()
	var link string
	var err error
	if team {
		link, err = f.h.Composio.BeginTeamConnect(t.Context(), parseUUID(testWorkspaceID), parseUUID(testUserID), "jira", "", false)
	} else {
		link, err = f.h.Composio.BeginConnectReturning(t.Context(), parseUUID(testUserID), parseUUID(testWorkspaceID), "jira", "", false)
	}
	if err != nil {
		t.Fatal(err)
	}
	return link
}

func (f *openConnectorFixture) open(method, link, language string, form url.Values) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, link, strings.NewReader(form.Encode()))
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	req.Header.Set("Accept-Language", language)
	w := httptest.NewRecorder()
	f.h.OpenConnectorConnect(w, req)
	return w
}

// The link needs no session, so the form itself says whose account it is.
func TestOpenConnectorFormNamesTheAccount(t *testing.T) {
	f := newOpenConnectorFixture(t)
	var email, workspace string
	dbfx.QueryRow(t, `SELECT email FROM "user" WHERE id = $1`, testUserID).Scan(&email)
	dbfx.QueryRow(t, `SELECT name FROM workspace WHERE id = $1`, testWorkspaceID).Scan(&workspace)
	for _, tc := range []struct {
		name, language, want string
		team                 bool
	}{
		{"personal", "en-US,en;q=0.9", openConnectorEnglish.AccountNotice, false},
		{"team", "en-US,en;q=0.9", openConnectorEnglish.TeamNotice, true},
		{"personal zh", "zh-CN,zh;q=0.9,en;q=0.8", openConnectorChinese.AccountNotice, false},
		{"other language", "fr-FR", openConnectorEnglish.AccountNotice, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := f.open(http.MethodGet, f.link(t, tc.team), tc.language, nil)
			if w.Code != http.StatusOK {
				t.Fatalf("form: %d %s", w.Code, w.Body.String())
			}
			for _, want := range []string{email, workspace, tc.want, `name="field_token"`} {
				if !strings.Contains(w.Body.String(), want) {
					t.Errorf("form does not show %q", want)
				}
			}
			if got := w.Header().Get("Referrer-Policy"); got != "no-referrer" {
				t.Errorf("Referrer-Policy = %q", got)
			}
		})
	}
}

// What the runtime answered may quote the credentials, so the page shows its
// own sentence, and still names the account.
func TestOpenConnectorFormUsesFixedErrors(t *testing.T) {
	f := newOpenConnectorFixture(t)
	link := f.link(t, false)
	filled := url.Values{"field_token": {"s3cret"}}
	for _, tc := range []struct {
		name     string
		form     url.Values
		upstream int
		status   int
		en, zh   string
	}{
		{"missing field", url.Values{}, 200, 400, "Token is required.", "请填写Token。"},
		{"refused", filled, 400, 400, openConnectorEnglish.Rejected, openConnectorChinese.Rejected},
		{"runtime refuses Multica", filled, 401, 502, openConnectorEnglish.UnavailableBody, openConnectorChinese.UnavailableBody},
		{"runtime down", filled, 503, 502, openConnectorEnglish.UnavailableBody, openConnectorChinese.UnavailableBody},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f.putStatus, f.putBody = tc.upstream, `{"message":"token s3cret refused by db.internal"}`
			for language, want := range map[string]string{"en": tc.en, "zh-CN": tc.zh} {
				w := f.open(http.MethodPost, link, language, tc.form)
				body := w.Body.String()
				if w.Code != tc.status || !strings.Contains(body, want) {
					t.Errorf("%s: %d, want %d and %q in %s", language, w.Code, tc.status, want, body)
				}
				if strings.Contains(body, "s3cret") || strings.Contains(body, "db.internal") {
					t.Errorf("%s: runtime text on the page", language)
				}
				if !strings.Contains(body, "<dl>") {
					t.Errorf("%s: the account is no longer shown", language)
				}
			}
		})
	}
	if w := f.open(http.MethodGet, "/api/integrations/openconnector/connect?t=x.y", "zh-CN", nil); w.Code != 400 || !strings.Contains(w.Body.String(), openConnectorChinese.ExpiredTitle) || w.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Errorf("invalid link: %d %s", w.Code, w.Body.String())
	}
}

// The page forbids form submissions to other origins, and that covers the
// redirects after one. The callback ends on the web app, which may be another
// origin, so the submission itself must not redirect.
func TestOpenConnectorSubmitContinuesWithoutARedirect(t *testing.T) {
	f := newOpenConnectorFixture(t)
	w := f.open(http.MethodPost, f.link(t, false), "en", url.Values{"field_token": {"s3cret"}})
	if w.Code != http.StatusOK || w.Header().Get("Location") != "" || f.saved != 1 {
		t.Fatalf("submit: %d, Location %q, saved %d", w.Code, w.Header().Get("Location"), f.saved)
	}
	next, ok := strings.CutPrefix(w.Header().Get("Refresh"), "0; url=")
	target, err := url.Parse(next)
	if !ok || err != nil {
		t.Fatalf("Refresh = %q", w.Header().Get("Refresh"))
	}
	if q := target.Query(); target.Host != "api.multica.test" || q.Get("status") != "success" || q.Get("connected_account_id") != "conn-new" || q.Get("state") == "" {
		t.Errorf("next = %s", next)
	}
	if !strings.Contains(w.Body.String(), `<a href="`+html.EscapeString(next)+`">`) {
		t.Errorf("no link to continue by hand: %s", w.Body.String())
	}
	if back := f.h.Composio.CallbackRedirect(composio.CallbackResult{ToolkitSlug: "jira"}, true); !strings.HasPrefix(back, "https://app.multica.test/") {
		t.Errorf("the callback returns to %s; the fixture no longer covers two origins", back)
	}
}
