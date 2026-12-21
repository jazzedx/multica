package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// The delivery board extends each visible project with three hand-filled
// fields. These tests cover the contract the UI and the acceptance baseline
// depend on: the row set is the visible project list (never a join), reads
// include projects with no record, and the write is gated on the server rather
// than on the greyed-out button.

// deliveryRow is the subset of the response these tests assert on; the full
// ProjectResponse is covered by the project tests.
type deliveryRow struct {
	Project struct {
		ID       string  `json:"id"`
		Title    string  `json:"title"`
		LeadType *string `json:"lead_type"`
		LeadID   *string `json:"lead_id"`
	} `json:"project"`
	Delivery *struct {
		CategoryID       string `json:"category_id"`
		DeliveryArtifact string `json:"delivery_artifact"`
		DeliveryTarget   string `json:"delivery_target"`
		CreatedAt        string `json:"created_at"`
		UpdatedAt        string `json:"updated_at"`
	} `json:"delivery"`
	Health struct {
		FailedIssues  int64 `json:"failed_issues"`
		BlockedIssues int64 `json:"blocked_issues"`
		AwaitingMe    int64 `json:"awaiting_me"`
		Next          *struct {
			ID    string `json:"id"`
			Kind  string `json:"kind"`
			Title string `json:"title"`
		} `json:"next"`
	} `json:"health"`
	CanEdit bool `json:"can_edit"`
}

type deliveryList struct {
	Items []deliveryRow `json:"items"`
	Total int           `json:"total"`
}

func listDeliveryPackagesAs(t *testing.T, userID string) deliveryList {
	t.Helper()
	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/delivery-packages", nil), userID),
		"id", testWorkspaceID,
	)
	return testutil.Decode[deliveryList](t, testHandler.ListDeliveryPackages, req, http.StatusOK)
}

func saveDeliveryAs(t *testing.T, userID, workspaceID, projectID string, body map[string]any) *testutil.Response {
	t.Helper()
	req := withURLParams(
		asUser(newRequest(http.MethodPatch, "/api/workspaces/"+workspaceID+"/delivery-packages/"+projectID, body), userID),
		"id", workspaceID, "projectId", projectID,
	)
	return testutil.Call(t, testHandler.UpdateDeliveryPackage, req)
}

func findDeliveryRow(t *testing.T, list deliveryList, projectID string) deliveryRow {
	t.Helper()
	for _, row := range list.Items {
		if row.Project.ID == projectID {
			return row
		}
	}
	t.Fatalf("project %s missing from the delivery list (%d rows)", projectID, len(list.Items))
	return deliveryRow{}
}

// newDeliveryMember creates a user with the given workspace role. The lead of a
// project is a member id, so tests that exercise the lead branch need a real
// member row, not just a user id.
func newDeliveryMember(t *testing.T, role string) string {
	t.Helper()
	userID := dbfx.User(t, "delivery "+role, "delivery-"+role+"-"+time.Now().Format("150405.000000000")+"@multica.ai")
	dbfx.Member(t, testWorkspaceID, userID, role)
	return userID
}

func newDeliveryProject(t *testing.T, title string, lead *string, visibility string) string {
	t.Helper()
	over := testutil.Cols{"visibility": visibility}
	if lead != nil {
		over["lead_type"] = "member"
		over["lead_id"] = *lead
	}
	return dbfx.Project(t, title, over)
}

// A project with no delivery record still gets a row: the list is the visible
// project list with the extension left-joined, not the extension table.
func TestDeliveryListIncludesProjectsWithoutRecord(t *testing.T) {
	withRecord := newDeliveryProject(t, "delivery row with record", nil, "workspace")
	withoutRecord := newDeliveryProject(t, "delivery row without record", nil, "workspace")

	if _, err := testPool.Exec(context.Background(),
		`INSERT INTO delivery_package (workspace_id, project_id, category_id, delivery_artifact, delivery_target)
		 VALUES ($1, $2, 'pipeline', 'artifact', 'target')`,
		testWorkspaceID, withRecord,
	); err != nil {
		t.Fatalf("seed delivery package: %v", err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM delivery_package WHERE project_id = $1`, withRecord)
	})

	list := listDeliveryPackagesAs(t, testUserID)
	if list.Total != len(list.Items) {
		t.Fatalf("total = %d, items = %d", list.Total, len(list.Items))
	}

	got := findDeliveryRow(t, list, withRecord)
	if got.Delivery == nil || got.Delivery.CategoryID != "pipeline" || got.Delivery.DeliveryArtifact != "artifact" {
		t.Fatalf("delivery = %+v, want the seeded record", got.Delivery)
	}

	empty := findDeliveryRow(t, list, withoutRecord)
	if empty.Delivery != nil {
		t.Fatalf("delivery = %+v, want null for a project with no record", empty.Delivery)
	}
}

// A delivery row whose project is gone can never show up: the list is driven by
// the visible project list, so an orphan has nothing to attach to.
func TestDeliveryListIgnoresOrphanedRecord(t *testing.T) {
	orphanProject := newDeliveryProject(t, "delivery orphan carrier", nil, "workspace")
	if _, err := testPool.Exec(context.Background(),
		`INSERT INTO delivery_package (workspace_id, project_id, delivery_artifact) VALUES ($1, $2, 'orphan')`,
		testWorkspaceID, orphanProject,
	); err != nil {
		t.Fatalf("seed orphan candidate: %v", err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM delivery_package WHERE project_id = $1`, orphanProject)
	})
	if _, err := testPool.Exec(context.Background(), `DELETE FROM project WHERE id = $1`, orphanProject); err != nil {
		t.Fatalf("delete project: %v", err)
	}

	list := listDeliveryPackagesAs(t, testUserID)
	for _, row := range list.Items {
		if row.Project.ID == orphanProject {
			t.Fatalf("orphaned delivery record surfaced a row for a deleted project")
		}
	}
}

// Deleting a project through the API takes its delivery row with it: the table
// has no foreign key, so nothing else would.
func TestDeleteProjectRemovesDeliveryRecord(t *testing.T) {
	projectID := newDeliveryProject(t, "delivery delete cascade", nil, "workspace")
	if _, err := testPool.Exec(context.Background(),
		`INSERT INTO delivery_package (workspace_id, project_id, delivery_artifact) VALUES ($1, $2, 'to be deleted')`,
		testWorkspaceID, projectID,
	); err != nil {
		t.Fatalf("seed delivery package: %v", err)
	}

	req := withURLParam(newRequest(http.MethodDelete, "/api/projects/"+projectID, nil), "id", projectID)
	testutil.Call(t, testHandler.DeleteProject, req).Want(http.StatusNoContent)

	var remaining int
	if err := testPool.QueryRow(context.Background(),
		`SELECT count(*) FROM delivery_package WHERE project_id = $1`, projectID).Scan(&remaining); err != nil {
		t.Fatalf("count delivery packages: %v", err)
	}
	if remaining != 0 {
		t.Fatalf("delivery_package rows = %d after the project was deleted, want 0", remaining)
	}
}

// The permission matrix, on the server. The greyed-out button is a courtesy;
// these are the boundary.
func TestUpdateDeliveryPackagePermissionMatrix(t *testing.T) {
	ownerID := testUserID
	adminID := newDeliveryMember(t, "admin")
	memberLeadID := newDeliveryMember(t, "member")
	memberOtherID := newDeliveryMember(t, "member")
	guestID := newDeliveryMember(t, "guest")

	leadMemberProject := newDeliveryProject(t, "delivery lead project", &memberLeadID, "workspace")
	leadOtherProject := newDeliveryProject(t, "delivery other project", &memberOtherID, "workspace")
	noLeadProject := newDeliveryProject(t, "delivery no lead project", nil, "workspace")

	cases := []struct {
		name      string
		userID    string
		projectID string
		want      int
	}{
		{"owner edits someone else's project", ownerID, leadOtherProject, http.StatusOK},
		{"admin edits a project they do not lead", adminID, leadMemberProject, http.StatusOK},
		{"member edits the project they lead", memberLeadID, leadMemberProject, http.StatusOK},
		{"member edits a project they do not lead", memberLeadID, leadOtherProject, http.StatusForbidden},
		{"member edits a project with no lead", memberLeadID, noLeadProject, http.StatusForbidden},
		{"guest edits", guestID, leadMemberProject, http.StatusForbidden},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp := saveDeliveryAs(t, tc.userID, testWorkspaceID, tc.projectID, map[string]any{
				"category_id":       "product",
				"delivery_artifact": "artifact",
				"delivery_target":   "target",
			})
			resp.Want(tc.want)
			if tc.want == http.StatusOK {
				var row deliveryRow
				resp.JSON(&row)
				if row.Delivery == nil || row.Delivery.CategoryID != "product" {
					t.Fatalf("delivery = %+v, want category product", row.Delivery)
				}
			}
		})
	}
}

// A machine credential does not inherit its owner's lead row.
func TestUpdateDeliveryPackageRejectsMachineCredential(t *testing.T) {
	projectID := newDeliveryProject(t, "delivery machine token", &testUserID, "workspace")
	req := withURLParams(
		newRequest(http.MethodPatch, "/api/workspaces/"+testWorkspaceID+"/delivery-packages/"+projectID,
			map[string]any{"category_id": "pipeline"}),
		"id", testWorkspaceID, "projectId", projectID,
	)
	req.Header.Set("X-Actor-Source", "task_token")
	mw := RequireHumanActor(http.HandlerFunc(testHandler.UpdateDeliveryPackage))
	testutil.Call(t, mw.ServeHTTP, req).Want(http.StatusForbidden)
}

// A private project the caller is not a member of answers 404, exactly like a
// project that does not exist: hidden and missing must be indistinguishable.
func TestUpdateDeliveryPackageHidesInvisiblePrivateProject(t *testing.T) {
	projectID := newDeliveryProject(t, "delivery private project", nil, "private")
	saveDeliveryAs(t, testUserID, testWorkspaceID, projectID, map[string]any{
		"category_id": "pipeline",
	}).Want(http.StatusNotFound)
}

// A project id from another workspace is a 404, never a cross-workspace write.
func TestUpdateDeliveryPackageRejectsForeignWorkspaceProject(t *testing.T) {
	otherWorkspaceID := dbfx.Workspace(t, "Delivery Other Workspace", "delivery-other-"+time.Now().Format("150405.000000000"))
	foreignProjectID := dbfx.Insert(t, "project", testutil.Cols{
		"workspace_id": otherWorkspaceID,
		"title":        "foreign project",
		"status":       "planned",
		"priority":     "none",
	})

	saveDeliveryAs(t, testUserID, testWorkspaceID, foreignProjectID, map[string]any{
		"category_id": "pipeline",
	}).Want(http.StatusNotFound)
}

func TestUpdateDeliveryPackageValidatesInput(t *testing.T) {
	projectID := newDeliveryProject(t, "delivery validation project", &testUserID, "workspace")
	long := strings.Repeat("x", deliveryFieldMaxLen+1)

	cases := []struct {
		name string
		body any
		want int
		msg  string
	}{
		{"unknown category", map[string]any{"category_id": "not-a-category"}, http.StatusBadRequest, "invalid category_id"},
		{"artifact too long", map[string]any{"delivery_artifact": long}, http.StatusBadRequest, "delivery_artifact too long"},
		{"target too long", map[string]any{"delivery_target": long}, http.StatusBadRequest, "delivery_target too long"},
		{"empty body", map[string]any{}, http.StatusOK, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp := saveDeliveryAs(t, testUserID, testWorkspaceID, projectID, tc.body.(map[string]any)).Want(tc.want)
			if tc.msg != "" && !strings.Contains(resp.Text(), tc.msg) {
				t.Fatalf("body = %q, want it to mention %q", resp.Text(), tc.msg)
			}
		})
	}

	t.Run("invalid project id", func(t *testing.T) {
		req := withURLParams(
			newRequest(http.MethodPatch, "/api/workspaces/"+testWorkspaceID+"/delivery-packages/not-a-uuid", map[string]any{}),
			"id", testWorkspaceID, "projectId", "not-a-uuid",
		)
		testutil.Call(t, testHandler.UpdateDeliveryPackage, req).Want(http.StatusBadRequest)
	})
}

// First save creates the row, a second save updates it in place: created_at is
// stable, updated_at moves, and no second "create" request is needed.
func TestUpdateDeliveryPackageUpserts(t *testing.T) {
	projectID := newDeliveryProject(t, "delivery upsert project", &testUserID, "workspace")

	first := testutil.Decode[deliveryRow](t, testHandler.UpdateDeliveryPackage, withURLParams(
		newRequest(http.MethodPatch, "/api/workspaces/"+testWorkspaceID+"/delivery-packages/"+projectID,
			map[string]any{"category_id": "toolkit", "delivery_artifact": "first"}),
		"id", testWorkspaceID, "projectId", projectID,
	), http.StatusOK)
	if first.Delivery == nil || first.Delivery.CategoryID != "toolkit" || first.Delivery.DeliveryArtifact != "first" {
		t.Fatalf("first save delivery = %+v", first.Delivery)
	}

	// now() is the statement time; a distinct millisecond keeps the updated_at
	// assertion below honest instead of comparing two timestamps that may be
	// equal by coincidence.
	time.Sleep(2 * time.Millisecond)

	second := testutil.Decode[deliveryRow](t, testHandler.UpdateDeliveryPackage, withURLParams(
		newRequest(http.MethodPatch, "/api/workspaces/"+testWorkspaceID+"/delivery-packages/"+projectID,
			map[string]any{"category_id": "toolkit", "delivery_artifact": "second"}),
		"id", testWorkspaceID, "projectId", projectID,
	), http.StatusOK)
	if second.Delivery == nil || second.Delivery.DeliveryArtifact != "second" {
		t.Fatalf("second save delivery = %+v", second.Delivery)
	}
	if second.Delivery.CreatedAt != first.Delivery.CreatedAt {
		t.Fatalf("created_at moved on update: %q -> %q", first.Delivery.CreatedAt, second.Delivery.CreatedAt)
	}

	var rows int
	if err := testPool.QueryRow(context.Background(),
		`SELECT count(*) FROM delivery_package WHERE workspace_id = $1 AND project_id = $2`,
		testWorkspaceID, projectID).Scan(&rows); err != nil {
		t.Fatalf("count rows: %v", err)
	}
	if rows != 1 {
		t.Fatalf("delivery_package rows = %d, want 1 (upsert, not insert)", rows)
	}
}

// can_edit is the server's own answer, so a client that ignores the greying out
// still sees a truthful hint about what the write would do.
func TestDeliveryListCanEditMatchesRole(t *testing.T) {
	memberLeadID := newDeliveryMember(t, "member")
	projectID := newDeliveryProject(t, "delivery can_edit project", &memberLeadID, "workspace")
	otherMemberID := newDeliveryMember(t, "member")

	leadRow := findDeliveryRow(t, listDeliveryPackagesAs(t, memberLeadID), projectID)
	if !leadRow.CanEdit {
		t.Fatalf("lead can_edit = false, want true")
	}
	otherRow := findDeliveryRow(t, listDeliveryPackagesAs(t, otherMemberID), projectID)
	if otherRow.CanEdit {
		t.Fatalf("non-lead member can_edit = true, want false")
	}
	ownerRow := findDeliveryRow(t, listDeliveryPackagesAs(t, testUserID), projectID)
	if !ownerRow.CanEdit {
		t.Fatalf("owner can_edit = false, want true")
	}
}

// A project's creator owns its delivery fields as much as its lead does: the
// person who opened the project is not locked out of it for want of a lead.
func TestDeliveryListCanEditLetsTheProjectCreator(t *testing.T) {
	creatorID := newDeliveryMember(t, "member")
	projectID := newDeliveryProject(t, "delivery creator project", nil, "workspace")
	if _, err := testPool.Exec(context.Background(),
		`UPDATE project SET creator_type = 'member', creator_id = $1 WHERE id = $2`,
		creatorID, projectID); err != nil {
		t.Fatalf("set creator: %v", err)
	}

	creatorRow := findDeliveryRow(t, listDeliveryPackagesAs(t, creatorID), projectID)
	if !creatorRow.CanEdit {
		t.Fatalf("creator can_edit = false, want true")
	}
	otherMemberID := newDeliveryMember(t, "member")
	if row := findDeliveryRow(t, listDeliveryPackagesAs(t, otherMemberID), projectID); row.CanEdit {
		t.Fatalf("non-creator member can_edit = true, want false")
	}

	// The hint and the write share one rule; the creator's save must land with
	// the same 200 the list promised.
	saveDeliveryAs(t, creatorID, testWorkspaceID, projectID,
		map[string]any{"category_id": "delivery", "delivery_artifact": "by creator"}).Want(http.StatusOK)
	if got := findDeliveryRow(t, listDeliveryPackagesAs(t, creatorID), projectID); got.Delivery == nil ||
		got.Delivery.DeliveryArtifact != "by creator" {
		t.Fatalf("creator's save did not land: %+v", got.Delivery)
	}
}

// The health block is what the KPI cells read; an issue blocked by an unfinished
// dependency has to reach it, because the client cannot work it out itself.
func TestDeliveryListReportsBlockedIssueHealth(t *testing.T) {
	projectID := newDeliveryProject(t, "delivery health project", nil, "workspace")
	blockedIssueID := dbfx.Issue(t, "delivery blocked issue", testutil.Cols{"project_id": projectID, "status": "in_progress"})
	blockerIssueID := dbfx.Issue(t, "delivery blocker issue", testutil.Cols{"project_id": projectID, "status": "todo"})
	if _, err := testPool.Exec(context.Background(),
		`INSERT INTO issue_dependency (issue_id, depends_on_issue_id, type) VALUES ($1, $2, 'blocked_by')`,
		blockedIssueID, blockerIssueID,
	); err != nil {
		t.Fatalf("seed dependency: %v", err)
	}

	row := findDeliveryRow(t, listDeliveryPackagesAs(t, testUserID), projectID)
	if row.Health.BlockedIssues != 1 {
		t.Fatalf("blocked_issues = %d, want 1", row.Health.BlockedIssues)
	}
}

// A todo (unstarted) task with an open blocker edge has not been picked up
// yet, so it is not counted as blocked. Only started tasks (and an explicit
// blocked status) belong in the blocked count.
func TestDeliveryHealthDoesNotCountTodoTasksAsBlocked(t *testing.T) {
	projectID := newDeliveryProject(t, "delivery todo not blocked", nil, "workspace")
	todoIssueID := dbfx.Issue(t, "delivery todo issue", testutil.Cols{"project_id": projectID, "status": "todo"})
	blockerIssueID := dbfx.Issue(t, "delivery open blocker", testutil.Cols{"project_id": projectID, "status": "todo"})
	if _, err := testPool.Exec(context.Background(),
		`INSERT INTO issue_dependency (issue_id, depends_on_issue_id, type) VALUES ($1, $2, 'blocked_by')`,
		todoIssueID, blockerIssueID,
	); err != nil {
		t.Fatalf("seed dependency: %v", err)
	}
	if _, err := testPool.Exec(context.Background(),
		`INSERT INTO issue_blocker (workspace_id,issue_id,blocker_issue_id,created_by_type,created_by_id) VALUES ($1,$2,$3,'member',$4)`,
		testWorkspaceID, todoIssueID, blockerIssueID, testUserID); err != nil {
		t.Fatalf("seed blocker: %v", err)
	}
	explicitID := dbfx.Issue(t, "delivery explicit blocked", testutil.Cols{"project_id": projectID, "status": "blocked"})

	row := findDeliveryRow(t, listDeliveryPackagesAs(t, testUserID), projectID)
	if row.Health.BlockedIssues != 1 {
		t.Fatalf("blocked_issues = %d, want 1 (only the explicitly blocked task)", row.Health.BlockedIssues)
	}
	if row.Health.Next != nil && row.Health.Next.ID == todoIssueID {
		t.Fatalf("todo task was surfaced as the blocked next action: %+v", row.Health.Next)
	}
	if row.Health.Next == nil || row.Health.Next.ID != explicitID {
		t.Fatalf("next = %+v, want the explicitly blocked task %s", row.Health.Next, explicitID)
	}
}

// Guards the response shape the client's zod schema is written against: the
// envelope is {items,total} and a row carries project / delivery / health /
// can_edit, with delivery null rather than omitted.
func TestDeliveryListResponseUsesDocumentedKeys(t *testing.T) {
	projectID := newDeliveryProject(t, "delivery response keys", nil, "workspace")
	req := withURLParams(
		newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/delivery-packages", nil),
		"id", testWorkspaceID,
	)
	resp := testutil.Call(t, testHandler.ListDeliveryPackages, req).Want(http.StatusOK)

	var envelope struct {
		Items []map[string]any `json:"items"`
		Total int              `json:"total"`
	}
	resp.JSON(&envelope)
	if envelope.Total != len(envelope.Items) {
		t.Fatalf("total = %d, items = %d", envelope.Total, len(envelope.Items))
	}
	for _, item := range envelope.Items {
		project, _ := item["project"].(map[string]any)
		if project == nil || project["id"] != projectID && len(envelope.Items) == 1 {
			continue
		}
		for _, key := range []string{"project", "delivery", "health", "can_edit"} {
			if _, ok := item[key]; !ok {
				t.Fatalf("row is missing %q: %v", key, item)
			}
		}
		health, _ := item["health"].(map[string]any)
		for _, key := range []string{"failed_issues", "blocked_issues"} {
			if _, ok := health[key]; !ok {
				t.Fatalf("health is missing %q: %v", key, health)
			}
		}
		return
	}
	t.Fatalf("project %s missing from the list response", projectID)
}

// The status key set the health query filters on must come from the workspace
// catalog, not from a hard-coded list that a custom status would miss.
func TestDeliveryHealthUsesWorkspaceStatusCatalog(t *testing.T) {
	projectID := newDeliveryProject(t, "delivery status catalog project", nil, "workspace")
	blockedIssueID := dbfx.Issue(t, "delivery catalog blocked", testutil.Cols{"project_id": projectID, "status": "in_progress"})
	doneIssueID := dbfx.Issue(t, "delivery catalog done", testutil.Cols{"project_id": projectID, "status": "done"})
	if _, err := testPool.Exec(context.Background(),
		`INSERT INTO issue_dependency (issue_id, depends_on_issue_id, type) VALUES ($1, $2, 'blocked_by')`,
		blockedIssueID, doneIssueID,
	); err != nil {
		t.Fatalf("seed dependency: %v", err)
	}

	// A dependency on a finished issue is not a block; the terminal key set is
	// what decides that, so a regression here shows up as a phantom risk row.
	row := findDeliveryRow(t, listDeliveryPackagesAs(t, testUserID), projectID)
	if row.Health.BlockedIssues != 0 {
		t.Fatalf("blocked_issues = %d, want 0 for a dependency on a done issue", row.Health.BlockedIssues)
	}
}

func TestDeliveryReviewIsPersonalAndIncludesAllOpenBlockers(t *testing.T) {
	projectID := newDeliveryProject(t, "delivery review", nil, "workspace")
	other := newDeliveryMember(t, "member")
	issue := func(title, status string, extra testutil.Cols) string {
		if extra == nil {
			extra = testutil.Cols{}
		}
		extra["project_id"] = projectID
		extra["status"] = status
		return dbfx.Issue(t, title, extra)
	}
	mine := issue("My approval", "in_review", testutil.Cols{"requester_user_id": testUserID})
	theirs := issue("Their approval", "in_review", testutil.Cols{"assignee_type": "member", "assignee_id": other, "requester_user_id": testUserID})
	issue("Blocked explicitly", "blocked", nil)
	dependency := issue("Needs approval", "in_progress", nil)
	todoBlocked := issue("Waiting todo", "todo", nil)
	closed := issue("Already delivered", "done", nil)
	if _, err := testPool.Exec(context.Background(),
		`INSERT INTO issue_blocker (workspace_id,issue_id,blocker_issue_id,created_by_type,created_by_id) VALUES ($1,$2,$3,'member',$4),($1,$5,$3,'member',$4)`,
		testWorkspaceID, dependency, mine, testUserID, todoBlocked); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(context.Background(),
		`INSERT INTO issue_dependency (issue_id, depends_on_issue_id, type) VALUES ($1, $2, 'blocked_by')`, closed, mine); err != nil {
		t.Fatal(err)
	}
	for viewer, want := range map[string]string{testUserID: mine, other: theirs} {
		health := findDeliveryRow(t, listDeliveryPackagesAs(t, viewer), projectID).Health
		if health.BlockedIssues != 2 || health.AwaitingMe != 1 || health.Next == nil || health.Next.ID != want || health.Next.Kind != "mine" {
			t.Errorf("viewer %s: unexpected health %+v, want 2 blockers and own review %s", viewer, health, want)
		}
	}
}

func TestDeliveryFieldCountsCharacters(t *testing.T) {
	id := newDeliveryProject(t, "delivery characters", &testUserID, "workspace")
	body := map[string]any{"delivery_artifact": strings.Repeat("字", 500), "delivery_target": strings.Repeat("📦", 500)}
	saveDeliveryAs(t, testUserID, testWorkspaceID, id, body).Want(http.StatusOK)
	body["delivery_artifact"] = strings.Repeat("字", 501)
	saveDeliveryAs(t, testUserID, testWorkspaceID, id, body).Want(http.StatusBadRequest)
}

func TestDeliveryHealthIgnoresRunsOfHiddenAgents(t *testing.T) {
	project := newDeliveryProject(t, "delivery hidden agent", nil, "workspace")
	viewer := newDeliveryMember(t, "member")
	runtime := dbfx.Runtime(t, "delivery hidden runner")
	agent := dbfx.Agent(t, "delivery private agent", runtime)
	issue := dbfx.Issue(t, "Failed by a private agent", testutil.Cols{"project_id": project, "status": "in_progress"})
	dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "issue_id": issue, "status": "failed", "completed_at": testutil.Raw("now()")})

	if got := findDeliveryRow(t, listDeliveryPackagesAs(t, testUserID), project).Health; got.FailedIssues != 1 {
		t.Fatalf("owner should see the failed run: %+v", got)
	}
	got := findDeliveryRow(t, listDeliveryPackagesAs(t, viewer), project).Health
	if got.FailedIssues != 0 || (got.Next != nil && got.Next.Kind == "failed") {
		t.Fatalf("member saw a hidden agent's failed run: %+v", got)
	}
}
