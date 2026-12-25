package handler

import (
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func collabRequest(userID, query string) *http.Request {
	return withURLParams(asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/collaboration-events?issues="+query, nil), userID), "id", testWorkspaceID)
}

func TestCollaborationEventsVisibilityAndOrder(t *testing.T) {
	viewer := newDeliveryMember(t, "member")
	private := newDeliveryProject(t, "Invisible graph project", nil, "private")
	public := newDeliveryProject(t, "Visible graph project", nil, "workspace")
	hidden := dbfx.Issue(t, "Invisible", testutil.Cols{"project_id": private})
	visible := dbfx.Issue(t, "Visible", testutil.Cols{"project_id": public})
	empty := dbfx.Issue(t, "No activity")
	target := "mention://member/" + testUserID
	dbfx.Comment(t, hidden, "Not visible "+target)
	dbfx.Comment(t, visible, "No mention")
	dbfx.Comment(t, visible, "Deleted "+target, testutil.Cols{"deleted_at": testutil.Raw("now()")})
	dbfx.Comment(t, visible, "Progress "+target, testutil.Cols{"type": "progress_update"})
	mention := dbfx.Comment(t, visible, "Please see "+target)
	for _, action := range []string{"created", "assignee_changed", "status_changed", "title_changed"} {
		seconds := map[string]string{"created": "10", "assignee_changed": "7", "status_changed": "1", "title_changed": "2"}[action]
		dbfx.Insert(t, "activity_log", testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": visible, "actor_type": "member", "actor_id": viewer, "action": action, "created_at": testutil.Raw("now()-interval '" + seconds + " minutes'")})
	}
	unknown := uuid.NewString()
	idList := strings.Join([]string{visible, empty, hidden, unknown, visible}, ",")
	got := testutil.Decode[collaborationEventsResponse](t, testHandler.ListCollaborationEvents, collabRequest(viewer, idList), http.StatusOK)
	if len(got.Timelines) != 2 || len(got.Individual) != 0 || got.Timelines[empty] == nil || got.Timelines[hidden] != nil || got.Timelines[unknown] != nil {
		t.Fatalf("visibility: %+v", got)
	}
	rows := got.Timelines[visible]
	if len(rows) != 4 {
		t.Fatalf("expected only selected events and a mention, got %+v", rows)
	}
	for i, action := range []string{"created", "assignee_changed", "status_changed"} {
		if rows[i].Action == nil || *rows[i].Action != action || rows[i].ActorID != viewer {
			t.Fatalf("row %d: %+v", i, rows[i])
		}
	}
	if rows[3].ID != mention || rows[3].CommentType == nil || *rows[3].CommentType != "comment" || rows[3].Content == nil || *rows[3].Content != "Please see "+target {
		t.Fatalf("mention %+v", rows[3])
	}
	for _, query := range []string{"", "wrong", strings.Repeat(visible+",", maxGraphIssues) + visible} {
		testutil.Decode[map[string]any](t, testHandler.ListCollaborationEvents, collabRequest(viewer, query), http.StatusBadRequest)
	}
}

func TestCollaborationEventsOverflowIsPerIssue(t *testing.T) {
	normal := dbfx.Issue(t, "Short history")
	large := dbfx.Issue(t, "Long comment")
	many := dbfx.Issue(t, "Busy history")
	dbfx.Comment(t, large, strings.Repeat("例", 3000)+" mention://member/"+testUserID)
	dbfx.Exec(t, `INSERT INTO activity_log(workspace_id,issue_id,action)
  SELECT $1,$2,'status_changed' FROM generate_series(1,$3::int)`, testWorkspaceID, many, maxGraphEvents+1)
	idList := strings.Join([]string{normal, many, large}, ",")
	got := testutil.Decode[collaborationEventsResponse](t, testHandler.ListCollaborationEvents, collabRequest(testUserID, idList), http.StatusOK)
	if len(got.Timelines) != 1 || got.Timelines[normal] == nil || len(got.Individual) != 2 || !strings.Contains(strings.Join(got.Individual, ","), large) || !strings.Contains(strings.Join(got.Individual, ","), many) {
		t.Fatalf("overflow %+v", got)
	}
}
