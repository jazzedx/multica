//go:build linux || windows

package relayclient

import (
	"bytes"
	"crypto/rand"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestRepositoryActivityCallPagination(t *testing.T) {
	for _, tc := range []struct {
		name   string
		header http.Header
		known  bool
		next   int
	}{
		{"unknown", nil, false, 0},
		{"last", http.Header{"X-Next-Page": {""}}, true, 0},
		{"next", http.Header{"X-Next-Page": {"2"}}, true, 2},
		{"link precedence", http.Header{"X-Next-Page": {"2"}, "Link": {`<https://example.org>; rel="last"`}}, true, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" || r.URL.EscapedPath() != "/api/v4/projects/team%2Frepo/merge_requests/1/diffs" {
					t.Error("wrong GitLab activity endpoint")
				}
				for k, v := range tc.header {
					w.Header()[k] = v
				}
				io.WriteString(w, "[]")
			}))
			defer upstream.Close()
			invoke := relayprotocol.Invoke{Type: "invoke", Kind: "gitlab", Operation: "repository_activity", ID: "20000000-0000-4000-a000-000000000001", ResourceID: "20000000-0000-4000-a000-000000000002"}
			done := make(chan struct{})
			upgrader := websocket.Upgrader{}
			peer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				defer close(done)
				ws, err := upgrader.Upgrade(w, r, nil)
				if err != nil {
					t.Error(err)
					return
				}
				defer ws.Close()
				ws.SetReadDeadline(time.Now().Add(4 * time.Second))
				ws.WriteJSON(relayprotocol.Request{Type: "request", ResourceID: invoke.ResourceID, Kind: "gitlab", Operation: invoke.Operation, Target: upstream.URL, Repository: "team/repo", ActivityPath: "/merge_requests/1/diffs?page=1&per_page=25", Auth: relayprotocol.Auth{Mode: "fixed", Secret: "fixture"}})
				ws.WriteJSON(relayprotocol.End{Type: "end"})
				var head relayprotocol.Response
				if err := ws.ReadJSON(&head); err != nil || head.Status != 200 || head.ContentType != "application/json" || (head.ActivityNextPage != nil) != tc.known || tc.known && *head.ActivityNextPage != tc.next {
					t.Errorf("invalid activity response: %+v, err %v", head, err)
					return
				}
				kind, body, err := ws.ReadMessage()
				var end relayprotocol.End
				if err != nil || kind != websocket.BinaryMessage || string(body) != "[]" || ws.ReadJSON(&end) != nil || end.Type != "end" {
					t.Error("invalid activity response body")
				}
			}))
			defer peer.Close()
			client := New(t.TempDir())
			client.roots = peer.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
			state, err := client.newCalls(identity{ServerURL: peer.URL, Token: rand.Text()})
			if err != nil {
				t.Fatal(err)
			}
			defer state.http.CloseIdleConnections()
			state.resources = map[string]resource{invoke.ResourceID: {ID: invoke.ResourceID, Kind: "gitlab", Target: upstream.URL}}
			client.call(t.Context(), state, invoke)
			<-done
		})
	}
}

func TestGitCallStreamsKnownAndUnknownLengths(t *testing.T) {
	data := bytes.Repeat([]byte("pack"), 50000)
	fixture := rand.Text()
	for _, length := range []int64{int64(len(data)), -1} {
		upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/team/repo.git/git-upload-pack" || r.ContentLength != length || r.Header.Get("Git-Protocol") != "version=2" {
				t.Error("incorrect Git route, length or version")
			}
			_, value, _ := r.BasicAuth()
			if value != fixture {
				t.Error("wrong upstream identity")
			}
			raw, err := io.ReadAll(r.Body)
			if err != nil || !bytes.Equal(raw, data) {
				t.Error("incorrect Git request bytes")
			}
			w.Header().Set("Content-Type", "application/x-git-upload-pack-result")
			w.Write(data)
		}))
		t.Cleanup(upstream.Close)
		invoke := relayprotocol.Invoke{Type: "invoke", Kind: "gitlab", Operation: "fetch", ID: "20000000-0000-4000-a000-000000000001", ResourceID: "20000000-0000-4000-a000-000000000002"}
		done := make(chan struct{})
		upgrader := websocket.Upgrader{}
		peer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer close(done)
			ws, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer ws.Close()
			ws.SetReadDeadline(time.Now().Add(4 * time.Second))
			ws.WriteJSON(relayprotocol.Request{Type: "request", ResourceID: invoke.ResourceID, Kind: invoke.Kind, Operation: invoke.Operation, Target: upstream.URL, Repository: "team/repo", ContentLength: length, VersionTwo: true, Auth: relayprotocol.Auth{Mode: "fixed", Secret: fixture}})
			for chunk := range slices.Chunk(data, 32<<10) {
				if ws.WriteMessage(websocket.BinaryMessage, chunk) != nil {
					t.Error("could not send request chunk")
					return
				}
			}
			ws.WriteJSON(relayprotocol.End{Type: "end"})
			var resp relayprotocol.Response
			if ws.ReadJSON(&resp) != nil || resp.Status != 200 || resp.ContentType != "application/x-git-upload-pack-result" {
				t.Error("incorrect Git response")
				return
			}
			var received bytes.Buffer
			for {
				kind, chunk, err := ws.ReadMessage()
				if err != nil {
					t.Error(err)
					return
				}
				if kind == websocket.TextMessage {
					var end relayprotocol.End
					if strictJSON(chunk, &end) != nil || end.Type != "end" {
						t.Error("invalid end frame")
					}
					break
				}
				if kind != websocket.BinaryMessage || len(chunk) > relayprotocol.MaxFrameBytes {
					t.Error("invalid response chunk")
					return
				}
				received.Write(chunk)
			}
			if !bytes.Equal(received.Bytes(), data) {
				t.Error("incorrect Git response bytes")
			}
		}))
		t.Cleanup(peer.Close)
		c := New(t.TempDir())
		c.roots = peer.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
		state, err := c.newCalls(identity{ServerURL: peer.URL, Token: rand.Text()})
		if err != nil {
			t.Fatal(err)
		}
		state.resources = map[string]resource{invoke.ResourceID: {ID: invoke.ResourceID, Kind: "gitlab", Target: upstream.URL}}
		c.call(t.Context(), state, invoke)
		state.http.CloseIdleConnections()
		<-done
	}
}
