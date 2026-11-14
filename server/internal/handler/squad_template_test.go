package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/multica-ai/multica/server/internal/squadtemplate"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// squadTemplateFixture is a two-agent template whose names carry a per-test
// prefix, so installs from different tests never meet in the shared database.
type squadTemplateFixture struct {
	prefix string
	files  fstest.MapFS
}

func (f *squadTemplateFixture) name(s string) string { return f.prefix + s }

// newSquadTemplateFixture serves the fixture as the server's catalog for the
// rest of the test and removes whatever the test installs from it.
func newSquadTemplateFixture(t *testing.T, prefix string) *squadTemplateFixture {
	t.Helper()
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	f := &squadTemplateFixture{prefix: prefix}
	f.files = fstest.MapFS{
		"manifest.json": {Data: []byte(`{
			"root": "src",
			"templates": [{
				"key": "pair",
				"title": {"en": "Pair", "zh": "结对"},
				"summary": {"en": "Two agents", "zh": "两个智能体"},
				"squad": {"name": "` + f.name("Squad") + `", "description": "Pair squad", "instructions_file": "squad.md", "leader": "lead"},
				"agents": ["lead", "dev"]
			}],
			"agents": {
				"lead": {"name": "` + f.name("Lead") + `", "role": "Leader", "skills": ["` + f.name("check") + `"]},
				"dev": {"name": "` + f.name("Dev") + `", "role": "Developer", "skills": ["` + f.name("check") + `", "` + f.name("build") + `"]}
			}
		}`)},
		"src/agents/lead.md": {Data: []byte("```text\nRoute work.\n```\n")},
		"src/agents/dev.md":  {Data: []byte("```text\nWrite the code.\n```\n")},
		"src/squad.md":       {Data: []byte("```text\nLead routes, Dev builds.\n```\n")},
	}
	f.setSkill("check", "Verify the work", "# Check v1\n")
	f.files["src/skills/check/scripts/run.sh"] = &fstest.MapFile{Data: []byte("echo ok\n")}
	f.setSkill("build", "Build it", "# Build\n")

	previous := squadTemplateCatalog
	squadTemplateCatalog = func() (*squadtemplate.Catalog, error) { return squadtemplate.Load(f.files) }
	t.Cleanup(func() {
		squadTemplateCatalog = previous
		ctx := context.Background()
		like := prefix + "%"
		testPool.Exec(ctx, `DELETE FROM squad_member WHERE squad_id IN (SELECT id FROM squad WHERE workspace_id = $1 AND name LIKE $2)`, testWorkspaceID, like)
		testPool.Exec(ctx, `DELETE FROM squad WHERE workspace_id = $1 AND name LIKE $2`, testWorkspaceID, like)
		testPool.Exec(ctx, `DELETE FROM agent WHERE workspace_id = $1 AND name LIKE $2`, testWorkspaceID, like)
		testPool.Exec(ctx, `DELETE FROM skill WHERE workspace_id = $1 AND name LIKE $2`, testWorkspaceID, like)
	})
	return f
}

// setSkill writes the SKILL.md the catalog ships for a skill.
func (f *squadTemplateFixture) setSkill(name, description, body string) {
	f.files["src/skills/"+name+"/SKILL.md"] = &fstest.MapFile{
		Data: []byte("---\nname: " + f.name(name) + "\ndescription: " + description + "\n---\n\n" + body),
	}
}

// install posts to the install endpoint as userID ("" is the workspace owner).
func (f *squadTemplateFixture) install(t *testing.T, userID, key string, body map[string]any) *testutil.Response {
	t.Helper()
	req := squadScopeReq(userID, http.MethodPost, "/api/squad-templates/"+key+"/install", body, map[string]string{"key": key})
	return testutil.Call(t, testHandler.InstallSquadTemplate, req)
}

func (f *squadTemplateFixture) plan(t *testing.T, body map[string]any) InstallSquadTemplateResponse {
	t.Helper()
	if body == nil {
		body = map[string]any{}
	}
	body["dry_run"] = true
	var plan InstallSquadTemplateResponse
	f.install(t, "", "pair", body).Want(http.StatusOK).JSON(&plan)
	return plan
}

func (f *squadTemplateFixture) mustInstall(t *testing.T, body map[string]any) InstallSquadTemplateResponse {
	t.Helper()
	if body == nil {
		body = map[string]any{}
	}
	body["runtime_id"] = handlerTestRuntimeID(t)
	var result InstallSquadTemplateResponse
	f.install(t, "", "pair", body).Want(http.StatusOK).JSON(&result)
	return result
}

// refusal posts an install that must be answered 409 and returns its message.
func (f *squadTemplateFixture) refusal(t *testing.T, body map[string]any) string {
	t.Helper()
	msg, _ := f.install(t, "", "pair", body).Want(http.StatusConflict).Map()["error"].(string)
	return msg
}

// renameAgent renames an agent through the API, as a workspace admin would.
func (f *squadTemplateFixture) renameAgent(t *testing.T, agentID, name string) {
	t.Helper()
	req := squadScopeReq("", http.MethodPut, "/api/agents/"+agentID,
		map[string]any{"name": f.name(name)}, map[string]string{"id": agentID})
	testutil.Call(t, testHandler.UpdateAgent, req).Want(http.StatusOK)
}

func skillActions(plan InstallSquadTemplateResponse) string {
	parts := make([]string, 0, len(plan.Skills))
	for _, s := range plan.Skills {
		parts = append(parts, s.Action)
	}
	return strings.Join(parts, ",")
}

func agentActions(plan InstallSquadTemplateResponse) string {
	parts := make([]string, 0, len(plan.Agents))
	for _, a := range plan.Agents {
		parts = append(parts, a.Action)
	}
	return strings.Join(parts, ",")
}

func TestInstallSquadTemplate_CreatesTheSquad(t *testing.T) {
	f := newSquadTemplateFixture(t, "TplCreate ")

	plan := f.plan(t, nil)
	if skillActions(plan) != "create,create" || agentActions(plan) != "create,create" || plan.Squad.Action != squadTemplateCreate {
		t.Fatalf("plan for an empty workspace = %+v, want everything created", plan)
	}
	var planned int
	dbfx.QueryRow(t, `SELECT count(*) FROM skill WHERE workspace_id = $1 AND name LIKE $2`, testWorkspaceID, f.prefix+"%").Scan(&planned)
	if planned != 0 {
		t.Fatalf("a dry run created %d skills", planned)
	}

	result := f.mustInstall(t, nil)

	var skillContent, runScript string
	dbfx.QueryRow(t, `SELECT content FROM skill WHERE id = $1`, result.Skills[0].ID).Scan(&skillContent)
	dbfx.QueryRow(t, `SELECT content FROM skill_file WHERE skill_id = $1 AND path = 'scripts/run.sh'`, result.Skills[0].ID).Scan(&runScript)
	if !strings.Contains(skillContent, "# Check v1") || runScript != "echo ok\n" {
		t.Errorf("installed skill content = %q, script = %q", skillContent, runScript)
	}

	var instructions, runtimeID string
	var devSkills int
	dev := result.Agents[1]
	dbfx.QueryRow(t, `SELECT instructions, runtime_id FROM agent WHERE id = $1`, dev.ID).Scan(&instructions, &runtimeID)
	dbfx.QueryRow(t, `SELECT count(*) FROM agent_skill WHERE agent_id = $1`, dev.ID).Scan(&devSkills)
	if instructions != "Write the code." || runtimeID != handlerTestRuntimeID(t) || devSkills != 2 {
		t.Errorf("Dev: instructions = %q, runtime = %s, skills = %d", instructions, runtimeID, devSkills)
	}

	var squadInstructions, leaderID, devRole string
	var members int
	dbfx.QueryRow(t, `SELECT instructions, leader_id FROM squad WHERE id = $1`, result.Squad.ID).Scan(&squadInstructions, &leaderID)
	dbfx.QueryRow(t, `SELECT count(*) FROM squad_member WHERE squad_id = $1`, result.Squad.ID).Scan(&members)
	dbfx.QueryRow(t, `SELECT role FROM squad_member WHERE squad_id = $1 AND member_id = $2`, result.Squad.ID, dev.ID).Scan(&devRole)
	if squadInstructions != "Lead routes, Dev builds." || leaderID != result.Agents[0].ID || members != 2 || devRole != "Developer" {
		t.Errorf("squad: instructions = %q, leader = %s, members = %d, Dev role = %q", squadInstructions, leaderID, members, devRole)
	}

	again := f.plan(t, nil)
	if skillActions(again) != "unchanged,unchanged" || agentActions(again) != "exists,exists" ||
		again.Squad.Action != squadTemplateExists || again.Squad.AddMembers != 0 || again.Agents[1].AddSkills != 0 {
		t.Errorf("plan after an install = %+v, want nothing left to do", again)
	}
}

func TestInstallSquadTemplate_FillsGapsAndKeepsEdits(t *testing.T) {
	f := newSquadTemplateFixture(t, "TplGaps ")
	first := f.mustInstall(t, nil)
	dev := first.Agents[1]

	dbfx.Exec(t, `UPDATE agent SET instructions = 'Edited by the team.' WHERE id = $1`, dev.ID)
	dbfx.Exec(t, `UPDATE squad SET instructions = 'Edited squad.' WHERE id = $1`, first.Squad.ID)
	dbfx.Exec(t, `DELETE FROM agent_skill WHERE agent_id = $1 AND skill_id = $2`, dev.ID, first.Skills[1].ID)
	dbfx.Exec(t, `DELETE FROM squad_member WHERE squad_id = $1 AND member_id = $2`, first.Squad.ID, dev.ID)

	plan := f.plan(t, nil)
	if plan.Agents[1].AddSkills != 1 || plan.Squad.AddMembers != 1 {
		t.Fatalf("plan = %+v, want one skill and one member to add", plan)
	}

	f.mustInstall(t, nil)

	var instructions, squadInstructions string
	var devSkills, members int
	dbfx.QueryRow(t, `SELECT instructions FROM agent WHERE id = $1`, dev.ID).Scan(&instructions)
	dbfx.QueryRow(t, `SELECT instructions FROM squad WHERE id = $1`, first.Squad.ID).Scan(&squadInstructions)
	dbfx.QueryRow(t, `SELECT count(*) FROM agent_skill WHERE agent_id = $1`, dev.ID).Scan(&devSkills)
	dbfx.QueryRow(t, `SELECT count(*) FROM squad_member WHERE squad_id = $1`, first.Squad.ID).Scan(&members)
	if devSkills != 2 || members != 2 {
		t.Errorf("after reinstall: Dev skills = %d, squad members = %d, want 2 and 2", devSkills, members)
	}
	if instructions != "Edited by the team." || squadInstructions != "Edited squad." {
		t.Errorf("reinstall overwrote instructions: agent = %q, squad = %q", instructions, squadInstructions)
	}
}

func TestInstallSquadTemplate_UpdatesOnlyUntouchedSkills(t *testing.T) {
	f := newSquadTemplateFixture(t, "TplSkills ")
	first := f.mustInstall(t, nil)
	checkID, buildID := first.Skills[0].ID, first.Skills[1].ID

	// The template moves on for both skills; the team has edited one of them.
	f.setSkill("check", "Verify the work", "# Check v2\n")
	f.setSkill("build", "Build it", "# Build v2\n")
	dbfx.Exec(t, `UPDATE skill SET content = 'Our own build steps.' WHERE id = $1`, buildID)

	if got := skillActions(f.plan(t, nil)); got != "update,keep" {
		t.Fatalf("skill plan = %s, want update,keep", got)
	}
	f.mustInstall(t, nil)

	var check, build string
	var checkVersions int
	dbfx.QueryRow(t, `SELECT content FROM skill WHERE id = $1`, checkID).Scan(&check)
	dbfx.QueryRow(t, `SELECT content FROM skill WHERE id = $1`, buildID).Scan(&build)
	dbfx.QueryRow(t, `SELECT count(*) FROM skill_version WHERE skill_id = $1`, checkID).Scan(&checkVersions)
	if !strings.Contains(check, "# Check v2") || checkVersions != 2 {
		t.Errorf("untouched skill: content = %q, versions = %d, want v2 recorded as a second version", check, checkVersions)
	}
	if build != "Our own build steps." {
		t.Errorf("edited skill was overwritten: %q", build)
	}

	if got := skillActions(f.plan(t, map[string]any{"overwrite_modified_skills": true})); got != "unchanged,update" {
		t.Fatalf("skill plan with overwrite = %s, want unchanged,update", got)
	}
	f.mustInstall(t, map[string]any{"overwrite_modified_skills": true})
	dbfx.QueryRow(t, `SELECT content FROM skill WHERE id = $1`, buildID).Scan(&build)
	if !strings.Contains(build, "# Build v2") {
		t.Errorf("overwrite left the edited skill as %q", build)
	}
}

func TestInstallSquadTemplate_KeepsASkillItDidNotInstall(t *testing.T) {
	f := newSquadTemplateFixture(t, "TplForeign ")
	dbfx.Exec(t, `INSERT INTO skill (workspace_id, name, description, content) VALUES ($1, $2, 'Hand-written', 'Ours.')`,
		testWorkspaceID, f.name("check"))

	if got := skillActions(f.plan(t, nil)); got != "keep,create" {
		t.Fatalf("skill plan = %s, want keep,create", got)
	}
	result := f.mustInstall(t, nil)

	var content string
	var bound int
	dbfx.QueryRow(t, `SELECT content FROM skill WHERE id = $1`, result.Skills[0].ID).Scan(&content)
	dbfx.QueryRow(t, `SELECT count(*) FROM agent_skill WHERE skill_id = $1`, result.Skills[0].ID).Scan(&bound)
	if content != "Ours." || bound != 2 {
		t.Errorf("hand-written skill: content = %q, bound to %d agents; want it kept and bound to both", content, bound)
	}
}

// Squad names are not unique, and an archived squad cannot be restored or
// renamed from the UI, so one must never stand in the way of a fresh install.
func TestInstallSquadTemplate_IgnoresAnArchivedSquad(t *testing.T) {
	f := newSquadTemplateFixture(t, "TplArchived ")
	first := f.mustInstall(t, nil)
	dbfx.Exec(t, `UPDATE squad SET archived_at = now() WHERE id = $1`, first.Squad.ID)

	plan := f.plan(t, nil)
	if plan.Squad.Action != squadTemplateCreate || agentActions(plan) != "exists,exists" {
		t.Fatalf("plan after archiving the squad = %+v, want a new squad with the same agents", plan)
	}

	second := f.mustInstall(t, nil)
	if second.Squad.ID == "" || second.Squad.ID == first.Squad.ID {
		t.Fatalf("reinstall returned squad %q, want a new one (archived: %s)", second.Squad.ID, first.Squad.ID)
	}
	var members int
	var archived bool
	dbfx.QueryRow(t, `SELECT count(*) FROM squad_member WHERE squad_id = $1`, second.Squad.ID).Scan(&members)
	dbfx.QueryRow(t, `SELECT archived_at IS NOT NULL FROM squad WHERE id = $1`, first.Squad.ID).Scan(&archived)
	if members != 2 || !archived {
		t.Errorf("new squad has %d members (want 2); old squad archived = %v (want true)", members, archived)
	}
}

func TestInstallSquadTemplate_Refusals(t *testing.T) {
	f := newSquadTemplateFixture(t, "TplRefuse ")

	t.Run("plain member", func(t *testing.T) {
		memberID := createPlainMember(t, "squad-template-member@multica.test")
		f.install(t, memberID, "pair", map[string]any{"dry_run": true}).Want(http.StatusForbidden)
	})
	t.Run("unknown template", func(t *testing.T) {
		f.install(t, "", "missing", map[string]any{"dry_run": true}).Want(http.StatusNotFound)
	})
	t.Run("no runtime for new agents", func(t *testing.T) {
		f.install(t, "", "pair", map[string]any{}).Want(http.StatusBadRequest)
	})
}

// Agent names stay taken while the agent is archived, so the template can only
// have its agent back by restoring the one that holds the name.
func TestInstallSquadTemplate_RestoresAnArchivedAgent(t *testing.T) {
	f := newSquadTemplateFixture(t, "TplRestore ")
	first := f.mustInstall(t, nil)
	dev := first.Agents[1]
	dbfx.Exec(t, `UPDATE agent SET archived_at = now(), instructions = 'Edited by the team.' WHERE id = $1`, dev.ID)

	plan := f.plan(t, nil)
	if agentActions(plan) != "exists,restore" || plan.Squad.Action != squadTemplateExists {
		t.Fatalf("plan with an archived agent = %+v, want it restored into the existing squad", plan)
	}

	// Every agent already exists, so no runtime is needed.
	var result InstallSquadTemplateResponse
	f.install(t, "", "pair", map[string]any{}).Want(http.StatusOK).JSON(&result)

	var archived bool
	var instructions string
	dbfx.QueryRow(t, `SELECT archived_at IS NOT NULL, instructions FROM agent WHERE id = $1`, dev.ID).Scan(&archived, &instructions)
	if result.Agents[1].ID != dev.ID || archived || instructions != "Edited by the team." {
		t.Errorf("after install: agent %s (want %s), archived = %v, instructions = %q", result.Agents[1].ID, dev.ID, archived, instructions)
	}
}

// Runs of an agent are refused once its owner is no longer a workspace member,
// so the template must not set up a squad around one.
func TestInstallSquadTemplate_RefusesAgentsWhoseOwnerLeft(t *testing.T) {
	f := newSquadTemplateFixture(t, "TplOwnerLeft ")
	formerMember := dbfx.User(t, "Former Member", "squad-template-former-member@multica.test")
	archivedAgent := func(name string) string {
		return dbfx.Agent(t, f.name(name), handlerTestRuntimeID(t), testutil.Cols{
			"owner_id":     formerMember,
			"visibility":   "workspace",
			"instructions": "Edited by the team.",
			"archived_at":  testutil.Raw("now()"),
		})
	}
	leadID, devID := archivedAgent("Lead"), archivedAgent("Dev")

	for _, body := range []map[string]any{{"dry_run": true}, {"runtime_id": handlerTestRuntimeID(t)}} {
		if msg := f.refusal(t, body); !strings.Contains(msg, f.name("Lead")) || !strings.Contains(msg, f.name("Dev")) {
			t.Errorf("refusal for %v = %q, want both agents named", body, msg)
		}
	}
	like := f.prefix + "%"
	archived := dbfx.Count(t, `SELECT count(*) FROM agent WHERE workspace_id = $1 AND name LIKE $2 AND archived_at IS NOT NULL`, testWorkspaceID, like)
	agents := dbfx.Count(t, `SELECT count(*) FROM agent WHERE workspace_id = $1 AND name LIKE $2`, testWorkspaceID, like)
	skills := dbfx.Count(t, `SELECT count(*) FROM skill WHERE workspace_id = $1 AND name LIKE $2`, testWorkspaceID, like)
	squads := dbfx.Count(t, `SELECT count(*) FROM squad WHERE workspace_id = $1 AND name LIKE $2`, testWorkspaceID, like)
	if archived != 2 || agents != 2 || skills != 0 || squads != 0 {
		t.Fatalf("a refused install left %d agents (%d archived), %d skills, %d squads; want the 2 archived agents and nothing else",
			agents, archived, skills, squads)
	}

	// Renaming an agent gives its name back to the template.
	f.renameAgent(t, leadID, "Lead (former)")
	if msg := f.refusal(t, map[string]any{"dry_run": true}); strings.Contains(msg, f.name("Lead")) || !strings.Contains(msg, f.name("Dev")) {
		t.Errorf("refusal after renaming Lead = %q, want only Dev named", msg)
	}

	// With its owner back in the workspace the other agent can run again.
	dbfx.Member(t, testWorkspaceID, formerMember, "member")
	result := f.mustInstall(t, nil)
	if agentActions(result) != "create,restore" || result.Agents[0].ID == leadID || result.Agents[1].ID != devID {
		t.Fatalf("install = %+v, want a new Lead and the restored Dev %s", result.Agents, devID)
	}
	var devArchived, leadArchived bool
	var instructions string
	dbfx.QueryRow(t, `SELECT archived_at IS NOT NULL, instructions FROM agent WHERE id = $1`, devID).Scan(&devArchived, &instructions)
	dbfx.QueryRow(t, `SELECT archived_at IS NOT NULL FROM agent WHERE id = $1`, leadID).Scan(&leadArchived)
	if devArchived || instructions != "Edited by the team." || !leadArchived {
		t.Errorf("after install: Dev archived = %v, instructions = %q; renamed Lead archived = %v (want it left archived)",
			devArchived, instructions, leadArchived)
	}
}

// Restoring an agent by hand leaves its owner as it was, so the owner is
// checked on an active agent too. An agent nobody owns has no owner to miss.
func TestInstallSquadTemplate_RefusesAnActiveAgentWhoseOwnerLeft(t *testing.T) {
	f := newSquadTemplateFixture(t, "TplOwnerActive ")
	formerMember := dbfx.User(t, "Former Member", "squad-template-active-owner@multica.test")
	leadID := dbfx.Agent(t, f.name("Lead"), handlerTestRuntimeID(t), testutil.Cols{
		"owner_id":   formerMember,
		"visibility": "workspace",
	})
	devID := dbfx.Agent(t, f.name("Dev"), handlerTestRuntimeID(t), testutil.Cols{
		"owner_id":   nil,
		"visibility": "workspace",
	})

	for _, body := range []map[string]any{{"dry_run": true}, {"runtime_id": handlerTestRuntimeID(t)}} {
		if msg := f.refusal(t, body); !strings.Contains(msg, f.name("Lead")) || strings.Contains(msg, f.name("Dev")) {
			t.Errorf("refusal for %v = %q, want only Lead named", body, msg)
		}
	}
	like := f.prefix + "%"
	skills := dbfx.Count(t, `SELECT count(*) FROM skill WHERE workspace_id = $1 AND name LIKE $2`, testWorkspaceID, like)
	squads := dbfx.Count(t, `SELECT count(*) FROM squad WHERE workspace_id = $1 AND name LIKE $2`, testWorkspaceID, like)
	if skills != 0 || squads != 0 {
		t.Fatalf("a refused install left %d skills and %d squads, want none", skills, squads)
	}

	f.renameAgent(t, leadID, "Lead (former)")
	plan := f.plan(t, nil)
	if agentActions(plan) != "create,exists" || plan.Agents[1].ID != devID {
		t.Errorf("plan with only the ownerless agent left = %+v, want it reused as %s", plan.Agents, devID)
	}
}

// An install leaves an existing squad's leader alone. After a member's removal
// the squad is still there, led by one of their archived agents, so agents
// created in place of renamed ones join it and the leader is changed by hand.
func TestInstallSquadTemplate_RenamedAgentsJoinTheSquadWithoutLeadingIt(t *testing.T) {
	f := newSquadTemplateFixture(t, "TplOwnerSquad ")
	first := f.mustInstall(t, nil)
	formerMember := dbfx.User(t, "Former Member", "squad-template-squad-owner@multica.test")
	// Runs before the user is deleted, which the agents would otherwise block.
	dbfx.Cleanup(t, `UPDATE agent SET owner_id = NULL WHERE owner_id = $1`, formerMember)
	dbfx.Exec(t, `UPDATE agent SET owner_id = $1, archived_at = now() WHERE workspace_id = $2 AND name LIKE $3`,
		formerMember, testWorkspaceID, f.prefix+"%")

	if msg := f.refusal(t, map[string]any{"dry_run": true}); !strings.Contains(msg, f.name("Squad")) {
		t.Errorf("refusal = %q, want the squad that keeps its leader named", msg)
	}

	f.renameAgent(t, first.Agents[0].ID, "Lead (former)")
	f.renameAgent(t, first.Agents[1].ID, "Dev (former)")
	second := f.mustInstall(t, nil)
	if agentActions(second) != "create,create" || second.Squad.Action != squadTemplateExists || second.Squad.ID != first.Squad.ID {
		t.Fatalf("install after renaming = %+v, want new agents in the squad %s", second, first.Squad.ID)
	}
	var leaderID string
	dbfx.QueryRow(t, `SELECT leader_id FROM squad WHERE id = $1`, first.Squad.ID).Scan(&leaderID)
	members := dbfx.Count(t, `SELECT count(*) FROM squad_member WHERE squad_id = $1`, first.Squad.ID)
	if leaderID != first.Agents[0].ID || members != 4 {
		t.Errorf("squad after install: leader = %s, %d members; want the former leader %s kept and the 2 new agents added to the 2 old ones",
			leaderID, members, first.Agents[0].ID)
	}

	newLead := second.Agents[0].ID
	promote := squadScopeReq("", http.MethodPut, "/api/squads/"+first.Squad.ID,
		map[string]any{"leader_id": newLead}, map[string]string{"id": first.Squad.ID})
	testutil.Call(t, testHandler.UpdateSquad, promote).Want(http.StatusOK)
	dbfx.QueryRow(t, `SELECT leader_id FROM squad WHERE id = $1`, first.Squad.ID).Scan(&leaderID)
	if leaderID != newLead {
		t.Errorf("leader after the change = %s, want the new agent %s", leaderID, newLead)
	}
}

func TestListSquadTemplates(t *testing.T) {
	f := newSquadTemplateFixture(t, "TplList ")

	var templates []SquadTemplateResponse
	req := squadScopeReq("", http.MethodGet, "/api/squad-templates", nil, nil)
	testutil.Call(t, testHandler.ListSquadTemplates, req).Want(http.StatusOK).JSON(&templates)

	if len(templates) != 1 {
		t.Fatalf("got %d templates, want 1", len(templates))
	}
	got := templates[0]
	if got.Key != "pair" || got.Title.ZH != "结对" || got.Leader != f.name("Lead") || len(got.Agents) != 2 || len(got.Skills) != 2 {
		t.Errorf("template = %+v", got)
	}
	if strings.Join(got.Agents[1].Skills, ",") != f.name("check")+","+f.name("build") {
		t.Errorf("Dev skills = %v", got.Agents[1].Skills)
	}
}
