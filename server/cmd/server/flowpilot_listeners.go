package main

import (
	"context"

	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/handler"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// registerFlowpilotListeners wires the v1.1 pipeline circuit breaker after the
// activity listener so the current status transition is already recorded when
// the return count is evaluated.
func registerFlowpilotListeners(bus *events.Bus, h *handler.Handler) {
	bus.Subscribe(protocol.EventIssueUpdated, func(e events.Event) {
		payload, ok := e.Payload.(map[string]any)
		if !ok {
			return
		}
		statusChanged, _ := payload["status_changed"].(bool)
		if !statusChanged {
			return
		}
		issue, ok := payload["issue"].(handler.IssueResponse)
		if !ok {
			return
		}
		prevStatus, _ := payload["prev_status"].(string)
		if prevStatus == "" || prevStatus == issue.Status {
			return
		}
		h.ApplyFlowpilotStatusChange(context.Background(), issue.WorkspaceID, issue.ID, prevStatus, issue.Status)
	})
}
