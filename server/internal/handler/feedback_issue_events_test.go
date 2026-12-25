package handler

import (
	"net/http"
	"slices"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// An issue change publishes feedback:changed only when it can have moved
// feedback: a linked issue's status, assignee or project, or a delete in a
// workspace that stores feedback. Both the hub and the feedback's source
// workspace hear it.
func TestFeedbackIssueListenersPublishOnlyForLinkedIssues(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Linked to an issue")
	linked, additional := uuid.NewString(), uuid.NewString()
	dbfx.Exec(t, `UPDATE experience_feedback SET linked_issue_id = $2, additional_issue_ids = ARRAY[$3::uuid] WHERE id = $1`,
		created.ID, linked, additional)

	h := *testHandler
	h.Bus = events.New()
	var mu sync.Mutex
	var got []string
	h.Bus.Subscribe(protocol.EventFeedbackChanged, func(e events.Event) {
		mu.Lock()
		defer mu.Unlock()
		got = append(got, e.WorkspaceID)
	})
	h.RegisterFeedbackIssueListeners()
	take := func() []string {
		mu.Lock()
		defer mu.Unlock()
		out := got
		got = nil
		slices.Sort(out)
		return out
	}
	updated := func(ws, issueID string, flags map[string]any) {
		payload := map[string]any{"issue": map[string]any{"id": issueID}}
		for k, v := range flags {
			payload[k] = v
		}
		h.Bus.Publish(events.Event{Type: protocol.EventIssueUpdated, WorkspaceID: ws, Payload: payload})
	}
	both := []string{hubID, testWorkspaceID}
	slices.Sort(both)

	updated(hubID, linked, map[string]any{"status_changed": true})
	if out := take(); !slices.Equal(out, both) {
		t.Fatalf("status change of the primary issue published to %v, want %v", out, both)
	}
	updated(hubID, additional, map[string]any{"assignee_changed": true})
	if out := take(); !slices.Equal(out, both) {
		t.Fatalf("assignee change of an additional issue published to %v, want %v", out, both)
	}
	updated(hubID, linked, map[string]any{"title_changed": true})
	updated(hubID, uuid.NewString(), map[string]any{"status_changed": true})
	updated(testWorkspaceID, linked, map[string]any{"project_changed": true})
	if out := take(); len(out) != 0 {
		t.Fatalf("unrelated issue changes published to %v, want nothing", out)
	}

	deleted := func(ws string) {
		h.Bus.Publish(events.Event{Type: protocol.EventIssueDeleted, WorkspaceID: ws,
			Payload: map[string]any{"issue_id": uuid.NewString()}})
	}
	deleted(hubID)
	if out := take(); !slices.Equal(out, both) {
		t.Fatalf("issue delete in the hub published to %v, want %v", out, both)
	}
	deleted(createUnrelatedWorkspaceForTest(t))
	if out := take(); len(out) != 0 {
		t.Fatalf("issue delete in a workspace without feedback published to %v, want nothing", out)
	}
}

// A hub member's write reaches the feedback's source workspace too, so a
// reporter's open page refreshes without polling.
func TestExperienceFeedbackWritePublishesToSourceWorkspace(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")
	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Commented in the hub")

	h := *testHandler
	h.Bus = events.New()
	var mu sync.Mutex
	var got []string
	h.Bus.Subscribe(protocol.EventFeedbackChanged, func(e events.Event) {
		mu.Lock()
		defer mu.Unlock()
		got = append(got, e.WorkspaceID)
	})

	req := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+hubID+"/experience-feedback/"+created.DisplayID+"/comments", map[string]any{
			"content": "looking into it",
		}), hubMember),
		"id", hubID, "ref", created.DisplayID,
	)
	testutil.Call(t, h.CreateExperienceFeedbackComment, req).Want(http.StatusCreated)

	mu.Lock()
	defer mu.Unlock()
	slices.Sort(got)
	want := []string{hubID, testWorkspaceID}
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Fatalf("comment published to %v, want the hub and the source workspace %v", got, want)
	}
}
