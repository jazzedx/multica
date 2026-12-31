package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestRelayPoolPromoteKeepsUnavailableStations(t *testing.T) {
	for _, tc := range []struct {
		name string
		mark func(t *testing.T, ws, id string)
	}{
		{"offline", func(t *testing.T, ws, id string) {
			dbfx.Exec(t, "UPDATE workspace_relay SET last_seen_at = now() - interval '2 hours' WHERE workspace_id=$1 AND id=$2", ws, id)
		}},
		{"paused", func(t *testing.T, ws, id string) {
			dbfx.Exec(t, "UPDATE workspace_relay SET paused=true WHERE workspace_id=$1 AND id=$2", ws, id)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ws := dbfx.Workspace(t, "Relay pool "+tc.name, "relay-pool-"+uuid.NewString())
			dbfx.Member(t, ws, testUserID, "admin")
			station := func(name string) string {
				return dbfx.Insert(t, "workspace_relay", testutil.Cols{
					"workspace_id": ws, "id": uuid.NewString(), "name": name,
					"credential_hash": "fixture", "platform": "linux",
					"last_seen_at": testutil.Raw("now()"), "session_id": uuid.NewString(),
				})
			}
			primary, backup, other, fresh := station("primary"), station("backup"), station("other"), station("fresh")
			dbfx.Cleanup(t, "DELETE FROM workspace_relay_pool WHERE workspace_id=$1", ws)
			h := &Handler{relayMonitor: &relayMonitor{}, DB: testPool, TxStarter: testPool, Queries: testHandler.Queries}
			mux := chi.NewRouter()
			mux.Handle("/workspaces/{id}/relay-pool", http.HandlerFunc(h.RelayPool))
			call := func(method string, input any, want int) []byte {
				t.Helper()
				req := newRequest(method, "/workspaces/"+ws+"/relay-pool", input)
				req.TLS = httptest.NewRequest("GET", "https://example.test/", nil).TLS
				req.Header.Set("X-User-ID", testUserID)
				w := httptest.NewRecorder()
				mux.ServeHTTP(w, req)
				if w.Code != want {
					t.Fatalf("%s: want %d got %d: %s", method, want, w.Code, w.Body.String())
				}
				return w.Body.Bytes()
			}
			call("PUT", map[string]any{"primary_relay_id": primary, "backup_relay_ids": []string{backup, other}}, 200)
			// Promoting an online backup keeps the displaced primary and the
			// other backups even when they are not currently usable.
			tc.mark(t, ws, primary)
			tc.mark(t, ws, other)
			call("PUT", map[string]any{"primary_relay_id": backup, "backup_relay_ids": []string{primary, other}}, 200)
			var got struct {
				Primary string   `json:"primary_relay_id"`
				Backups []string `json:"backup_relay_ids"`
			}
			if err := json.Unmarshal(call("GET", nil, 200), &got); err != nil {
				t.Fatal(err)
			}
			if got.Primary != backup || !slices.Equal(got.Backups, []string{primary, other}) {
				t.Fatalf("promotion dropped pool stations: %+v", got)
			}
			// A station not already in the pool must still be online and unpaused.
			tc.mark(t, ws, fresh)
			call("PUT", map[string]any{"primary_relay_id": backup, "backup_relay_ids": []string{primary, other, fresh}}, 400)
			// Revoked stations cannot stay in the pool.
			if _, err := h.Queries.RevokeWorkspaceRelay(t.Context(), db.RevokeWorkspaceRelayParams{ID: parseUUID(other), WorkspaceID: parseUUID(ws)}); err != nil {
				t.Fatal(err)
			}
			call("PUT", map[string]any{"primary_relay_id": backup, "backup_relay_ids": []string{primary, other}}, 400)
		})
	}
}
