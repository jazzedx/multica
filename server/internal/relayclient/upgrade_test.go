//go:build linux || windows

package relayclient

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"runtime"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestStationUpgradeInstallsThenAnnounces(t *testing.T) {
	archive := bytes.Repeat([]byte("cli"), 40000)
	digest := sha256.Sum256(archive)
	sum := hex.EncodeToString(digest[:])
	relayID := "20000000-0000-4000-a000-0000000000aa"
	var installed []byte
	installUpgrade = func(a []byte, s string) (string, error) {
		if s != sum {
			t.Errorf("digest %s", s)
		}
		installed = a
		return "/opt/multica/multica", nil
	}
	t.Cleanup(func() { installUpgrade = nil })

	run := func(target, resource string) int {
		invoke := relayprotocol.Invoke{Type: "invoke", Kind: "station", Operation: "upgrade", ID: "20000000-0000-4000-a000-000000000001", ResourceID: resource}
		status := make(chan int, 1)
		upgrader := websocket.Upgrader{}
		peer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ws, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer ws.Close()
			ws.SetReadDeadline(time.Now().Add(4 * time.Second))
			ws.WriteJSON(relayprotocol.Request{Type: "request", ResourceID: resource, Kind: "station", Operation: "upgrade", Target: target, ContentLength: int64(len(archive)), ReleaseSHA256: sum, Auth: relayprotocol.Auth{Mode: "fixed"}})
			for i := 0; i < len(archive); i += 32 << 10 {
				ws.WriteMessage(websocket.BinaryMessage, archive[i:min(i+32<<10, len(archive))])
			}
			ws.WriteJSON(relayprotocol.End{Type: "end"})
			var resp relayprotocol.Response
			if ws.ReadJSON(&resp) != nil {
				status <- 0
				return
			}
			status <- resp.Status
		}))
		defer peer.Close()
		c := New(t.TempDir())
		c.roots = peer.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
		state, err := c.newCalls(identity{ServerURL: peer.URL, RelayID: relayID, Token: rand.Text()})
		if err != nil {
			t.Fatal(err)
		}
		c.call(t.Context(), state, invoke)
		state.http.CloseIdleConnections()
		select {
		case path := <-state.upgraded:
			if path != "/opt/multica/multica" {
				t.Errorf("announced %q", path)
			}
		default:
		}
		return <-status
	}

	platform := runtime.GOOS + "/" + runtime.GOARCH
	if got := run(platform, relayID); got != 200 || !bytes.Equal(installed, archive) {
		t.Fatalf("upgrade status %d, installed %d bytes", got, len(installed))
	}
	installed = nil
	other := "windows/arm64"
	if runtime.GOOS == "windows" {
		other = "linux/arm64"
	}
	for name, c := range map[string][2]string{"other platform": {other, relayID}, "other station": {platform, "20000000-0000-4000-a000-0000000000bb"}} {
		if got := run(c[0], c[1]); got != http.StatusForbidden || installed != nil {
			t.Fatalf("%s: status %d, installed %v", name, got, installed != nil)
		}
	}
}
