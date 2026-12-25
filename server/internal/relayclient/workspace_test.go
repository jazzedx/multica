//go:build linux || windows

package relayclient

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/multica-ai/multica/server/internal/serverconn"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
	"golang.org/x/crypto/ssh"
)

func workspaceState(t *testing.T, c *Client) *calls {
	t.Helper()
	dir, err := openRelayDirectory(c.directory, true)
	if err != nil {
		t.Fatal(err)
	}
	dir.Close()
	if err := os.WriteFile(filepath.Join(c.directory, "resources.json"), []byte(`{"trust_workspace_connections":true,"trust_ssh_known_hosts":true}`), 0600); err != nil {
		t.Fatal(err)
	}
	s, err := c.newCalls(identity{})
	if err != nil {
		t.Fatal(err)
	}
	if !s.trustWorkspaceConnections || s.workspaceHTTP == nil || s.workspaceHTTP.Transport.(*http.Transport).Proxy != nil {
		t.Fatal("missing direct workspace transport")
	}
	t.Cleanup(s.workspaceHTTP.CloseIdleConnections)
	t.Cleanup(s.http.CloseIdleConnections)
	return s
}

func stationPrivateListener(t *testing.T) net.Listener {
	t.Helper()
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range addrs {
		ip, _, err := net.ParseCIDR(a.String())
		if err == nil && ip.To4() != nil && ip.IsPrivate() {
			l, err := net.Listen("tcp4", net.JoinHostPort(ip.String(), "0"))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { l.Close() })
			return l
		}
	}
	t.Skip("private IPv4 interface required for station fixture")
	return nil
}

func workspaceResource(t *testing.T, s *calls, req relayprotocol.Request, want bool) resource {
	t.Helper()
	r, ok := s.resourceFor(relayprotocol.Invoke{Kind: req.Kind, ResourceID: req.ResourceID, Operation: req.Operation}, req)
	if ok != want {
		t.Fatalf("unexpected %s/%s resource selection: %v", req.Kind, req.Operation, ok)
	}
	return r
}

func TestWorkspaceGitLabCall(t *testing.T) {
	token := rand.Text()
	var hits atomic.Int32
	upstream := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.URL.Path != "/gitlab/api/v4/user" || r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("wrong upstream route or credential")
		}
		w.Header().Set("Content-Type", "application/json")
		if hits.Load() == 2 {
			http.Redirect(w, r, "/unexpected", http.StatusFound)
			return
		}
		io.WriteString(w, `{"username":"reader"}`)
	}))
	upstream.Listener.Close()
	upstream.Listener = stationPrivateListener(t)
	upstream.StartTLS()
	defer upstream.Close()
	c := New(t.TempDir())
	c.roots = upstream.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	dir, err := openRelayDirectory(c.directory, true)
	if err != nil {
		t.Fatal(err)
	}
	dir.Close()
	if err := os.WriteFile(filepath.Join(c.directory, "resources.json"), []byte(`{"trust_workspace_connections":false}`), 0600); err != nil {
		t.Fatal(err)
	}
	disabled, err := c.newCalls(identity{})
	if err != nil {
		t.Fatal(err)
	}
	req := relayprotocol.Request{Kind: "gitlab", Operation: "whoami", ResourceID: "20000000-0000-4000-a000-000000000002", Target: upstream.URL + "/gitlab", Auth: relayprotocol.Auth{Mode: "fixed", Username: "oauth2", Secret: token}}
	workspaceResource(t, disabled, req, false)
	s := workspaceState(t, c)
	// httptest's certificate covers example.com. Keep CA verification and production dialing.
	s.workspaceHTTP.Transport.(*http.Transport).TLSClientConfig.ServerName = "example.com"
	s.resources["20000000-0000-4000-a000-000000000003"] = resource{Kind: "gitlab", Target: req.Target, CredentialFile: filepath.Join(t.TempDir(), "other-binding")}
	r := workspaceResource(t, s, req, true)
	if !r.workspace || r.CredentialFile != "" {
		t.Fatal("workspace call inherited station binding")
	}
	resp, err := s.perform(t.Context(), r, req, http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(resp.Body)
	resp.Body.Close()
	if err != nil || string(data) != `{"username":"reader"}` {
		t.Fatalf("unexpected response %q %v", data, err)
	}
	_, err = s.perform(t.Context(), r, req, http.NoBody)
	if err == nil || hits.Load() != 2 {
		t.Fatalf("redirect followed or accepted, hits %d, err %v", hits.Load(), err)
	}
	s.resources[req.ResourceID] = resource{Kind: "gitlab", ID: req.ResourceID, Target: "https://pinned.example.com"}
	workspaceResource(t, s, req, false)
}

func TestWorkspaceSSHConfirmation(t *testing.T) {
	l := stationPrivateListener(t)
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		t.Fatal(err)
	}
	pin := ssh.FingerprintSHA256(signer.PublicKey())
	var attempts atomic.Int32
	cfg := ssh.ServerConfig{PasswordCallback: func(ssh.ConnMetadata, []byte) (*ssh.Permissions, error) {
		attempts.Add(1)
		return nil, errors.New("fixture authentication")
	}}
	cfg.AddHostKey(signer)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			conn, err := l.Accept()
			if err != nil {
				return
			}
			ssh.NewServerConn(conn, &cfg)
			conn.Close()
		}
	}()
	defer func() { l.Close(); <-done }()
	c := New(t.TempDir())
	s := workspaceState(t, c)
	host := l.Addr().(*net.TCPAddr)
	for _, protocol := range []string{"ssh", "sftp"} {
		t.Run(protocol, func(t *testing.T) {
			target := serverconn.Target{Name: "fixture", Protocol: protocol, Host: host.IP.String(), Port: host.Port, Username: "reader", AuthType: "password"}
			if err := target.Validate(); err != nil {
				t.Fatal(err)
			}
			id := target.RelayResourceID()
			run := func(op, path, secret string) (*http.Response, error) {
				t.Helper()
				b, err := json.Marshal(serverconn.RelayCall{Target: target, Secret: secret, Path: path})
				if err != nil {
					t.Fatal(err)
				}
				req := relayprotocol.Request{Kind: "server", ResourceID: id, Operation: op, ContentLength: int64(len(b)), Auth: relayprotocol.Auth{Mode: "fixed"}}
				r := workspaceResource(t, s, req, true)
				return s.perform(t.Context(), r, req, bytes.NewReader(b))
			}
			before := attempts.Load()
			if _, err := run("test", "", "fixture"); !errors.Is(err, errDenied) {
				t.Fatalf("credentialed probe: %v", err)
			}
			if _, err := run("read", "/uptime", "fixture"); !errors.Is(err, errDenied) {
				t.Fatalf("unconfirmed read: %v", err)
			}
			res, err := run("test", "", "")
			if err != nil {
				t.Fatal(err)
			}
			var observed struct {
				Fingerprint string `json:"host_fingerprint"`
			}
			err = json.NewDecoder(res.Body).Decode(&observed)
			res.Body.Close()
			if err != nil || res.StatusCode != 409 || observed.Fingerprint != pin {
				t.Fatalf("probe status %d fingerprint %s err %v", res.StatusCode, observed.Fingerprint, err)
			}
			target.Fingerprint = ssh.FingerprintSHA256(fixturePublicKey(t))
			if _, err := run("test", "", "fixture"); err == nil || attempts.Load() != before {
				t.Fatalf("wrong pin reached authentication, err %v", err)
			}
			target.Fingerprint = pin
			if protocol == "ssh" {
				if _, err := run("read", "/other", "fixture"); !errors.Is(err, errInvalid) || attempts.Load() != before {
					t.Fatalf("unexpected /proc read reached authentication, err %v", err)
				}
			}
			if _, err := run("test", "", "fixture"); err == nil || attempts.Load() != before+1 {
				t.Fatalf("confirmed pin did not reach fixture authentication, err %v", err)
			}
		})
	}
}
