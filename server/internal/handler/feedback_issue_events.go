package handler

import (
	"context"
	"log/slog"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// RegisterFeedbackIssueListeners publishes feedback:changed when an issue
// change may have moved feedback through the issue sync trigger (migration
// 887): a status, assignee or project change of a linked issue, or a delete
// in a workspace that stores feedback. Clients then refresh feedback only for
// those events instead of on every issue change in every workspace.
func (h *Handler) RegisterFeedbackIssueListeners() {
	h.Bus.Subscribe(protocol.EventIssueUpdated, func(e events.Event) {
		payload, ok := e.Payload.(map[string]any)
		if !ok {
			return
		}
		if !payloadFlag(payload, "status_changed") && !payloadFlag(payload, "assignee_changed") &&
			!payloadFlag(payload, "project_changed") {
			return
		}
		var id string
		switch issue := payload["issue"].(type) {
		case IssueResponse:
			id = issue.ID
		case map[string]any:
			id, _ = issue["id"].(string)
		}
		h.publishFeedbackChangeForIssue(context.Background(), e.WorkspaceID, id)
	})
	h.Bus.Subscribe(protocol.EventIssueDeleted, func(e events.Event) {
		payload, ok := e.Payload.(map[string]any)
		if !ok {
			return
		}
		if _, ok := payload["issue_id"].(string); !ok {
			return
		}
		// The trigger has already removed the deleted issue from its
		// feedback, so the links cannot be looked up any more: notify the
		// viewers of every feedback stored in the workspace.
		ws, err := util.ParseUUID(e.WorkspaceID)
		if err != nil {
			return
		}
		sources, err := h.Queries.ListFeedbackSourceWorkspaceIDs(context.Background(), ws)
		if err != nil {
			slog.Warn("list feedback sources for deleted issue failed", "workspace_id", e.WorkspaceID, "error", err)
			return
		}
		h.publishFeedbackChangeTo(e.WorkspaceID, sources)
	})
}

func payloadFlag(payload map[string]any, key string) bool {
	v, _ := payload[key].(bool)
	return v
}

// publishFeedbackChangeForIssue notifies the workspace and the source
// workspaces of the feedback linked to issueID, if there is any.
func (h *Handler) publishFeedbackChangeForIssue(ctx context.Context, workspaceID, issueID string) {
	ws, err := util.ParseUUID(workspaceID)
	if err != nil {
		return
	}
	id, err := util.ParseUUID(issueID)
	if err != nil {
		return
	}
	sources, err := h.Queries.ListFeedbackSourcesLinkedToIssue(ctx, db.ListFeedbackSourcesLinkedToIssueParams{WorkspaceID: ws, IssueID: id})
	if err != nil {
		slog.Warn("list feedback linked to issue failed", "workspace_id", workspaceID, "issue_id", issueID, "error", err)
		return
	}
	h.publishFeedbackChangeTo(workspaceID, sources)
}

// publishFeedbackChangeTo notifies the storage workspace and each source
// workspace once; nothing is sent when sources is empty (no feedback).
func (h *Handler) publishFeedbackChangeTo(workspaceID string, sources []pgtype.UUID) {
	if len(sources) == 0 {
		return
	}
	h.publishFeedbackChange(workspaceID)
	for _, src := range sources {
		if s := uuidToString(src); s != "" && s != workspaceID {
			h.publishFeedbackChange(s)
		}
	}
}
