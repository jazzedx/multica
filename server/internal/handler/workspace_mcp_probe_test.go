package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/relay"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// A relay missing from the deployment's personal targets used to be reported
// as "mcp server rejected the handshake", which blamed the MCP server for a
// refusal this server made before sending anything. The probe must name the
// real cause, and the settings page must see a configuration error rather than
// a gateway error. A destination taken from a workspace setting is still the
// case the deployment has to authorize.
func TestProbeNamesUnauthorizedPersonalRelay(t *testing.T) {
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", "")
	relayID := uuid.NewString()
	server := db.WorkspaceMcpServer{
		ID:           parseUUID(uuid.NewString()),
		WorkspaceID:  parseUUID(testWorkspaceID),
		RelayID:      parseUUID(relayID),
		PersonalAuth: true,
	}
	config := json.RawMessage(`{"type":"http","url":"https://mcp.example.com/mcp"}`)
	req := httptest.NewRequest(http.MethodPost, "/", nil)

	oldSessions := testHandler.RelaySessions
	testHandler.RelaySessions = relay.NewSessions(testPool)
	t.Cleanup(func() { testHandler.RelaySessions = oldSessions })

	_, err := testHandler.probeWorkspaceMcpServer(context.Background(), req, server, config)
	if !errors.Is(err, errProbePersonalUnauthorized) {
		t.Fatalf("probe error = %v, want the personal-credential refusal", err)
	}

	w := httptest.NewRecorder()
	writeProbeFailure(w, err)
	if w.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403: %s", w.Code, w.Body.String())
	}
	if body := w.Body.String(); !strings.Contains(body, "MULTICA_RELAY_PERSONAL_TARGETS") {
		t.Fatalf("body %q does not name the setting that has to change", body)
	}
}

// A workspace that just registered a station selects its built-in adapters
// without the deployment listing anything: the probe must move on to the
// station instead of stopping at the local authorization check.
func TestProbePassesAuthorizedPersonalRelay(t *testing.T) {
	relayID := uuid.NewString()
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", "")
	server := db.WorkspaceMcpServer{
		ID:           parseUUID(uuid.NewString()),
		WorkspaceID:  parseUUID(testWorkspaceID),
		RelayID:      parseUUID(relayID),
		PersonalAuth: true,
	}
	config := json.RawMessage(`{"type":"relay-adapter","adapter":"confluence"}`)
	req := httptest.NewRequest(http.MethodPost, "/", nil)

	oldSessions := testHandler.RelaySessions
	testHandler.RelaySessions = relay.NewSessions(testPool)
	t.Cleanup(func() { testHandler.RelaySessions = oldSessions })

	_, err := testHandler.probeWorkspaceMcpServer(context.Background(), req, server, config)
	if errors.Is(err, errProbePersonalUnauthorized) {
		t.Fatal("an authorized relay is still refused locally")
	}
}
