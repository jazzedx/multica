package handler

import (
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Shared agents on the comment path: follow-up replies, refused mentions and
// the reasons for a comment that starts nothing. comment.go only calls in here.

// callingRunForPerson reports whether the request comes from a running run of
// the calling agent that works for a person. The run may belong to any issue of
// the workspace: a leader starts the next sub-issue from its parent's run.
func (h *Handler) callingRunForPerson(r *http.Request, workspaceID pgtype.UUID, actorID string) bool {
	taskID, err := util.ParseUUID(r.Header.Get("X-Task-ID"))
	if err != nil {
		return false
	}
	run, err := h.Queries.GetAgentTaskInWorkspace(r.Context(), db.GetAgentTaskInWorkspaceParams{ID: taskID, WorkspaceID: workspaceID})
	return err == nil && run.Status == "running" && uuidToString(run.AgentID) == actorID && run.OriginatorUserID.Valid
}
