package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

var (
	wakeupSharedAgent = directEntry("wakeup for the shared agent itself", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		reply := m.scheduleWakeup(t, m.source)
		m.tickWakeups(t)
		return reply
	})
	quickActionSquad       = sharedSquadQuickAction("public quick action for squad", testHandlerRunQuickAction)
	renderQuickActionSquad = sharedSquadQuickAction("preview of a quick action for squad", testHandlerRenderQuickAction)
)

func testHandlerRunQuickAction(w http.ResponseWriter, r *http.Request) {
	testHandler.RunQuickAction(w, r)
}

func testHandlerRenderQuickAction(w http.ResponseWriter, r *http.Request) {
	testHandler.RenderQuickAction(w, r)
}

func (m *sharedAgentMatrix) shareWithWorkspace(t *testing.T) {
	t.Helper()
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": m.source, "target_type": "workspace", "target_id": testWorkspaceID})
}

// saveQuickAction saves one as the workspace owner.
func (m *sharedAgentMatrix) saveQuickAction(t *testing.T, visibility, kind, id string) dispatchReply {
	t.Helper()
	saved := m.send(t, testHandler.CreateQuickAction, newRequest(http.MethodPost, "/api/quick-actions", map[string]any{
		"name": "Shared " + workflowTestSuffix(), "prompt": "go", "visibility": visibility, "assignee_type": kind, "assignee_id": id,
	}))
	if saved.ID != "" {
		dbfx.Cleanup(t, "DELETE FROM quick_action WHERE id=$1", saved.ID)
	}
	return saved
}

func sharedSquadQuickAction(name string, handle http.HandlerFunc) matrixEntry {
	return matrixEntry{name, false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.shareWithWorkspace(t)
		saved := m.saveQuickAction(t, "public", "squad", m.squad)
		if saved.status != http.StatusCreated {
			t.Fatalf("save quick action: %d", saved.status)
		}
		return func() dispatchReply {
			return m.send(t, handle, testutil.WithURLParams(newRequestAs(m.user, http.MethodPost, "/api/issues/"+m.issue+"/quick-actions/"+saved.ID, nil), "id", m.issue, "quickActionId", saved.ID))
		}
	}}
}

func TestSharedAgentDispatchGate(t *testing.T) {
	const forbidden, conflict = http.StatusForbidden, http.StatusConflict
	setup, denied := string(ReasonAgentRuntimeRequired), string(ReasonInvocationNotAllowed)
	runSharedAgentMatrix(t, []matrixRow{
		{autopilotOwnCopy, grantRevoked, matrixWant{}},
		{wakeupOwnCopy, grantRevoked, matrixWant{}},
		{wakeupOwnCopy, definitionUnshared, matrixWant{}},
		{wakeupOwnCopy, definitionArchived, matrixWant{}},
		{wakeupSharedAgent, copyReady, matrixWant{status: forbidden, code: "wakeup_agent_not_invocable"}},

		{quickActionSquad, copyReady, matrixWant{status: http.StatusCreated, onLeader: true, leaderRole: true}},
		{quickActionSquad, noCopy, matrixWant{status: conflict, code: setup}},
		{quickActionSquad, copyUnbound, matrixWant{status: conflict, code: setup}},
		{quickActionSquad, twoCopies, matrixWant{status: conflict, code: setup}},
		{quickActionSquad, grantRevoked, matrixWant{status: forbidden, code: denied}},
		{renderQuickActionSquad, copyReady, matrixWant{status: http.StatusOK}},
		{renderQuickActionSquad, noCopy, matrixWant{status: conflict, code: setup}},
		{renderQuickActionSquad, grantRevoked, matrixWant{status: forbidden, code: denied}},
	})
}

func TestSharedAgentGatesAgreeOnRefusals(t *testing.T) {
	for _, tc := range []struct {
		name     string
		scenario matrixScenario
		ownCopy  bool
	}{
		{"own copy", grantRevoked, true},
		{"own copy", definitionUnshared, true},
		{"the shared agent itself", copyReady, false},
	} {
		t.Run(tc.name+"/"+tc.scenario.name, func(t *testing.T) { checkSharedAgentGates(t, tc.scenario, tc.ownCopy, false) })
	}
}

func TestSharedAgentWakeupRefusedAtSaveLeavesNoRule(t *testing.T) {
	m := newSharedAgentMatrix(t)
	if r := m.scheduleWakeup(t, m.source); r.status != http.StatusForbidden {
		t.Fatalf("wakeup for the shared agent: %d", r.status)
	}
	var rules int
	dbfx.QueryRow(t, "SELECT count(*) FROM issue_wakeup WHERE issue_id=$1 AND agent_id=$2", m.issue, m.source).Scan(&rules)
	if rules != 0 {
		t.Fatalf("%d rules were saved", rules)
	}
}

// A grant that is withdrawn for a while must not end the member's rule.
func TestSharedAgentWakeupWaitsForGrant(t *testing.T) {
	prepare := func(t *testing.T) (*sharedAgentMatrix, func() (on, off bool)) {
		m := newSharedAgentMatrix(t)
		if r := m.scheduleWakeup(t, m.leader); r.status != http.StatusCreated {
			t.Fatalf("schedule wakeup: %d", r.status)
		}
		return m, func() (on, off bool) {
			dbfx.QueryRow(t, "SELECT enabled, disabled_at IS NOT NULL FROM issue_wakeup WHERE issue_id=$1 AND agent_id=$2", m.issue, m.leader).Scan(&on, &off)
			return on, off
		}
	}
	unshare := func(t *testing.T, m *sharedAgentMatrix) { definitionUnshared.apply(t, m, m.source, m.leader) }

	t.Run("shared again", func(t *testing.T) {
		m, state := prepare(t)
		unshare(t, m)
		m.tickWakeups(t)
		if on, off := state(); !on || off || len(m.runs(t)) != 0 {
			t.Fatalf("while unshared: enabled=%v turned off=%v runs=%d", on, off, len(m.runs(t)))
		}
		dbfx.Exec(t, "UPDATE agent SET share_definition=true WHERE id=$1", m.source)
		m.tickWakeups(t)
		runs := m.runs(t)
		if len(runs) != 1 {
			t.Fatalf("%d runs after sharing again, want 1", len(runs))
		}
		for _, run := range runs {
			if run.agent != m.leader || run.originator != m.user {
				t.Fatalf("run is on %s", m.name(run.agent))
			}
		}
		var lastError *string
		dbfx.QueryRow(t, "SELECT last_error FROM issue_wakeup WHERE issue_id=$1 AND agent_id=$2", m.issue, m.leader).Scan(&lastError)
		if lastError != nil {
			t.Fatalf("the rule still reports %q", *lastError)
		}
	})
	t.Run("deadline passes", func(t *testing.T) {
		m, state := prepare(t)
		unshare(t, m)
		dbfx.Exec(t, "UPDATE issue_wakeup SET expires_at=now()-interval '1 second' WHERE issue_id=$1", m.issue)
		m.tickWakeups(t)
		var timedOut bool
		dbfx.QueryRow(t, "SELECT timed_out_at IS NOT NULL FROM issue_wakeup WHERE issue_id=$1 AND agent_id=$2", m.issue, m.leader).Scan(&timedOut)
		if on, _ := state(); on || !timedOut {
			t.Fatalf("after the deadline: enabled=%v timed out=%v", on, timedOut)
		}
	})
	t.Run("definition archived", func(t *testing.T) {
		m, state := prepare(t)
		definitionArchived.apply(t, m, m.source, m.leader)
		m.tickWakeups(t)
		if on, off := state(); on || !off {
			t.Fatalf("enabled=%v turned off=%v, want the rule turned off", on, off)
		}
	})
	t.Run("creator became a guest", func(t *testing.T) {
		m, state := prepare(t)
		initiatorGuest.apply(t, m, m.source, m.leader)
		m.tickWakeups(t)
		if on, off := state(); on || !off {
			t.Fatalf("enabled=%v turned off=%v, want the rule turned off", on, off)
		}
	})
}

func TestSharedAgentWakeupHoldReason(t *testing.T) {
	m := newSharedAgentMatrix(t)
	if r := m.scheduleWakeup(t, m.leader); r.status != http.StatusCreated {
		t.Fatalf("schedule wakeup: %d", r.status)
	}
	type listed struct {
		IssueID    string  `json:"issue_id"`
		AgentName  string  `json:"agent_name"`
		HoldReason string  `json:"hold_reason"`
		LastError  *string `json:"last_error"`
	}
	check := func(t *testing.T, want string) {
		t.Helper()
		var onIssue []listed
		testutil.Call(t, testHandler.ListIssueWakeups, m.request(http.MethodGet, m.issue, nil)).Want(http.StatusOK).JSON(&onIssue)
		var page struct {
			Items  []listed       `json:"items"`
			Total  int            `json:"total"`
			Counts map[string]int `json:"counts"`
		}
		testutil.Call(t, testHandler.ListWorkspaceWakeups, newRequestAs(m.user, http.MethodGet, "/api/issue-wakeups?scope=all&workspace_id="+testWorkspaceID, nil)).Want(http.StatusOK).JSON(&page)
		var inWorkspace []listed
		for _, item := range page.Items {
			if item.IssueID == m.issue {
				inWorkspace = append(inWorkspace, item)
			}
		}
		if page.Total != len(page.Items) || page.Counts["all"] != page.Total {
			t.Errorf("the page lost its totals: %d items, total %d, counts %v", len(page.Items), page.Total, page.Counts)
		}
		for place, rows := range map[string][]listed{"issue": onIssue, "workspace": inWorkspace} {
			if len(rows) != 1 {
				t.Fatalf("%s list has %d rows, want 1", place, len(rows))
			}
			if row := rows[0]; row.HoldReason != want || row.LastError != nil || row.AgentName == "" {
				t.Errorf("%s list: %+v, want hold reason %q and no error", place, row, want)
			}
		}
	}

	check(t, "")
	dbfx.Exec(t, "UPDATE agent SET share_definition=false WHERE id=$1", m.source)
	m.tickWakeups(t)
	check(t, service.WakeupHoldSharedAgent)
	dbfx.Exec(t, "UPDATE agent SET share_definition=true WHERE id=$1", m.source)
	check(t, "")
	// A rule that is off waits for nothing.
	dbfx.Exec(t, "UPDATE agent SET share_definition=false WHERE id=$1", m.source)
	dbfx.Exec(t, "UPDATE issue_wakeup SET enabled=false, disabled_at=now() WHERE issue_id=$1", m.issue)
	check(t, "")
}

func TestSharedAgentGateKeepsLookupFailures(t *testing.T) {
	m := newSharedAgentMatrix(t)
	for name, id := range map[string]string{"shared agent": m.source, "own copy": m.leader} {
		// A rolled-back transaction makes every later lookup fail.
		tx, err := testPool.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		_ = tx.Rollback(t.Context())
		svc := &service.TaskService{Queries: testHandler.Queries}
		if allowed, err := svc.MemberMayInvokeAgent(t.Context(), parseUUID(id), parseUUID(m.user)); err != nil || allowed != (id == m.leader) {
			t.Fatalf("%s: allowed=%v err=%v", name, allowed, err)
		}
		svc.Queries = testHandler.Queries.WithTx(tx)
		if allowed, err := svc.MemberMayInvokeAgent(t.Context(), parseUUID(id), parseUUID(m.user)); err == nil || allowed {
			t.Fatalf("%s: a failed lookup read as allowed=%v, err=%v", name, allowed, err)
		}
	}
}

// An action saved before its agent was shared can still be retired or renamed.
func TestSharedAgentQuickActionUpdate(t *testing.T) {
	m := newSharedAgentMatrix(t)
	m.shareWithWorkspace(t)
	dbfx.Cleanup(t, "DELETE FROM quick_action WHERE assignee_id=$1", m.source)

	action := func(t *testing.T, visibility, status, kind, target string) string {
		return dbfx.Insert(t, "quick_action", testutil.Cols{"workspace_id": testWorkspaceID, "name": "Old " + workflowTestSuffix(), "prompt": "go",
			"visibility": visibility, "status": status, "assignee_type": kind, "assignee_id": target, "created_by_type": "member", "created_by_id": testUserID})
	}
	for _, tc := range []struct {
		name, visibility, status, kind, target string
		change                                 map[string]any
		want                                   int
	}{
		{"archive", "public", "active", "agent", m.source, map[string]any{"status": "archived"}, http.StatusOK},
		{"rename", "public", "active", "agent", m.source, map[string]any{"name": "Renamed"}, http.StatusOK},
		// The edit dialog sends every field.
		{"rename from the dialog", "public", "active", "agent", m.source, map[string]any{
			"name": "Renamed", "prompt": "go", "visibility": "public", "assignee_type": "agent", "assignee_id": m.source}, http.StatusOK},
		{"rename an archived one", "public", "archived", "agent", m.source, map[string]any{"name": "Renamed"}, http.StatusOK},
		{"make private", "public", "active", "agent", m.source, map[string]any{"visibility": "private"}, http.StatusOK},
		{"point at the shared agent", "public", "active", "squad", m.squad, map[string]any{"assignee_type": "agent", "assignee_id": m.source}, http.StatusBadRequest},
		{"make public", "private", "active", "agent", m.source, map[string]any{"visibility": "public"}, http.StatusBadRequest},
		{"restore", "public", "archived", "agent", m.source, map[string]any{"status": "active"}, http.StatusBadRequest},
		{"restore and rename", "public", "archived", "agent", m.source, map[string]any{"status": "active", "name": "Back"}, http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			id := action(t, tc.visibility, tc.status, tc.kind, tc.target)
			reply := m.send(t, testHandler.UpdateQuickAction, withURLParam(newRequest(http.MethodPatch, "/api/quick-actions/"+id, tc.change), "id", id))
			code := ""
			if tc.want == http.StatusBadRequest {
				code = codeQuickActionSharedAgent
			}
			if reply.status != tc.want || reply.Code != code {
				t.Fatalf("got %d %q, want %d %q", reply.status, reply.Code, tc.want, code)
			}
		})
	}
	if r := m.saveQuickAction(t, "public", "agent", m.source); r.status != http.StatusBadRequest || r.Code != codeQuickActionSharedAgent {
		t.Fatalf("create: %d %q", r.status, r.Code)
	}
}

func TestSharedAgentPublicQuickActionTarget(t *testing.T) {
	m := newSharedAgentMatrix(t)
	m.shareWithWorkspace(t)

	if r := m.saveQuickAction(t, "public", "agent", m.source); r.status != http.StatusBadRequest {
		t.Fatalf("public quick action on the shared agent: %d, want 400", r.status)
	}
	if r := m.saveQuickAction(t, "private", "agent", m.source); r.status != http.StatusCreated {
		t.Fatalf("private quick action on the shared agent: %d", r.status)
	}
	if r := m.saveQuickAction(t, "public", "squad", m.squad); r.status != http.StatusCreated {
		t.Fatalf("public quick action on the squad: %d", r.status)
	}
	// Saved before the agent was shared.
	dbfx.Cleanup(t, "DELETE FROM quick_action WHERE assignee_id=$1", m.source)
	dbfx.Insert(t, "quick_action", testutil.Cols{"workspace_id": testWorkspaceID, "name": "Old " + workflowTestSuffix(), "prompt": "go", "visibility": "public",
		"assignee_type": "agent", "assignee_id": m.source, "created_by_type": "member", "created_by_id": testUserID})

	// The list and the single-row answer must agree.
	var list ListQuickActionsResponse
	testutil.Call(t, testHandler.ListQuickActions, newRequest(http.MethodGet, "/api/quick-actions?workspace_id="+testWorkspaceID, nil)).Want(http.StatusOK).JSON(&list)
	seen := 0
	for _, qa := range list.QuickActions {
		if qa.AssigneeID != m.source && qa.AssigneeID != m.squad {
			continue
		}
		seen++
		row, err := testHandler.Queries.GetQuickAction(t.Context(), db.GetQuickActionParams{ID: parseUUID(qa.ID), WorkspaceID: parseUUID(testWorkspaceID)})
		if err != nil {
			t.Fatal(err)
		}
		want := qa.AssigneeType == "squad"
		if single := testHandler.quickActionToResponse(t.Context(), row).TargetPublic; qa.TargetPublic != want || single != want {
			t.Errorf("%s target public: list=%v single=%v, want %v", qa.AssigneeType, qa.TargetPublic, single, want)
		}
	}
	if seen != 3 {
		t.Fatalf("listed %d quick actions, want 3", seen)
	}
}

func TestShareDefinitionBlockedByDirectUses(t *testing.T) {
	m := newSharedAgentMatrix(t)
	// Start from an ordinary agent that leads the squad.
	dbfx.Exec(t, "UPDATE agent SET share_definition=false WHERE id=$1", m.source)
	m.shareWithWorkspace(t)
	share := func(status int) []agentDefinitionUsage {
		t.Helper()
		var owner string
		dbfx.QueryRow(t, "SELECT owner_id::text FROM agent WHERE id=$1", m.source).Scan(&owner)
		req := withURLParam(newRequestAs(owner, http.MethodPatch, "/api/agents/"+m.source, map[string]any{"share_definition": true}), "id", m.source)
		resp := testutil.Call(t, testHandler.UpdateAgent, req).Want(status)
		var body struct {
			Usages []agentDefinitionUsage `json:"usages"`
		}
		if status == http.StatusConflict {
			resp.JSON(&body)
		}
		return body.Usages
	}
	// The fixture's workflow names the squad, not the agent, and does not block.
	onAgent := m.saveQuickAction(t, "public", "agent", m.source)
	onSquad := m.saveQuickAction(t, "public", "squad", m.squad)
	m.saveQuickAction(t, "private", "agent", m.source)
	bot := dbfx.Insert(t, "channel_installation", testutil.Cols{"workspace_id": testWorkspaceID, "agent_id": m.source, "channel_type": "slack", "installer_user_id": testUserID})

	got := map[string]agentDefinitionUsage{}
	for _, u := range share(http.StatusConflict) {
		got[u.ID] = u
	}
	if len(got) != 3 || got[onAgent.ID].Kind != "quick_action" || got[onSquad.ID].Kind != "quick_action" || got[bot].Kind != "channel" || got[bot].Name != "slack" {
		t.Fatalf("usages = %+v", got)
	}
	dbfx.Exec(t, "UPDATE quick_action SET status='archived' WHERE id=ANY($1::uuid[])", []string{onAgent.ID, onSquad.ID})
	dbfx.Exec(t, "UPDATE channel_installation SET status='revoked' WHERE id=$1", bot)
	share(http.StatusOK)
}
