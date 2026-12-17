//go:build linux || windows

package relayclient

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestReportAfterInstalledExecutableIsReplaced(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux executable replacement")
	}
	if expected := os.Getenv("MULTICA_TEST_REPLACED_RELAY_DIGEST"); expected != "" {
		// The parent replaced the installed binary before instructing this process to report.
		fmt.Println("ready")
		if _, err := io.Copy(io.Discard, os.Stdin); err != nil {
			t.Fatal(err)
		}
		if got := runningReport("0.14.0"); !strings.HasSuffix(got, " "+expected) {
			t.Fatalf("reported %q, expected running digest %s", got, expected)
		}
		return
	}
	dir := t.TempDir()
	installed := filepath.Join(dir, "multica")
	source, err := os.Open("/proc/self/exe")
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	f, err := os.OpenFile(installed, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0700)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.New()
	_, err = io.Copy(io.MultiWriter(f, digest), source)
	if closeErr := f.Close(); err != nil || closeErr != nil {
		t.Fatalf("copy executable: %v %v", err, closeErr)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, installed, "-test.run=^TestReportAfterInstalledExecutableIsReplaced$")
	cmd.Env = append(os.Environ(), fmt.Sprintf("MULTICA_TEST_REPLACED_RELAY_DIGEST=%x", digest.Sum(nil)))
	cmd.Stderr = os.Stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer stdin.Close()
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	var ready string
	if _, err := fmt.Fscanln(stdout, &ready); err != nil || ready != "ready" {
		t.Fatalf("child start: %s %v", ready, err)
	}
	replacement := filepath.Join(dir, "next")
	if err := os.WriteFile(replacement, []byte("replacement"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(replacement, installed); err != nil {
		t.Fatal(err)
	}
	stdin.Close()
	output, _ := io.ReadAll(stdout)
	if err := cmd.Wait(); err != nil {
		t.Fatalf("child: %s: %v", output, err)
	}
}

func enrolled(t *testing.T, connect http.HandlerFunc) *Client {
	t.Helper()
	token := rand.Text()
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/relay/enroll", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]string{"relay_id": "relay-1", "token": token})
	})
	mux.HandleFunc("GET /api/relay/connect", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("missing relay credential")
			w.WriteHeader(401)
			return
		}
		connect(w, r)
	})
	server := httptest.NewTLSServer(mux)
	t.Cleanup(server.Close)
	c := New(t.TempDir())
	c.roots = server.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	c.retryDelay = time.Millisecond
	if err := c.Enroll(t.Context(), server.URL, rand.Text()); err != nil {
		t.Fatal(err)
	}
	return c
}

func TestReconnectAfterIdleThenStopOnRejectedHandshake(t *testing.T) {
	for _, status := range []int{401, 403} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			var connections atomic.Int32
			c := enrolled(t, func(w http.ResponseWriter, r *http.Request) {
				if got := r.Header.Get("X-Multica-Relay-Runtime"); got != runningReport("0.14.0") || got == "" {
					t.Error("control reconnect omitted the running binary identity")
				}
				if connections.Add(1) > 1 {
					w.WriteHeader(status)
					return
				}
				upgrader := websocket.Upgrader{}
				ws, err := upgrader.Upgrade(w, r, nil)
				if err != nil {
					t.Error(err)
					return
				}
				defer ws.Close()
				ws.SetReadDeadline(time.Now().Add(4 * time.Second))
				ws.NextReader()
			})
			c.Version = "0.14.0"
			c.idleTimeout = 50 * time.Millisecond
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			if err := c.Run(ctx); !errors.Is(err, ErrCredentialRejected) || connections.Load() != 2 {
				t.Fatalf("expected one idle reconnect then rejection: err=%v attempts=%d", err, connections.Load())
			}
		})
	}
}

func TestCancellationInterruptsUpgradeIdleReadAndRetry(t *testing.T) {
	for _, phase := range []string{"upgrade", "idle", "backoff"} {
		t.Run(phase, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			started := make(chan struct{})
			closed := make(chan error, 1)
			c := enrolled(t, func(w http.ResponseWriter, r *http.Request) {
				switch phase {
				case "upgrade":
					close(started)
					<-r.Context().Done()
				case "idle":
					upgrader := websocket.Upgrader{}
					ws, err := upgrader.Upgrade(w, r, nil)
					if err != nil {
						t.Error(err)
						return
					}
					defer ws.Close()
					ws.SetReadDeadline(time.Now().Add(4 * time.Second))
					ws.SetPongHandler(func(string) error { close(started); return nil })
					ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(time.Second))
					_, _, err = ws.NextReader()
					closed <- err
				case "backoff":
					w.WriteHeader(503)
					close(started)
				}
			})
			c.retryDelay = time.Minute
			done := make(chan error, 1)
			go func() { done <- c.Run(ctx) }()
			select {
			case <-started:
			case <-time.After(4 * time.Second):
				t.Fatal("client did not reach server")
			}
			cancel()
			select {
			case err := <-done:
				if !errors.Is(err, context.Canceled) {
					t.Fatal(err)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("cancellation timed out")
			}
			if phase == "idle" {
				select {
				case err := <-closed:
					if !websocket.IsCloseError(err, websocket.CloseNormalClosure) {
						t.Errorf("expected a normal close, got %v", err)
					}
				case <-time.After(time.Second):
					t.Error("server did not see close")
				}
			}
		})
	}
}

func TestUnknownApplicationMessageClosesConnection(t *testing.T) {
	closed := make(chan error, 1)
	c := enrolled(t, func(w http.ResponseWriter, r *http.Request) {
		upgrader := websocket.Upgrader{}
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.Close()
		ws.SetReadDeadline(time.Now().Add(4 * time.Second))
		ws.WriteMessage(websocket.TextMessage, []byte("unsupported"))
		_, _, err = ws.NextReader()
		closed <- err
	})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if err := c.Run(ctx); err == nil || ctx.Err() != nil {
		t.Fatal("client did not stop on unsupported data")
	}
	select {
	case err := <-closed:
		if !websocket.IsCloseError(err, websocket.CloseUnsupportedData) {
			t.Errorf("unexpected close %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("server did not receive close")
	}
}

func TestPingPongAndRevocationStopsRun(t *testing.T) {
	var connections atomic.Int32
	c := enrolled(t, func(w http.ResponseWriter, r *http.Request) {
		connections.Add(1)
		upgrader := websocket.Upgrader{}
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.Close()
		ws.SetReadDeadline(time.Now().Add(4 * time.Second))
		ws.SetPongHandler(func(s string) error {
			if s != "heartbeat" {
				t.Error("pong did not echo ping payload")
			}
			return ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "revoked"), time.Now().Add(time.Second))
		})
		if err := ws.WriteControl(websocket.PingMessage, []byte("heartbeat"), time.Now().Add(time.Second)); err != nil {
			t.Error(err)
			return
		}
		ws.NextReader()
	})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if err := c.Run(ctx); !errors.Is(err, ErrCredentialRejected) || connections.Load() != 1 {
		t.Fatalf("expected immediate termination on revocation, err=%v attempts=%d", err, connections.Load())
	}
}

func TestRelayReconnectsAfterProxyCutover(t *testing.T) {
	var calls atomic.Int32
	c := enrolled(t, func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":"HTTPS required"}`)
			return
		}
		w.WriteHeader(http.StatusForbidden)
	})
	if err := c.Run(t.Context()); !errors.Is(err, ErrCredentialRejected) || calls.Load() != 2 {
		t.Fatalf("expected a transient proxy failure then a terminal denial, got %v after %d attempts", err, calls.Load())
	}
}
