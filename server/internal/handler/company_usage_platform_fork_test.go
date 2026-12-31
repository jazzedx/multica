package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/featureflags"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// companyWorkspaceOwned builds a workspace whose owner has the given email,
// so the company filter has a real domain to group by.
func companyWorkspaceOwned(t *testing.T, name, slug, ownerEmail string) (workspaceID, ownerID string) {
	t.Helper()
	workspaceID = dbfx.Workspace(t, name, slug)
	ownerID = dbfx.User(t, name+" owner", ownerEmail)
	dbfx.Member(t, workspaceID, ownerID, "owner")
	return workspaceID, ownerID
}

func TestCompanyAccess_GateOffOpensToEverySignedInUser(t *testing.T) {
	f := newCompanyUsageFixture(t, "gate-off")
	withFeatureFlag(t, testHandler, featureflags.PlatformAdminGate, false)

	if !f.access(t, f.outsider, f.otherID) {
		t.Error("gate off: a plain member must see the entry")
	}
	w := f.request(t, testHandler.GetCompanyMemberActivity, f.outsider, f.otherID, "member-activity?days=7&tz=UTC")
	if w.Code != http.StatusOK {
		t.Fatalf("gate off: member-activity status = %d, want 200: %s", w.Code, w.Body.String())
	}
}

func TestCompanyAccess_GateOnPlatformAdminOutsideAdminWorkspace(t *testing.T) {
	f := newCompanyUsageFixture(t, "gate-on-platform")
	platformAdmin := dbfx.User(t, "Platform admin", fmt.Sprintf("platform-admin-%d@company-usage.test", time.Now().UnixNano()))
	dbfx.Exec(t, `INSERT INTO global_admin (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, platformAdmin)
	dbfx.Cleanup(t, `DELETE FROM global_admin WHERE user_id = $1`, platformAdmin)

	if !f.access(t, platformAdmin, f.otherID) {
		t.Error("gate on: a platform administrator outside the admin workspace must see the entry")
	}
	w := f.request(t, testHandler.GetCompanyMemberActivity, platformAdmin, f.otherID, "member-activity?days=7&tz=UTC")
	if w.Code != http.StatusOK {
		t.Fatalf("gate on: platform admin member-activity status = %d, want 200: %s", w.Code, w.Body.String())
	}
	if !f.access(t, f.outsider, f.otherID) {
		t.Error("gate on: a plain member must still see the entry, scoped to their workspace")
	}
}

func TestCompanyMemberActivity_CompanyFilter(t *testing.T) {
	f := newCompanyUsageFixture(t, "company-filter")
	// The fixture's admin workspace owner gets a poissonsoft email; the other
	// workspace's owner a hustcad one.
	dbfx.Exec(t, `UPDATE "user" SET email = $1 WHERE id = $2`, fmt.Sprintf("poisson-owner-%d@poissonsoft.com", time.Now().UnixNano()), f.owner)
	dbfx.Exec(t, `UPDATE "user" SET email = $1 WHERE id = $2`, fmt.Sprintf("hustcad-owner-%d@hustcad.com", time.Now().UnixNano()), f.otherMember)

	poisson := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC&company=poisson")
	if poisson.Company != "poisson" {
		t.Errorf("company echo = %q, want poisson", poisson.Company)
	}
	for _, ws := range poisson.Workspaces {
		if ws.ID == f.otherID {
			t.Error("company=poisson must not include a hustcad workspace")
		}
	}
	hustcad := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC&company=hustcad")
	found := false
	for _, ws := range hustcad.Workspaces {
		if ws.ID == f.otherID {
			found = true
		}
		if ws.ID == f.adminID {
			t.Error("company=hustcad must not include a poissonsoft workspace")
		}
	}
	if !found {
		t.Error("company=hustcad must include the hustcad workspace")
	}
	other := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC&company=other")
	for _, ws := range other.Workspaces {
		if ws.ID == f.adminID || ws.ID == f.otherID {
			t.Error("company=other must not include the fixture's known-domain workspaces")
		}
	}

	w := f.request(t, testHandler.GetCompanyMemberActivity, f.owner, f.adminID, "member-activity?days=7&tz=UTC&company=acme")
	if w.Code != http.StatusBadRequest {
		t.Errorf("invalid company status = %d, want 400", w.Code)
	}
}

func TestCompanyMemberActivity_ScopeFilter(t *testing.T) {
	f := newCompanyUsageFixture(t, "scope-filter")
	mine := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC&scope=mine")
	if mine.Scope != "mine" {
		t.Errorf("scope echo = %q, want mine", mine.Scope)
	}
	foundMine := false
	for _, ws := range mine.Workspaces {
		if ws.ID == f.otherID {
			t.Error("scope=mine must not include a workspace the viewer is not a member of")
		}
		if ws.ID == f.adminID {
			foundMine = true
		}
	}
	if !foundMine {
		t.Error("scope=mine must include the workspace the viewer is a member of")
	}
	only := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC&scope="+f.adminID)
	if only.Scope != f.adminID {
		t.Errorf("scope echo = %q, want %s", only.Scope, f.adminID)
	}
	if len(only.Workspaces) != 1 || only.Workspaces[0].ID != f.adminID {
		t.Errorf("scope=<workspace> covered %+v, want only the named workspace", only.Workspaces)
	}
	w := f.request(t, testHandler.GetCompanyMemberActivity, f.owner, f.adminID, "member-activity?days=7&tz=UTC&scope=not-a-workspace")
	if w.Code != http.StatusBadRequest {
		t.Errorf("invalid scope status = %d, want 400", w.Code)
	}
}

func TestCompanyMemberActivity_ComparisonWindow(t *testing.T) {
	f := newCompanyUsageFixture(t, "comparison")
	resp := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC")
	if resp.Comparison == nil {
		t.Fatal("comparison block is missing")
	}
	if resp.Comparison.From != "2026-03-05" || resp.Comparison.To != "2026-03-11" {
		t.Errorf("comparison window = %s..%s, want 2026-03-05..2026-03-11", resp.Comparison.From, resp.Comparison.To)
	}
	if len(resp.Comparison.Daily) != 7 {
		t.Errorf("comparison daily = %d days, want 7", len(resp.Comparison.Daily))
	}
	if resp.Comparison.Daily[0].Date != "2026-03-05" {
		t.Errorf("comparison first day = %q, want 2026-03-05", resp.Comparison.Daily[0].Date)
	}
}

func TestCompanyMemberActivity_ProjectRowsSortedByRisk(t *testing.T) {
	f := newCompanyUsageFixture(t, "project-rows")
	today := "2026-03-18"
	overdue := dbfx.Project(t, "Overdue project", testutil.Cols{
		"workspace_id": f.adminID,
		"status":       "in_progress",
		"due_date":     "2026-03-10",
	})
	dbfx.Issue(t, "Overdue task", testutil.Cols{"workspace_id": f.adminID, "project_id": overdue, "status": "todo"})
	healthy := dbfx.Project(t, "Healthy project", testutil.Cols{
		"workspace_id": f.adminID,
		"status":       "in_progress",
		"due_date":     "2026-04-30",
	})
	dbfx.Issue(t, "Healthy task", testutil.Cols{"workspace_id": f.adminID, "project_id": healthy, "status": "done"})

	resp := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC&scope="+f.adminID)
	if len(resp.ProjectRows) < 2 {
		t.Fatalf("project rows = %d, want at least 2", len(resp.ProjectRows))
	}
	first, second := resp.ProjectRows[0], resp.ProjectRows[1]
	if first.ProjectID != overdue {
		t.Errorf("first project = %q, want the overdue one", first.ProjectName)
	}
	if first.Risk != "overdue" {
		t.Errorf("overdue project risk = %q, want overdue (today %s)", first.Risk, today)
	}
	if second.ProjectID != healthy {
		t.Errorf("second project = %q, want the healthy one", second.ProjectName)
	}
	if second.Risk != "none" {
		t.Errorf("healthy project risk = %q, want none", second.Risk)
	}
}

// insertCompanyActivitySnapshot writes one cached repository history window
// the way the snapshot observer stores it: the commit rows with their origin
// classification, keyed on the workspace and repository.
func insertCompanyActivitySnapshot(t *testing.T, fx *testutil.Fixture, workspaceID, repoID string, history map[string]any) {
	t.Helper()
	raw, err := json.Marshal(history)
	if err != nil {
		t.Fatal(err)
	}
	fx.InsertNoID(t, "repository_activity_snapshots", testutil.Cols{
		"workspace_id":  workspaceID,
		"repository_id": repoID,
		"cache_scope":   "ws",
		"window_kind":   "history",
		"since_at":      time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC),
		"until_at":      time.Date(2026, 3, 31, 0, 0, 0, 0, time.UTC),
		"history":       testutil.Raw("'" + strings.ReplaceAll(string(raw), "'", "''") + "'::jsonb"),
	}, "workspace_id = $1 AND repository_id = $2", workspaceID, repoID)
}

func TestCompanyMemberActivity_DailyCommitsReadFromCachedCommits(t *testing.T) {
	f := newCompanyUsageFixture(t, "daily-commits")
	dbfx.Cleanup(t, `DELETE FROM repository_activity_snapshots WHERE workspace_id=$1`, f.adminID)
	insertCompanyActivitySnapshot(t, f.adminFx, f.adminID, "daily-commits-repo", map[string]any{
		"Commits": []map[string]any{
			{"sha": "dc1", "committed_at": "2026-03-16T10:00:00Z", "additions": 5, "deletions": 1},
			{"sha": "dc2", "committed_at": "2026-03-16T11:00:00Z", "additions": 2, "deletions": 0},
			{"sha": "dc3", "committed_at": "2026-03-17T02:00:00Z", "additions": 1, "deletions": 1},
			{"sha": "dc4", "committed_at": "2026-03-18T01:00:00Z", "additions": 1, "deletions": 0},
			{"sha": "dc5", "committed_at": "2026-03-18T05:00:00Z", "additions": 1, "deletions": 0},
			{"sha": "dc6", "committed_at": "2026-03-10T12:00:00Z", "additions": 1, "deletions": 0},
		},
		"IdentityVersion": 1,
	})

	resp := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC&scope="+f.adminID)
	commits := map[string]int64{}
	var total int64
	for _, day := range resp.Daily {
		if day.Commits == nil {
			t.Fatalf("daily[%s].commits is nil; the trend's commit line has no data", day.Date)
		}
		commits[day.Date] = *day.Commits
		total += *day.Commits
	}
	if commits["2026-03-16"] != 2 || commits["2026-03-17"] != 1 || commits["2026-03-18"] != 1 {
		t.Errorf("daily commits = %v, want 2 on 03-16 and 1 on 03-17 and 03-18", commits)
	}
	if total != 4 {
		t.Errorf("daily commits total = %d, want 4 (commit after the cutoff must not count)", total)
	}
	if resp.Comparison == nil {
		t.Fatal("comparison block is missing")
	}
	var prevTotal int64
	for _, day := range resp.Comparison.Daily {
		if day.Commits == nil {
			t.Fatalf("comparison daily[%s].commits is nil", day.Date)
		}
		prevTotal += *day.Commits
	}
	if prevTotal != 1 {
		t.Errorf("comparison daily commits total = %d, want 1", prevTotal)
	}
}

func TestCompanyMemberActivity_WorkspaceOriginReadFromCachedSnapshots(t *testing.T) {
	f := newCompanyUsageFixture(t, "origin-cache")
	dbfx.Cleanup(t, `DELETE FROM repository_activity_snapshots WHERE workspace_id = $1`, f.adminID)
	dbfx.Cleanup(t, `DELETE FROM repository_activity_snapshots WHERE workspace_id = $1`, f.otherID)
	at := func(minute int) string {
		return time.Date(2026, 3, 17, 10, minute, 0, 0, time.UTC).Format(time.RFC3339)
	}
	insertCompanyActivitySnapshot(t, f.adminFx, f.adminID, "origin-repo", map[string]any{
		"Commits": []map[string]any{
			{"sha": "og1", "author": "a", "committed_at": at(0), "origin": "multica"},
			{"sha": "og2", "author": "a", "committed_at": at(1), "origin": "multica_inferred"},
			{"sha": "og3", "author": "a", "committed_at": at(2), "origin": "ai_outside"},
			{"sha": "og4", "author": "a", "committed_at": at(3), "origin": "other"},
			{"sha": "og5", "author": "a", "committed_at": at(4), "origin": "multica"},
			{"sha": "og6", "author": "a", "committed_at": at(5), "origin": "", "upstream": true},
		},
		"IdentityVersion": 1,
	})

	resp := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC&scope="+f.adminID)
	row := companyWorkspaceOf(t, resp, f.adminID)
	if row.Origin == nil {
		t.Fatal("workspace origin is nil; the code volume accordion has no share data")
	}
	if row.Origin.Total != 5 || row.Origin.Multica != 2 || row.Origin.MulticaInferred != 1 || row.Origin.AiOutside != 1 || row.Origin.Other != 1 {
		t.Errorf("origin counts = %+v, want total 5 with multica 2, inferred 1, ai_outside 1, other 1", *row.Origin)
	}
	if row.Origin.AgentShare == nil || *row.Origin.AgentShare != 0.6 {
		t.Errorf("agent share = %v, want 0.6", row.Origin.AgentShare)
	}

	other := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC&scope="+f.otherID)
	otherRow := companyWorkspaceOf(t, other, f.otherID)
	if otherRow.Origin != nil {
		t.Errorf("workspace without cached origin rows has origin %+v, want nil (unavailable)", *otherRow.Origin)
	}
}
