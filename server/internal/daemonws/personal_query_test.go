package daemonws

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/internal/personalroute"
)

func TestPersonalRouteRequiresVerifiedHost(t *testing.T) {
	id := uuid.NewString()
	keyFile := filepath.Join(t.TempDir(), "key")
	load := func(v string) *personalroute.Route {
		t.Helper()
		if err := os.WriteFile(keyFile, []byte(strings.Repeat(v, 32)), 0600); err != nil {
			t.Fatal(err)
		}
		r, err := personalroute.Load(id, keyFile)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	route := load("ab")
	other := load("cd")
	for _, tc := range []struct {
		name                      string
		secure, capable, wrongKey bool
	}{{"old daemon", true, false, false}, {"insecure", false, true, false}, {"wrong host key", true, true, true}} {
		t.Run(tc.name, func(t *testing.T) {
			h := NewHub()
			h.ConfigurePersonalRoute(route)
			srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				h.HandleWebSocket(w, r, ClientIdentity{SecureTransport: tc.secure, Capabilities: r.Header.Get("X-Client-Capabilities"), RuntimeIDs: []string{id}})
			}))
			defer srv.Close()
			headers := http.Header{}
			if tc.capable {
				headers.Set("X-Client-Capabilities", personalroute.Capability)
			}
			d := websocket.Dialer{TLSClientConfig: &tls.Config{RootCAs: srv.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs}}
			c, resp, err := d.Dial("wss"+strings.TrimPrefix(srv.URL, "https"), headers)
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			challenge := resp.Header.Get(personalroute.ChallengeHeader)
			if tc.wrongKey {
				if challenge == "" {
					t.Fatal("missing challenge")
				}
				proof, err := other.Seal(personalroute.Proof, challenge, nil)
				if err != nil {
					t.Fatal(err)
				}
				if err = c.WriteMessage(websocket.TextMessage, proof); err != nil {
					t.Fatal(err)
				}
			} else if challenge != "" {
				t.Fatal("ineligible socket challenged")
			}
			deadline := time.Now().Add(2 * time.Second)
			for h.RuntimeConnectionCount(id) != 1 {
				if time.Now().After(deadline) {
					t.Fatal("normal connection unavailable")
				}
				time.Sleep(time.Millisecond)
			}
			if _, err = h.DispatchPersonalQuery(t.Context(), id, []byte(`{}`)); err == nil {
				t.Fatal("unverified host received dispatch")
			}
		})
	}
}
