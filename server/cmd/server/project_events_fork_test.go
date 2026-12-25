package main

import (
	"slices"
	"testing"

	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/realtime"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestProjectIssueOrderEventReachesOnlyThePrivateProjectsMembers(t *testing.T) {
	publish := func(projectID string) *fakeBroadcaster {
		bus := events.New()
		fb := &fakeBroadcaster{}
		registerListeners(bus, fb, newPrivateProjectAudience(fakeAudienceQuerier{}))
		bus.Publish(events.Event{
			Type:        protocol.EventProjectIssueOrderChanged,
			WorkspaceID: ppWorkspace,
			Payload:     map[string]any{"project_id": projectID},
		})
		return fb
	}

	fb := publish(ppPrivate)
	want := []string{
		realtime.WorkspaceMemberScopeID(ppWorkspace, ppMember),
		realtime.WorkspaceMemberScopeID(ppWorkspace, ppShared),
	}
	slices.Sort(want)
	if got := privateAudienceScopes(fb); len(fb.workspaceCalls) != 0 || !slices.Equal(got, want) {
		t.Fatalf("private project: workspace=%d delivered=%v, want only %v", len(fb.workspaceCalls), got, want)
	}
	if fb := publish(ppPublic); len(fb.workspaceCalls) != 1 {
		t.Fatalf("public project: workspace broadcasts = %d, want 1", len(fb.workspaceCalls))
	}
}
