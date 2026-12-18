package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/testutil"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestRelayUpgradeVerifiedAfterLostReply(t *testing.T) {
	session := uuid.NewString()
	digest := strings.Repeat("a", 64)
	id := dbfx.Insert(t, "workspace_relay", testutil.Cols{
		"id": uuid.NewString(), "workspace_id": testWorkspaceID, "name": "upgrade test", "platform": "linux",
		"credential_hash": uuid.NewString(), "session_id": session, "last_seen_at": testutil.Raw("now()"),
		"runtime_report": `{"session":"` + session + `","runtime":"linux/amd64 next ` + digest + `"}`,
	})
	h := &Handler{Queries: testHandler.Queries, RelayUpgradeStatus: func(r wire.RuntimeReport) (string, string) {
		if r.SHA256 == digest {
			return "current", "next"
		}
		return "unknown", "next"
	}}
	check := func(expected bool) {
		t.Helper()
		current, err := h.relayReleaseActive(t.Context(), parseUUID(testWorkspaceID), parseUUID(id), "next")
		if err != nil || current != expected {
			t.Fatalf("verified release = %v, %v; want %v", current, err, expected)
		}
	}
	check(true)
	dbfx.Exec(t, "UPDATE workspace_relay SET runtime_report=jsonb_set(runtime_report,'{runtime}',to_jsonb($2::text)) WHERE id=$1", id, "linux/amd64 next "+strings.Repeat("b", 64))
	check(false)
	dbfx.Exec(t, "UPDATE workspace_relay SET session_id=$2,runtime_report=jsonb_set(runtime_report,'{runtime}',to_jsonb($3::text)) WHERE id=$1", id, uuid.NewString(), "linux/amd64 next "+digest)
	check(false)
	dbfx.Exec(t, "UPDATE workspace_relay SET revoked_at=now(),credential_hash=NULL,session_id=NULL WHERE id=$1", id)
	check(false)
}

// A station that installs the build but never acknowledges it exhausts the
// dispatch deadline. Reconciliation must still run on a live context so the
// operator is not told to push the installation again.
func TestRelayUpgradeReconcilesAfterDispatchDeadline(t *testing.T) {
	session := uuid.NewString()
	id := dbfx.Insert(t, "workspace_relay", testutil.Cols{
		"id": uuid.NewString(), "workspace_id": testWorkspaceID, "name": "upgrade deadline test", "platform": "linux",
		"credential_hash": uuid.NewString(), "session_id": session, "last_seen_at": testutil.Raw("now()"),
		"runtime_report": `{"session":"` + session + `","runtime":"linux/amd64 next ` + strings.Repeat("a", 64) + `"}`,
	})
	previous := relayUpgradeDispatchTimeout
	relayUpgradeDispatchTimeout = time.Nanosecond
	t.Cleanup(func() { relayUpgradeDispatchTimeout = previous })
	var views atomic.Int32
	h := &Handler{
		Queries:       testHandler.Queries,
		RelaySessions: relay.NewSessions(testPool),
		// The first view gates the upgrade; later views see the new build.
		RelayUpgradeStatus: func(wire.RuntimeReport) (string, string) {
			if views.Add(1) == 1 {
				return "outdated", "next"
			}
			return "current", "next"
		},
		RelayUpgradeArchive: func(string, string) ([]byte, string, string, error) {
			return []byte("archive"), strings.Repeat("c", 64), "next", nil
		},
	}
	w := httptest.NewRecorder()
	req := withURLParams(newRequest(http.MethodPost, "/", nil), "id", testWorkspaceID, "relayID", id)
	h.UpgradeWorkspaceRelay(w, req)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "restarting") {
		t.Fatalf("upgrade = %d %s; want 200 restarting", w.Code, w.Body.String())
	}
}
