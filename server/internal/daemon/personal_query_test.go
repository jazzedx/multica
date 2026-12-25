package daemon

import (
	"bytes"
	"context"
	"encoding/pem"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/daemonws"
	"github.com/multica-ai/multica/server/internal/personalroute"
)

// The subprocess starts with the fixture CA already in its TLS root store and
// exercises the production dialer, capability handshake, process pipes and reply.
func TestPersonalDaemonWSS(t *testing.T) {
	if base := os.Getenv("TEST_PERSONAL_DAEMON_WSS"); base != "" {
		p, err := loadPersonalProvider(base)
		if err != nil || p == nil {
			t.Fatal("provider config")
		}
		d := New(Config{ServerBaseURL: base, HeartbeatInterval: time.Hour}, slog.Default())
		d.personal = p
		_, err = d.runTaskWakeupConnection(t.Context(), []string{p.route.RuntimeID}, make(chan taskWakeup, 4), make(chan struct{}))
		if err == nil {
			t.Fatal("socket did not disconnect")
		}
		return
	}
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("Python 3 required for runtime integration")
	}
	dir := t.TempDir()
	id := uuid.NewString()
	key := filepath.Join(dir, "key")
	if err = os.WriteFile(key, []byte(strings.Repeat("a1", 32)), 0600); err != nil {
		t.Fatal(err)
	}
	h := daemonws.NewHub()
	r, err := personalroute.Load(id, key)
	if err != nil {
		t.Fatal(err)
	}
	h.ConfigurePersonalRoute(r)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		h.HandleWebSocket(w, req, daemonws.ClientIdentity{RuntimeIDs: []string{id}, SecureTransport: req.TLS != nil, Capabilities: req.Header.Get("X-Client-Capabilities")})
	}))
	defer server.Close()
	cert := filepath.Join(dir, "ca.pem")
	if err = os.WriteFile(cert, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	helper := filepath.Join(dir, "helper.py")
	code := `import json,sys,os
q=json.load(sys.stdin)
assert len(sys.argv)==1 and sys.flags.isolated and not os.environ.get('TEST_SHELL_SECRET')
if q['name']=='large': print(json.dumps({'text':'x'*100000}))
elif q['name']=='error': print(q,file=sys.stderr); sys.exit(2)
else: print(json.dumps({'result':q['name']}))
`
	if err = os.WriteFile(helper, []byte(code), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MULTICA_POISSON_PYTHON", python)
	t.Setenv("MULTICA_POISSON_HELPER", helper)
	t.Setenv("MULTICA_POISSON_RUNTIME_ID", id)
	t.Setenv("MULTICA_POISSON_RUNTIME_KEY_FILE", key)
	t.Setenv("TEST_SHELL_SECRET", "must-not-inherit")
	if p, e := loadPersonalProvider("http://localhost"); e == nil || p != nil {
		t.Fatal("plaintext enabled")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestPersonalDaemonWSS$")
	cmd.Env = append(os.Environ(), "TEST_PERSONAL_DAEMON_WSS="+server.URL, "SSL_CERT_FILE="+cert)
	var output bytes.Buffer
	cmd.Stdout = &output
	cmd.Stderr = &output
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		cmd.Process.Kill()
		cmd.Wait()
		if strings.Contains(output.String(), "fixture-credential") {
			t.Error("child leaked input")
		}
	}()
	for h.RuntimeConnectionCount(id) != 1 {
		if ctx.Err() != nil {
			t.Fatal("daemon failed to register")
		}
		time.Sleep(10 * time.Millisecond)
	}
	for _, name := range []string{"alpha", "large", "error"} {
		got, err := h.DispatchPersonalQuery(ctx, id, []byte(fmt.Sprintf(`{"name":%q,"fixture":"fixture-credential"}`, name)))
		switch name {
		case "large":
			if err != nil || len(got) < 100000 {
				t.Fatal("large response failed", err)
			}
		case "error":
			if err == nil || len(got) != 0 {
				t.Fatal("upstream error not sanitized")
			}
		default:
			if err != nil || !bytes.Contains(got, []byte("alpha")) {
				t.Fatal("no scoped result", err)
			}
		}
	}
	if got, err := h.DispatchPersonalQuery(ctx, uuid.NewString(), []byte(`{}`)); err == nil || len(got) > 0 {
		t.Fatal("wrong runtime accepted")
	}
}
