package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/realtime"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/testutil"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestWorkspaceRelayDispatch(t *testing.T) {
	f := testutil.New(testPool, testWorkspaceID, testUserID)
	station := func() (string, string) {
		id := uuid.NewString()
		token := "mrs_" + id + "." + strings.Repeat("x", 43)
		f.Insert(t, "workspace_relay", testutil.Cols{"id": id, "workspace_id": testWorkspaceID, "name": "stream", "platform": "linux", "credential_hash": auth.HashToken(token)})
		return id, token
	}
	id, key := station()
	_, other := station()
	router, h := NewRouterWithOptions(testPool, realtime.NewHub(), events.New(), analytics.NoopClient{}, nil, RouterOptions{})
	s := httptest.NewTLSServer(router)
	defer s.Close()
	dial := func(path, key string, status int) *websocket.Conn {
		t.Helper()
		d := websocket.Dialer{TLSClientConfig: s.Client().Transport.(*http.Transport).TLSClientConfig}
		c, resp, err := d.Dial("wss"+strings.TrimPrefix(s.URL, "https")+path, http.Header{"Authorization": []string{"Bearer " + key}})
		if resp == nil || resp.StatusCode != status {
			t.Fatalf("%s: expected %d: %v", path, status, err)
		}
		resp.Body.Close()
		if c != nil {
			c.SetReadDeadline(time.Now().Add(5 * time.Second))
			t.Cleanup(func() { c.Close() })
		}
		return c
	}
	control := dial("/api/relay/connect", key, 101)
	defer control.Close()
	deadline := time.Now().Add(time.Second)
	for {
		var live bool
		if err := testPool.QueryRow(t.Context(), "SELECT session_id IS NOT NULL FROM workspace_relay WHERE id=$1", id).Scan(&live); err != nil {
			t.Fatal(err)
		}
		if live {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("station did not claim session")
		}
		time.Sleep(5 * time.Millisecond)
	}
	req := wire.Request{Kind: "mcp", Operation: "rpc", ResourceID: uuid.NewString(), Target: "https://mcp.example.test/api", ContentLength: -1, Auth: wire.Auth{Mode: "personal", Secret: "fixture-secret"}}
	if _, err := h.RelaySessions.Dispatch(t.Context(), uuid.NewString(), id, req, nil); !errors.Is(err, relay.ErrOffline) {
		t.Fatalf("foreign workspace: %v", err)
	}
	invalid := req
	invalid.Operation = "shell"
	if _, err := h.RelaySessions.Dispatch(t.Context(), testWorkspaceID, id, invalid, nil); !errors.Is(err, relay.ErrInvalidOperation) {
		t.Fatal("accepted unknown operation")
	}
	type outcome struct {
		resp *http.Response
		err  error
	}
	exchange := func(ctx context.Context, req wire.Request, body io.ReadCloser, afterInvite func()) (chan outcome, *websocket.Conn) {
		t.Helper()
		out := make(chan outcome, 1)
		go func() {
			resp, err := h.RelaySessions.Dispatch(ctx, testWorkspaceID, id, req, body)
			out <- outcome{resp, err}
		}()
		var invoke wire.Invoke
		if err := control.ReadJSON(&invoke); err != nil {
			t.Fatal(err)
		}
		if invoke.Type != "invoke" || invoke.ResourceID != req.ResourceID || invoke.Kind != req.Kind || invoke.Operation != req.Operation {
			t.Fatal("invalid control message")
		}
		if afterInvite != nil {
			afterInvite()
		}
		path := "/api/relay/calls/" + invoke.ID
		dial(path, other, 404)
		c := dial(path, key, 101)
		dial(path, key, 404)
		var metadata wire.Request
		if err := c.ReadJSON(&metadata); err != nil {
			t.Fatal(err)
		}
		if metadata.Type != "request" || metadata.Auth.Secret != req.Auth.Secret || metadata.ResourceID != req.ResourceID {
			t.Fatal("bad request metadata")
		}
		return out, c
	}
	receive := func(ch chan outcome) outcome {
		t.Helper()
		select {
		case o := <-ch:
			return o
		case <-time.After(4 * time.Second):
			t.Fatal("dispatch did not finish")
			return outcome{}
		}
	}
	// Pause between the invitation and its authenticated data connection.
	// This transfer must complete, while a new dispatch cannot use the station.
	payload := bytes.Repeat([]byte("a"), wire.MaxFrameBytes+13)
	out, c := exchange(t.Context(), req, io.NopCloser(bytes.NewReader(payload)), func() {
		f.Exec(t, "UPDATE workspace_relay SET paused=true WHERE id=$1", id)
	})
	if _, err := h.RelaySessions.Dispatch(t.Context(), testWorkspaceID, id, req, nil); !errors.Is(err, relay.ErrOffline) {
		t.Fatalf("paused station accepted new work: %v", err)
	}
	if err := c.WriteJSON(wire.Response{Type: "response", Status: 201, ContentType: "application/json"}); err != nil {
		t.Fatal(err)
	}
	o := receive(out)
	if o.err != nil || o.resp.StatusCode != 201 || o.resp.Header.Get("Content-Type") != "application/json" {
		t.Fatalf("response header: %v", o.err)
	}
	var received bytes.Buffer
	for received.Len() < len(payload) {
		typ, msg, err := c.ReadMessage()
		if err != nil || typ != websocket.BinaryMessage || len(msg) > wire.MaxFrameBytes {
			t.Fatal("invalid request chunk", err)
		}
		received.Write(msg)
	}
	var end wire.End
	if err := c.ReadJSON(&end); err != nil || end.Type != "end" || !bytes.Equal(received.Bytes(), payload) {
		t.Fatalf("request boundary: %v", err)
	}
	c.WriteMessage(websocket.BinaryMessage, []byte(`{"ok":true}`))
	c.WriteJSON(wire.End{Type: "end"})
	data, err := io.ReadAll(o.resp.Body)
	o.resp.Body.Close()
	if err != nil || string(data) != `{"ok":true}` {
		t.Fatalf("response body: %v", err)
	}
	c.Close()
	// An administrator can still perform station maintenance while paused.
	upgrade := wire.Request{Kind: "station", Operation: "upgrade", ResourceID: id, Target: "linux/amd64", ContentLength: 1, ReleaseSHA256: sha256Hex([]byte("a")), Auth: wire.Auth{Mode: "fixed"}}
	maintenance, socket := exchange(t.Context(), upgrade, io.NopCloser(strings.NewReader("a")), nil)
	if err := socket.WriteJSON(wire.Response{Type: "response", Status: 200}); err != nil {
		t.Fatal(err)
	}
	installed := receive(maintenance)
	if installed.err != nil || installed.resp.StatusCode != 200 {
		t.Fatal("maintenance failed", installed.err)
	}
	installed.resp.Body.Close()
	socket.Close()
	f.Exec(t, "UPDATE workspace_relay SET paused=false WHERE id=$1", id)
	start := func(ctx context.Context, body io.ReadCloser) (chan outcome, *websocket.Conn) {
		t.Helper()
		return exchange(ctx, req, body, nil)
	}
	// A stalled upload does not block a second call. Client cancellation releases both its socket and pipe.
	cancelCtx, cancel := context.WithCancel(t.Context())
	defer cancel()
	stall, writer := io.Pipe()
	defer writer.Close()
	blocked, firstSocket := start(cancelCtx, stall)
	otherCall, nextSocket := start(t.Context(), nil)
	if err := nextSocket.WriteJSON(wire.Response{Type: "response", Status: 204}); err != nil {
		t.Fatal(err)
	}
	if err := nextSocket.WriteJSON(wire.End{Type: "end"}); err != nil {
		t.Fatal(err)
	}
	completed := receive(otherCall)
	if completed.err != nil || completed.resp.StatusCode != 204 {
		t.Fatal("concurrent call failed", completed.err)
	}
	completed.resp.Body.Close()
	nextSocket.Close()
	cancel()
	if receive(blocked).err == nil {
		t.Fatal("cancelled call returned success")
	}
	if _, _, err := firstSocket.ReadMessage(); err == nil {
		t.Fatal("cancelled socket still open")
	}
	if _, err := writer.Write([]byte("x")); !errors.Is(err, io.ErrClosedPipe) {
		t.Fatal("cancelled request pipe still open", err)
	}
	// A replacement control socket invalidates an active data socket and cancels a blocked producer.
	source, sink := io.Pipe()
	defer sink.Close()
	inFlight, dataSocket := start(t.Context(), source)
	replacement := dial("/api/relay/connect", key, 101)
	defer replacement.Close()
	_, _, err = control.ReadMessage()
	if !websocket.IsCloseError(err, 1001) {
		t.Fatalf("replacement control close: %v", err)
	}
	if receive(inFlight).err == nil {
		t.Fatal("in-flight call survived replacement")
	}
	if _, _, err := dataSocket.ReadMessage(); err == nil {
		t.Fatal("data socket survived replacement")
	}
	if _, err := sink.Write([]byte("x")); !errors.Is(err, io.ErrClosedPipe) {
		t.Fatalf("request was not cancelled: %v", err)
	}
}
