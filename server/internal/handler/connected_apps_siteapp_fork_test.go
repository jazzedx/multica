package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/connectedapps"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
)

type siteAdapterStub func(adapter, method, tool string) (reply string, issued string, err error)

// newSiteAppsFixture serves the native apps with a stubbed adapter bundle.
func newSiteAppsFixture(t *testing.T, stub siteAdapterStub) *appsFixture {
	t.Helper()
	box, err := secretbox.New(bytes.Repeat([]byte{7}, secretbox.KeySize))
	if err != nil {
		t.Fatal(err)
	}
	f := newAppsFixture(t, func(cfg *connectedapps.Config) {
		cfg.SecretBox, cfg.DB = box, testPool
		cfg.RelaySessions = relay.NewSessions(testPool)
		cfg.SiteAdapterRunner = func(_ context.Context, adapter, _, _, _, _ string, rpc json.RawMessage) (json.RawMessage, string, error) {
			var req struct {
				Method string `json:"method"`
				Params struct {
					Name string `json:"name"`
				} `json:"params"`
			}
			if err := json.Unmarshal(rpc, &req); err != nil {
				return nil, "", err
			}
			reply, issued, err := stub(adapter, req.Method, req.Params.Name)
			return json.RawMessage(reply), issued, err
		}
	})
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM site_app_connection WHERE workspace_id = $1`, testWorkspaceID)
	})
	return f
}

func (f *appsFixture) connectSite(t *testing.T, slug string, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	f.h.ConnectSiteApp(w, withURLParam(appsReqAs(t, testUserID, http.MethodPost, "/api/apps/site/"+slug+"/connect", body), "slug", slug))
	return w
}

// A failed connect names what to correct by code. Whatever the adapter, the
// relay or the database said never reaches the browser, even when it happens
// to read like one of the validation messages.
func TestSiteAppConnectErrorsAreTyped(t *testing.T) {
	const secret = "pq: password is required for site address db.internal"
	replies := map[string]struct {
		reply string
		err   error
	}{
		"confluence": {reply: `{"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"type":"text","text":"` + secret + `"}]}}`},
		"sonarqube":  {reply: `{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"` + secret + `"}}`},
		"nexus":      {err: errors.New(secret)},
	}
	f := newSiteAppsFixture(t, func(adapter, _, _ string) (string, string, error) {
		r := replies[adapter]
		return r.reply, "", r.err
	})
	offline := dbfx.Insert(t, "workspace_relay", testutil.Cols{"id": testutil.Raw("gen_random_uuid()"), "workspace_id": testWorkspaceID, "name": "site-app-offline", "credential_hash": "site-app-offline"})
	t.Cleanup(func() { dbfx.Exec(t, `DELETE FROM workspace_relay WHERE id = $1`, offline) })

	body := func(over map[string]any) map[string]any {
		out := map[string]any{"username": "alice", "password": "pw"}
		for k, v := range over {
			out[k] = v
		}
		return out
	}
	for _, tc := range []struct {
		name, slug string
		body       map[string]any
		status     int
		code       string
	}{
		{"other host", "ones", body(map[string]any{"site_url": "https://evil.example.com"}), 400, "site_address_invalid"},
		{"plain http", "ones", body(map[string]any{"site_url": "http://ones.poissonsoft.com"}), 400, "site_address_invalid"},
		{"no username", "ones", body(map[string]any{"username": " "}), 400, "username_invalid"},
		{"no password", "ones", body(map[string]any{"password": ""}), 400, "password_invalid"},
		{"relay not chosen", "ones", body(map[string]any{"use_relay": true}), 400, "relay_required"},
		{"unknown relay", "ones", body(map[string]any{"use_relay": true, "relay_id": "11111111-1111-4111-8111-111111111111"}), 400, "relay_unavailable"},
		{"offline relay", "ones", body(map[string]any{"use_relay": true, "relay_id": offline}), 502, "relay_offline"},
		{"adapter result error", "confluence", body(nil), 502, "connect_failed"},
		{"adapter rpc error", "sonarqube", body(nil), 502, "connect_failed"},
		{"adapter crash", "nexus", body(nil), 502, "connect_failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := f.connectSite(t, tc.slug, tc.body)
			var got struct {
				Error string `json:"error"`
				Code  string `json:"code"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if w.Code != tc.status || got.Code != tc.code || got.Error == "" {
				t.Errorf("got %d %+v, want %d %s", w.Code, got, tc.status, tc.code)
			}
			if strings.Contains(w.Body.String(), "db.internal") {
				t.Errorf("upstream text leaked: %s", w.Body.String())
			}
		})
	}
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{"`+offline+`":[]}`)
	if w := f.connectSite(t, "ones", body(map[string]any{"use_relay": true, "relay_id": offline})); w.Code != 403 || !strings.Contains(w.Body.String(), `"relay_not_allowed"`) {
		t.Errorf("opted-out relay: %d %s", w.Code, w.Body.String())
	}
}
