package connectedapps

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// dingtalkFakeUpstream serves one tool, "send_message", per service. The
// methods it does not define panic, so a test notices an unexpected call.
type dingtalkFakeUpstream struct {
	DingTalkUpstream

	mu        sync.Mutex
	listErr   func(ctx context.Context, endpoint, token string) error
	callErr   func(token string) error
	lists     []string // endpoints asked for tools
	calls     []string // tokens tool calls ran with
	refreshes int
}

func (f *dingtalkFakeUpstream) ListTools(ctx context.Context, endpoint, token string) ([]DingTalkMCPTool, error) {
	f.mu.Lock()
	f.lists = append(f.lists, endpoint)
	hook := f.listErr
	f.mu.Unlock()
	if hook != nil {
		if err := hook(ctx, endpoint, token); err != nil {
			return nil, err
		}
	}
	return []DingTalkMCPTool{{Name: "send_message", Description: endpoint + " as " + token}}, nil
}

func (f *dingtalkFakeUpstream) CallTool(_ context.Context, _, token, _ string, _ map[string]any) (json.RawMessage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, token)
	if f.callErr != nil {
		if err := f.callErr(token); err != nil {
			return nil, err
		}
	}
	return json.RawMessage(`{"content":[]}`), nil
}

func (f *dingtalkFakeUpstream) RefreshToken(context.Context, string, string, string, string) (DingTalkTokenResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.refreshes++
	return DingTalkTokenResponse{AccessToken: fmt.Sprintf("refreshed-%d", f.refreshes), RefreshToken: "rt", ExpiresIn: 7200}, nil
}

func (f *dingtalkFakeUpstream) listCount(endpoint string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, e := range f.lists {
		if e == endpoint {
			n++
		}
	}
	return n
}

type dingtalkFixture struct {
	s    *Service
	up   *dingtalkFakeUpstream
	pool *pgxpool.Pool
	now  time.Time
}

type dingtalkTestAccount struct {
	id, workspace, owner pgtype.UUID
}

func (a dingtalkTestAccount) account() account {
	return account{scope: ScopePersonal, owner: a.owner, connectionID: a.id, dingtalk: true}
}

func newDingtalkFixture(t *testing.T) *dingtalkFixture {
	t.Helper()
	pool := testDBPool(t)
	box, err := secretbox.New(bytes.Repeat([]byte{7}, secretbox.KeySize))
	if err != nil {
		t.Fatal(err)
	}
	f := &dingtalkFixture{up: &dingtalkFakeUpstream{}, pool: pool, now: time.Now()}
	f.s = &Service{
		q: db.New(pool), now: func() time.Time { return f.now },
		dingtalk: newDingTalkSupport(Config{
			SecretBox: box, DB: pool, DingTalkUpstream: f.up,
			DingTalkServers: []DingTalkServer{
				{ID: "chat", Endpoint: "chat"}, {ID: "doc", Endpoint: "doc"}, {ID: "doc-export", Endpoint: "doc-export"},
			},
		}, ""),
	}
	return f
}

// connect stores an active account whose access token is token.
func (f *dingtalkFixture) connect(t *testing.T, token string) dingtalkTestAccount {
	t.Helper()
	seal := func(v string) []byte {
		sealed, err := f.s.dingtalk.box.Seal([]byte(v))
		if err != nil {
			t.Fatal(err)
		}
		return sealed
	}
	newID := func() pgtype.UUID { return pgtype.UUID{Bytes: uuid.New(), Valid: true} }
	a := dingtalkTestAccount{workspace: newID(), owner: newID()}
	if err := f.pool.QueryRow(t.Context(), `
		INSERT INTO dingtalk_app_connection (scope, owner_id, workspace_id, connected_by, access_token, refresh_token, expires_at, status)
		VALUES ('personal', $1, $2, $1, $3, $4, now() + interval '1 day', 'active') RETURNING id`,
		a.owner, a.workspace, seal(token), seal("rt")).Scan(&a.id); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = f.pool.Exec(context.Background(), `DELETE FROM dingtalk_app_connection WHERE id = $1`, a.id)
	})
	return a
}

func (f *dingtalkFixture) status(t *testing.T, a dingtalkTestAccount) (status string, hasToken bool) {
	t.Helper()
	if err := f.pool.QueryRow(t.Context(),
		`SELECT status, access_token IS NOT NULL FROM dingtalk_app_connection WHERE id = $1`, a.id).Scan(&status, &hasToken); err != nil {
		t.Fatal(err)
	}
	return status, hasToken
}

var errTokenRefused = &DingTalkReplyError{Method: "tools/call", Status: http.StatusUnauthorized}

// A send that timed out, or was answered with an error, may have been
// delivered. It must not run twice.
func TestCallDingTalkToolDoesNotRepeatAnUncertainCall(t *testing.T) {
	for name, callErr := range map[string]error{
		"timeout":        context.DeadlineExceeded,
		"server error":   &DingTalkReplyError{Method: "tools/call", Status: http.StatusBadGateway},
		"JSON-RPC error": &DingTalkReplyError{Method: "tools/call", Status: http.StatusOK, Code: -32000, Message: "unauthorized"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newDingtalkFixture(t)
			a := f.connect(t, "first")
			f.up.callErr = func(string) error { return callErr }
			_, err := f.s.CallDingTalkTool(t.Context(), a.account(), "DINGTALK_CHAT_SEND_MESSAGE", nil)
			if !errors.Is(err, callErr) {
				t.Errorf("error = %v, want %v", err, callErr)
			}
			if len(f.up.calls) != 1 || f.up.refreshes != 0 {
				t.Errorf("calls = %v, refreshes = %d; want one call and no refresh", f.up.calls, f.up.refreshes)
			}
			if status, _ := f.status(t, a); status != "active" {
				t.Errorf("status = %q, want active", status)
			}
		})
	}
}

func TestCallDingTalkToolRetriesOnceAfterARefusedToken(t *testing.T) {
	f := newDingtalkFixture(t)
	a := f.connect(t, "first")
	f.up.callErr = func(token string) error {
		if token == "first" {
			return errTokenRefused
		}
		return nil
	}
	if _, err := f.s.CallDingTalkTool(t.Context(), a.account(), "DINGTALK_CHAT_SEND_MESSAGE", nil); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(f.up.calls, []string{"first", "refreshed-1"}) {
		t.Errorf("calls = %v", f.up.calls)
	}
}

func TestCallDingTalkToolExpiresAnAccountRefusedTwice(t *testing.T) {
	f := newDingtalkFixture(t)
	a := f.connect(t, "first")
	f.up.callErr = func(string) error { return errTokenRefused }
	_, err := f.s.CallDingTalkTool(t.Context(), a.account(), "DINGTALK_CHAT_SEND_MESSAGE", nil)
	if !errors.Is(err, ErrAccountMissing) {
		t.Errorf("error = %v, want ErrAccountMissing", err)
	}
	if len(f.up.calls) != 2 || f.up.refreshes != 1 {
		t.Errorf("calls = %v, refreshes = %d; want two calls and one refresh", f.up.calls, f.up.refreshes)
	}
	if status, hasToken := f.status(t, a); status != "expired" || hasToken {
		t.Errorf("status = %q, token kept = %v; want expired without a token", status, hasToken)
	}
}

// Finding one tool asks only its own service, and a service that hangs is not
// asked again by the next call.
func TestDingTalkHangingServerIsIsolatedAndRemembered(t *testing.T) {
	f := newDingtalkFixture(t)
	f.s.dingtalk.fetchWindow = 50 * time.Millisecond
	a := f.connect(t, "first")
	f.up.listErr = func(ctx context.Context, endpoint, _ string) error {
		if endpoint == "doc" {
			<-ctx.Done()
			return ctx.Err()
		}
		return nil
	}
	get := func(slug string) error {
		_, err := f.s.DingTalkTool(t.Context(), a.workspace, a.owner, ScopePersonal, slug)
		return err
	}
	if err := get("DINGTALK_CHAT_SEND_MESSAGE"); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(f.up.lists, []string{"chat"}) {
		t.Errorf("asked %v for a chat tool, want only chat", f.up.lists)
	}
	if err := get("dingtalk_doc_export_send_message"); err != nil {
		t.Errorf("a longer server id lost to its prefix: %v", err)
	}
	for range 2 {
		if err := get("DINGTALK_DOC_SEND_MESSAGE"); !errors.Is(err, context.DeadlineExceeded) {
			t.Errorf("hanging service error = %v, want a deadline error", err)
		}
	}
	if tools, err := f.s.ListDingTalkTools(t.Context(), a.workspace, a.owner, ScopePersonal); err != nil || len(tools) != 2 {
		t.Errorf("list = %d tools, %v; want the two healthy services", len(tools), err)
	}
	if n := f.up.listCount("doc"); n != 1 {
		t.Errorf("hanging service asked %d times within a minute, want 1", n)
	}
	if f.up.refreshes != 0 {
		t.Errorf("a timeout refreshed the token %d times", f.up.refreshes)
	}
	f.now = f.now.Add(2 * dingtalkToolFailureTTL)
	_ = get("DINGTALK_DOC_SEND_MESSAGE")
	if n := f.up.listCount("doc"); n != 2 {
		t.Errorf("service asked %d times after the failure aged out, want 2", n)
	}
}

func TestDingTalkListRefreshesARefusedTokenWithoutRememberingIt(t *testing.T) {
	f := newDingtalkFixture(t)
	a := f.connect(t, "first")
	refuse := true
	f.up.listErr = func(_ context.Context, _, token string) error {
		if refuse || token == "first" {
			return errTokenRefused
		}
		return nil
	}
	if _, err := f.s.ListDingTalkTools(t.Context(), a.workspace, a.owner, ScopePersonal); !dingtalkAuthRejected(err) {
		t.Fatalf("error = %v, want the refusal", err)
	}
	refuse = false
	if tools, err := f.s.ListDingTalkTools(t.Context(), a.workspace, a.owner, ScopePersonal); err != nil || len(tools) != 3 {
		t.Errorf("list after the token works again = %d tools, %v", len(tools), err)
	}
}

func TestDingTalkToolListsAreNotSharedBetweenAccounts(t *testing.T) {
	f := newDingtalkFixture(t)
	a, b := f.connect(t, "token-a"), f.connect(t, "token-b")
	describe := func(acct dingtalkTestAccount) string {
		t.Helper()
		tool, err := f.s.DingTalkTool(t.Context(), acct.workspace, acct.owner, ScopePersonal, "DINGTALK_CHAT_SEND_MESSAGE")
		if err != nil {
			t.Fatal(err)
		}
		return tool.Description
	}
	if got := describe(a); got != "chat as token-a" {
		t.Errorf("a sees %q", got)
	}
	if got := describe(b); got != "chat as token-b" {
		t.Errorf("b sees %q, want its own list", got)
	}
	// A new authorization of the same account starts a new list too.
	if _, err := f.pool.Exec(t.Context(), `UPDATE dingtalk_app_connection SET auth_version = auth_version + 1 WHERE id = $1`, a.id); err != nil {
		t.Fatal(err)
	}
	_ = describe(a)
	if n := f.up.listCount("chat"); n != 3 {
		t.Errorf("chat listed %d times, want 3", n)
	}
	f.now = f.now.Add(2 * dingtalkToolCacheKeep)
	_ = describe(b)
	if n := len(f.s.dingtalk.tools); n != 1 {
		t.Errorf("cache holds %d lists after the others aged out, want 1", n)
	}
}

// The status decides before the body: a 401 with a JSON-RPC error is a refused
// token, the same body with 200 is not.
func TestCallMCPReportsARefusedTokenByStatus(t *testing.T) {
	for status, want := range map[int]bool{http.StatusUnauthorized: true, http.StatusOK: false, http.StatusBadGateway: false} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"error":{"code":-32001,"message":"unauthorized"}}`))
		}))
		_, err := newHTTPDingTalkUpstream().CallTool(t.Context(), srv.URL, "token", "send_message", nil)
		srv.Close()
		if err == nil || dingtalkAuthRejected(err) != want {
			t.Errorf("HTTP %d: error = %v, refused = %v, want %v", status, err, dingtalkAuthRejected(err), want)
		}
	}
}
