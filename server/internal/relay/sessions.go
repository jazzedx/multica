// Package relay connects approved resource operations to authenticated workspace stations.
package relay

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

var upgrader = websocket.Upgrader{HandshakeTimeout: 5 * time.Second}
var ErrOffline = errors.New("workspace relay offline")

const heartbeat = 30 * time.Second
const readTimeout = 90 * time.Second
const writeTimeout = 5 * time.Second

type Sessions struct {
	pool         *pgxpool.Pool
	queries      *db.Queries
	mu           sync.Mutex
	live         map[string]*session
	calls        map[string]*pendingCall
	listener     *pgx.Conn
	stopListener context.CancelFunc
}
type session struct {
	id, station, workspace pgtype.UUID
	ctx                    context.Context
	cancel                 context.CancelFunc
	stop                   chan int
	outgoing               chan wire.Invoke
}

func NewSessions(pool *pgxpool.Pool) *Sessions {
	return &Sessions{pool: pool, queries: db.New(pool), live: make(map[string]*session), calls: make(map[string]*pendingCall)}
}

// Establish LISTEN before claiming a station. A dedicated connection is shared by
// all control sockets on this API process and released when the last socket exits.
func (s *Sessions) subscribe(ctx context.Context, st *session) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.listener == nil {
		startup, cancel := context.WithTimeout(ctx, writeTimeout)
		defer cancel()
		conn, err := pgx.ConnectConfig(startup, s.pool.Config().ConnConfig)
		if err != nil {
			return err
		}
		if _, err = conn.Exec(startup, "LISTEN workspace_relay_session_end"); err != nil {
			conn.Close(startup)
			return err
		}
		watch, stop := context.WithCancel(context.Background())
		s.listener = conn
		s.stopListener = stop
		go s.watch(watch, conn)
	}
	s.live[st.id.String()] = st
	return nil
}
func (s *Sessions) unlisten(st *session) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.live, st.id.String())
	if len(s.live) == 0 && s.listener != nil {
		s.stopListener()
		s.listener = nil
	}
}
func (s *Sessions) watch(ctx context.Context, conn *pgx.Conn) {
	defer conn.Close(context.Background())
	for {
		n, err := conn.WaitForNotification(ctx)
		s.mu.Lock()
		if s.listener != conn {
			s.mu.Unlock()
			return
		}
		if err != nil {
			s.listener = nil
			s.stopListener()
			for _, st := range s.live {
				st.shutdown(websocket.CloseInternalServerErr)
			}
			s.mu.Unlock()
			return
		}
		id, reason, _ := strings.Cut(n.Payload, ":")
		if st := s.live[id]; st != nil {
			code := websocket.CloseGoingAway
			if reason == "revoked" {
				code = websocket.ClosePolicyViolation
			}
			st.shutdown(code)
		}
		s.mu.Unlock()
	}
}
func (st *session) shutdown(code int) {
	select {
	case st.stop <- code:
	default:
	}
	st.cancel()
}
func closeFrame(c *websocket.Conn, code int) {
	_ = c.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(code, ""), time.Now().Add(writeTimeout))
}
func (s *Sessions) Connect(w http.ResponseWriter, r *http.Request, ws, id pgtype.UUID, hash string) {
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	st := &session{id: pgtype.UUID{Bytes: uuid.New(), Valid: true}, station: id, workspace: ws, ctx: ctx, cancel: cancel, stop: make(chan int, 1), outgoing: make(chan wire.Invoke)}
	if err := s.subscribe(ctx, st); err != nil {
		http.Error(w, "relay service unavailable", 503)
		return
	}
	defer s.unlisten(st)
	c, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer c.Close()
	runtime := r.Header.Get(wire.RuntimeHeader)
	if wire.ParseRuntimeReport(runtime).Version == "" {
		runtime = ""
	}
	n, err := s.queries.ClaimWorkspaceRelaySession(ctx, db.ClaimWorkspaceRelaySessionParams{ID: id, SessionID: st.id, CredentialHash: hash, Runtime: runtime})
	if err != nil {
		closeFrame(c, 1011)
		return
	}
	if n == 0 {
		closeFrame(c, 1008)
		return
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), writeTimeout)
		defer cancel()
		_ = s.queries.ReleaseWorkspaceRelaySession(ctx, db.ReleaseWorkspaceRelaySessionParams{ID: id, SessionID: st.id})
	}()
	c.SetReadLimit(4096)
	_ = c.SetReadDeadline(time.Now().Add(readTimeout))
	pongs := make(chan struct{}, 1)
	c.SetPongHandler(func(string) error {
		if err := c.SetReadDeadline(time.Now().Add(readTimeout)); err != nil {
			return err
		}
		select {
		case pongs <- struct{}{}:
		default:
		}
		return nil
	})
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		_, _, err := c.NextReader()
		if err == nil {
			closeFrame(c, websocket.CloseUnsupportedData)
		}
	}()
	defer func() { cancel(); c.Close(); <-finished }()
	var lastTouch time.Time
	ticker := time.NewTicker(heartbeat)
	defer ticker.Stop()
	for {
		select {
		case <-finished:
			return
		case code := <-st.stop:
			closeFrame(c, code)
			return
		case <-ticker.C:
			if err := c.WriteControl(websocket.PingMessage, nil, time.Now().Add(writeTimeout)); err != nil {
				return
			}
		case <-pongs:
			// Coalesce unsolicited pongs so one station cannot amplify database writes.
			if time.Since(lastTouch) < heartbeat/2 {
				continue
			}
			lastTouch = time.Now()
			if _, err := s.queries.TouchWorkspaceRelaySession(ctx, db.TouchWorkspaceRelaySessionParams{ID: id, SessionID: st.id}); err != nil && ctx.Err() == nil {
				closeFrame(c, websocket.CloseInternalServerErr)
				return
			}
			// A fenced session receives its precise close reason from the listener.
		case msg := <-st.outgoing:
			_ = c.SetWriteDeadline(time.Now().Add(writeTimeout))
			if c.WriteJSON(msg) != nil {
				return
			}
		}
	}
}
