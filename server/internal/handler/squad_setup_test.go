package handler

import (
	"net/http/httptest"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestSquadPersonalSetup(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	h := testHandler
	authorRT, author, member := runtimeVisibilityFixture(t)
	own := dbfx.Runtime(t, "my computer", testutil.Cols{"owner_id": member, "status": "offline"})
	laptop := dbfx.Runtime(t, "my laptop", testutil.Cols{"owner_id": member})
	foreign := dbfx.Runtime(t, "public computer", testutil.Cols{"owner_id": author, "visibility": "public"})
	leader := createHandlerTestAgent(t, "setup leader", nil)
	squad := createSquadAs(t, member, "setup squad", leader)
	source := dbfx.Agent(t, "shared worker", authorRT, testutil.Cols{"owner_id": author, "permission_mode": "public_to", "visibility": "workspace", "share_definition": true})
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": source, "target_type": "workspace", "target_id": testWorkspaceID})
	var unavailable []squadSetupItem
	setup := func(user string, status int) []squadSetupItem {
		t.Helper()
		var result struct {
			Missing     []squadSetupItem `json:"missing"`
			Unavailable []squadSetupItem `json:"unavailable"`
		}
		req := squadScopeReq(user, "GET", "/api/squads/"+squad.ID+"/personal-setup", nil, map[string]string{"id": squad.ID})
		resp := testutil.Call(t, h.SquadPersonalSetup, req).Want(status)
		if status == 200 {
			resp.JSON(&result)
			if result.Missing == nil || result.Unavailable == nil {
				t.Fatal("no setup response")
			}
		}
		unavailable = result.Unavailable
		return result.Missing
	}
	if len(setup(member, 200)) != 0 {
		t.Fatal("no definition should require setup")
	}
	create := func(rt, name string) int {
		req := newRequestAs(member, "POST", "/api/agents", map[string]string{"name": name, "runtime_id": rt, "permission_mode": "private", "definition_source_id": source, "definition_squad_id": squad.ID})
		w := httptest.NewRecorder()
		h.CreateAgent(w, req)
		return w.Code
	}
	if status := create(own, "not in squad"); status != 403 {
		t.Fatalf("non-member definition: %d", status)
	}
	dbfx.SquadMember(t, squad.ID, "agent", source, testutil.Cols{"use_personal_runtime": true})
	if items := setup(member, 200); len(items) != 1 || items[0].ID != source || items[0].ExistingID != "" {
		t.Fatalf("first setup: %+v", items)
	}
	if len(setup(author, 200)) != 0 {
		t.Fatal("the definition owner already has a computer")
	}
	if status := create(foreign, "borrowed"); status != 403 {
		t.Fatalf("another person's public computer accepted: %d", status)
	}
	dbfx.Exec(t, "UPDATE agent SET share_definition=false WHERE id=$1", source)
	// A revoked role no longer blocks assigning the squad.
	if items := setup(member, 200); len(items) != 0 || len(unavailable) != 1 || unavailable[0].ID != source || unavailable[0].ExistingID != "" {
		t.Fatalf("revoked definition: missing=%+v unavailable=%+v", items, unavailable)
	}
	if status := create(own, "revoked"); status != 403 {
		t.Fatalf("revoked definition accepted: %d", status)
	}
	dbfx.Exec(t, "UPDATE agent SET share_definition=true WHERE id=$1", source)
	// Shared with another member only: still not a blocker for this viewer.
	dbfx.Exec(t, "DELETE FROM agent_invocation_target WHERE agent_id=$1", source)
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": source, "target_type": "member", "target_id": author})
	if items := setup(member, 200); len(items) != 0 || len(unavailable) != 1 {
		t.Fatalf("member-restricted definition: missing=%+v unavailable=%+v", items, unavailable)
	}
	dbfx.Exec(t, "DELETE FROM agent_invocation_target WHERE agent_id=$1", source)
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": source, "target_type": "workspace", "target_id": testWorkspaceID})
	if items := setup(member, 200); len(items) != 1 || len(unavailable) != 0 {
		t.Fatalf("restored definition: missing=%+v unavailable=%+v", items, unavailable)
	}
	dbfx.Cleanup(t, "DELETE FROM agent WHERE definition_source_id=$1 AND owner_id=$2", source, member)
	results := make(chan int, 2)
	go func() { results <- create(own, "new worker") }()
	go func() { results <- create(laptop, "second tab") }()
	a, b := <-results, <-results
	if !(a == 201 && b == 409 || b == 201 && a == 409) {
		t.Fatalf("concurrent bindings: %d %d", a, b)
	}
	var copyID string
	if err := testPool.QueryRow(t.Context(), "SELECT id FROM agent WHERE owner_id=$1 AND definition_source_id=$2 AND permission_mode='private'", member, source).Scan(&copyID); err != nil {
		t.Fatal(err)
	}
	dbfx.Exec(t, "UPDATE agent SET runtime_id=$1 WHERE id=$2", own, copyID)
	if len(setup(member, 200)) != 0 {
		t.Fatal("offline binding must wait, not create another copy")
	}
	restore := func(rt string, status int) {
		t.Helper()
		req := withURLParam(newRequestAs(member, "PATCH", "/api/agents/"+copyID, map[string]string{"runtime_id": rt, "definition_squad_id": squad.ID}), "id", copyID)
		testutil.Call(t, h.UpdateAgent, req).Want(status)
	}
	restore(laptop, 409)
	dbfx.Exec(t, "UPDATE agent SET runtime_id=NULL WHERE id=$1", copyID)
	if items := setup(member, 200); len(items) != 1 || items[0].ExistingID != copyID {
		t.Fatalf("expected existing agent: %+v", items)
	}
	restore(foreign, 403)
	restore(laptop, 200)
	if len(setup(member, 200)) != 0 {
		t.Fatal("binding was not repaired")
	}
}

func TestRestorePersonalCopyRefusesSecondActiveCopy(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	authorRT, author, member := runtimeVisibilityFixture(t)
	own := dbfx.Runtime(t, "restore computer", testutil.Cols{"owner_id": member})
	source := dbfx.Agent(t, "restore shared worker", authorRT, testutil.Cols{"owner_id": author, "permission_mode": "public_to", "visibility": "workspace", "share_definition": true})
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": source, "target_type": "workspace", "target_id": testWorkspaceID})
	copyCols := testutil.Cols{"owner_id": member, "permission_mode": "private", "visibility": "private", "definition_source_id": source}
	first := dbfx.Agent(t, "restore copy one", own, copyCols)
	dbfx.Exec(t, "UPDATE agent SET archived_at=now() WHERE id=$1", first)
	second := dbfx.Agent(t, "restore copy two", own, copyCols)
	restore := func(status int) {
		t.Helper()
		req := withURLParam(newRequestAs(member, "POST", "/api/agents/"+first+"/restore", nil), "id", first)
		testutil.Call(t, testHandler.RestoreAgent, req).Want(status)
	}
	restore(409)
	dbfx.Exec(t, "UPDATE agent SET archived_at=now() WHERE id=$1", second)
	restore(200)
}

func TestAgentRunSkillViewerUsesSharedDefinitionSkills(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	authorRT, author, member := runtimeVisibilityFixture(t)
	source := dbfx.Agent(t, "skills shared worker", authorRT, testutil.Cols{"owner_id": author, "permission_mode": "public_to", "visibility": "workspace", "share_definition": true})
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": source, "target_type": "workspace", "target_id": testWorkspaceID})
	skill := dbfx.Insert(t, "skill", testutil.Cols{"workspace_id": testWorkspaceID, "name": "shared definition skill", "content": "x", "created_by": author, "visibility": "members"})
	dbfx.InsertNoID(t, "agent_skill", testutil.Cols{"agent_id": source, "skill_id": skill}, "agent_id=$1", source)
	own := dbfx.Runtime(t, "skills computer", testutil.Cols{"owner_id": member})
	copyID := dbfx.Agent(t, "skills copy", own, testutil.Cols{"owner_id": member, "permission_mode": "private", "visibility": "private", "definition_source_id": source})
	bound := func() bool {
		t.Helper()
		v, err := testHandler.agentRunSkillViewer(t.Context(), parseUUID(testWorkspaceID), copyID, "")
		if err != nil {
			t.Fatal(err)
		}
		return v.canViewSkill(skillAccess{ID: parseUUID(skill), CreatedBy: parseUUID(author), Visibility: skillVisibilityMembers})
	}
	if !bound() {
		t.Fatal("the copy's run cannot see a skill its shared definition mounts")
	}
	dbfx.Exec(t, "UPDATE agent SET share_definition=false WHERE id=$1", source)
	if bound() {
		t.Fatal("a revoked definition still lends its skills")
	}
}
