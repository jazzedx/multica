package handler

import (
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func loadWorkbench(t *testing.T, userID, query string) workbenchResponse {
	t.Helper()
	req := withURLParams(asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/workbench?"+query, nil), userID), "id", testWorkspaceID)
	return testutil.Decode[workbenchResponse](t, testHandler.ListWorkbench, req, http.StatusOK)
}

func TestWorkbenchWhoActsAndWhen(t *testing.T) {
	project := newDeliveryProject(t, "workbench ownership", nil, "workspace")
	other := newDeliveryMember(t, "member")
	issue := func(title, status string, cols testutil.Cols) string {
		cols["project_id"] = project
		cols["status"] = status
		return dbfx.Issue(t, title, cols)
	}
	ago := testutil.Raw("now() - interval '52 hours'")
	mine := issue("My approval", "in_review", testutil.Cols{"created_at": ago})
	dbfx.Insert(t, "activity_log", testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": mine, "action": "status_changed", "created_at": ago})
	theirs := issue("Their approval", "in_review", testutil.Cols{"assignee_type": "member", "assignee_id": other, "requester_user_id": testUserID})
	manual := issue("Assigned", "in_progress", testutil.Cols{"assignee_type": "member", "assignee_id": testUserID, "last_activity_at": ago})
	issue("Backlog", "backlog", testutil.Cols{"last_activity_at": ago})
	issue("Finished", "done", testutil.Cols{})
	issue("Cancelled", "cancelled", testutil.Cols{})
	q := "project_id=" + project
	got := loadWorkbench(t, testUserID, q)
	want := workbenchCounts{All: 4, Mine: 2, Review: 1, Waiting: 1, Stale: 1, Unassigned: 2}
	if got.Counts != want || got.Total != 2 || len(got.Items) != 2 || got.Items[0].ID != mine || got.Items[1].ID != manual || got.OldestWait == nil || !got.Items[1].Stale {
		t.Fatalf("want my two tasks and workspace counts %+v; got %+v", want, got)
	}
	for scope, id := range map[string]string{"review": mine, "waiting": mine, "stale": manual} {
		got := loadWorkbench(t, testUserID, q+"&scope="+scope)
		if got.Total != 1 || len(got.Items) != 1 || got.Items[0].ID != id {
			t.Fatalf("scope %s: %+v", scope, got)
		}
	}
	if got := loadWorkbench(t, other, q+"&scope=review"); got.Total != 1 || got.Items[0].ID != theirs {
		t.Fatalf("wrong reviewer: %+v", got)
	}
	for _, extra := range []testutil.Cols{{"read": true}, {"archived": true}, {"snoozed_until": testutil.Raw("now()+interval '1 day'")}} {
		extra["type"] = "mentioned"
		extra["issue_id"] = theirs
		insertOldInboxRow(t, testWorkspaceID, "old mention", extra)
	}
	if got := loadWorkbench(t, testUserID, q); got.Total != 2 {
		t.Fatalf("old mention counted: %+v", got)
	}
	for _, id := range []string{mine, theirs, theirs} {
		insertOldInboxRow(t, testWorkspaceID, "fresh mention", testutil.Cols{"issue_id": id, "type": "mentioned"})
	}
	if got := loadWorkbench(t, testUserID, q); got.Total != 3 || !got.Items[0].Mentioned || !got.Items[1].Mentioned {
		t.Fatalf("expected unique mentions: %+v", got)
	}
}

func TestWorkbenchLatestRunAndBlockers(t *testing.T) {
	p := newDeliveryProject(t, "workbench waits", nil, "workspace")
	runtime := dbfx.Runtime(t, "test runner")
	agent := dbfx.Agent(t, "workbench runner", runtime)
	issue := func(title string) string {
		return dbfx.Issue(t, title, testutil.Cols{"project_id": p, "status": "in_progress", "assignee_type": "agent", "assignee_id": agent})
	}
	old := testutil.Raw("now() - interval '28 hours'")
	for _, status := range []string{"running", "failed", "completed", "queued", "waiting_local_directory"} {
		id := issue(status)
		dbfx.Task(t, agent, testutil.Cols{"issue_id": id, "status": "failed", "completed_at": testutil.Raw("now()-interval '3 days'"), "created_at": testutil.Raw("now()-interval '3 days'")})
		cols := testutil.Cols{"runtime_id": runtime, "issue_id": id, "status": status, "created_at": old}
		if status == "completed" || status == "failed" {
			cols["completed_at"] = old
		}
		dbfx.Task(t, agent, cols)
	}
	block := issue("blocked")
	dep := dbfx.Issue(t, "Dependency")
	dbfx.Exec(t, `INSERT INTO issue_blocker(workspace_id,issue_id,blocker_issue_id,created_by_type,created_by_id) VALUES($1,$2,$3,'member',$4)`, testWorkspaceID, block, dep, testUserID)
	parent := issue("children")
	dbfx.Issue(t, "Upcoming child", testutil.Cols{"parent_issue_id": parent})
	dbfx.Exec(t, `INSERT INTO issue_wakeup(id,workspace_id,issue_id,instruction,kind,mode,event_types,timezone,condition,condition_state,enabled,system_rule)
        VALUES(gen_random_uuid(),$1,$2,'','event','continuous',ARRAY['child_done'],'UTC','{}','pending',true,'child_done') ON CONFLICT DO NOTHING`, testWorkspaceID, parent)
	scheduled := issue("scheduled")
	dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "issue_id": scheduled, "status": "queued", "created_at": old, "fire_at": testutil.Raw("now()+interval '36 hours'")})
	got := loadWorkbench(t, testUserID, "scope=all&owner=agent&project_id="+p)
	want := map[string]string{"running": "running", "failed": "failed", "completed": "none", "queued": "queue", "waiting_local_directory": "directory", "blocked": "blocked", "scheduled": "scheduled", "children": "children"}
	if len(got.Items) != len(want) || got.Counts.Waiting != 3 || got.Counts.Mine != 2 {
		t.Fatalf("run/issue counts: %+v", got)
	}
	for _, row := range got.Items {
		if want[row.Title] != row.Reason {
			t.Errorf("unexpected signal %+v", row)
		}
	}
}

func TestWorkbenchVisibilityAndPaging(t *testing.T) {
	p := newDeliveryProject(t, "workbench visible", nil, "workspace")
	hidden := newDeliveryProject(t, "workbench invisible", nil, "private")
	parent := dbfx.Issue(t, "private name", testutil.Cols{"project_id": hidden, "status": "in_review"})
	viewer := newDeliveryMember(t, "member")
	dbfx.Issue(t, "Review %_ request", testutil.Cols{"project_id": p, "parent_issue_id": parent})
	dbfx.Issue(t, "Review other", testutil.Cols{"project_id": p})
	if got := loadWorkbench(t, viewer, "scope=all&project_id="+hidden); got.Counts.All != 0 || got.Total != 0 || got.Items == nil || len(got.Items) != 0 {
		t.Fatalf("private issue returned: %+v", got)
	}
	q := "scope=all&project_id=" + p
	first := loadWorkbench(t, viewer, q+"&limit=1")
	second := loadWorkbench(t, viewer, q+"&limit=1&offset=1")
	if first.Total != 2 || second.Total != 2 || first.Items[0].ID == second.Items[0].ID {
		t.Fatalf("bad paging: %+v %+v", first, second)
	}
	if got := loadWorkbench(t, viewer, q+"&offset=25"); got.Total != 2 || len(got.Items) != 0 {
		t.Fatalf("empty page lost totals: %+v", got)
	}
	got := loadWorkbench(t, viewer, q+"&q="+url.QueryEscape("%_"))
	if got.Total != 1 || got.Items[0].ParentIdentifier != "" || got.Items[0].ParentTitle != "" {
		t.Fatalf("hidden parent or wildcard search: %+v", got)
	}
	if found := loadWorkbench(t, viewer, q+"&q="+strings.ToLower(got.Items[0].Identifier)); found.Total != 1 || found.Items[0].ID != got.Items[0].ID {
		t.Fatalf("identifier lookup: %+v", found)
	}
}

func TestWorkbenchValidatesFilters(t *testing.T) {
	for _, q := range []string{"limit=0", "limit=101", "offset=-1", "offset=2147483648", "q=%00", "q=" + strings.Repeat("x", 121), "owner=unknown", "scope=unknown", "project_id=bad"} {
		req := withURLParams(asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/workbench?"+q, nil), testUserID), "id", testWorkspaceID)
		testutil.Call(t, testHandler.ListWorkbench, req).Want(http.StatusBadRequest)
	}
}
