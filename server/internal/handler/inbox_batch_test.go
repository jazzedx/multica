package handler

import (
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

type batchInboxFixture struct {
	workspaceID string
	issueA      string
	issueB      string
	issueC      string
}

func newBatchInboxFixture(t *testing.T) batchInboxFixture {
	t.Helper()
	ws := dbfx.Workspace(t, "Inbox batch", "inbox-batch-"+uuid.NewString())
	dbfx.Member(t, ws, testUserID, "owner")
	dbfx.Cleanup(t, `DELETE FROM inbox_item WHERE workspace_id = $1`, ws)
	return batchInboxFixture{
		workspaceID: ws,
		issueA:      dbfx.Issue(t, "Batch issue A", testutil.Cols{"workspace_id": ws}),
		issueB:      dbfx.Issue(t, "Batch issue B", testutil.Cols{"workspace_id": ws}),
		issueC:      dbfx.Issue(t, "Batch issue C", testutil.Cols{"workspace_id": ws}),
	}
}

func (f batchInboxFixture) item(t *testing.T, recipient string, issueID any, archived bool) string {
	t.Helper()
	return dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id": f.workspaceID, "recipient_type": "member", "recipient_id": recipient,
		"type": "new_comment", "severity": "info", "title": "Batch notice",
		"issue_id": issueID, "archived": archived,
	})
}

func batchInboxCall(t *testing.T, workspaceID string, body any) *testutil.Response {
	t.Helper()
	req := testutil.JSONRequest(http.MethodPost, "/api/inbox/batch", body)
	req = testutil.WithHeaders(req, "X-User-ID", testUserID, "X-Workspace-ID", workspaceID)
	return testutil.Call(t, inboxWorkspaceHandler(testHandler.BatchInboxItems), req)
}

func TestBatchInboxItemsActionsAndIdempotency(t *testing.T) {
	f := newBatchInboxFixture(t)
	a1 := f.item(t, testUserID, f.issueA, false)
	a2 := f.item(t, testUserID, f.issueA, false)
	b1 := f.item(t, testUserID, f.issueB, false)
	c1 := f.item(t, testUserID, f.issueC, true)
	standalone := f.item(t, testUserID, nil, false)

	type result struct {
		ID      string  `json:"id"`
		Count   int64   `json:"count"`
		IssueID *string `json:"issue_id"`
	}
	type response struct {
		Count  int64 `json:"count"`
		Items  []result
		Failed []struct {
			ID    string `json:"id"`
			Error string `json:"error"`
		}
	}
	call := func(action string, ids []string, until string) response {
		t.Helper()
		body := map[string]any{"action": action, "item_ids": ids}
		if until != "" {
			body["until"] = until
		}
		var out response
		batchInboxCall(t, f.workspaceID, body).Want(http.StatusOK).JSON(&out)
		return out
	}

	// read is issue-level: reading one row reads its active siblings.
	if got := call("read", []string{a1}, ""); got.Count != 2 || len(got.Items) != 1 || got.Items[0].ID != a1 || got.Items[0].Count != 2 || got.Items[0].IssueID == nil || *got.Items[0].IssueID != f.issueA {
		t.Fatalf("read result = %+v", got)
	}
	if got := call("read", []string{a1}, ""); got.Count != 0 || got.Items[0].Count != 0 {
		t.Fatalf("repeated read = %+v, want count 0", got)
	}
	// unread is item-level.
	if got := call("unread", []string{a1}, ""); got.Count != 1 || got.Items[0].Count != 1 {
		t.Fatalf("unread = %+v", got)
	}
	if got := call("unread", []string{a1}, ""); got.Count != 0 {
		t.Fatalf("repeated unread = %+v, want count 0", got)
	}
	// archive is issue-level and idempotent.
	if got := call("archive", []string{a1}, ""); got.Count != 2 || got.Items[0].Count != 2 {
		t.Fatalf("archive = %+v", got)
	}
	if got := call("archive", []string{a1}, ""); got.Count != 0 {
		t.Fatalf("repeated archive = %+v, want count 0", got)
	}
	// unarchive restores the whole issue group.
	if got := call("unarchive", []string{a2}, ""); got.Count != 2 || got.Items[0].Count != 2 {
		t.Fatalf("unarchive = %+v", got)
	}
	if got := call("unarchive", []string{a2}, ""); got.Count != 0 {
		t.Fatalf("repeated unarchive = %+v, want count 0", got)
	}
	// snooze is issue-level and idempotent for the same time.
	until := time.Now().Add(2 * time.Hour).UTC().Format(time.RFC3339)
	if got := call("snooze", []string{b1}, until); got.Count != 1 || got.Items[0].Count != 1 || got.Items[0].IssueID == nil || *got.Items[0].IssueID != f.issueB {
		t.Fatalf("snooze = %+v", got)
	}
	if got := call("snooze", []string{b1}, until); got.Count != 0 {
		t.Fatalf("repeated snooze = %+v, want count 0", got)
	}
	later := time.Now().Add(3 * time.Hour).UTC().Format(time.RFC3339)
	if got := call("snooze", []string{b1}, later); got.Count != 1 {
		t.Fatalf("resnooze = %+v, want count 1", got)
	}
	if got := call("unsnooze", []string{b1}, ""); got.Count != 1 || got.Items[0].Count != 1 {
		t.Fatalf("unsnooze = %+v", got)
	}
	if got := call("unsnooze", []string{b1}, ""); got.Count != 0 {
		t.Fatalf("repeated unsnooze = %+v, want count 0", got)
	}
	// An archived row cannot be snoozed; an issue-less row cannot either.
	if got := call("snooze", []string{c1}, until); len(got.Failed) != 1 || got.Failed[0].Error != "archived" {
		t.Fatalf("snooze archived = %+v", got)
	}
	if got := call("snooze", []string{standalone}, until); len(got.Failed) != 1 || got.Failed[0].Error != "issue_required" {
		t.Fatalf("snooze standalone = %+v", got)
	}
	// Duplicate ids collapse to one result.
	if got := call("read", []string{standalone, standalone}, ""); len(got.Items) != 1 || got.Count != 1 {
		t.Fatalf("dedupe read = %+v", got)
	}
	// delete removes the selected view's group.
	if got := call("delete", []string{b1}, ""); got.Count != 1 || got.Items[0].Count != 1 {
		t.Fatalf("delete = %+v", got)
	}
	if got := call("delete", []string{b1}, ""); len(got.Failed) != 1 || got.Failed[0].Error != "not_found" {
		t.Fatalf("repeated delete = %+v", got)
	}
}

func TestBatchInboxItemsValidationAndPermissions(t *testing.T) {
	f := newBatchInboxFixture(t)
	other := dbfx.User(t, "Other batch recipient", "inbox-batch-other-"+uuid.NewString()+"@example.test")
	dbfx.Member(t, f.workspaceID, other, "member")
	otherWS := dbfx.Workspace(t, "Inbox batch other", "inbox-batch-other-"+uuid.NewString())
	dbfx.Member(t, otherWS, testUserID, "owner")
	otherIssue := dbfx.Issue(t, "Other workspace issue", testutil.Cols{"workspace_id": otherWS})

	mine := f.item(t, testUserID, f.issueA, false)
	theirs := f.item(t, other, f.issueA, false)
	foreign := dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id": otherWS, "recipient_type": "member", "recipient_id": testUserID,
		"type": "new_comment", "severity": "info", "title": "Foreign notice", "issue_id": otherIssue,
	})

	// Invalid requests.
	batchInboxCall(t, f.workspaceID, map[string]any{"action": "read"}).Want(http.StatusBadRequest)
	batchInboxCall(t, f.workspaceID, map[string]any{"action": "read", "item_ids": []string{"not-a-uuid"}}).Want(http.StatusBadRequest)
	batchInboxCall(t, f.workspaceID, map[string]any{"action": "explode", "item_ids": []string{mine}}).Want(http.StatusBadRequest)
	batchInboxCall(t, f.workspaceID, map[string]any{"action": "snooze", "item_ids": []string{mine}}).Want(http.StatusBadRequest)
	batchInboxCall(t, f.workspaceID, map[string]any{
		"action": "snooze", "item_ids": []string{mine}, "until": time.Now().Add(-time.Hour).UTC().Format(time.RFC3339),
	}).Want(http.StatusBadRequest)
	tooMany := make([]string, 0, maxInboxBatchItems+1)
	for i := 0; i <= maxInboxBatchItems; i++ {
		tooMany = append(tooMany, uuid.NewString())
	}
	batchInboxCall(t, f.workspaceID, map[string]any{"action": "read", "item_ids": tooMany}).Want(http.StatusBadRequest)

	// Another recipient's and another workspace's rows are reported per id and
	// do not block the caller's own row.
	var out struct {
		Count  int64                 `json:"count"`
		Items  []struct{ ID string } `json:"items"`
		Failed []struct {
			ID    string `json:"id"`
			Error string `json:"error"`
		} `json:"failed"`
	}
	batchInboxCall(t, f.workspaceID, map[string]any{
		"action": "archive", "item_ids": []string{theirs, foreign, mine},
	}).Want(http.StatusOK).JSON(&out)
	if out.Count != 1 || len(out.Items) != 1 || out.Items[0].ID != mine {
		t.Fatalf("partial batch = %+v", out)
	}
	if len(out.Failed) != 2 || out.Failed[0].Error != "not_found" || out.Failed[1].Error != "not_found" {
		t.Fatalf("partial batch failures = %+v", out.Failed)
	}

	// Machine credentials need the owner's trigger, and delete stays human-only
	// even with it.
	wf := newInboxWriteFixture(t)
	ownerToken := wf.taskToken(t, testUserID)
	readItem := wf.item(t)
	req := testutil.JSONRequest(http.MethodPost, "/api/inbox/batch", map[string]any{"action": "read", "item_ids": []string{readItem}})
	req = testutil.WithHeaders(req, "Authorization", "Bearer "+ownerToken, "X-Workspace-ID", wf.workspaceID)
	testutil.Call(t, serveInboxEndpoint((*Handler).BatchInboxItems), req).Want(http.StatusOK)

	deleteReq := testutil.JSONRequest(http.MethodPost, "/api/inbox/batch", map[string]any{"action": "delete", "item_ids": []string{readItem}})
	deleteReq = testutil.WithHeaders(deleteReq, "Authorization", "Bearer "+ownerToken, "X-Workspace-ID", wf.workspaceID)
	testutil.Call(t, serveInboxEndpoint((*Handler).BatchInboxItems), deleteReq).Want(http.StatusForbidden)
	if count := dbfx.Count(t, `SELECT count(*) FROM inbox_item WHERE id = $1`, readItem); count != 1 {
		t.Fatalf("denied delete removed the item")
	}

	// A run another human triggered is refused before any item is touched.
	otherToken := wf.taskToken(t, other)
	deniedReq := testutil.JSONRequest(http.MethodPost, "/api/inbox/batch", map[string]any{"action": "read", "item_ids": []string{readItem}})
	deniedReq = testutil.WithHeaders(deniedReq, "Authorization", "Bearer "+otherToken, "X-Workspace-ID", wf.workspaceID)
	testutil.Call(t, serveInboxEndpoint((*Handler).BatchInboxItems), deniedReq).Want(http.StatusForbidden)
}

func TestBatchInboxItemsHonorGuestVisibility(t *testing.T) {
	f := newBatchInboxFixture(t)
	guest := dbfx.User(t, "Inbox batch guest", "inbox-batch-guest-"+uuid.NewString()+"@example.test")
	dbfx.Member(t, f.workspaceID, guest, "guest")
	project := dbfx.Project(t, "Batch visible project", testutil.Cols{"workspace_id": f.workspaceID})
	dbfx.InsertNoID(t, "project_member", testutil.Cols{"workspace_id": f.workspaceID, "project_id": project, "user_id": guest}, "project_id = $1 AND user_id = $2", project, guest)
	visibleIssue := dbfx.Issue(t, "Guest visible issue", testutil.Cols{"workspace_id": f.workspaceID, "project_id": project})
	visibleItem := dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id": f.workspaceID, "recipient_type": "member", "recipient_id": guest,
		"type": "new_comment", "severity": "info", "title": "Visible", "issue_id": visibleIssue,
	})
	standalone := dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id": f.workspaceID, "recipient_type": "member", "recipient_id": guest,
		"type": "doc_comment", "severity": "info", "title": "Outside any project",
	})

	req := testutil.JSONRequest(http.MethodPost, "/api/inbox/batch", map[string]any{
		"action": "read", "item_ids": []string{standalone, visibleItem},
	})
	req = testutil.WithHeaders(req, "X-User-ID", guest, "X-Workspace-ID", f.workspaceID)
	var out struct {
		Count  int64                 `json:"count"`
		Items  []struct{ ID string } `json:"items"`
		Failed []struct {
			ID    string `json:"id"`
			Error string `json:"error"`
		} `json:"failed"`
	}
	testutil.Call(t, inboxWorkspaceHandler(testHandler.BatchInboxItems), req).Want(http.StatusOK).JSON(&out)
	if out.Count != 1 || len(out.Items) != 1 || out.Items[0].ID != visibleItem {
		t.Fatalf("guest batch = %+v", out)
	}
	if len(out.Failed) != 1 || out.Failed[0].ID != standalone || out.Failed[0].Error != "not_found" {
		t.Fatalf("guest hidden item = %+v", out.Failed)
	}
}

func TestBatchInboxItemsPublishesOneEventPerBatch(t *testing.T) {
	f := newBatchInboxFixture(t)
	a1 := f.item(t, testUserID, f.issueA, false)
	a2 := f.item(t, testUserID, f.issueA, false)
	b1 := f.item(t, testUserID, f.issueB, false)

	var mu = make(chan string, 32)
	types := []string{
		protocol.EventInboxRead, protocol.EventInboxUnread,
		protocol.EventInboxArchived, protocol.EventInboxUnarchived,
		protocol.EventInboxDeleted, protocol.EventInboxBatchRead,
		protocol.EventInboxBatchArchived, protocol.EventInboxSnoozed,
		protocol.EventInboxUnsnoozed,
	}
	for _, typ := range types {
		testHandler.Bus.Subscribe(typ, func(e events.Event) {
			if e.WorkspaceID == f.workspaceID {
				mu <- e.Type
			}
		})
	}
	collect := func() []string {
		var got []string
		for {
			select {
			case typ := <-mu:
				got = append(got, typ)
			default:
				return got
			}
		}
	}
	countOf := func(got []string, typ string) int {
		n := 0
		for _, g := range got {
			if g == typ {
				n++
			}
		}
		return n
	}

	batchInboxCall(t, f.workspaceID, map[string]any{"action": "read", "item_ids": []string{a1}}).Want(http.StatusOK)
	if got := collect(); len(got) != 1 || got[0] != protocol.EventInboxBatchRead {
		t.Fatalf("read events = %v, want one inbox:batch-read", got)
	}
	batchInboxCall(t, f.workspaceID, map[string]any{"action": "archive", "item_ids": []string{a1}}).Want(http.StatusOK)
	if got := collect(); len(got) != 1 || got[0] != protocol.EventInboxBatchArchived {
		t.Fatalf("archive events = %v, want one inbox:batch-archived", got)
	}
	batchInboxCall(t, f.workspaceID, map[string]any{"action": "unarchive", "item_ids": []string{a2}}).Want(http.StatusOK)
	if got := collect(); len(got) != 1 || got[0] != protocol.EventInboxUnarchived {
		t.Fatalf("unarchive events = %v, want one inbox:unarchived", got)
	}
	until := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	batchInboxCall(t, f.workspaceID, map[string]any{"action": "snooze", "item_ids": []string{b1}, "until": until}).Want(http.StatusOK)
	if got := collect(); countOf(got, protocol.EventInboxSnoozed) != 1 || countOf(got, protocol.EventInboxBatchRead) != 1 {
		t.Fatalf("snooze events = %v, want one inbox:snoozed and one refresh", got)
	}
	batchInboxCall(t, f.workspaceID, map[string]any{"action": "unsnooze", "item_ids": []string{b1}}).Want(http.StatusOK)
	if got := collect(); countOf(got, protocol.EventInboxUnsnoozed) != 1 || countOf(got, protocol.EventInboxBatchRead) != 1 {
		t.Fatalf("unsnooze events = %v, want one inbox:unsnoozed and one refresh", got)
	}
	batchInboxCall(t, f.workspaceID, map[string]any{"action": "delete", "item_ids": []string{b1}}).Want(http.StatusOK)
	if got := collect(); len(got) != 1 || got[0] != protocol.EventInboxDeleted {
		t.Fatalf("delete events = %v, want one inbox:deleted", got)
	}
}
