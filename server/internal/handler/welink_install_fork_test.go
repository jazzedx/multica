package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
)

// welinkInstallFixture builds the platform root plus a fake WeLink open
// platform and swaps the handler's secretbox/state/real client. The
// singleton welink_installation row is snapshotted and restored on cleanup so
// other tests see the state they expect.
type welinkInstallFixture struct {
	welinkNotifyFixture
	fakeMu        sync.Mutex
	sendResponse  string
	sendStatus    int
	lastAuth      string
	lastSendBody  map[string]any
	lastCode      string
	lastPath      string
	lastTokenPath string
	lastEmployee  string
	server        *httptest.Server
	upstream      *welink.RealUpstream
}

func newWelinkInstallFixture(t *testing.T, name string) *welinkInstallFixture {
	t.Helper()
	if testHandler == nil {
		t.Skip("database not available")
	}
	f := &welinkInstallFixture{welinkNotifyFixture: newWelinkNotifyFixture(t, name)}
	f.sendResponse = `{"code":"0","message":"ok","data":"success"}`
	f.server = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.server.Close)

	box, err := secretbox.New([]byte("0123456789abcdef0123456789abcdef"))
	if err != nil {
		t.Fatal(err)
	}
	state, err := welink.NewStateMachine([]byte("welink-test-state-secret"), 10*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	f.upstream = welink.NewRealUpstream(welink.RealConfig{
		BaseURL: f.server.URL,
		Credentials: func(context.Context) (string, string, error) {
			return "test-app-id", "test-app-secret", nil
		},
	})

	// Snapshot the singleton installation row.
	ctx := context.Background()
	var prevID, prevAppID, prevStatus string
	var prevSealed []byte
	var prevInstalled *time.Time
	hadPrev := testPool.QueryRow(ctx, `
		SELECT id::text, COALESCE(app_id, ''), app_secret_encrypted, status, installed_at
		FROM welink_installation ORDER BY created_at ASC LIMIT 1`).Scan(&prevID, &prevAppID, &prevSealed, &prevStatus, &prevInstalled) == nil
	prevBox, prevState, prevReal := testHandler.WelinkBox, testHandler.WelinkState, testHandler.WelinkReal
	prevAppURL := testHandler.cfg.AppURL
	testHandler.WelinkBox = box
	testHandler.WelinkState = state
	testHandler.WelinkReal = f.upstream
	testHandler.cfg.AppURL = "https://app.example.test"
	t.Cleanup(func() {
		testHandler.WelinkBox = prevBox
		testHandler.WelinkState = prevState
		testHandler.WelinkReal = prevReal
		testHandler.cfg.AppURL = prevAppURL
		_, _ = testPool.Exec(ctx, `DELETE FROM welink_installation`)
		if hadPrev {
			_, _ = testPool.Exec(ctx, `
				INSERT INTO welink_installation (id, app_id, app_secret_encrypted, status, installed_at, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, now(), now())`, prevID, prevAppID, prevSealed, prevStatus, prevInstalled)
		}
		_, _ = testPool.Exec(ctx, `DELETE FROM welink_user_binding WHERE user_id = ANY($1::uuid[])`,
			[]string{f.root, f.appointed, f.member, f.otherMember})
	})
	return f
}

func (f *welinkInstallFixture) serve(w http.ResponseWriter, r *http.Request) {
	f.fakeMu.Lock()
	defer f.fakeMu.Unlock()
	f.lastPath = r.URL.Path
	switch r.URL.Path {
	case "/api/auth/v2/tickets":
		_, _ = w.Write([]byte(`{"code":"0","ticket":"test-ticket","expiresIn":7200}`))
	case "/api/messages/v2/send":
		f.lastAuth = r.Header.Get("x-wlk-Authorization")
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.lastSendBody = body
		if f.sendStatus != 0 {
			w.WriteHeader(f.sendStatus)
		}
		_, _ = w.Write([]byte(f.sendResponse))
	case "/api/oauth2/v1/token":
		f.lastTokenPath = r.URL.Path
		_ = r.ParseForm()
		f.lastCode = r.Form.Get("code")
		_, _ = w.Write([]byte(`{"code":"60001","message":"success","access_token":"user-token","expires_in":7200}`))
	case "/api/auth/v1/tickets":
		f.lastTokenPath = r.URL.Path
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.lastCode = body["code"]
		_, _ = w.Write([]byte(`{"code":"0","message":"ok","access_token":"user-token","expires_in":7200}`))
	case "/api/auth/v1/userid":
		_, _ = w.Write([]byte(`{"code":"0","message":"ok","userId":"wl-user-42"}`))
	case "/api/contact/v1/users/accounts":
		var body struct {
			CorpUserID []string `json:"corpUserId"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if len(body.CorpUserID) > 0 {
			f.lastEmployee = body.CorpUserID[0]
		}
		_, _ = w.Write([]byte(`{"code":"0","message":"OK","userInfo":[{"userId":"wl-emp-7","corpUserId":"` + f.lastEmployee + `"}]}`))
	default:
		http.NotFound(w, r)
	}
}

func (f *welinkInstallFixture) save(t *testing.T, userID, appID, secret string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	testHandler.SaveWelinkInstallation(w, newRequestAs(userID, http.MethodPut, "/api/welink/notify/installation", SaveWelinkInstallationRequest{
		AppID: appID, AppSecret: secret,
	}))
	return w
}

func (f *welinkInstallFixture) testConn(t *testing.T, userID string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	testHandler.TestWelinkInstallation(w, newRequestAs(userID, http.MethodPost, "/api/welink/notify/installation/test", nil))
	return w
}

func TestWelinkInstallation_SaveIsPlatformAdminOnlyAndSealed(t *testing.T) {
	f := newWelinkInstallFixture(t, "install-save")
	// A plain member, a workspace owner and a workspace admin cannot save
	// credentials: the installation is platform-wide.
	for _, user := range []string{f.member, f.guest, f.owner, f.admin, f.otherAdmin} {
		if w := f.save(t, user, "app-1", "secret-1"); w.Code != http.StatusForbidden {
			t.Errorf("save as %s status = %d, want 403", user, w.Code)
		}
	}
	// Validation.
	if w := f.save(t, f.root, "", "secret-1"); w.Code != http.StatusBadRequest {
		t.Errorf("empty app_id status = %d, want 400", w.Code)
	}
	if w := f.save(t, f.root, "app-1", ""); w.Code != http.StatusBadRequest {
		t.Errorf("empty app_secret status = %d, want 400", w.Code)
	}

	w := f.save(t, f.root, "app-1", "super-secret-value")
	if w.Code != http.StatusOK {
		t.Fatalf("save status = %d: %s", w.Code, w.Body.String())
	}
	var resp WelinkInstallationResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Status != welinkInstallationNotConnected || !resp.HasSecret || resp.AppID != "app-1" || resp.Rotated {
		t.Errorf("save response = %+v", resp)
	}
	if strings.Contains(w.Body.String(), "super-secret-value") {
		t.Error("save response leaked the app secret")
	}
	// The stored ciphertext does not contain the plaintext secret.
	var sealed []byte
	if err := testPool.QueryRow(context.Background(), `SELECT app_secret_encrypted FROM welink_installation ORDER BY created_at ASC LIMIT 1`).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if len(sealed) == 0 || strings.Contains(string(sealed), "super-secret-value") {
		t.Fatalf("app_secret_encrypted is not sealed: %q", sealed)
	}

	// The config endpoint reports the app id and that a secret exists, never
	// the secret itself.
	cfg := f.config(t, f.root, f.adminID)
	if cfg.Code != http.StatusOK {
		t.Fatalf("config status = %d: %s", cfg.Code, cfg.Body.String())
	}
	var configResp WelinkNotifyConfigResponse
	if err := json.Unmarshal(cfg.Body.Bytes(), &configResp); err != nil {
		t.Fatal(err)
	}
	if configResp.Installation.AppID != "app-1" || !configResp.Installation.HasSecret {
		t.Errorf("config installation = %+v", configResp.Installation)
	}
	if configResp.Installation.Status != welinkInstallationNotConnected {
		t.Errorf("status = %q, want not_connected before the connection test", configResp.Installation.Status)
	}
	if strings.Contains(cfg.Body.String(), "super-secret-value") {
		t.Error("config response leaked the app secret")
	}

	// Saving again is a rotation: the status resets and rotated is reported.
	w = f.save(t, f.root, "app-2", "rotated-secret")
	if w.Code != http.StatusOK {
		t.Fatalf("rotate status = %d: %s", w.Code, w.Body.String())
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.Rotated || resp.AppID != "app-2" {
		t.Errorf("rotate response = %+v", resp)
	}
}

func TestWelinkInstallation_ConnectionTestActivates(t *testing.T) {
	f := newWelinkInstallFixture(t, "install-test")
	// Without credentials the test refuses at the config stage.
	w := f.testConn(t, f.root)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("test without credentials status = %d, want 400: %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), `"stage":"config"`) {
		t.Fatalf("config failure stage = %s", w.Body.String())
	}
	if w := f.save(t, f.root, "app-1", "secret-1"); w.Code != http.StatusOK {
		t.Fatalf("save status = %d: %s", w.Code, w.Body.String())
	}
	// A non-admin cannot run the test, not even a workspace owner or admin.
	for _, user := range []string{f.member, f.guest, f.owner, f.admin, f.otherAdmin} {
		if w := f.testConn(t, user); w.Code != http.StatusForbidden {
			t.Errorf("test as %s status = %d, want 403", user, w.Code)
		}
	}
	// The caller must be bound to receive the test card.
	w = f.testConn(t, f.root)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("test without binding status = %d, want 400: %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), `"stage":"binding"`) {
		t.Fatalf("binding failure stage = %s", w.Body.String())
	}
	if _, err := testPool.Exec(context.Background(), `
		INSERT INTO welink_user_binding (user_id, welink_user_id, source, status, bound_at)
		VALUES ($1, 'wl-user-42', 'oauth', 'bound', now())
		ON CONFLICT (user_id) DO UPDATE SET welink_user_id = EXCLUDED.welink_user_id, status = 'bound'`, f.root); err != nil {
		t.Fatal(err)
	}

	// A failed test keeps the installation not_connected and reports the code.
	f.sendResponse = `{"code":"51019","errMsg":"not followed"}`
	w = f.testConn(t, f.root)
	if w.Code != http.StatusBadGateway {
		t.Fatalf("failed test status = %d, want 502: %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), `"stage":"service"`) {
		t.Fatalf("service failure stage = %s", w.Body.String())
	}
	var failBody map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &failBody); err != nil {
		t.Fatal(err)
	}
	if failBody["code"] != "51019" || failBody["status"] != welinkInstallationNotConnected {
		t.Errorf("failed test body = %v", failBody)
	}
	var status string
	if err := testPool.QueryRow(context.Background(), `SELECT status FROM welink_installation ORDER BY created_at ASC LIMIT 1`).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != welinkInstallationNotConnected {
		t.Errorf("status after failed test = %q, want not_connected", status)
	}

	// A successful test sends one notification-center card without
	// publicAccID and flips the installation active.
	f.sendResponse = `{"code":"0","message":"ok"}`
	w = f.testConn(t, f.root)
	if w.Code != http.StatusOK {
		t.Fatalf("test status = %d: %s", w.Code, w.Body.String())
	}
	var okResp WelinkInstallationResponse
	if err := json.Unmarshal(w.Body.Bytes(), &okResp); err != nil {
		t.Fatal(err)
	}
	if okResp.Status != welinkInstallationActive {
		t.Errorf("status = %q, want active", okResp.Status)
	}
	f.fakeMu.Lock()
	auth := f.lastAuth
	body := f.lastSendBody
	f.fakeMu.Unlock()
	if auth != "test-ticket" {
		t.Errorf("x-wlk-Authorization = %q, want test-ticket", auth)
	}
	if _, ok := body["publicAccID"]; ok {
		t.Error("test card must not carry publicAccID")
	}
	to, _ := body["toUserList"].([]any)
	if len(to) != 1 || to[0] != "wl-user-42" {
		t.Errorf("toUserList = %v, want [wl-user-42]", body["toUserList"])
	}
	if err := testPool.QueryRow(context.Background(), `SELECT status FROM welink_installation ORDER BY created_at ASC LIMIT 1`).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != welinkInstallationActive {
		t.Errorf("stored status = %q, want active", status)
	}
	// The config endpoint now reports the active state.
	cfg := f.config(t, f.root, f.adminID)
	var configResp WelinkNotifyConfigResponse
	if err := json.Unmarshal(cfg.Body.Bytes(), &configResp); err != nil {
		t.Fatal(err)
	}
	if configResp.Installation.Status != welinkInstallationActive {
		t.Errorf("config status = %q, want active", configResp.Installation.Status)
	}
}

func TestWelinkBinding_OAuthCallbackAndEmployeeFallback(t *testing.T) {
	f := newWelinkInstallFixture(t, "binding")
	if w := f.save(t, f.root, "app-1", "secret-1"); w.Code != http.StatusOK {
		t.Fatalf("save status = %d: %s", w.Code, w.Body.String())
	}

	// Status starts unbound and available.
	w := httptest.NewRecorder()
	testHandler.GetWelinkBinding(w, newRequestAs(f.member, http.MethodGet, "/api/welink/bind/status", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", w.Code, w.Body.String())
	}
	var bindingResp WelinkBindingResponse
	if err := json.Unmarshal(w.Body.Bytes(), &bindingResp); err != nil {
		t.Fatal(err)
	}
	if bindingResp.Status != welinkBindingUnbound || !bindingResp.Available {
		t.Errorf("initial binding = %+v", bindingResp)
	}

	// Begin issues a WeLink authorization URL with a signed state.
	w = httptest.NewRecorder()
	testHandler.BeginWelinkBinding(w, newRequestAs(f.member, http.MethodPost, "/api/welink/bind/begin", BeginWelinkBindingRequest{WorkspaceID: f.adminID}))
	if w.Code != http.StatusOK {
		t.Fatalf("begin status = %d: %s", w.Code, w.Body.String())
	}
	var beginResp BeginWelinkBindingResponse
	if err := json.Unmarshal(w.Body.Bytes(), &beginResp); err != nil {
		t.Fatal(err)
	}
	authURL, err := url.Parse(beginResp.AuthorizeURL)
	if err != nil {
		t.Fatalf("authorize URL: %v", err)
	}
	if authURL.Host != "login.welink.huaweicloud.com" || authURL.Path != "/sso/oauth2/authorize" {
		t.Errorf("authorize URL = %s", beginResp.AuthorizeURL)
	}
	if authURL.Query().Get("client_id") != "app-1" || authURL.Query().Get("response_type") != "code" || authURL.Query().Get("scope") != "backendlogin" {
		t.Errorf("authorize query = %v", authURL.Query())
	}
	if authURL.Query().Get("redirect_uri") != "https://app.example.test/api/welink/bind/callback" {
		t.Errorf("redirect_uri = %q", authURL.Query().Get("redirect_uri"))
	}
	state := authURL.Query().Get("state")
	if state == "" {
		t.Fatal("authorize URL carries no state")
	}

	// The callback exchanges the code for a userId and stores the binding.
	w = httptest.NewRecorder()
	testHandler.WelinkBindCallback(w, newRequestAs(f.member, http.MethodGet, "/api/welink/bind/callback?code=oauth-code&state="+url.QueryEscape(state), nil))
	if w.Code != http.StatusFound {
		t.Fatalf("callback status = %d, want 302: %s", w.Code, w.Body.String())
	}
	if loc := w.Header().Get("Location"); !strings.HasPrefix(loc, "https://app.example.test/") || !strings.Contains(loc, "welink=bound") {
		t.Errorf("callback Location = %q", loc)
	}
	f.fakeMu.Lock()
	lastCode := f.lastCode
	f.fakeMu.Unlock()
	if lastCode != "oauth-code" {
		t.Errorf("oauth code sent = %q", lastCode)
	}
	if f.lastTokenPath != "/api/oauth2/v1/token" {
		t.Errorf("oauth exchange hit %s, want the backendlogin token endpoint", f.lastTokenPath)
	}
	var boundUser, source, status string
	if err := testPool.QueryRow(context.Background(), `
		SELECT welink_user_id, source, status FROM welink_user_binding WHERE user_id = $1`, f.member).
		Scan(&boundUser, &source, &status); err != nil {
		t.Fatal(err)
	}
	if boundUser != "wl-user-42" || source != "oauth" || status != "bound" {
		t.Errorf("binding row = %s/%s/%s", boundUser, source, status)
	}

	// Replaying the same state is refused: the browser is sent back with an
	// error marker and the binding is unchanged.
	w = httptest.NewRecorder()
	testHandler.WelinkBindCallback(w, newRequestAs(f.member, http.MethodGet, "/api/welink/bind/callback?code=oauth-code&state="+url.QueryEscape(state), nil))
	if w.Code != http.StatusFound || !strings.Contains(w.Header().Get("Location"), "welink=error") {
		t.Errorf("replayed callback status = %d location = %q, want 302 welink=error", w.Code, w.Header().Get("Location"))
	}

	// Employee-number fallback binds another member.
	w = httptest.NewRecorder()
	testHandler.BindWelinkEmployeeNo(w, newRequestAs(f.otherMember, http.MethodPost, "/api/welink/bind/employee-no", EmployeeNoBindingRequest{EmployeeNo: "E001"}))
	if w.Code != http.StatusOK {
		t.Fatalf("employee-no status = %d: %s", w.Code, w.Body.String())
	}
	if err := json.Unmarshal(w.Body.Bytes(), &bindingResp); err != nil {
		t.Fatal(err)
	}
	if bindingResp.Status != welinkBindingBound || bindingResp.WelinkUserID != "wl-emp-7" || bindingResp.Source != "employee_no" {
		t.Errorf("employee binding = %+v", bindingResp)
	}
	f.fakeMu.Lock()
	lastEmployee := f.lastEmployee
	f.fakeMu.Unlock()
	if lastEmployee != "E001" {
		t.Errorf("employeeCode = %q", lastEmployee)
	}

	// Unbind clears the identity.
	w = httptest.NewRecorder()
	testHandler.UnbindWelink(w, newRequestAs(f.member, http.MethodDelete, "/api/welink/bind", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("unbind status = %d: %s", w.Code, w.Body.String())
	}
	var afterUnbind WelinkBindingResponse
	if err := json.Unmarshal(w.Body.Bytes(), &afterUnbind); err != nil {
		t.Fatal(err)
	}
	if afterUnbind.Status != welinkBindingUnbound || afterUnbind.WelinkUserID != "" || afterUnbind.Source != "" || afterUnbind.BoundAt != nil {
		t.Errorf("after unbind = %+v", afterUnbind)
	}
}

func TestWelinkBinding_LightappEntryAndBind(t *testing.T) {
	f := newWelinkInstallFixture(t, "lightapp")
	if w := f.save(t, f.root, "app-1", "secret-1"); w.Code != http.StatusOK {
		t.Fatalf("save status = %d: %s", w.Code, w.Body.String())
	}

	// Default mode: begin also returns the login-free entry URL carrying the state.
	w := httptest.NewRecorder()
	testHandler.BeginWelinkBinding(w, newRequestAs(f.member, http.MethodPost, "/api/welink/bind/begin", BeginWelinkBindingRequest{WorkspaceID: f.adminID}))
	if w.Code != http.StatusOK {
		t.Fatalf("begin status = %d: %s", w.Code, w.Body.String())
	}
	var beginResp BeginWelinkBindingResponse
	if err := json.Unmarshal(w.Body.Bytes(), &beginResp); err != nil {
		t.Fatal(err)
	}
	entryURL, err := url.Parse(beginResp.LightappEntryURL)
	if err != nil || entryURL.Path != "/api/welink/entry" || entryURL.Host != "app.example.test" {
		t.Fatalf("entry URL = %q (err %v)", beginResp.LightappEntryURL, err)
	}
	state := entryURL.Query().Get("state")
	if state == "" {
		t.Fatal("entry URL carries no state")
	}

	// The lightapp bind posts the JSAPI code with the state and binds as lightapp.
	w = httptest.NewRecorder()
	testHandler.BindWelinkLightapp(w, newRequestAs(f.member, http.MethodPost, "/api/welink/bind/lightapp", LightappBindRequest{State: state, Code: "jsapi-code-1"}))
	if w.Code != http.StatusOK {
		t.Fatalf("lightapp bind status = %d: %s", w.Code, w.Body.String())
	}
	var bindResp WelinkBindingResponse
	if err := json.Unmarshal(w.Body.Bytes(), &bindResp); err != nil {
		t.Fatal(err)
	}
	if bindResp.Status != welinkBindingBound || bindResp.WelinkUserID != "wl-user-42" || bindResp.Source != "lightapp" {
		t.Errorf("lightapp binding = %+v", bindResp)
	}
	f.fakeMu.Lock()
	lastCode := f.lastCode
	f.fakeMu.Unlock()
	if lastCode != "jsapi-code-1" {
		t.Errorf("code sent to upstream = %q", lastCode)
	}
	if f.lastTokenPath != "/api/auth/v1/tickets" {
		t.Errorf("lightapp exchange hit %s, want /api/auth/v1/tickets", f.lastTokenPath)
	}
	var source string
	if err := testPool.QueryRow(context.Background(), `SELECT source FROM welink_user_binding WHERE user_id = $1`, f.member).Scan(&source); err != nil {
		t.Fatal(err)
	}
	if source != "lightapp" {
		t.Errorf("binding row source = %q", source)
	}

	// A consumed state cannot be replayed.
	w = httptest.NewRecorder()
	testHandler.BindWelinkLightapp(w, newRequestAs(f.member, http.MethodPost, "/api/welink/bind/lightapp", LightappBindRequest{State: state, Code: "jsapi-code-2"}))
	if w.Code != http.StatusBadRequest {
		t.Errorf("replayed state status = %d, want 400: %s", w.Code, w.Body.String())
	}

	// oauth mode omits the entry URL (rollback switch).
	t.Setenv("MULTICA_WELINK_BIND_MODE", "oauth")
	w = httptest.NewRecorder()
	testHandler.BeginWelinkBinding(w, newRequestAs(f.member, http.MethodPost, "/api/welink/bind/begin", BeginWelinkBindingRequest{WorkspaceID: f.adminID}))
	if w.Code != http.StatusOK {
		t.Fatalf("begin status = %d: %s", w.Code, w.Body.String())
	}
	var oauthResp BeginWelinkBindingResponse
	if err := json.Unmarshal(w.Body.Bytes(), &oauthResp); err != nil {
		t.Fatal(err)
	}
	if oauthResp.LightappEntryURL != "" {
		t.Errorf("oauth mode still returns entry URL %q", oauthResp.LightappEntryURL)
	}

	// The entry page embeds the app id and the JSAPI script, never the secret.
	w = httptest.NewRecorder()
	testHandler.WelinkEntryPage(w, newRequestAs(f.member, http.MethodGet, "/api/welink/entry", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("entry page status = %d ct = %q", w.Code, w.Header().Get("Content-Type"))
	}
	body := w.Body.String()
	if !strings.Contains(body, "hwh5-cloudonline.js") || !strings.Contains(body, "app-1") || !strings.Contains(body, "/api/welink/bind/lightapp") {
		t.Error("entry page missing SDK/app id/bind endpoint")
	}
	for _, want := range []string{"授权 Vertex Multica", "确认授权", "已成功授权 Vertex Multica", "重新授权"} {
		if !strings.Contains(body, want) {
			t.Errorf("entry page missing %q", want)
		}
	}
	if strings.Contains(body, "secret-1") {
		t.Error("entry page leaks the app secret")
	}
}

func TestWelinkBind_ReplaceKeepsOldBindingOnFailure(t *testing.T) {
	f := newWelinkInstallFixture(t, "replace")
	ctx := context.Background()
	if err := welink.UpsertBinding(ctx, testPool, f.otherMember, "wl-old", "oauth", time.Now()); err != nil {
		t.Fatal(err)
	}
	// A failed lookup leaves the existing binding untouched.
	good := testHandler.WelinkReal
	testHandler.WelinkReal = welink.NewRealUpstream(welink.RealConfig{
		BaseURL: "http://127.0.0.1:1",
		Credentials: func(context.Context) (string, string, error) {
			return "test-app-id", "test-app-secret", nil
		},
	})
	w := httptest.NewRecorder()
	testHandler.BindWelinkEmployeeNo(w, newRequestAs(f.otherMember, http.MethodPost, "/api/welink/bind/employee-no", EmployeeNoBindingRequest{EmployeeNo: "E001"}))
	testHandler.WelinkReal = good
	if w.Code == http.StatusOK {
		t.Fatalf("failed lookup unexpectedly succeeded: %s", w.Body.String())
	}
	binding, err := welink.LoadBinding(ctx, testPool, f.otherMember)
	if err != nil {
		t.Fatal(err)
	}
	if binding == nil || binding.WelinkUserID != "wl-old" || binding.Status != welink.BindingStatusBound {
		t.Fatalf("binding after failed replace = %+v", binding)
	}
	// A successful lookup replaces the binding in place.
	w = httptest.NewRecorder()
	testHandler.BindWelinkEmployeeNo(w, newRequestAs(f.otherMember, http.MethodPost, "/api/welink/bind/employee-no", EmployeeNoBindingRequest{EmployeeNo: "E001"}))
	if w.Code != http.StatusOK {
		t.Fatalf("replace status = %d: %s", w.Code, w.Body.String())
	}
	binding, err = welink.LoadBinding(ctx, testPool, f.otherMember)
	if err != nil {
		t.Fatal(err)
	}
	if binding == nil || binding.WelinkUserID != "wl-emp-7" || binding.Status != welink.BindingStatusBound {
		t.Fatalf("binding after successful replace = %+v", binding)
	}
}
