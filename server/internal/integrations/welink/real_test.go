package welink

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

type fakeWelink struct {
	server        *httptest.Server
	tokenCalls    atomic.Int32
	sendStatus    int
	sendBody      string
	lastAuth      atomic.Value
	lastSendBody  atomic.Value
	lastWebhookQ  atomic.Value
	employeeID    string
	oauthToken    string
	userInfoID    string
	contactStatus int
	lastEmployee  atomic.Value
}

func newFakeWelink(t *testing.T) *fakeWelink {
	t.Helper()
	f := &fakeWelink{sendBody: `{"code":"0","message":"ok","data":"success"}`, oauthToken: "user-token", userInfoID: "wl-user-1", employeeID: "wl-emp-1"}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/auth/v2/tickets", func(w http.ResponseWriter, r *http.Request) {
		f.tokenCalls.Add(1)
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["client_id"] == "" || body["client_secret"] == "" {
			_, _ = w.Write([]byte(`{"code":"40001","message":"missing credentials"}`))
			return
		}
		_, _ = w.Write([]byte(`{"code":"0","message":"ok","ticket":"app-ticket","expiresIn":7200}`))
	})
	mux.HandleFunc("/api/messages/v2/send", func(w http.ResponseWriter, r *http.Request) {
		f.lastAuth.Store(r.Header.Get("x-wlk-Authorization"))
		var raw map[string]any
		_ = json.NewDecoder(r.Body).Decode(&raw)
		f.lastSendBody.Store(raw)
		if f.sendStatus != 0 {
			w.WriteHeader(f.sendStatus)
		}
		_, _ = w.Write([]byte(f.sendBody))
	})
	mux.HandleFunc("/api/werobot/v1/webhook/send", func(w http.ResponseWriter, r *http.Request) {
		f.lastWebhookQ.Store(r.URL.Query().Get("token") + "|" + r.URL.Query().Get("channel"))
		_, _ = w.Write([]byte(`{"code":"0","message":"ok","data":"success"}`))
	})
	mux.HandleFunc("/api/oauth2/v1/token", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if r.Form.Get("grant_type") != "authorization_code" || r.Form.Get("code") == "" {
			_, _ = w.Write([]byte(`{"code":"40002","message":"bad code"}`))
			return
		}
		_, _ = w.Write([]byte(`{"code":"60001","message":"success","access_token":"` + f.oauthToken + `","expires_in":7200}`))
	})
	mux.HandleFunc("/api/auth/v1/tickets", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["type"] != "u" || body["client_id"] == "" || body["client_secret"] == "" {
			_, _ = w.Write([]byte(`{"code":"411000","message":"bad request"}`))
			return
		}
		switch body["code"] {
		case "":
			_, _ = w.Write([]byte(`{"code":"41501","message":"code abnormal"}`))
		case "expired-code":
			_, _ = w.Write([]byte(`{"code":"41503","message":"code expired, cannot be reused"}`))
		default:
			_, _ = w.Write([]byte(`{"code":"0","message":"ok","access_token":"` + f.oauthToken + `","expires_in":7200}`))
		}
	})
	mux.HandleFunc("/api/auth/v1/userid", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-wlk-Authorization") != f.oauthToken {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"code":"0","message":"ok","userId":"` + f.userInfoID + `"}`))
	})
	mux.HandleFunc("/api/contact/v1/users/accounts", func(w http.ResponseWriter, r *http.Request) {
		if f.contactStatus != 0 {
			w.WriteHeader(f.contactStatus)
		}
		if r.Method != http.MethodPost || r.Header.Get("x-wlk-Authorization") != "app-ticket" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		var body struct {
			CorpUserID []string `json:"corpUserId"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		emp := ""
		if len(body.CorpUserID) > 0 {
			emp = body.CorpUserID[0]
		}
		f.lastEmployee.Store(emp)
		_, _ = w.Write([]byte(`{"code":"0","message":"OK","userInfo":[{"userId":"` + f.employeeID + `","corpUserId":"` + emp + `"}]}`))
	})
	f.server = httptest.NewServer(mux)
	t.Cleanup(f.server.Close)
	return f
}

func (f *fakeWelink) upstream() *RealUpstream {
	return NewRealUpstream(RealConfig{
		BaseURL: f.server.URL,
		Credentials: func(context.Context) (string, string, error) {
			return "app-id", "app-secret", nil
		},
	})
}

func TestRealUpstream_NotificationCenterContract(t *testing.T) {
	f := newFakeWelink(t)
	up := f.upstream()
	ctx := context.Background()
	resp, err := up.SendNotificationCenter(ctx, NotificationRequest{
		ToUserList: []string{"wl-user-1"},
		MsgType:    "text",
		MsgTitle:   "标题",
		MsgContent: "正文",
		URLPath:    "https://app.example.test/ws/issues/X-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if resp.Code != CodeSuccess {
		t.Fatalf("code = %q, want 0", resp.Code)
	}
	if got := f.lastAuth.Load(); got != "app-ticket" {
		t.Fatalf("x-wlk-Authorization = %v, want app-ticket", got)
	}
	body := f.lastSendBody.Load().(map[string]any)
	if _, ok := body["publicAccID"]; ok {
		t.Error("notification-center body must not carry publicAccID")
	}
	if body["msgTitle"] != "标题" || body["msgContent"] != "正文" || body["urlPath"] != "https://app.example.test/ws/issues/X-1" {
		t.Errorf("body = %v", body)
	}
	// The ticket is cached across sends.
	if _, err := up.SendNotificationCenter(ctx, NotificationRequest{ToUserList: []string{"u"}, MsgType: "text", MsgTitle: "t", MsgContent: "c"}); err != nil {
		t.Fatal(err)
	}
	if n := f.tokenCalls.Load(); n != 1 {
		t.Errorf("token calls = %d, want 1 (cached)", n)
	}
}

func TestRealUpstream_ErrorContract(t *testing.T) {
	for _, tc := range []struct {
		body string
		want Classification
		code string
	}{
		{`{"code":"51019","errMsg":"not followed"}`, ClassNotFollowed, "51019"},
		{`{"code":"48503","errMsg":"rate limited"}`, ClassRetry, "48503"},
		{`{"code":51019,"errMsg":"numeric code"}`, ClassNotFollowed, "51019"},
		{`{"code":"40003","errMsg":"bad request"}`, ClassFailed, "40003"},
	} {
		f := newFakeWelink(t)
		f.sendBody = tc.body
		up := f.upstream()
		resp, err := up.SendNotificationCenter(context.Background(), NotificationRequest{ToUserList: []string{"u"}})
		result := Classify(resp, err)
		if result.Class != tc.want || result.Code != tc.code {
			t.Errorf("body %s => class %v code %q, want %v %q", tc.body, result.Class, result.Code, tc.want, tc.code)
		}
	}
}

func TestRealUpstream_RefreshesTicketOn401(t *testing.T) {
	f := newFakeWelink(t)
	up := f.upstream()
	// Prime the cache with a ticket, then force the server to answer 401 once.
	if _, err := up.SendNotificationCenter(context.Background(), NotificationRequest{ToUserList: []string{"u"}}); err != nil {
		t.Fatal(err)
	}
	f.sendStatus = http.StatusUnauthorized
	// A 401 with a JSON body is not an error status for do() (only >=500 is),
	// so the retry path refreshes the ticket and sends again.
	_, _ = up.SendNotificationCenter(context.Background(), NotificationRequest{ToUserList: []string{"u"}})
	if n := f.tokenCalls.Load(); n != 2 {
		t.Errorf("token calls = %d, want 2 after a 401 refresh", n)
	}
}

func TestRealUpstream_WebhookContract(t *testing.T) {
	f := newFakeWelink(t)
	up := f.upstream()
	resp, err := up.SendWebhook(context.Background(), "hook-token", WebhookRequest{
		MessageType: "text", Content: WebhookContent{Text: "hello"}, TimeStamp: 1, UUID: "u",
	})
	if err != nil || resp.Code != CodeSuccess {
		t.Fatalf("webhook: resp=%+v err=%v", resp, err)
	}
	if got := f.lastWebhookQ.Load(); got != "hook-token|standard" {
		t.Errorf("webhook query = %v", got)
	}
}

func TestRealUpstream_OAuthExchangeAndEmployeeLookup(t *testing.T) {
	f := newFakeWelink(t)
	up := f.upstream()
	ctx := context.Background()
	userID, err := up.ExchangeCode(ctx, "auth-code", "https://app.example.test/api/welink/bind/callback")
	if err != nil {
		t.Fatal(err)
	}
	if userID != "wl-user-1" {
		t.Fatalf("userId = %q, want wl-user-1", userID)
	}
	empID, err := up.LookupEmployeeNo(ctx, "E001")
	if err != nil {
		t.Fatal(err)
	}
	if empID != "wl-emp-1" {
		t.Fatalf("employee userId = %q, want wl-emp-1", empID)
	}
	if got := f.lastEmployee.Load(); got != "E001" {
		t.Errorf("contact lookup corpUserId = %v, want E001", got)
	}
}

func TestRealUpstream_AuthorizeURL(t *testing.T) {
	up := NewRealUpstream(RealConfig{BaseURL: "https://open.example.test", Credentials: func(context.Context) (string, string, error) { return "a", "b", nil }})
	url := up.AuthorizeURL("app-1", "https://app.example.test/api/welink/bind/callback", "state-1")
	for _, want := range []string{
		"https://login.welink.huaweicloud.com/sso/oauth2/authorize?",
		"client_id=app-1",
		"response_type=code",
		"redirect_uri=https%3A%2F%2Fapp.example.test%2Fapi%2Fwelink%2Fbind%2Fcallback",
		"scope=backendlogin",
		"state=state-1",
	} {
		if !strings.Contains(url, want) {
			t.Errorf("authorize URL %q missing %q", url, want)
		}
	}
}

func TestRealUpstream_ExchangeLightappCode(t *testing.T) {
	f := newFakeWelink(t)
	up := f.upstream()
	id, err := up.ExchangeLightappCode(t.Context(), "lightapp-code-1")
	if err != nil {
		t.Fatalf("exchange: %v", err)
	}
	if id != f.userInfoID {
		t.Errorf("userId = %q, want %q", id, f.userInfoID)
	}
	if _, err := up.ExchangeLightappCode(t.Context(), "expired-code"); err == nil || !strings.Contains(err.Error(), "41503") {
		t.Errorf("expired code err = %v", err)
	}
	if _, err := up.ExchangeLightappCode(t.Context(), ""); err == nil {
		t.Error("empty code should fail")
	}
}
