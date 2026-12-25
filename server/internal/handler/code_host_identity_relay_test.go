package handler

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// A station that has not enabled workspace connections refuses a token check
// with 403. The member must read the change that fixes it, not a version
// problem the station list shows no upgrade entry for.
func TestCodeHostTokenLoginErrorNamesDisabledWorkspaceConnections(t *testing.T) {
	body := `{"error":"` + relayprotocol.WorkspaceConnectionsDisabled + `"}`
	err := codeHostTokenLoginError(http.StatusForbidden, strings.NewReader(body))
	if err == nil {
		t.Fatal("a station refusal must surface")
	}
	message := err.Error()
	if !strings.Contains(message, "trust_workspace_connections") || !strings.Contains(message, "restart") {
		t.Fatalf("message does not name the fix: %q", message)
	}
	if strings.Contains(message, "must be upgraded") {
		t.Fatalf("a disabled workspace connection is reported as an upgrade: %q", message)
	}
	if errors.Is(err, errCodeHostTokenRejected) {
		t.Fatalf("a station refusal is reported as a bad token: %q", message)
	}
}

// A station newer than the server's wording knows why it refused; an older one
// sends only the status, which must still name both causes instead of asserting
// that an upgrade is required.
func TestCodeHostTokenLoginErrorWithoutReason(t *testing.T) {
	err := codeHostTokenLoginError(http.StatusForbidden, http.NoBody)
	if err == nil {
		t.Fatal("a station refusal must surface")
	}
	message := err.Error()
	if !strings.Contains(message, "workspace connections") || !strings.Contains(message, "up to date") {
		t.Fatalf("message does not name both causes: %q", message)
	}
}

// GitLab answers a personal access token without the read_user scope with 403,
// which the station reports as a refused token: the member needs the scope, not
// a different station.
func TestCodeHostTokenLoginErrorNamesTokenScope(t *testing.T) {
	body := `{"error":"` + relayprotocol.CodeHostTokenScope + `"}`
	err := codeHostTokenLoginError(http.StatusUnauthorized, strings.NewReader(body))
	if !errors.Is(err, errCodeHostTokenRejected) {
		t.Fatalf("a scope refusal is not a token rejection: %v", err)
	}
	message := err.Error()
	if !strings.Contains(message, "read_user") || !strings.Contains(message, "api") {
		t.Fatalf("message does not name the scopes: %q", message)
	}
}

func TestCodeHostTokenLoginErrorWithoutTokenScope(t *testing.T) {
	err := codeHostTokenLoginError(http.StatusUnauthorized, http.NoBody)
	if err != errCodeHostTokenRejected {
		t.Fatalf("an unknown 401 is not the plain rejection: %v", err)
	}
}

func TestCodeHostTokenLoginErrorOtherStatus(t *testing.T) {
	err := codeHostTokenLoginError(http.StatusBadGateway, http.NoBody)
	if err == nil || errors.Is(err, errCodeHostTokenRejected) {
		t.Fatalf("a station failure is not a token rejection: %v", err)
	}
	// The body must stay unread for a status that carries no refusal code.
	if _, readErr := io.ReadAll(http.NoBody); readErr != nil {
		t.Fatal(readErr)
	}
}

func TestRelayRefusalCodeBoundsTheBody(t *testing.T) {
	oversized := `{"error":"` + strings.Repeat("a", 300) + `"}`
	if code := relayRefusalCode(strings.NewReader(oversized)); code != "" {
		t.Fatalf("an oversized refusal body was accepted: %q", code)
	}
	if code := relayRefusalCode(strings.NewReader(`not json`)); code != "" {
		t.Fatalf("a non-JSON refusal body was accepted: %q", code)
	}
	if code := relayRefusalCode(strings.NewReader(`{"error":"` + relayprotocol.SSHHostUntrusted + `"}`)); code != relayprotocol.SSHHostUntrusted {
		t.Fatalf("unexpected code %q", code)
	}
}
