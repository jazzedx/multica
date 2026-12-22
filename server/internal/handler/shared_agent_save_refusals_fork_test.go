package handler

import (
	"net/http"
	"testing"
)

// What sharing refuses at save time, and that rows saved before keep working.

func TestSharedAgentAutopilotRefusalCodes(t *testing.T) {
	m := newSharedAgentMatrix(t)
	for _, tc := range []struct{ kind, id, code string }{
		{"agent", m.source, codeAutopilotSharedAgent},
		{"squad", m.squad, codeAutopilotSharedSquad},
	} {
		if r := m.saveAutopilot(t, tc.kind, tc.id); r.status != http.StatusBadRequest || r.Code != tc.code {
			t.Errorf("%s: %d %q, want 400 %q", tc.kind, r.status, r.Code, tc.code)
		}
	}
}
