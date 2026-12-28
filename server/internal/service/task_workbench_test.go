package service

import (
	"encoding/json"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/workbench"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestWorkbenchCarrierContextWrapsPatchAndStampsSession(t *testing.T) {
	const (
		workspaceID = "11111111-1111-1111-1111-111111111111"
		userID      = "22222222-2222-2222-2222-222222222222"
		taskID      = "33333333-3333-3333-3333-333333333333"
		sessionID   = "44444444-4444-4444-4444-444444444444"
	)
	patch, err := json.Marshal(workbench.TaskContext{
		Type:         workbench.ChatTurnContextType,
		RequestID:    taskID,
		WorkspaceID:  workspaceID,
		RequesterID:  userID,
		Step:         workbench.StepDrafts,
		ResponseMode: workbench.ModeDraftsEndpoint,
	})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := workbenchCarrierContext(patch, util.MustParseUUID(sessionID))
	if err != nil {
		t.Fatal(err)
	}
	parsed, ok := workbench.ParseTaskContext(raw)
	if !ok {
		t.Fatalf("carrier context is not a workbench task context: %s", raw)
	}
	if parsed.Type != workbench.ChatTurnContextType || parsed.CarrierChatSessionID != sessionID {
		t.Fatalf("carrier context = %+v, want chat turn with carrier session %s", parsed, sessionID)
	}
	if parsed.RequestID != taskID || parsed.Step != workbench.StepDrafts {
		t.Fatalf("carrier metadata lost: %+v", parsed)
	}
	if !workbench.IsChatCarrierTaskContext(raw) {
		t.Fatal("carrier context must be recognized by IsChatCarrierTaskContext")
	}

	// The legacy task shape is untouched and never treated as a carrier.
	legacy, _ := json.Marshal(workbench.TaskContext{
		Type:        workbench.TaskContextType,
		WorkspaceID: workspaceID,
		RequesterID: userID,
		Prompt:      "legacy",
	})
	task := db.AgentTaskQueue{Context: legacy, ChatSessionID: pgtype.UUID{}}
	if IsWorkbenchCarrierTask(task) {
		t.Fatal("legacy workbench task must not be treated as a chat carrier")
	}
}
