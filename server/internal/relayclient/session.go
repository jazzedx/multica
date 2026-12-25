//go:build linux || windows

package relayclient

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

var ErrCredentialRejected = errors.New("relay authorization rejected; register with a new enrollment code")
var errReconnect = errors.New("relay disconnected")

func (c *Client) Run(ctx context.Context) error {
	id, err := loadIdentity(c.directory)
	if err != nil {
		return fmt.Errorf("load relay registration: %w", err)
	}
	endpoint := "wss" + strings.TrimPrefix(id.ServerURL, "https") + "/api/relay/connect"
	state, err := c.newCalls(id)
	if err != nil {
		return err
	}
	defer state.http.CloseIdleConnections()
	if state.workspaceHTTP != nil {
		defer state.workspaceHTTP.CloseIdleConnections()
	}
	report := runningReport(c.Version)
	delay := c.retryDelay
	for ctx.Err() == nil {
		ws, err := c.dial(ctx, endpoint, id.Token, report)
		if err == nil {
			delay = c.retryDelay
			err = c.serve(ctx, ws, state)
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !errors.Is(err, errReconnect) {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(delay):
		}
		delay = min(delay*2, 30*time.Second)
	}
	return ctx.Err()
}

func (c *Client) connect(ctx context.Context, endpoint, token string) (*websocket.Conn, error) {
	return c.dial(ctx, endpoint, token, "")
}

func (c *Client) dial(ctx context.Context, endpoint, token, report string) (*websocket.Conn, error) {
	dialer := *websocket.DefaultDialer
	dialer.HandshakeTimeout = 15 * time.Second
	dialer.TLSClientConfig = &tls.Config{RootCAs: c.roots, MinVersion: tls.VersionTLS12}
	// Cancellation can occur while the HTTP upgrade is waiting for a response.
	var stop func() bool
	dialer.NetDialContext = func(dialCtx context.Context, network, addr string) (net.Conn, error) {
		conn, err := (&net.Dialer{}).DialContext(dialCtx, network, addr)
		if err == nil {
			stop = context.AfterFunc(ctx, func() { conn.Close() })
		}
		return conn, err
	}
	headers := http.Header{"Authorization": {"Bearer " + token}}
	if report != "" {
		headers.Set(relayprotocol.RuntimeHeader, report)
	}
	conn, resp, err := dialer.DialContext(ctx, endpoint, headers)
	if stop != nil {
		stop()
	}
	if err == nil {
		return conn, nil
	}
	if resp != nil {
		defer resp.Body.Close()
		// During a reverse-proxy cutover a verified TLS endpoint may
		// briefly fail to recognize HTTPS. Retry only this specific
		// response, always against the same secure endpoint.
		if resp.StatusCode == http.StatusBadRequest {
			var body struct {
				Error string `json:"error"`
			}
			if json.NewDecoder(io.LimitReader(resp.Body, 512)).Decode(&body) == nil && body.Error == "HTTPS required" {
				return nil, errReconnect
			}
		}
		status := resp.StatusCode
		switch {
		case status == 401 || status == 403:
			return nil, ErrCredentialRejected
		case status == 408 || status == 429 || status >= 500:
			return nil, errReconnect
		default:
			return nil, fmt.Errorf("relay connection rejected (HTTP %d)", status)
		}
	}
	var certErr *tls.CertificateVerificationError
	if errors.As(err, &certErr) {
		return nil, errors.New("relay server certificate verification failed")
	}
	return nil, errReconnect
}

func (c *Client) serve(ctx context.Context, ws *websocket.Conn, state *calls) error {
	defer ws.Close()
	callCtx, cancel := context.WithCancel(ctx)
	var group sync.WaitGroup
	defer func() { cancel(); group.Wait() }()
	closeFrame := func(code int) {
		_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(code, ""), time.Now().Add(time.Second))
	}
	stop := context.AfterFunc(ctx, func() { closeFrame(websocket.CloseNormalClosure); ws.Close() })
	defer stop()
	ws.SetReadLimit(4096)
	ping := ws.PingHandler()
	ws.SetPingHandler(func(payload string) error {
		if err := ws.SetReadDeadline(time.Now().Add(c.idleTimeout)); err != nil {
			return err
		}
		return ping(payload)
	})
	if err := ws.SetReadDeadline(time.Now().Add(c.idleTimeout)); err != nil {
		return errReconnect
	}
	var installed atomic.Pointer[string]
	go func() {
		select {
		case path := <-state.upgraded:
			installed.Store(&path)
			closeFrame(websocket.CloseGoingAway)
			ws.Close()
		case <-callCtx.Done():
		}
	}()
	for {
		kind, raw, err := ws.ReadMessage()
		if path := installed.Load(); path != nil {
			return &UpgradeInstalled{Path: *path}
		}
		if err != nil {
			if websocket.IsCloseError(err, websocket.ClosePolicyViolation) {
				return ErrCredentialRejected
			}
			if errors.Is(err, websocket.ErrReadLimit) {
				return errors.New("relay message exceeded the size limit")
			}
			return errReconnect
		}
		var i relayprotocol.Invoke
		if kind != websocket.TextMessage || strictJSON(raw, &i) != nil || i.Type != "invoke" || !canonicalUUID(i.ID) || !canonicalUUID(i.ResourceID) {
			closeFrame(websocket.CloseUnsupportedData)
			return errors.New("unsupported relay control message")
		}
		c.invoke(callCtx, &group, state, i)
	}
}
