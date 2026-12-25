package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestPersonalCopyStartsWithSourceToolDetails(t *testing.T) {
	w := newCopyWork(t)
	for _, visibility := range []string{"restricted", "everyone"} {
		dbfx.Exec(t, "UPDATE agent SET tool_details_visibility = $2 WHERE id = $1", w.source, visibility)
		device := dbfx.Runtime(t, "Reader computer", testutil.Cols{"owner_id": w.reader})
		var created AgentResponse
		testutil.Call(t, testHandler.CreateAgent, newRequestAs(w.reader, http.MethodPost, "/api/agents", map[string]string{
			"name": "Reviewer " + visibility, "runtime_id": device, "permission_mode": "private", "definition_source_id": w.source,
		})).Want(http.StatusCreated).JSON(&created)
		var stored string
		dbfx.QueryRow(t, "SELECT tool_details_visibility FROM agent WHERE id = $1", created.ID).Scan(&stored)
		if stored != visibility || created.ToolDetailsVisibility != visibility {
			t.Errorf("copy of a %s source: stored %q, answered %q", visibility, stored, created.ToolDetailsVisibility)
		}
		dbfx.Exec(t, "DELETE FROM agent WHERE id = $1", created.ID) // One copy per member.
	}
}
