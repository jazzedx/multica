package relay

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/pullrequest"
	"github.com/multica-ai/multica/server/internal/relaygit"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

type Request = wire.Request
type Auth = wire.Auth

// KBSyncKind names a native knowledge-base sync read the station performs.
const KBSyncKind = wire.KBSyncKind

var ErrInvalidOperation = errors.New("invalid relay operation")
var errProtocol = errors.New("invalid relay exchange")

type pendingCall struct {
	session *session
	socket  chan *websocket.Conn
	ctx     context.Context
	claimed bool
}

// validPAT accepts a printable, non-empty personal access token.
func validPAT(token string) bool {
	if token == "" || strings.TrimSpace(token) != token {
		return false
	}
	for _, char := range token {
		if char < 0x20 || char == 0x7f {
			return false
		}
	}
	return true
}

func validRequest(r Request) bool {
	if _, err := uuid.Parse(r.ResourceID); err != nil || r.ContentLength < -1 || (r.Auth.Mode != "personal" && r.Auth.Mode != "fixed" && r.Auth.Mode != "token") {
		return false
	}
	// Provider names the code host API of a gitlab call. A native sync read
	// names its knowledge base provider instead, and ValidKBSyncCall below
	// bounds that one.
	if r.Auth.Mode == "token" && r.Kind != "gitlab" {
		return false
	}
	if r.Kind != wire.KBSyncKind && !relaygit.ValidProviderRequest(r) {
		return false
	}
	if r.Auth.Token != "" && (r.Auth.Mode != "personal" || r.Kind != "gitlab" && r.Kind != "mcp" || !wire.ValidToken(r.Auth.Token)) {
		return false
	}
	// A personal access token is only meaningful for a station call that uses
	// it upstream (an adapter call or a native sync read), and it never
	// travels together with a password.
	if r.Auth.PAT != "" {
		if r.Auth.Mode != "personal" || r.Kind != "mcp" && r.Kind != wire.KBSyncKind || r.Auth.Username != "" || r.Auth.Secret != "" ||
			len(r.Auth.PAT) > wire.MaxPATBytes || !validPAT(r.Auth.PAT) {
			return false
		}
	}
	if r.Operation == string(relaygit.RepositoryActivity) {
		return r.Kind == "gitlab" && r.Target != "" && r.Adapter == "" && r.Query == "" && !r.VersionTwo && r.ContentLength == 0 && len(r.Auth.Headers) == 0 && relaygit.ValidRepositoryActivity(r.Repository, r.ActivityPath)
	}
	if r.ActivityPath != "" || r.ReleaseSHA256 != "" && r.Kind != "station" {
		return false
	}
	switch r.Kind {
	case "gitlab":
		switch r.Operation {
		case "whoami", "list_projects", "token_scopes", "discover_fetch", "discover_push", "fetch", "push":
			return r.Adapter == ""
		case "merge_requests":
			return r.Adapter == "" && r.ContentLength > 0 && r.ContentLength <= pullrequest.MaxRequestBytes
		case "api":
			return r.Adapter == "" && relaygit.ValidAPIRequest(r)
		}
	case "server":
		return r.ValidServerCall()
	case "station":
		return r.ValidStationUpgrade()
	case "mcp":
		return r.Operation == "rpc" && r.ContentLength <= 1<<20
	case wire.KBSyncKind:
		return r.ValidKBSyncCall()
	}
	return false
}
func (s *Sessions) active(ctx context.Context, ws, id pgtype.UUID, allowPaused bool) (pgtype.UUID, error) {
	session, err := s.queries.GetActiveWorkspaceRelaySession(ctx, db.GetActiveWorkspaceRelaySessionParams{ID: id, WorkspaceID: ws, AllowPaused: allowPaused})
	if errors.Is(err, pgx.ErrNoRows) {
		return pgtype.UUID{}, ErrOffline
	}
	return session, err
}

type issuedTokenKey struct{}

// WithIssuedToken passes any service token the station issues during a call
// dispatched with ctx to store, before Dispatch returns.
func WithIssuedToken(ctx context.Context, store func(token string)) context.Context {
	return context.WithValue(ctx, issuedTokenKey{}, store)
}

// Dispatch accepts a resource resolved and authorized by its GitLab or MCP service.
// It owns body, including on failure. Closing the response body cancels the exchange.
func (s *Sessions) Dispatch(ctx context.Context, workspaceID, relayID string, request Request, body io.ReadCloser) (*http.Response, error) {
	if body == nil {
		body = http.NoBody
	}
	owned := true
	defer func() {
		if owned {
			body.Close()
		}
	}()
	if !validRequest(request) {
		return nil, ErrInvalidOperation
	}
	ws, err := util.ParseUUID(workspaceID)
	if err != nil {
		return nil, ErrOffline
	}
	id, err := util.ParseUUID(relayID)
	if err != nil {
		return nil, ErrOffline
	}
	// Paused stations still accept maintenance of their own executable.
	maintenance := request.ValidStationUpgrade() && request.ResourceID == id.String()
	active, err := s.active(ctx, ws, id, maintenance)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	st := s.live[active.String()]
	if st == nil || st.workspace != ws || st.station != id {
		s.mu.Unlock()
		return nil, ErrOffline
	}
	callCtx, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(st.ctx, cancel)
	defer func() {
		if owned {
			stop()
			cancel()
		}
	}()
	callID := uuid.NewString()
	call := &pendingCall{session: st, ctx: callCtx, socket: make(chan *websocket.Conn)}
	s.calls[callID] = call
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(s.calls, callID); s.mu.Unlock() }()
	timer := time.NewTimer(15 * time.Second)
	defer timer.Stop()
	invoke := wire.Invoke{Type: "invoke", ID: callID, ResourceID: request.ResourceID, Kind: request.Kind, Operation: request.Operation}
	select {
	case st.outgoing <- invoke:
	case <-callCtx.Done():
		return nil, callCtx.Err()
	case <-timer.C:
		return nil, context.DeadlineExceeded
	}
	var conn *websocket.Conn
	select {
	case conn = <-call.socket:
	case <-callCtx.Done():
		return nil, callCtx.Err()
	case <-timer.C:
		return nil, context.DeadlineExceeded
	}
	conn.SetReadLimit(wire.MaxFrameBytes)
	request.Type = "request"
	metadata, err := json.Marshal(request)
	if err != nil || len(metadata) > wire.MaxFrameBytes {
		conn.Close()
		return nil, ErrInvalidOperation
	}
	// Cancellation must interrupt both a blocked frame read and a blocked producer.
	var once sync.Once
	finish := func() { once.Do(func() { cancel(); stop(); conn.Close(); body.Close() }) }
	context.AfterFunc(callCtx, finish)
	owned = false
	go func() {
		if err := sendRequest(conn, metadata, request, body); err != nil {
			finish()
		}
	}()
	// A station upgrade first uploads a CLI archive of tens of megabytes.
	head := 90 * time.Second
	if request.Kind == "station" {
		head = 5 * time.Minute
	}
	_ = conn.SetReadDeadline(time.Now().Add(head))
	typ, data, err := conn.ReadMessage()
	if err != nil {
		finish()
		return nil, err
	}
	var response wire.Response
	if typ != websocket.TextMessage || json.Unmarshal(data, &response) != nil || response.Type != "response" || response.Status < 200 || response.Status > 599 || strings.ContainsAny(response.ContentType, "\r\n") {
		finish()
		return nil, errProtocol
	}
	if response.ContentType != "" {
		if _, _, err := mime.ParseMediaType(response.ContentType); err != nil {
			finish()
			return nil, errProtocol
		}
	}
	_ = conn.SetReadDeadline(time.Time{})
	if response.Token != "" {
		if request.Auth.Mode != "personal" || request.Kind != "gitlab" && request.Kind != "mcp" || !wire.ValidToken(response.Token) {
			finish()
			return nil, errProtocol
		}
		if store, ok := ctx.Value(issuedTokenKey{}).(func(string)); ok {
			store(response.Token)
		}
	}
	result := &responseBody{conn: conn, finish: finish, remaining: -1}
	if request.Kind == "mcp" {
		result.remaining = 2 << 20
	} else if request.Kind == wire.KBSyncKind {
		result.remaining = wire.MaxKBSyncReplyBytes
	} else if request.Kind == "server" {
		result.remaining = wire.MaxServerResultBytes
	} else if request.Kind == "station" {
		result.remaining = 64 << 10
	}
	headers := make(http.Header)
	if request.Operation == string(relaygit.RepositoryActivity) {
		result.remaining = relaygit.MaxActivityBody
		if next := response.ActivityNextPage; next != nil {
			if *next < 0 || *next > 5 {
				finish()
				return nil, errProtocol
			}
			value := ""
			if *next > 0 {
				value = strconv.Itoa(*next)
			}
			headers.Set("X-Next-Page", value)
		}
	}
	if response.ContentType != "" {
		headers.Set("Content-Type", response.ContentType)
	}
	if response.UpstreamStatus != 0 {
		headers.Set("X-Multica-Relay-Upstream-Status", strconv.Itoa(response.UpstreamStatus))
	}
	return &http.Response{StatusCode: response.Status, Header: headers, Body: result, ContentLength: -1}, nil
}

// AcceptCall atomically consumes the invitation and verifies the current fence in PostgreSQL.
func (s *Sessions) AcceptCall(w http.ResponseWriter, r *http.Request, ws, id pgtype.UUID, callID string) {
	s.mu.Lock()
	call := s.calls[callID]
	if call == nil || call.claimed || call.session.workspace != ws || call.session.station != id || call.ctx.Err() != nil {
		s.mu.Unlock()
		http.Error(w, "invitation unavailable", 404)
		return
	}
	call.claimed = true
	s.mu.Unlock()
	// Pause only stops new dispatches. The invitation was already admitted,
	// but a revoked or replaced session must never receive its payload.
	active, err := s.active(r.Context(), ws, id, true)
	if err != nil || active != call.session.id {
		http.Error(w, "session unavailable", 403)
		return
	}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	select {
	case call.socket <- conn:
	case <-call.ctx.Done():
		conn.Close()
	}
}

func sendRequest(c *websocket.Conn, meta []byte, req Request, body io.Reader) error {
	write := func(t int, p []byte) error {
		_ = c.SetWriteDeadline(time.Now().Add(90 * time.Second))
		return c.WriteMessage(t, p)
	}
	if err := write(websocket.TextMessage, meta); err != nil {
		return err
	}
	buf := make([]byte, wire.MaxFrameBytes)
	var total int64
	for {
		n, err := body.Read(buf)
		if n > 0 {
			total += int64(n)
			if req.Kind == "mcp" && total > 1<<20 || req.ContentLength >= 0 && total > req.ContentLength {
				return errProtocol
			}
			if writeErr := write(websocket.BinaryMessage, buf[:n]); writeErr != nil {
				return writeErr
			}
		}
		if err != nil {
			if err != io.EOF {
				return err
			}
			break
		}
	}
	if req.ContentLength >= 0 && total != req.ContentLength {
		return errProtocol
	}
	return write(websocket.TextMessage, []byte(`{"type":"end"}`))
}

type responseBody struct {
	conn      *websocket.Conn
	finish    func()
	pending   []byte
	remaining int64
	ended     bool
}

func (b *responseBody) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	for len(b.pending) == 0 {
		if b.ended {
			return 0, io.EOF
		}
		t, data, err := b.conn.ReadMessage()
		if err != nil {
			b.finish()
			return 0, err
		}
		if t == websocket.TextMessage {
			var end wire.End
			b.finish()
			b.ended = true
			if json.Unmarshal(data, &end) != nil || end.Type != "end" {
				return 0, errProtocol
			}
			if end.Error != "" {
				return 0, errors.New("relay response interrupted: " + end.Error)
			}
			return 0, io.EOF
		}
		if t != websocket.BinaryMessage || b.remaining >= 0 && int64(len(data)) > b.remaining {
			b.finish()
			return 0, errProtocol
		}
		if b.remaining >= 0 {
			b.remaining -= int64(len(data))
		}
		b.pending = data
	}
	n := copy(p, b.pending)
	b.pending = b.pending[n:]
	return n, nil
}
func (b *responseBody) Close() error { b.finish(); return nil }
