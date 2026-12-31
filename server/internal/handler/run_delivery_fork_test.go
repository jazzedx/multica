package handler

import (
	"net/http"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func deliveryRequest(user, issue, run, path string, body any) *http.Request {
	method := "GET"
	if body != nil {
		method = "PUT"
	}
	return withURLParams(asUser(newRequest(method, "/api/issues/"+issue+"/task-runs/"+run+"/delivery"+path, body), user), "id", issue, "runId", run)
}
func materialForRun(version int) map[string]any {
	return map[string]any{"request_id": uuid.NewString(), "expected_revision": version, "expected_issue_revision": 1, "delivered_scope": "Report ready", "next_action": "Verify scope"}
}
func receiptForRun(version int) map[string]any {
	return map[string]any{"request_id": uuid.NewString(), "expected_revision": version, "expected_issue_revision": 1, "decision": "received", "reason": "Reproduced independently"}
}
func deliveryFixture(t *testing.T) (string, string, string) {
	t.Helper()
	author := newDeliveryMember(t, "member")
	issue := dbfx.Issue(t, "Delivery", testutil.Cols{"status": "in_review", "requester_user_id": author})
	runtime := dbfx.Runtime(t, "Runtime")
	agent := dbfx.Agent(t, "Author", runtime, testutil.Cols{"owner_id": author})
	task := dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "issue_id": issue, "status": "completed"})
	return author, issue, task
}

func TestRunDeliveryReviewIsVersioned(t *testing.T) {
	author, issue, run := deliveryFixture(t)
	call := func(who, path string, body any) *testutil.Response {
		return testutil.Call(t, testHandler.RunDelivery, deliveryRequest(who, issue, run, path, body))
	}
	if r := call(testUserID, "", nil).Want(200).Map(); r["delivery"] != nil || r["acceptance"] != "pending" {
		t.Fatal(r)
	}
	first := materialForRun(0)
	call(author, "", first).Want(200)
	call(author, "", first).Want(200)
	first["next_action"] = "Something different"
	call(author, "", first).Want(409)
	call(author, "/receipt", receiptForRun(1)).Want(403)
	receipt := receiptForRun(1)
	call(testUserID, "/receipt", receipt).Want(200)
	v := call(testUserID, "/receipt", receipt).Want(200).Map()
	if v["can_review"] != true || v["acceptance"] != "pending" {
		t.Fatal(v)
	}
	call(testUserID, "/receipt", receiptForRun(1)).Want(409)
	preview := reviewPreview(t, testUserID, issue)
	req := map[string]any{"decision": "approve", "status": "done", "expected_revision": preview.Revision, "delivery_run_id": run, "delivery_revision": 1, "note": "Checked release", "suppress_run": true}
	issueReviewCall(t, author, issue, req).Want(409)
	call(author, "", materialForRun(1)).Want(200)
	issueReviewCall(t, testUserID, issue, req).Want(409)
	if p := reviewPreview(t, testUserID, issue); len(p.History) != 0 || p.Revision != preview.Revision {
		t.Fatal("stale review updated issue")
	}
	req["delivery_revision"] = 2
	issueReviewCall(t, testUserID, issue, req).Want(409)
	call(testUserID, "/receipt", receiptForRun(2)).Want(200)
	issueReviewCall(t, testUserID, issue, req).Want(200)
	if r := call(testUserID, "", nil).Want(200).Map(); r["acceptance"] != "accepted" || r["can_edit"] != false {
		t.Fatal(r)
	}
	call(author, "", materialForRun(2)).Want(409)
	dbfx.Exec(t, "UPDATE issue SET status='in_review' WHERE id=$1", issue)
	if r := call(testUserID, "", nil).Want(200).Map(); r["acceptance"] != "pending" {
		t.Fatal(r)
	}
}

func TestRunDeliveryIsolationAndAttachmentRevocation(t *testing.T) {
	author, issue, run := deliveryFixture(t)
	call := func(req *http.Request) *testutil.Response { return testutil.Call(t, testHandler.RunDelivery, req) }
	foreign := dbfx.Issue(t, "Other")
	call(deliveryRequest(author, foreign, run, "", nil)).Want(404)
	call(deliveryRequest(author, issue, "bad", "", nil)).Want(404)
	guest := newDeliveryMember(t, "guest")
	call(deliveryRequest(guest, issue, run, "", nil)).Want(404)
	req := deliveryRequest(testUserID, issue, run, "", materialForRun(0))
	req.Header.Set("X-Actor-Source", "mcp")
	call(req).Want(404)
	req = deliveryRequest(testUserID, issue, run, "", nil)
	req.Header.Set("X-Workspace-ID", uuid.NewString())
	call(req).WantOneOf(403, 404)
	f := dbfx.Insert(t, "attachment", testutil.Cols{"workspace_id": testWorkspaceID, "uploader_type": "member", "uploader_id": author,
		"filename": "proof.txt", "url": "https://example.com/proof.txt", "content_type": "text/plain", "size_bytes": 1, "issue_id": foreign})
	data := materialForRun(0)
	data["artifact_refs"] = []string{f}
	call(deliveryRequest(author, issue, run, "", data)).Want(400)
	dbfx.Exec(t, "UPDATE attachment SET issue_id=$1 WHERE id=$2", issue, f)
	data["blocking_reason"] = "token=synthetic"
	call(deliveryRequest(author, issue, run, "", data)).Want(400)
	delete(data, "blocking_reason")
	data["author_type"] = "member"
	call(deliveryRequest(author, issue, run, "", data)).Want(400)
	delete(data, "author_type")
	call(deliveryRequest(author, issue, run, "", data)).Want(200)
	dbfx.Exec(t, "UPDATE attachment SET issue_id=$1 WHERE id=$2", foreign, f)
	if body := call(deliveryRequest(author, issue, run, "", nil)).Want(200).Text(); strings.Contains(body, f) || strings.Contains(body, "Report") {
		t.Fatal("exposed revoked evidence")
	}
	call(deliveryRequest(testUserID, issue, run, "/receipt", receiptForRun(1))).Want(404)
	call(deliveryRequest(author, issue, run, "", materialForRun(1))).Want(200)
}

func TestRunDeliveryConcurrentReceipts(t *testing.T) {
	author, issue, run := deliveryFixture(t)
	testutil.Call(t, testHandler.RunDelivery, deliveryRequest(author, issue, run, "", materialForRun(0))).Want(200)
	var wg sync.WaitGroup
	results := make(chan int, 4)
	receipt := receiptForRun(1)
	for range 4 {
		wg.Go(func() {
			resp := testutil.Call(t, testHandler.RunDelivery, deliveryRequest(testUserID, issue, run, "/receipt", receipt))
			results <- resp.Code
		})
	}
	wg.Wait()
	close(results)
	for status := range results {
		if status != 200 {
			t.Errorf("replayed receipt: %d", status)
		}
	}
	var n int
	if err := testPool.QueryRow(t.Context(), "SELECT count(*) FROM run_delivery_revision WHERE workspace_id=$1 AND issue_id=$2 AND task_id=$3 AND kind='receipt'", testWorkspaceID, issue, run).Scan(&n); err != nil || n != 1 {
		t.Fatalf("receipt count %d (%v)", n, err)
	}
}

func TestRunDeliveryOnlyCurrentLeader(t *testing.T) {
	runtime := dbfx.Runtime(t, "Team")
	lead := dbfx.Agent(t, "Lead", runtime)
	worker := dbfx.Agent(t, "Worker", runtime)
	squad := dbfx.Squad(t, "Team", lead)
	dbfx.SquadMember(t, squad, "agent", worker)
	issue := dbfx.Issue(t, "Delegation", testutil.Cols{"assignee_type": "squad", "assignee_id": squad})
	src := dbfx.Task(t, lead, testutil.Cols{"runtime_id": runtime, "issue_id": issue, "squad_id": squad, "status": "running", "is_leader_task": true, "originator_user_id": testUserID, "accountable_user_id": testUserID})
	tgt := dbfx.Task(t, worker, testutil.Cols{"runtime_id": runtime, "issue_id": issue, "delegated_from_task_id": src, "status": "completed"})
	call := func(task string) *testutil.Response {
		req := deliveryRequest(testUserID, issue, tgt, "", materialForRun(0))
		req.Header.Set("X-Actor-Source", "task_token")
		req.Header.Set("X-Agent-ID", lead)
		req.Header.Set("X-Task-ID", task)
		return testutil.Call(t, testHandler.RunDelivery, req)
	}
	call(tgt).Want(404)
	call(src).Want(200)
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='completed' WHERE id=$1", src)
	call(src).Want(404)
}

func TestRunDeliveryVisibleWorkspaceSummary(t *testing.T) {
	author, issue, run := deliveryFixture(t)
	read := func(who string) *testutil.Response {
		req := withURLParam(asUser(newRequest("GET", "/api/issues/"+issue+"/latest-delivery", nil), who), "id", issue)
		return testutil.Call(t, testHandler.RunDelivery, req)
	}
	if got := read(testUserID).Want(200).Map(); got["delivery"] != nil || got["run_id"] != "" {
		t.Fatal(got)
	}
	testutil.Call(t, testHandler.RunDelivery, deliveryRequest(author, issue, run, "", materialForRun(0))).Want(200)
	if got := read(testUserID).Want(200).Map(); got["run_id"] != run || got["issue_revision"] == nil {
		t.Fatal(got)
	}
	other := newDeliveryMember(t, "member")
	if got := read(other).Want(200).Map(); got["delivery"] != nil || got["run_id"] != "" {
		t.Fatal("private run exposed")
	}
	private := newDeliveryProject(t, "Restricted", nil, "private")
	dbfx.Exec(t, "UPDATE issue SET project_id=$1 WHERE id=$2", private, issue)
	read(other).Want(404)
}

func TestRunDeliveryScopeChange(t *testing.T) {
	author, issue, run := deliveryFixture(t)
	put := func(who, path string, body any) *testutil.Response {
		return testutil.Call(t, testHandler.RunDelivery, deliveryRequest(who, issue, run, path, body))
	}
	stale := materialForRun(0)
	stale["expected_issue_revision"] = 123456
	put(author, "", stale).Want(409)
	put(author, "", materialForRun(0)).Want(200)
	dbfx.Exec(t, "UPDATE issue SET description='Changed scope', description_revision=description_revision+1 WHERE id=$1", issue)
	put(testUserID, "/receipt", receiptForRun(1)).Want(409)
	if v := put(testUserID, "", nil).Want(200).Map(); v["scope_changed"] != true || v["can_receive"] != false {
		t.Fatal(v)
	}
	fresh := materialForRun(1)
	fresh["expected_issue_revision"] = put(author, "", nil).Want(200).Map()["issue_revision"]
	put(author, "", fresh).Want(200)
	confirmation := receiptForRun(2)
	confirmation["expected_issue_revision"] = fresh["expected_issue_revision"]
	put(testUserID, "/receipt", confirmation).Want(200)
	updateIssueForTest(t, issue, map[string]any{"status": "done", "suppress_run": true}).Want(200)
	if v := put(testUserID, "", nil).Want(200).Map(); v["acceptance"] != "pending" {
		t.Fatal("status inferred acceptance")
	}
}

func TestRunDeliveryChangeDecisions(t *testing.T) {
	author, issue, run := deliveryFixture(t)
	call := func(user, path string, body any) *testutil.Response {
		return testutil.Call(t, testHandler.RunDelivery, deliveryRequest(user, issue, run, path, body))
	}
	evidence := materialForRun(0)
	evidence["change"] = map[string]string{"track": "fix", "version": "r1", "self_test": "Import two rows"}
	call(author, "", evidence).Want(200)
	v := call(testUserID, "/receipt", receiptForRun(1)).Want(200).Map()
	version := v["issue_revision"]
	step := func(stage string) map[string]any {
		return map[string]any{"request_id": uuid.NewString(), "expected_revision": 1, "expected_issue_revision": version, "stage": stage, "version": "r1", "decision": "passed", "reason": "Reproduced on sample"}
	}
	tech := step("technical")
	tech["code_check"] = "Candidate checks passed"
	tech["allowed_case"] = "Member can import"
	call(testUserID, "/verification", tech).Want(400)
	tech["denied_case"] = "Guest cannot import"
	call(author, "/verification", tech).Want(403)
	release := step("release")
	release["authorization"] = "Release record 1"
	release["rollback"] = "Restore previous package"
	call(testUserID, "/verification", release).Want(409)
	call(testUserID, "/verification", tech).Want(200)
	call(testUserID, "/verification", tech).Want(200)
	req := map[string]any{"decision": "approve", "status": "done", "expected_revision": version, "delivery_run_id": run, "delivery_revision": 1, "note": "Check", "suppress_run": true}
	issueReviewCall(t, testUserID, issue, req).Want(409)
	release["version"] = "r2"
	call(testUserID, "/verification", release).Want(409)
	release["version"] = "r1"
	call(testUserID, "/verification", release).Want(200)
	issueReviewCall(t, testUserID, issue, req).Want(409)
	if v := call(testUserID, "/verification", step("online")).Want(200).Map(); v["can_review"] != true || v["acceptance"] != "pending" {
		t.Fatal(v)
	}
	call(author, "", materialForRun(1)).Want(409)
	changed := materialForRun(1)
	changed["change"] = map[string]string{"track": "project", "version": "r2", "self_test": "Permissions changed"}
	if v := call(author, "", changed).Want(200).Map(); v["checks"] != nil || v["can_review"] != false {
		t.Fatal(v)
	}
	call(testUserID, "/receipt", receiptForRun(2)).Want(200)
	issueReviewCall(t, testUserID, issue, req).Want(409)
	evidence["expected_revision"] = 2
	evidence["request_id"] = uuid.NewString()
	call(author, "", evidence).Want(409)
}

func TestRunDeliveryNewRunInvalidatesStaleApproval(t *testing.T) {
	author, issue, run := deliveryFixture(t)
	call := func(who, task, path string, body any) *testutil.Response {
		return testutil.Call(t, testHandler.RunDelivery, deliveryRequest(who, issue, task, path, body))
	}
	missingRevision := materialForRun(0)
	delete(missingRevision, "expected_issue_revision")
	call(author, run, "", missingRevision).Want(400)
	call(author, run, "", materialForRun(0)).Want(200)
	call(testUserID, run, "/receipt", receiptForRun(1)).Want(200)
	runtime := dbfx.Runtime(t, "New runtime")
	agent := dbfx.Agent(t, "New agent", runtime)
	second := dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "issue_id": issue, "status": "completed"})
	data := materialForRun(0)
	data["change"] = map[string]string{"track": "project", "version": "v1", "self_test": "Import"}
	call(testUserID, second, "", data).Want(200)
	req := map[string]any{"decision": "approve", "status": "done", "expected_revision": 1, "delivery_run_id": run, "delivery_revision": 1, "note": "Checked", "suppress_run": true}
	issueReviewCall(t, testUserID, issue, req).Want(409)
	if v := call(testUserID, run, "", nil).Want(200).Map(); v["can_review"] != false || v["can_edit"] != false {
		t.Fatal(v)
	}
	third := dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "issue_id": issue, "status": "completed"})
	call(testUserID, third, "", materialForRun(0)).Want(409)
	call(testUserID, third, "", data).Want(200)
}

func TestRunDeliveryFeedbackCannotBeInherited(t *testing.T) {
	author, issue, run := deliveryFixture(t)
	call := func(who, path string, body any) *testutil.Response {
		return testutil.Call(t, testHandler.RunDelivery, deliveryRequest(who, issue, run, path, body))
	}
	f := dbfx.Insert(t, "experience_feedback", testutil.Cols{"workspace_id": testWorkspaceID, "type_key": "problem", "number": 902741, "title": "Import", "scene_key": "other", "status": "awaiting_verification", "reporter_user_id": testUserID, "linked_issue_id": issue})
	call(author, "", materialForRun(0)).Want(200)
	call(testUserID, "/receipt", receiptForRun(1)).Want(200)
	req := map[string]any{"decision": "approve", "status": "done", "expected_revision": 1, "delivery_run_id": run, "delivery_revision": 1, "note": "Checked", "suppress_run": true}
	issueReviewCall(t, testUserID, issue, req).Want(200)
	expect := func(state string) {
		t.Helper()
		if v := call(testUserID, "", nil).Want(200).Map(); v["acceptance"] != state {
			t.Fatal(v)
		}
	}
	expect("pending")
	dbfx.Exec(t, "UPDATE experience_feedback SET linked_issue_id=NULL WHERE id=$1", f)
	expect("pending")
	dbfx.Exec(t, "UPDATE experience_feedback SET status='closed',linked_issue_id=$1 WHERE id=$2", issue, f)
	expect("pending")
	dbfx.Insert(t, "experience_feedback_event", testutil.Cols{"feedback_id": f, "workspace_id": testWorkspaceID, "actor_type": "member", "actor_id": testUserID, "kind": "status_change", "to_status": "closed", "payload": `{"action":"verify_pass"}`})
	expect("accepted")
	dbfx.Insert(t, "experience_feedback_event", testutil.Cols{"feedback_id": f, "workspace_id": testWorkspaceID, "actor_type": "member", "actor_id": testUserID, "kind": "system", "payload": `{"action":"link_issue"}`})
	expect("pending")
}

func TestRunDeliverySeparateSignoff(t *testing.T) {
	author, issue, run := deliveryFixture(t)
	dbfx.Exec(t, "UPDATE issue SET requester_user_id=$1 WHERE id=$2", testUserID, issue)
	dbfx.Exec(t, "UPDATE issue SET creator_id=$1 WHERE id=$2", author, issue)
	call := func(who, path string, data any) *testutil.Response {
		return testutil.Call(t, testHandler.RunDelivery, deliveryRequest(who, issue, run, path, data))
	}
	v := call(author, "", nil).Want(200).Map()
	m := materialForRun(0)
	m["expected_issue_revision"] = v["issue_revision"]
	call(author, "", m).Want(200)
	rec := receiptForRun(1)
	rec["expected_issue_revision"] = v["issue_revision"]
	call(testUserID, "/receipt", rec).Want(200)
	req := map[string]any{"decision": "approve", "status": "done", "expected_revision": v["issue_revision"], "note": "Verified material", "suppress_run": true}
	issueReviewCall(t, testUserID, issue, req).Want(200)
	after := call(testUserID, "", nil).Want(200).Map()
	if after["acceptance"] != "pending" || after["can_accept"] != true {
		t.Fatal(after)
	}
	accept := map[string]any{"expected_revision": 1, "expected_issue_revision": after["issue_revision"], "request_id": uuid.NewString(), "decision": "approve", "reason": "Checked release"}
	call(author, "/acceptance", accept).Want(403)
	for range 2 {
		if got := call(testUserID, "/acceptance", accept).Want(200).Map(); got["acceptance"] != "accepted" {
			t.Fatal(got)
		}
	}
}
