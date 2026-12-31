package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/featureflags"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// companyUsageFixture builds the admin workspace and one other workspace of
// its own. The instance is shared with the rest of the suite, so totals are
// compared by the change a request makes, and per-workspace rows by exact
// values.
type companyUsageFixture struct {
	adminFx, otherFx     *testutil.Fixture
	adminID, otherID     string
	adminSlug, otherSlug string
	owner, admin, member string
	// otherMember is a person in both workspaces; outsider only in the other.
	otherMember, outsider string
	now                   time.Time
}

func newCompanyUsageFixture(t *testing.T, name string) companyUsageFixture {
	t.Helper()
	if testHandler == nil {
		t.Skip("database not available")
	}
	suffix := fmt.Sprintf("%s-%d", name, time.Now().UnixNano())
	adminSlug := "company-admin-" + suffix
	otherSlug := "company-other-" + suffix
	adminID := dbfx.Workspace(t, "Company admin "+name, adminSlug)
	otherID := dbfx.Workspace(t, "Company other "+name, otherSlug)
	user := func(who string) string {
		return dbfx.User(t, "Company "+who, "company-"+who+"-"+suffix+"@company-usage.test")
	}
	f := companyUsageFixture{adminID: adminID, otherID: otherID, adminSlug: adminSlug, otherSlug: otherSlug}
	f.owner = user("owner")
	f.admin = user("admin")
	f.member = user("member")
	f.otherMember = user("other-member")
	f.outsider = user("outsider")
	dbfx.Member(t, adminID, f.owner, "owner")
	dbfx.Member(t, adminID, f.admin, "admin")
	dbfx.Member(t, adminID, f.member, "member")
	dbfx.Member(t, adminID, f.otherMember, "member")
	dbfx.Member(t, otherID, f.otherMember, "owner")
	dbfx.Member(t, otherID, f.outsider, "member")
	f.adminFx = testutil.New(testPool, adminID, f.owner)
	f.otherFx = testutil.New(testPool, otherID, f.outsider)

	prevSlug := testHandler.cfg.CompanyAdminWorkspaceSlug
	testHandler.cfg.CompanyAdminWorkspaceSlug = adminSlug
	t.Cleanup(func() { testHandler.cfg.CompanyAdminWorkspaceSlug = prevSlug })
	// These tests exercise the gated board. The seed migration writes the
	// admin workspace's owners and admins into global_admin, so the fixture
	// does the same: the owner and admin are platform administrators. The
	// gate-off state has its own tests in company_usage_platform_fork_test.go.
	for _, id := range []string{f.owner, f.admin} {
		dbfx.Exec(t, `INSERT INTO global_admin (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, id)
		dbfx.Cleanup(t, `DELETE FROM global_admin WHERE user_id = $1`, id)
	}
	withFeatureFlag(t, testHandler, featureflags.PlatformAdminGate, true)
	// 04:00 UTC is noon in Shanghai: both zones read 18 March.
	f.now = pinDayWindowClock(t, time.Date(2026, 3, 18, 4, 0, 0, 0, time.UTC))
	return f
}

func (f companyUsageFixture) request(t *testing.T, handler http.HandlerFunc, userID, workspaceID, query string) *httptest.ResponseRecorder {
	t.Helper()
	req := newRequestAs(userID, http.MethodGet, "/api/company/"+query, nil)
	req.Header.Set("X-Workspace-ID", workspaceID)
	w := httptest.NewRecorder()
	handler(w, req)
	return w
}

func (f companyUsageFixture) access(t *testing.T, userID, workspaceID string) bool {
	t.Helper()
	w := f.request(t, testHandler.GetCompanyAccess, userID, workspaceID, "access")
	if w.Code != http.StatusOK {
		t.Fatalf("access status = %d: %s", w.Code, w.Body.String())
	}
	var resp CompanyAccessResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	return resp.Available
}

func (f companyUsageFixture) activity(t *testing.T, userID, workspaceID, query string) CompanyMemberActivityResponse {
	t.Helper()
	w := f.request(t, testHandler.GetCompanyMemberActivity, userID, workspaceID, "member-activity?"+query)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", w.Code, w.Body.String())
	}
	var resp CompanyMemberActivityResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	return resp
}

func companyWorkspaceOf(t *testing.T, resp CompanyMemberActivityResponse, id string) CompanyMemberActivityWorkspace {
	t.Helper()
	for _, ws := range resp.Workspaces {
		if ws.ID == id {
			return ws
		}
	}
	t.Fatalf("workspace %s is not in the response", id)
	return CompanyMemberActivityWorkspace{}
}

func TestCompanyAccess_AllRoles(t *testing.T) {
	f := newCompanyUsageFixture(t, "access-ws")
	if !f.access(t, f.owner, f.adminID) {
		t.Error("a platform administrator must see the entry")
	}
	if !f.access(t, f.admin, f.adminID) {
		t.Error("an appointed platform administrator must see the entry")
	}
	// Platform administrators are instance-wide: the workspace header does
	// not narrow them.
	if !f.access(t, f.owner, f.otherID) {
		t.Error("a platform administrator outside the admin workspace must see the entry")
	}
	if !f.access(t, f.otherMember, f.otherID) {
		t.Error("a member of the other workspace must see the entry")
	}
	if !f.access(t, f.outsider, f.otherID) {
		t.Error("a plain member of the other workspace must see the entry")
	}
	if f.access(t, f.outsider, f.adminID) {
		t.Error("someone outside the request workspace must not see the entry")
	}
}

func TestCompanyAccess_AllWorkspaceRoles(t *testing.T) {
	f := newCompanyUsageFixture(t, "access-role")
	if !f.access(t, f.member, f.adminID) {
		t.Error("a plain member of the admin workspace must see the entry")
	}
	guest := dbfx.User(t, "Company guest", fmt.Sprintf("company-guest-%d@company-usage.test", time.Now().UnixNano()))
	dbfx.Member(t, f.adminID, guest, "guest")
	if f.access(t, guest, f.adminID) {
		t.Error("a guest must not see the entry")
	}
	outsider := dbfx.User(t, "Company outsider", fmt.Sprintf("company-outsider-%d@company-usage.test", time.Now().UnixNano()))
	if f.access(t, outsider, f.adminID) {
		t.Error("someone outside the admin workspace must not see the entry")
	}
}

func TestCompanyMemberActivity_NonAdminsScopedToOwnWorkspace(t *testing.T) {
	f := newCompanyUsageFixture(t, "scoped")
	for name, tc := range map[string]struct {
		user, workspace string
	}{
		"other workspace member": {f.otherMember, f.otherID},
		"admin ws plain member":  {f.member, f.adminID},
	} {
		resp := f.activity(t, tc.user, tc.workspace, "days=7&tz=UTC&scope=all")
		if resp.Scope != tc.workspace {
			t.Errorf("%s: scope echo = %q, want own workspace %s", name, resp.Scope, tc.workspace)
		}
		if len(resp.Workspaces) != 1 || resp.Workspaces[0].ID != tc.workspace {
			t.Errorf("%s: workspaces = %+v, want only %s", name, resp.Workspaces, tc.workspace)
		}
	}
	// A scope naming another workspace is narrowed to the request workspace.
	resp := f.activity(t, f.member, f.adminID, "days=7&tz=UTC&scope="+f.otherID)
	if len(resp.Workspaces) != 1 || resp.Workspaces[0].ID != f.adminID {
		t.Errorf("member scope=other covered %+v, want only %s", resp.Workspaces, f.adminID)
	}
	// The company filter does not narrow a non-administrator out of their own
	// workspace.
	resp = f.activity(t, f.member, f.adminID, "days=7&tz=UTC&company=poisson")
	if len(resp.Workspaces) != 1 || resp.Workspaces[0].ID != f.adminID {
		t.Errorf("member company=poisson covered %+v, want own workspace %s", resp.Workspaces, f.adminID)
	}
	w := f.request(t, testHandler.GetCompanyMemberActivity, f.outsider, f.adminID, "member-activity?days=7&tz=UTC")
	if w.Code != http.StatusForbidden {
		t.Errorf("outsider: status = %d, want 403: %s", w.Code, w.Body.String())
	}
	for _, tc := range map[string]struct {
		user, workspace string
	}{
		"admin ws owner":  {f.owner, f.adminID},
		"admin ws admin":  {f.admin, f.adminID},
		"owner elsewhere": {f.owner, f.otherID},
	} {
		w := f.request(t, testHandler.GetCompanyMemberActivity, tc.user, tc.workspace, "member-activity?days=7&tz=UTC")
		if w.Code != http.StatusOK {
			t.Errorf("%s status = %d, want 200: %s", tc.user, w.Code, w.Body.String())
		}
	}
}

func TestCompanyRoutes_RejectMachineActor(t *testing.T) {
	f := newCompanyUsageFixture(t, "machine")
	for name, handler := range map[string]http.HandlerFunc{
		"access": testHandler.GetCompanyAccess, "member-activity": testHandler.GetCompanyMemberActivity,
		"ai-delivery-board": testHandler.GetAiDeliveryBoard, "silicon-board": testHandler.GetSiliconBoard, "silicon-board/agent": testHandler.GetSiliconBoardAgent,
	} {
		req := newRequestAs(f.owner, http.MethodGet, "/api/company/"+name, nil)
		req.Header.Set("X-Workspace-ID", f.adminID)
		req.Header.Set("X-Actor-Source", "task_token")
		w := httptest.NewRecorder()
		RequireHumanActor(handler).ServeHTTP(w, req)
		if w.Code != http.StatusForbidden {
			t.Errorf("%s: status = %d, want 403 for a machine credential", name, w.Code)
		}
	}
}

func TestCompanyMemberActivity_Period(t *testing.T) {
	f := newCompanyUsageFixture(t, "period")
	for _, days := range []string{"0", "91", "365", "week"} {
		w := f.request(t, testHandler.GetCompanyMemberActivity, f.owner, f.adminID, "member-activity?tz=UTC&days="+days)
		if w.Code != http.StatusBadRequest {
			t.Errorf("days=%s: status = %d, want 400", days, w.Code)
		}
	}
	resp := f.activity(t, f.owner, f.adminID, "tz=UTC")
	if resp.Days != 30 || len(resp.Daily) != 30 || resp.From != "2026-02-17" || resp.To != "2026-03-18" {
		t.Errorf("default period = %d days, %d buckets, %s to %s", resp.Days, len(resp.Daily), resp.From, resp.To)
	}
	if resp.AdminWorkspace.ID != f.adminID || resp.AdminWorkspace.Slug != f.adminSlug {
		t.Errorf("admin workspace = %+v, want %s", resp.AdminWorkspace, f.adminID)
	}
	if resp.Timezone != "UTC" {
		t.Errorf("timezone = %s, want UTC", resp.Timezone)
	}
}

func TestCompanyMemberActivity_TotalsAndDedup(t *testing.T) {
	f := newCompanyUsageFixture(t, "dedup")
	recent := testutil.Cols{"created_at": f.now.Add(-time.Hour)}
	before := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC")

	// The same person creates an issue in both workspaces; someone else in
	// the other workspace creates one there too.
	f.adminFx.Issue(t, "admin ws issue", recent, testutil.Cols{"creator_id": f.otherMember})
	f.otherFx.Issue(t, "other ws issue 1", recent, testutil.Cols{"creator_id": f.otherMember})
	f.otherFx.Issue(t, "other ws issue 2", recent, testutil.Cols{"creator_id": f.outsider})

	after := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC")
	wantCount(t, "issues delta", deltaCount(after.Totals.IssuesCreated, before.Totals.IssuesCreated), 3)
	wantCount(t, "active members delta", deltaCount(after.Totals.ActiveMembers, before.Totals.ActiveMembers), 2)
	wantCount(t, "admin ws active", companyWorkspaceOf(t, after, f.adminID).ActiveMembers, 1)
	wantCount(t, "other ws active", companyWorkspaceOf(t, after, f.otherID).ActiveMembers, 2)
	wantCount(t, "other ws issues", companyWorkspaceOf(t, after, f.otherID).IssuesCreated, 2)
	wantCount(t, "admin ws issues", companyWorkspaceOf(t, after, f.adminID).IssuesCreated, 1)

	// Each workspace's member count is its human roster.
	adminRow := companyWorkspaceOf(t, after, f.adminID)
	if adminRow.Members != 4 {
		t.Errorf("admin workspace members = %d, want 4", adminRow.Members)
	}
	if got := companyWorkspaceOf(t, after, f.otherID).Members; got != 2 {
		t.Errorf("other workspace members = %d, want 2", got)
	}
	if adminRow.LastActiveOn == nil || *adminRow.LastActiveOn != "2026-03-18" {
		t.Errorf("admin workspace last active = %v, want 2026-03-18", adminRow.LastActiveOn)
	}
	// The viewer is an owner of the admin workspace and not in the other one.
	if adminRow.ViewerRole == nil || *adminRow.ViewerRole != "owner" {
		t.Errorf("admin workspace viewer role = %v, want owner", adminRow.ViewerRole)
	}
	if role := companyWorkspaceOf(t, after, f.otherID).ViewerRole; role != nil {
		t.Errorf("other workspace viewer role = %s, want nil", *role)
	}
}

func deltaCount(after, before *int64) *int64 {
	if after == nil || before == nil {
		return nil
	}
	diff := *after - *before
	return &diff
}

func TestCompanyMemberActivity_CutsDaysInTheViewersTimeZone(t *testing.T) {
	f := newCompanyUsageFixture(t, "timezone")
	// 16:30 UTC on the 17th is half past midnight on the 18th in Shanghai.
	f.otherFx.Issue(t, "around midnight", testutil.Cols{"creator_id": f.outsider, "created_at": time.Date(2026, 3, 17, 16, 30, 0, 0, time.UTC)})
	for tz, want := range map[string]string{"UTC": "2026-03-17", "Asia/Shanghai": "2026-03-18"} {
		resp := f.activity(t, f.owner, f.adminID, "days=7&tz="+url.QueryEscape(tz))
		row := companyWorkspaceOf(t, resp, f.otherID)
		if row.LastActiveOn == nil || *row.LastActiveOn != want {
			t.Errorf("%s: last active = %v, want %s", tz, row.LastActiveOn, want)
		}
		day := resp.Daily[lastDayIndex(resp, want)]
		// At least the fixture's person is active on the day the issue lands.
		if day.ActiveMembers == nil || *day.ActiveMembers < 1 {
			t.Errorf("%s: active members on %s = %v, want at least 1", tz, want, day.ActiveMembers)
		}
	}
}

func lastDayIndex(resp CompanyMemberActivityResponse, date string) int {
	for i, day := range resp.Daily {
		if day.Date == date {
			return i
		}
	}
	return 0
}

func TestCompanyMemberActivity_MatchesWorkspaceCounts(t *testing.T) {
	f := newCompanyUsageFixture(t, "same-definition")
	recent := testutil.Cols{"created_at": f.now.Add(-time.Hour)}
	issue := f.adminFx.Issue(t, "by the member", recent, testutil.Cols{"creator_id": f.member})
	f.adminFx.Comment(t, issue, "by the member", recent, testutil.Cols{"author_id": f.member})
	f.adminFx.Comment(t, issue, "by the owner", recent, testutil.Cols{"author_id": f.owner})

	company := companyWorkspaceOf(t, f.activity(t, f.owner, f.adminID, "days=7&tz=UTC"), f.adminID)

	// The same workspace read through the workspace-scoped endpoint.
	req := newRequestAs(f.owner, http.MethodGet, "/api/dashboard/member-activity?days=7&tz=UTC", nil)
	req.Header.Set("X-Workspace-ID", f.adminID)
	w := httptest.NewRecorder()
	testHandler.GetDashboardMemberActivity(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("member activity status = %d: %s", w.Code, w.Body.String())
	}
	var single MemberActivityResponse
	if err := json.Unmarshal(w.Body.Bytes(), &single); err != nil {
		t.Fatal(err)
	}
	wantCount(t, "issues match", company.IssuesCreated, *single.Totals.IssuesCreated)
	wantCount(t, "comments match", company.Comments, *single.Totals.Comments)
	wantCount(t, "chats match", company.ChatsStarted, *single.Totals.ChatsStarted)
	wantCount(t, "messages match", company.MessagesSent, *single.Totals.MessagesSent)
	wantCount(t, "active members match", company.ActiveMembers, *single.Totals.ActiveMembers)
	if company.Members != single.Totals.Members {
		t.Errorf("members = %d, workspace member activity says %d", company.Members, single.Totals.Members)
	}
}

func TestCompanyMemberActivity_FailedMeasureIsUnavailable(t *testing.T) {
	ws := parseUUID("11111111-1111-4111-8111-111111111111")
	workspaces := []db.ListCompanyWorkspacesRow{{ID: ws, Name: "Vertex-AI", Slug: "vertex-ai", Members: 3}}
	row := companyActivityCount{workspaceID: uuidToString(ws), userID: "u1", day: "2026-03-18", total: 2}
	resp := buildCompanyMemberActivity(workspaces, 3, nil, []string{"2026-03-17", "2026-03-18"}, companyActivityMeasures{
		messages: companyActivityMeasure{err: errors.New("timed out")},
		issues:   companyActivityMeasure{rows: []companyActivityCount{row}},
	})
	if resp.Totals.MessagesSent != nil || resp.Totals.GroupChannelMessages != nil ||
		resp.Workspaces[0].MessagesSent != nil || resp.Daily[1].MessagesSent != nil {
		t.Error("the failed measure must be nil, not a number")
	}
	wantCount(t, "issues created", resp.Totals.IssuesCreated, 2)
	wantCount(t, "comments", resp.Totals.Comments, 0)
	// Someone may have been active only through the missing measure.
	if resp.Totals.ActiveMembers != nil || resp.Workspaces[0].ActiveMembers != nil || resp.Daily[1].ActiveMembers != nil {
		t.Error("active members must be unavailable while a measure is missing")
	}
	if resp.Totals.Workspaces != 1 || resp.Totals.Members != 3 {
		t.Errorf("scope = %d workspaces, %d members, want 1 and 3", resp.Totals.Workspaces, resp.Totals.Members)
	}
}

func TestCompanyMemberActivity_EmptyInstance(t *testing.T) {
	resp := buildCompanyMemberActivity(nil, 0, nil, []string{"2026-03-17", "2026-03-18"}, companyActivityMeasures{})
	if len(resp.Workspaces) != 0 || resp.Totals.Workspaces != 0 || resp.Totals.Members != 0 {
		t.Errorf("empty instance = %d workspaces, %d total, %d members", len(resp.Workspaces), resp.Totals.Workspaces, resp.Totals.Members)
	}
	wantCount(t, "empty active members", resp.Totals.ActiveMembers, 0)
	wantCount(t, "empty issues", resp.Totals.IssuesCreated, 0)
}

func TestCompanyMemberActivity_FoldsStats(t *testing.T) {
	wsA := parseUUID("11111111-1111-4111-8111-111111111111")
	wsB := parseUUID("22222222-2222-4222-8222-222222222222")
	workspaces := []db.ListCompanyWorkspacesRow{
		{ID: wsA, Name: "A", Slug: "a", Members: 2, OwnerEmail: "owner@hustcad.com", OwnerName: "Owner A"},
		{ID: wsB, Name: "B", Slug: "b", Members: 2, OwnerEmail: "owner@poissonsoft.com", OwnerName: "Owner B"},
	}
	dates := []string{"2026-03-17", "2026-03-18"}
	idA, idB := uuidToString(wsA), uuidToString(wsB)
	unmatched := "33333333-3333-4333-8333-333333333333"
	resp := buildCompanyMemberActivity(workspaces, 4, nil, dates, companyActivityMeasures{
		stats: companyStatsMeasures{
			agentCounts: companyStatsMeasure[[]companyAgentCount]{rows: []companyAgentCount{
				{workspaceID: idA, total: 5}, {workspaceID: idB, total: 2}, {workspaceID: unmatched, total: 9},
			}},
			agentRuns: companyStatsMeasure[[]companyAgentRun]{rows: []companyAgentRun{
				{workspaceID: idA, day: "2026-03-18", status: "completed", total: 8},
				{workspaceID: idA, day: "2026-03-18", status: "failed", total: 2},
				{workspaceID: idA, day: "2026-03-17", status: "cancelled", total: 1},
				{workspaceID: idB, day: "2026-03-17", status: "completed", total: 1},
				{workspaceID: idB, day: "2020-01-01", status: "completed", total: 7},
			}},
			issueOutcomes: companyStatsMeasure[[]companyIssueOutcome]{rows: []companyIssueOutcome{
				{workspaceID: idA, day: "2026-03-18", created: 6, done: 4, closed: 1},
				{workspaceID: idB, day: "2026-03-17", created: 2, done: 1, closed: 0},
			}},
			issueCompletions: companyStatsMeasure[[]companyIssueCompletion]{rows: []companyIssueCompletion{
				{workspaceID: idA, day: "2026-03-17", completed: 2},
				{workspaceID: idB, day: "2026-03-18", completed: 3},
			}},
			models: companyStatsMeasure[[]companyModelUsage]{rows: []companyModelUsage{{
				provider: "claude", model: "m1", inputTokens: 10, outputTokens: 5,
				cacheReadTokens: 2, cacheWriteTokens: 1, costUsdTicks: 7, uncostedInputTokens: 3,
			}}},
			workspaceModels: companyStatsMeasure[[]companyWorkspaceModelUsage]{rows: []companyWorkspaceModelUsage{
				{workspaceID: idA, usage: companyModelUsage{provider: "claude", model: "m1", inputTokens: 10, costUsdTicks: 7}},
				{workspaceID: idB, usage: companyModelUsage{provider: "codex", model: "m2", inputTokens: 4}},
			}},
			memberModels: companyStatsMeasure[[]companyWorkspaceMemberModelUsage]{rows: []companyWorkspaceMemberModelUsage{
				{workspaceID: idA, userID: "u1", userName: "Owner A", usage: companyModelUsage{provider: "claude", model: "m1", inputTokens: 10}},
				{workspaceID: idB, userID: "", userName: "", usage: companyModelUsage{provider: "codex", model: "m2", inputTokens: 4}},
				{workspaceID: unmatched, userID: "u2", usage: companyModelUsage{provider: "claude", model: "m1", inputTokens: 2}},
			}},
			projects: companyStatsMeasure[[]companyWorkspaceProject]{rows: []companyWorkspaceProject{
				{workspaceID: idA, total: 3, active: 1, completed: 1, issues: 9, doneIssues: 6},
				{workspaceID: idB, total: 1, active: 0, completed: 1, issues: 2, doneIssues: 1},
				{workspaceID: unmatched, total: 5, issues: 1},
			}},
			projectDetails: companyStatsMeasure[[]companyWorkspaceProjectDetail]{rows: []companyWorkspaceProjectDetail{
				{workspaceID: idA, id: "p1", title: "Delivery", status: "in_progress", leadName: "Owner A",
					dueDate: strPtr("2026-03-20"), issues: 9, doneIssues: 6, blockedIssues: 1, overdueIssues: 2},
				{workspaceID: idB, id: "p2", title: "Harness", status: "completed", issues: 2, doneIssues: 1},
				{workspaceID: unmatched, id: "p9", title: "Elsewhere", issues: 1},
			}},
			usageDaily: companyStatsMeasure[[]companyWorkspaceUsageDay]{rows: []companyWorkspaceUsageDay{
				{workspaceID: idA, day: "2026-03-18", usage: companyModelUsage{provider: "claude", model: "m1", inputTokens: 10, outputTokens: 5, costUsdTicks: 7}},
				{workspaceID: idB, day: "2026-03-17", usage: companyModelUsage{provider: "codex", model: "m2", inputTokens: 4}},
				{workspaceID: unmatched, day: "2026-03-17", usage: companyModelUsage{provider: "claude", model: "m1", inputTokens: 2}},
			}},
			usageAgents: companyStatsMeasure[[]companyWorkspaceAgentUsage]{rows: []companyWorkspaceAgentUsage{
				{workspaceID: idA, agentID: "a1", agentName: "Runner", usage: companyModelUsage{provider: "claude", model: "m1", inputTokens: 10}},
				{workspaceID: idB, agentID: "a2", agentName: "", usage: companyModelUsage{provider: "codex", model: "m2", inputTokens: 4}},
			}},
			usageProjects: companyStatsMeasure[[]companyWorkspaceProjectUsage]{rows: []companyWorkspaceProjectUsage{
				{workspaceID: idA, projectID: "p1", projectTitle: "Delivery", usage: companyModelUsage{provider: "claude", model: "m1", inputTokens: 10}},
				{workspaceID: idA, projectID: "", projectTitle: "", usage: companyModelUsage{provider: "claude", model: "m1", inputTokens: 2}},
				{workspaceID: idB, projectID: "p2", projectTitle: "Harness", usage: companyModelUsage{provider: "codex", model: "m2", inputTokens: 4}},
			}},
			repositories: companyStatsMeasure[[]companyRepositoryCount]{rows: []companyRepositoryCount{
				{workspaceID: idA, total: 4}, {workspaceID: idB, total: 1},
			}},
			code: companyStatsMeasure[[]companyCodeStat]{rows: []companyCodeStat{
				{workspaceID: idA, commits: 3, additions: 100, deletions: 40},
				{workspaceID: idB, commits: 1, additions: 10, deletions: 5},
			}},
			memberTasks: companyStatsMeasure[[]companyWorkspaceMemberTask]{rows: []companyWorkspaceMemberTask{
				{workspaceID: idA, userID: "u1", userName: "Owner A", userEmail: "owner-a@hustcad.com",
					issuesCreated: 14, issuesDone: 10,
					issuesCompleted: 12, priorityScore: 42, priorityScoreCompleted: 36, comments: 7,
					runs: 60, runsSucceeded: 55, runsFailed: 5},
				{workspaceID: idB, userID: "u2", userName: "Owner B", userEmail: "owner-b@poissonsoft.com",
					issuesCreated: 6, issuesDone: 2,
					issuesCompleted: 3, priorityScore: 15, priorityScoreCompleted: 9, comments: 2,
					runs: 30, runsSucceeded: 20, runsFailed: 5},
			}},
			memberIdentities: companyStatsMeasure[[]companyMemberIdentity]{rows: []companyMemberIdentity{
				{workspaceID: idA, userID: "u1", name: "Owner A", email: "alice@hustcad.com"},
				{workspaceID: idB, userID: "u2", name: "Owner B", email: "bob@poissonsoft.com"},
			}},
			memberCode: companyStatsMeasure[[]companyWorkspaceMemberCodeRow]{rows: []companyWorkspaceMemberCodeRow{
				{workspaceID: idA, repositoryID: "r1", author: "alice", commits: 2, additions: 80, deletions: 30},
				{workspaceID: idA, repositoryID: "r1", author: "Alice", commits: 1, additions: 20, deletions: 10},
				{workspaceID: idA, repositoryID: "r2", author: "Alice", commits: 2, additions: 5, deletions: 0},
				{workspaceID: idA, repositoryID: "r2", author: "robot", commits: 9, additions: 999},
				{workspaceID: idB, repositoryID: "r3", author: "bob@poissonsoft.com", commits: 1, additions: 10, deletions: 5},
			}},
		},
	})
	wantCount(t, "agent total", resp.Agents.Total, 7)
	wantCount(t, "agent runs", resp.Agents.Runs, 12)
	wantCount(t, "agent succeeded", resp.Agents.Succeeded, 9)
	wantCount(t, "agent failed", resp.Agents.Failed, 2)
	wantCount(t, "agent cancelled", resp.Agents.Cancelled, 1)
	wantCount(t, "agent daily runs", resp.Agents.Daily[1].Runs, 10)
	wantCount(t, "agent daily succeeded", resp.Agents.Daily[0].Succeeded, 1)
	wantCount(t, "wsA agents total", resp.Workspaces[0].Agents.Total, 5)
	wantCount(t, "wsB agent runs", resp.Workspaces[1].Agents.Runs, 1)

	wantCount(t, "tasks created", resp.Tasks.Created, 8)
	wantCount(t, "tasks done", resp.Tasks.Done, 5)
	wantCount(t, "tasks closed", resp.Tasks.Closed, 1)
	wantCount(t, "tasks completed", resp.Tasks.Completed, 5)
	wantCount(t, "tasks daily created", resp.Tasks.Daily[1].Created, 6)
	wantCount(t, "tasks daily completed", resp.Tasks.Daily[0].Completed, 2)
	wantCount(t, "wsB tasks completed", resp.Workspaces[1].Tasks.Completed, 3)
	if len(resp.Workspaces[0].Tasks.Daily) != 2 || resp.Workspaces[0].Tasks.Daily[1].Date != "2026-03-18" {
		t.Fatalf("wsA task daily = %+v", resp.Workspaces[0].Tasks.Daily)
	}
	wantCount(t, "wsA daily created", resp.Workspaces[0].Tasks.Daily[1].Created, 6)
	wantCount(t, "wsA daily completed", resp.Workspaces[0].Tasks.Daily[0].Completed, 2)
	wantCount(t, "wsB daily created", resp.Workspaces[1].Tasks.Daily[0].Created, 2)
	wantCount(t, "wsB daily completed", resp.Workspaces[1].Tasks.Daily[1].Completed, 3)

	if len(resp.Models) != 1 {
		t.Fatalf("models = %+v, want 1 row", resp.Models)
	}
	got := resp.Models[0]
	if got.Provider != "claude" || got.Model != "m1" || got.InputTokens != 10 || got.OutputTokens != 5 ||
		got.CacheReadTokens != 2 || got.CacheWriteTokens != 1 || got.CostUsdTicks != 7 || got.UncostedInputTokens != 3 {
		t.Errorf("model row = %+v", got)
	}
	if len(resp.Workspaces[0].Models) != 1 || resp.Workspaces[0].Models[0].Model != "m1" ||
		resp.Workspaces[0].Models[0].InputTokens != 10 || resp.Workspaces[0].Models[0].CostUsdTicks != 7 {
		t.Errorf("wsA models = %+v", resp.Workspaces[0].Models)
	}
	if len(resp.Workspaces[1].Models) != 1 || resp.Workspaces[1].Models[0].Model != "m2" ||
		resp.Workspaces[1].Models[0].InputTokens != 4 {
		t.Errorf("wsB models = %+v", resp.Workspaces[1].Models)
	}

	wantCount(t, "repositories", resp.Code.Repositories, 5)
	wantCount(t, "commits", resp.Code.Commits, 4)
	wantCount(t, "additions", resp.Code.Additions, 110)
	wantCount(t, "deletions", resp.Code.Deletions, 45)
	wantCount(t, "wsB repositories", resp.Workspaces[1].Code.Repositories, 1)
	wantCount(t, "wsA additions", resp.Workspaces[0].Code.Additions, 100)

	if resp.Workspaces[0].OwnerEmail != "owner@hustcad.com" || resp.Workspaces[1].OwnerEmail != "owner@poissonsoft.com" {
		t.Errorf("owner emails = %q, %q", resp.Workspaces[0].OwnerEmail, resp.Workspaces[1].OwnerEmail)
	}
	if resp.Workspaces[0].OwnerName != "Owner A" || resp.Workspaces[1].OwnerName != "Owner B" {
		t.Errorf("owner names = %q, %q", resp.Workspaces[0].OwnerName, resp.Workspaces[1].OwnerName)
	}
	if len(resp.Workspaces[0].MemberModels) != 1 || resp.Workspaces[0].MemberModels[0].UserID != "u1" ||
		resp.Workspaces[0].MemberModels[0].UserName != "Owner A" || resp.Workspaces[0].MemberModels[0].InputTokens != 10 {
		t.Errorf("wsA member models = %+v", resp.Workspaces[0].MemberModels)
	}
	if len(resp.Workspaces[1].MemberModels) != 1 || resp.Workspaces[1].MemberModels[0].InputTokens != 4 {
		t.Errorf("wsB member models = %+v", resp.Workspaces[1].MemberModels)
	}
	wantCount(t, "wsA projects", resp.Workspaces[0].Projects.Total, 3)
	wantCount(t, "wsA active projects", resp.Workspaces[0].Projects.Active, 1)
	wantCount(t, "wsA completed projects", resp.Workspaces[0].Projects.Completed, 1)
	wantCount(t, "wsA project issues", resp.Workspaces[0].Projects.Issues, 9)
	wantCount(t, "wsA project done issues", resp.Workspaces[0].Projects.DoneIssues, 6)
	wantCount(t, "wsB project issues", resp.Workspaces[1].Projects.Issues, 2)

	// Project and task detail rows keep their workspace and order, and a
	// workspace the report does not cover is skipped.
	if len(resp.Workspaces[0].ProjectDetails) != 1 {
		t.Fatalf("wsA project details = %+v", resp.Workspaces[0].ProjectDetails)
	}
	project := resp.Workspaces[0].ProjectDetails[0]
	if project.ID != "p1" || project.Title != "Delivery" || project.Status != "in_progress" ||
		project.LeadName != "Owner A" || project.DueDate == nil || *project.DueDate != "2026-03-20" ||
		project.Issues != 9 || project.DoneIssues != 6 || project.BlockedIssues != 1 || project.OverdueIssues != 2 {
		t.Errorf("wsA project detail = %+v", project)
	}
	if len(resp.Workspaces[1].ProjectDetails) != 1 || resp.Workspaces[1].ProjectDetails[0].ID != "p2" ||
		resp.Workspaces[1].ProjectDetails[0].DueDate != nil {
		t.Errorf("wsB project details = %+v", resp.Workspaces[1].ProjectDetails)
	}
	if len(resp.Workspaces[0].UsageDaily) != 1 || resp.Workspaces[0].UsageDaily[0].Date != "2026-03-18" ||
		resp.Workspaces[0].UsageDaily[0].Model != "m1" || resp.Workspaces[0].UsageDaily[0].InputTokens != 10 {
		t.Errorf("wsA usage daily = %+v", resp.Workspaces[0].UsageDaily)
	}
	if len(resp.Workspaces[0].UsageAgents) != 1 || resp.Workspaces[0].UsageAgents[0].AgentID != "a1" ||
		resp.Workspaces[0].UsageAgents[0].AgentName != "Runner" || resp.Workspaces[0].UsageAgents[0].InputTokens != 10 {
		t.Errorf("wsA usage agents = %+v", resp.Workspaces[0].UsageAgents)
	}
	if len(resp.Workspaces[1].UsageAgents) != 1 || resp.Workspaces[1].UsageAgents[0].AgentName != "" {
		t.Errorf("wsB usage agents = %+v", resp.Workspaces[1].UsageAgents)
	}
	if len(resp.Workspaces[0].UsageProjects) != 2 || resp.Workspaces[0].UsageProjects[0].ProjectID != "p1" ||
		resp.Workspaces[0].UsageProjects[0].ProjectTitle != "Delivery" ||
		resp.Workspaces[0].UsageProjects[1].ProjectID != "" || resp.Workspaces[0].UsageProjects[1].InputTokens != 2 {
		t.Errorf("wsA usage projects = %+v", resp.Workspaces[0].UsageProjects)
	}

	if len(resp.Workspaces[0].MemberStats) != 1 {
		t.Fatalf("wsA member stats = %+v", resp.Workspaces[0].MemberStats)
	}
	stat := resp.Workspaces[0].MemberStats[0]
	if stat.UserID != "u1" || stat.UserName != "Owner A" || stat.Email != "owner-a@hustcad.com" || stat.Name != "Owner A" ||
		stat.IssuesCreated != 14 || stat.IssuesDone != 10 ||
		stat.IssuesCompleted != 12 || stat.PriorityScore != 42 || stat.PriorityScoreCompleted != 36 ||
		stat.Comments != 7 || stat.Runs != 60 || stat.RunsSucceeded != 55 || stat.RunsFailed != 5 {
		t.Errorf("wsA member stat = %+v", stat)
	}
	if len(resp.Workspaces[1].MemberStats) != 1 || resp.Workspaces[1].MemberStats[0].UserID != "u2" {
		t.Errorf("wsB member stats = %+v", resp.Workspaces[1].MemberStats)
	}
	// Git authors match members by email local part, name (case and space
	// insensitive) and full email; an unknown author is left out and the
	// member's repositories are counted once.
	if len(resp.Workspaces[0].MemberCode) != 1 {
		t.Fatalf("wsA member code = %+v", resp.Workspaces[0].MemberCode)
	}
	code := resp.Workspaces[0].MemberCode[0]
	if code.UserID != "u1" || code.Commits != 5 || code.Additions != 105 || code.Deletions != 40 || code.Repositories != 2 {
		t.Errorf("wsA member code = %+v", code)
	}
	if len(resp.Workspaces[1].MemberCode) != 1 || resp.Workspaces[1].MemberCode[0].Commits != 1 ||
		resp.Workspaces[1].MemberCode[0].Repositories != 1 {
		t.Errorf("wsB member code = %+v", resp.Workspaces[1].MemberCode)
	}
}

func TestCompanyMemberActivity_FailedStatsAreUnavailable(t *testing.T) {
	ws := parseUUID("11111111-1111-4111-8111-111111111111")
	workspaces := []db.ListCompanyWorkspacesRow{{ID: ws, Name: "Vertex-AI", Slug: "vertex-ai", Members: 3}}
	dates := []string{"2026-03-17", "2026-03-18"}
	down := errors.New("timed out")
	errMeasure := func() companyStatsMeasure[[]companyAgentCount] {
		return companyStatsMeasure[[]companyAgentCount]{err: down}
	}
	resp := buildCompanyMemberActivity(workspaces, 3, nil, dates, companyActivityMeasures{
		stats: companyStatsMeasures{
			agentCounts:      errMeasure(),
			agentRuns:        companyStatsMeasure[[]companyAgentRun]{err: down},
			issueOutcomes:    companyStatsMeasure[[]companyIssueOutcome]{err: down},
			issueCompletions: companyStatsMeasure[[]companyIssueCompletion]{err: down},
			models:           companyStatsMeasure[[]companyModelUsage]{err: down},
			workspaceModels:  companyStatsMeasure[[]companyWorkspaceModelUsage]{err: down},
			memberModels:     companyStatsMeasure[[]companyWorkspaceMemberModelUsage]{err: down},
			projects:         companyStatsMeasure[[]companyWorkspaceProject]{err: down},
			repositories:     companyStatsMeasure[[]companyRepositoryCount]{err: down},
			code:             companyStatsMeasure[[]companyCodeStat]{err: down},
			memberTasks:      companyStatsMeasure[[]companyWorkspaceMemberTask]{err: down},
			memberIdentities: companyStatsMeasure[[]companyMemberIdentity]{err: down},
			memberCode:       companyStatsMeasure[[]companyWorkspaceMemberCodeRow]{err: down},
			projectDetails:   companyStatsMeasure[[]companyWorkspaceProjectDetail]{err: down},
			usageDaily:       companyStatsMeasure[[]companyWorkspaceUsageDay]{err: down},
			usageAgents:      companyStatsMeasure[[]companyWorkspaceAgentUsage]{err: down},
			usageProjects:    companyStatsMeasure[[]companyWorkspaceProjectUsage]{err: down},
		},
	})
	if resp.Agents.Total != nil || resp.Agents.Runs != nil || resp.Agents.Succeeded != nil ||
		resp.Tasks.Created != nil || resp.Tasks.Done != nil || resp.Tasks.Completed != nil ||
		resp.Models != nil || resp.Code.Repositories != nil || resp.Code.Commits != nil ||
		resp.Code.Additions != nil || resp.Code.Deletions != nil {
		t.Error("failed stats must be nil, not a number")
	}
	if resp.Agents.Daily[0].Runs != nil || resp.Tasks.Daily[0].Created != nil {
		t.Error("failed stats daily buckets must be nil, not zero")
	}
	row := resp.Workspaces[0]
	if row.Agents.Total != nil || row.Agents.Runs != nil || row.Tasks.Created != nil ||
		row.Tasks.Completed != nil || row.Tasks.Daily != nil || row.Models != nil || row.MemberModels != nil ||
		row.Projects.Total != nil || row.Projects.Issues != nil ||
		row.MemberStats != nil || row.MemberCode != nil ||
		row.ProjectDetails != nil || row.UsageDaily != nil ||
		row.UsageAgents != nil || row.UsageProjects != nil ||
		row.Code.Repositories != nil || row.Code.Additions != nil {
		t.Error("failed stats must be nil on workspace rows too")
	}
	// The member activity measures are independent and still read.
	wantCount(t, "issues created", resp.Totals.IssuesCreated, 0)
}

func TestCompanyMemberActivity_AgentTaskModelCodeQueries(t *testing.T) {
	f := newCompanyUsageFixture(t, "stats-queries")
	recent := testutil.Cols{"created_at": f.now.Add(-time.Hour)}
	recentAt := f.now.Add(-time.Hour)
	oldAt := f.now.AddDate(0, 0, -10)
	before := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC")

	// Agents: live user agents count; archived and system agents do not.
	_ = f.adminFx.Agent(t, "live one", "")
	runner := f.adminFx.Agent(t, "runner", "")
	_ = f.adminFx.Agent(t, "archived", "", testutil.Cols{"archived_at": recentAt})
	_ = f.adminFx.Agent(t, "system", "", testutil.Cols{"kind": "system"})
	otherRunner := f.otherFx.Agent(t, "other runner", "")

	// Runs: terminal runs completed in the window count; placed in their status.
	f.adminFx.Task(t, runner, testutil.Cols{"status": "completed", "completed_at": recentAt, "created_at": recentAt})
	f.adminFx.Task(t, runner, testutil.Cols{"status": "completed", "completed_at": recentAt, "created_at": recentAt})
	f.adminFx.Task(t, runner, testutil.Cols{"status": "failed", "completed_at": recentAt, "created_at": recentAt})
	f.adminFx.Task(t, runner, testutil.Cols{"status": "cancelled", "completed_at": recentAt, "created_at": recentAt})
	f.adminFx.Task(t, runner, testutil.Cols{"status": "completed", "completed_at": oldAt, "created_at": oldAt})
	f.otherFx.Task(t, otherRunner, testutil.Cols{"status": "completed", "completed_at": recentAt, "created_at": recentAt})

	// Tasks: created in the window by state (born done, open, cancelled), plus
	// one created earlier that completes in the window by transition.
	f.adminFx.Issue(t, "born done", testutil.Cols{"created_at": recentAt, "status": "done", "creator_id": f.member})
	f.adminFx.Issue(t, "open", testutil.Cols{"created_at": recentAt, "status": "todo", "creator_id": f.member})
	f.adminFx.Issue(t, "cancelled", testutil.Cols{"created_at": recentAt, "status": "cancelled", "creator_id": f.member})
	earlier := f.otherFx.Issue(t, "earlier", testutil.Cols{"created_at": oldAt, "status": "in_progress", "creator_id": f.outsider})
	f.otherFx.Insert(t, "activity_log", testutil.Cols{
		"workspace_id": f.otherID, "issue_id": earlier, "action": "status_changed",
		"details": testutil.Raw(`'{"from":"in_progress","to":"done"}'::jsonb`), "created_at": recentAt,
	})

	// Models: hourly usage rows in both workspaces.
	runtimeA := f.adminFx.Runtime(t, "company stats runtime")
	agentA := f.adminFx.Agent(t, "usage agent", runtimeA, testutil.Cols{"archived_at": recentAt})
	runtimeB := f.otherFx.Runtime(t, "company stats runtime b")
	agentB := f.otherFx.Agent(t, "usage agent b", runtimeB, testutil.Cols{"kind": "system"})
	f.adminFx.Cleanup(t, `DELETE FROM task_usage_hourly WHERE workspace_id = $1`, f.adminID)
	f.otherFx.Cleanup(t, `DELETE FROM task_usage_hourly WHERE workspace_id = $1`, f.otherID)
	f.adminFx.InsertNoID(t, "task_usage_hourly", testutil.Cols{
		"bucket_hour": recentAt, "workspace_id": f.adminID, "runtime_id": runtimeA, "agent_id": agentA,
		"provider": "Claude", "model": "company-stats-model-a", "input_tokens": 1000, "output_tokens": 500,
		"cache_read_tokens": 200, "cache_write_tokens": 50, "cost_usd_ticks": 12345,
		"uncosted_input_tokens": 300, "uncosted_output_tokens": 100,
		"uncosted_cache_read_tokens": 20, "uncosted_cache_write_tokens": 10, "task_count": 1, "event_count": 1,
	}, "workspace_id = $1", f.adminID)
	f.otherFx.InsertNoID(t, "task_usage_hourly", testutil.Cols{
		"bucket_hour": recentAt, "workspace_id": f.otherID, "runtime_id": runtimeB, "agent_id": agentB,
		"provider": "codex", "model": "company-stats-model-b", "input_tokens": 10, "output_tokens": 5,
		"task_count": 1, "event_count": 1,
	}, "workspace_id = $1", f.otherID)

	// Code: two connected repos in the admin workspace and cached history
	// holding one commit in the window (duplicated across two people's copies)
	// and one older commit.
	f.adminFx.Exec(t, `UPDATE workspace SET repos = $1::jsonb WHERE id = $2`,
		`[{"url":"git@example.test:team/a.git"},{"url":"git@example.test:team/b.git"}]`, f.adminID)
	// The cached rows omit their diff stats, as they do for many older
	// commits; the per-commit stats table supplies them.
	history := fmt.Sprintf(
		`{"Rows":[{"sha":"c1","author":"Company member","committed_at":%q},{"sha":"c2","additions":10,"deletions":2,"committed_at":%q}]}`,
		recentAt.UTC().Format(time.RFC3339), oldAt.UTC().Format(time.RFC3339),
	)
	duplicate := fmt.Sprintf(`{"Rows":[{"sha":"c1","author":"Company member","committed_at":%q}]}`,
		recentAt.UTC().Format(time.RFC3339))
	f.adminFx.Exec(t, `INSERT INTO repository_commit_stats (repository_id, sha, additions, deletions)
		VALUES ('company-stats-repo', 'c1', 100, 20)
		ON CONFLICT (repository_id, sha) DO UPDATE SET additions = EXCLUDED.additions, deletions = EXCLUDED.deletions`)
	f.adminFx.InsertNoID(t, "repository_activity_history", testutil.Cols{
		"workspace_id": f.adminID, "repository_id": "company-stats-repo", "user_id": f.owner,
		"history": testutil.Raw(`'` + history + `'::jsonb`),
	}, "workspace_id = $1 AND repository_id = 'company-stats-repo'", f.adminID)
	f.adminFx.InsertNoID(t, "repository_activity_history", testutil.Cols{
		"workspace_id": f.adminID, "repository_id": "company-stats-repo", "user_id": f.admin,
		"history": testutil.Raw(`'` + duplicate + `'::jsonb`),
	}, "workspace_id = $1 AND repository_id = 'company-stats-repo'", f.adminID)

	after := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC")
	wantCount(t, "agents total delta", deltaCount(after.Agents.Total, before.Agents.Total), 3)
	wantCount(t, "agent runs delta", deltaCount(after.Agents.Runs, before.Agents.Runs), 5)
	wantCount(t, "agent succeeded delta", deltaCount(after.Agents.Succeeded, before.Agents.Succeeded), 3)
	wantCount(t, "agent failed delta", deltaCount(after.Agents.Failed, before.Agents.Failed), 1)
	wantCount(t, "agent cancelled delta", deltaCount(after.Agents.Cancelled, before.Agents.Cancelled), 1)
	wantCount(t, "admin agent runs delta", deltaCount(companyWorkspaceOf(t, after, f.adminID).Agents.Runs, companyWorkspaceOf(t, before, f.adminID).Agents.Runs), 4)
	wantCount(t, "other agent runs delta", deltaCount(companyWorkspaceOf(t, after, f.otherID).Agents.Runs, companyWorkspaceOf(t, before, f.otherID).Agents.Runs), 1)

	wantCount(t, "tasks created delta", deltaCount(after.Tasks.Created, before.Tasks.Created), 3)
	wantCount(t, "tasks done delta", deltaCount(after.Tasks.Done, before.Tasks.Done), 1)
	wantCount(t, "tasks closed delta", deltaCount(after.Tasks.Closed, before.Tasks.Closed), 1)
	wantCount(t, "tasks completed delta", deltaCount(after.Tasks.Completed, before.Tasks.Completed), 2)
	wantCount(t, "other workspace completed delta",
		deltaCount(companyWorkspaceOf(t, after, f.otherID).Tasks.Completed, companyWorkspaceOf(t, before, f.otherID).Tasks.Completed), 1)

	var modelA *CompanyModelUsage
	for i := range after.Models {
		if after.Models[i].Model == "company-stats-model-a" {
			modelA = &after.Models[i]
		}
	}
	if modelA == nil {
		t.Fatalf("company-stats-model-a missing from models: %+v", after.Models)
	}
	if modelA.Provider != "claude" || modelA.InputTokens != 1000 || modelA.OutputTokens != 500 ||
		modelA.CacheReadTokens != 200 || modelA.CacheWriteTokens != 50 || modelA.CostUsdTicks != 12345 ||
		modelA.UncostedInputTokens != 300 || modelA.UncostedOutputTokens != 100 ||
		modelA.UncostedCacheReadTokens != 20 || modelA.UncostedCacheWriteTokens != 10 {
		t.Errorf("model a = %+v", *modelA)
	}
	foundB := false
	for _, model := range after.Models {
		if model.Model == "company-stats-model-b" && model.Provider == "codex" {
			foundB = true
		}
	}
	if !foundB {
		t.Errorf("company-stats-model-b missing from models: %+v", after.Models)
	}
	adminModels := companyWorkspaceOf(t, after, f.adminID).Models
	if len(adminModels) != 1 || adminModels[0].Model != "company-stats-model-a" || adminModels[0].InputTokens != 1000 {
		t.Errorf("admin workspace models = %+v", adminModels)
	}
	otherModels := companyWorkspaceOf(t, after, f.otherID).Models
	if len(otherModels) != 1 || otherModels[0].Model != "company-stats-model-b" || otherModels[0].InputTokens != 10 {
		t.Errorf("other workspace models = %+v", otherModels)
	}
	emptyModels := companyWorkspaceOf(t, before, f.adminID).Models
	if emptyModels == nil {
		t.Error("workspace models must be an empty list, not nil, when usage is readable")
	}

	wantCount(t, "repositories delta", deltaCount(after.Code.Repositories, before.Code.Repositories), 2)
	wantCount(t, "commits delta", deltaCount(after.Code.Commits, before.Code.Commits), 1)
	wantCount(t, "additions delta", deltaCount(after.Code.Additions, before.Code.Additions), 100)
	wantCount(t, "deletions delta", deltaCount(after.Code.Deletions, before.Code.Deletions), 20)

	// Projects: live projects by status and their linked tasks' completion.
	project := f.adminFx.Project(t, "company stats project", testutil.Cols{"status": "in_progress"})
	f.adminFx.Issue(t, "project done", testutil.Cols{"project_id": project, "status": "done"})
	openIssue := f.adminFx.Issue(t, "project open", testutil.Cols{"project_id": project, "status": "todo"})
	f.adminFx.Project(t, "company stats archived", testutil.Cols{"status": "completed", "archived_at": recentAt})

	// Member model usage: read from task_usage, attributed to the accountable
	// member (falling back to the originator); unattributed runs stay blank.
	usageTask := f.adminFx.Task(t, runner, testutil.Cols{
		"issue_id": openIssue,
		"status":   "completed", "completed_at": recentAt, "created_at": recentAt,
		"accountable_user_id": f.member, "originator_user_id": f.member,
	})
	f.adminFx.InsertNoID(t, "task_usage", testutil.Cols{
		"task_id": usageTask, "provider": "Claude", "model": "company-member-model",
		"input_tokens": 700, "output_tokens": 300, "cost_usd_ticks": 5000, "created_at": recentAt,
	}, "task_id = '"+usageTask+"'")
	looseTask := f.adminFx.Task(t, runner, testutil.Cols{
		"issue_id": openIssue,
		"status":   "completed", "completed_at": recentAt, "created_at": recentAt,
	})
	f.adminFx.InsertNoID(t, "task_usage", testutil.Cols{
		"task_id": looseTask, "provider": "codex", "model": "company-loose-model",
		"input_tokens": 40, "output_tokens": 10, "created_at": recentAt,
	}, "task_id = '"+looseTask+"'")

	final := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC")
	adminRow := companyWorkspaceOf(t, final, f.adminID)
	wantCount(t, "admin projects delta", deltaCount(adminRow.Projects.Total, companyWorkspaceOf(t, after, f.adminID).Projects.Total), 1)
	wantCount(t, "admin active projects delta", deltaCount(adminRow.Projects.Active, companyWorkspaceOf(t, after, f.adminID).Projects.Active), 1)
	wantCount(t, "admin project issues delta", deltaCount(adminRow.Projects.Issues, companyWorkspaceOf(t, after, f.adminID).Projects.Issues), 2)
	wantCount(t, "admin project done issues delta", deltaCount(adminRow.Projects.DoneIssues, companyWorkspaceOf(t, after, f.adminID).Projects.DoneIssues), 1)

	// Project details: the live project with its task progress; archived
	// projects stay out of the list.
	var projectDetail *CompanyWorkspaceProjectDetail
	for i := range adminRow.ProjectDetails {
		item := &adminRow.ProjectDetails[i]
		if item.ID == project {
			projectDetail = item
		}
		if item.Title == "company stats archived" {
			t.Errorf("archived project must not be listed: %+v", *item)
		}
	}
	if projectDetail == nil {
		t.Fatalf("live project %s missing from project details: %+v", project, adminRow.ProjectDetails)
	}
	if projectDetail.Title != "company stats project" || projectDetail.Status != "in_progress" ||
		projectDetail.Issues != 2 || projectDetail.DoneIssues != 1 {
		t.Errorf("project detail = %+v", *projectDetail)
	}

	// Workspace usage details: the hourly row lands on today's trend, on its
	// agent and under "no project" (its project_id is null).
	var adminDay *CompanyWorkspaceUsageDay
	for i := range adminRow.UsageDaily {
		row := &adminRow.UsageDaily[i]
		if row.Model == "company-stats-model-a" {
			adminDay = row
		}
	}
	if adminDay == nil || adminDay.Date != recentAt.Format(time.DateOnly) || adminDay.InputTokens != 1000 ||
		adminDay.OutputTokens != 500 || adminDay.CostUsdTicks != 12345 {
		t.Errorf("admin usage daily = %+v (all %+v)", adminDay, adminRow.UsageDaily)
	}
	foundAgentUsage := false
	for _, row := range adminRow.UsageAgents {
		if row.AgentID == agentA && row.AgentName == "usage agent" &&
			row.Model == "company-stats-model-a" && row.InputTokens == 1000 {
			foundAgentUsage = true
		}
	}
	if !foundAgentUsage {
		t.Errorf("admin usage agents missing the agent row: %+v", adminRow.UsageAgents)
	}
	foundNoProjectUsage := false
	for _, row := range adminRow.UsageProjects {
		if row.ProjectID == "" && row.Model == "company-stats-model-a" && row.InputTokens == 1000 {
			foundNoProjectUsage = true
		}
	}
	if !foundNoProjectUsage {
		t.Errorf("admin usage projects missing the no-project row: %+v", adminRow.UsageProjects)
	}

	var memberRow, looseRow *CompanyWorkspaceMemberModel
	for i := range adminRow.MemberModels {
		row := &adminRow.MemberModels[i]
		if row.Model == "company-member-model" {
			memberRow = row
		}
		if row.Model == "company-loose-model" {
			looseRow = row
		}
	}
	if memberRow == nil || memberRow.UserID != f.member || memberRow.UserName != "Company member" {
		t.Fatalf("member model row = %+v (all %+v)", memberRow, adminRow.MemberModels)
	}
	if memberRow.Provider != "claude" || memberRow.InputTokens != 700 || memberRow.OutputTokens != 300 || memberRow.CostUsdTicks != 5000 {
		t.Errorf("member model usage = %+v", *memberRow)
	}
	// Member stats: the member's three issues (born done, open, cancelled)
	// created in the window show on their row.
	var memberStat *CompanyWorkspaceMemberStat
	for i := range adminRow.MemberStats {
		if adminRow.MemberStats[i].UserID == f.member {
			memberStat = &adminRow.MemberStats[i]
		}
	}
	if memberStat == nil {
		t.Fatalf("member stats missing %s: %+v", f.member, adminRow.MemberStats)
	}
	if memberStat.UserName != "Company member" || memberStat.Name != "Company member" ||
		!strings.HasPrefix(memberStat.Email, "company-member-stats-queries-") ||
		!strings.HasSuffix(memberStat.Email, "@company-usage.test") ||
		memberStat.IssuesCreated != 3 || memberStat.IssuesDone != 1 || memberStat.IssuesCompleted != 1 {
		t.Errorf("member stat = %+v", *memberStat)
	}
	// Member code: the cached commit authored as "Company member" matches the
	// member by name.
	var memberCode *CompanyWorkspaceMemberCode
	for i := range adminRow.MemberCode {
		if adminRow.MemberCode[i].UserID == f.member {
			memberCode = &adminRow.MemberCode[i]
		}
	}
	if memberCode == nil {
		t.Fatalf("member code missing %s: %+v", f.member, adminRow.MemberCode)
	}
	if memberCode.Commits != 1 || memberCode.Additions != 100 || memberCode.Deletions != 20 || memberCode.Repositories != 1 {
		t.Errorf("member code = %+v", *memberCode)
	}
	if looseRow == nil || looseRow.UserID != "" || looseRow.UserName != "" {
		t.Errorf("unattributed member model row = %+v", looseRow)
	}

	// Owner email and name come from the earliest owner member.
	if !strings.HasPrefix(adminRow.OwnerEmail, "company-owner-") || !strings.HasSuffix(adminRow.OwnerEmail, "@company-usage.test") {
		t.Errorf("admin owner email = %q, want the fixture owner's", adminRow.OwnerEmail)
	}
	if adminRow.OwnerName != "Company owner" {
		t.Errorf("admin owner name = %q, want the fixture owner's", adminRow.OwnerName)
	}
	if companyWorkspaceOf(t, final, f.otherID).OwnerEmail == "" {
		t.Error("other workspace owner email is empty")
	}
	_ = recent
}

func TestCompanyMemberActivity_CodeUsesSnapshotCacheAndGitEmail(t *testing.T) {
	f := newCompanyUsageFixture(t, "code-cache")
	dbfx.Cleanup(t, `DELETE FROM repository_activity_snapshots WHERE workspace_id=$1`, f.adminID)
	var ownerEmail string
	dbfx.QueryRow(t, `SELECT email FROM "user" WHERE id=$1`, f.owner).Scan(&ownerEmail)
	recentAt := f.now.Add(-time.Hour)
	history := fmt.Sprintf(
		`{"Commits":[{"sha":"snap1","author":"王 林海","author_email":%q,"additions":50,"deletions":5,"committed_at":%q}],"IdentityVersion":1}`,
		ownerEmail, recentAt.UTC().Format(time.RFC3339),
	)
	f.adminFx.InsertNoID(t, "repository_activity_snapshots", testutil.Cols{
		"workspace_id": f.adminID, "repository_id": "snapshot-repo", "cache_scope": "ws",
		"window_kind": "history", "since_at": f.now.Add(-48 * time.Hour), "until_at": f.now,
		"history": testutil.Raw(`'` + history + `'::jsonb`),
	}, "workspace_id = $1 AND repository_id = 'snapshot-repo'", f.adminID)

	resp := f.activity(t, f.owner, f.adminID, "days=7&tz=UTC")
	row := companyWorkspaceOf(t, resp, f.adminID)
	if row.Code.Commits == nil || *row.Code.Commits != 1 || row.Code.Additions == nil || *row.Code.Additions != 50 ||
		row.Code.Deletions == nil || *row.Code.Deletions != 5 {
		t.Fatalf("workspace code from snapshot = %+v", row.Code)
	}
	var code *CompanyWorkspaceMemberCode
	for i := range row.MemberCode {
		if row.MemberCode[i].UserID == f.owner {
			code = &row.MemberCode[i]
		}
	}
	if code == nil || code.Commits != 1 || code.Additions != 50 || code.Deletions != 5 || code.Repositories != 1 {
		t.Fatalf("member code matched by git email = %+v (all %+v)", code, row.MemberCode)
	}
}

func TestBoardVisibilityAcrossRoles(t *testing.T) {
	f := newCompanyUsageFixture(t, "board-roles")
	guest := dbfx.User(t, "Guest", f.otherSlug+"-guest@example.test")
	dbfx.Member(t, f.otherID, guest, "guest")
	dbfx.Member(t, f.otherID, f.owner, "member")
	for _, board := range []struct {
		path    string
		handler http.HandlerFunc
	}{
		{"member-activity?scope=all", testHandler.GetCompanyMemberActivity},
		{"ai-delivery-board?workspace=all", testHandler.GetAiDeliveryBoard},
		{"silicon-board?workspace=all", testHandler.GetSiliconBoard},
	} {
		t.Run(board.path, func(t *testing.T) {
			serve := middleware.RequireWorkspaceMember(testHandler.Queries)(RequireHumanActor(board.handler))
			for _, tc := range []struct {
				user   string
				bound  bool
				status int
			}{
				{guest, false, http.StatusForbidden}, {f.member, false, http.StatusNotFound}, {f.outsider, false, http.StatusOK}, {f.otherMember, false, http.StatusOK}, {f.owner, true, http.StatusOK}, {f.owner, false, http.StatusOK},
			} {
				r := newRequestAs(tc.user, http.MethodGet, "/api/company/"+board.path, nil)
				r.Header.Set("X-Workspace-ID", f.otherID)
				if tc.bound {
					r = withBoundPAT(r, f.otherID)
				}
				w := httptest.NewRecorder()
				serve.ServeHTTP(w, r)
				if w.Code != tc.status {
					t.Errorf("status %d, want %d", w.Code, tc.status)
					continue
				}
				if tc.status != http.StatusOK {
					continue
				}
				if !strings.Contains(w.Body.String(), f.otherID) {
					t.Error("current workspace missing")
				}
				all := tc.user == f.owner && !tc.bound
				if strings.Contains(w.Body.String(), f.adminID) != all || (!all && strings.Contains(w.Body.String(), f.adminSlug)) {
					t.Error("workspace references do not match access")
				}
			}
		})
	}
}

func TestBoardVisibilityForProjectsAndAgents(t *testing.T) {
	f := newPrivateProjectFixture(t)
	personal := dbfx.Agent(t, f.marker+" personal", testRuntimeID)
	shared := newBoardTeamAgent(t, f.marker+" team")
	task := dbfx.Task(t, shared, testutil.Cols{"runtime_id": testRuntimeID, "issue_id": f.secretIssue})
	message := f.marker + " transcript"
	dbfx.Insert(t, "task_message", testutil.Cols{"task_id": task, "seq": 1, "type": "text", "content": message})
	platform := createPlainMember(t, f.marker+"-viewer@example.test")
	dbfx.Exec(t, `INSERT INTO global_admin (user_id) VALUES ($1)`, platform)
	dbfx.Cleanup(t, `DELETE FROM global_admin WHERE user_id = $1`, platform)

	for _, tc := range []struct {
		name, user     string
		project, agent bool
	}{
		{"member", f.outsider, false, false}, {"workspace-admin", f.outsideAdmin, false, true}, {"project-member", f.insider, true, false}, {"platform-admin", platform, false, false}, {"owner", testUserID, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, item := range []struct {
				path            string
				handler         http.HandlerFunc
				agent, expected string
			}{
				{"member-activity", testHandler.GetCompanyMemberActivity, "", f.marker + " secret project"},
				{"ai-delivery-board", testHandler.GetAiDeliveryBoard, "", f.marker + " secret issue"},
				{"silicon-board", testHandler.GetSiliconBoard, "", f.marker + " secret issue"},
				{"silicon-board/agent/" + shared, testHandler.GetSiliconBoardAgent, shared, message},
				{"silicon-board/agent/" + personal, testHandler.GetSiliconBoardAgent, personal, ""},
			} {
				r := newRequestAs(tc.user, http.MethodGet, "/api/company/"+item.path, nil)
				r.Header.Set("X-Workspace-ID", testWorkspaceID)
				if item.agent != "" {
					r = withURLParam(r, "agentId", item.agent)
				}
				w := httptest.NewRecorder()
				middleware.RequireWorkspaceMember(testHandler.Queries)(RequireHumanActor(item.handler)).ServeHTTP(w, r)
				want := http.StatusOK
				if item.agent == personal && !tc.agent {
					want = http.StatusNotFound
				}
				if w.Code != want {
					t.Errorf("%s status %d, want %d", item.path, w.Code, want)
					continue
				}
				body := w.Body.String()
				if !tc.project {
					for _, value := range []string{f.projectID, f.secretIssue, f.marker + " secret", task, message} {
						if strings.Contains(body, value) {
							t.Errorf("%s returned a restricted project field", item.path)
							break
						}
					}
				} else if item.expected != "" && !strings.Contains(body, item.expected) {
					t.Errorf("%s omitted an authorized project field", item.path)
				}
				if !tc.agent && (strings.Contains(body, personal) || strings.Contains(body, f.marker+" personal")) {
					t.Errorf("%s returned a restricted agent", item.path)
				}
				if item.path == "silicon-board" && !strings.Contains(body, shared) {
					t.Error("authorized agent missing")
				}
			}
		})
	}
}

func newBoardTeamAgent(t *testing.T, name string) string {
	t.Helper()
	id := dbfx.Agent(t, name, testRuntimeID, testutil.Cols{"visibility": "workspace", "permission_mode": "public_to"})
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": id, "target_type": "workspace", "target_id": testWorkspaceID})
	return id
}

func expectBoardTranscript(t *testing.T, user, agent, task, text string, visible bool) {
	t.Helper()
	req := withURLParam(newRequestAs(user, http.MethodGet, "/api/company/silicon-board/agent/"+agent, nil), "agentId", agent)
	req.Header.Set("X-Workspace-ID", testWorkspaceID)
	w := httptest.NewRecorder()
	middleware.RequireWorkspaceMember(testHandler.Queries)(RequireHumanActor(http.HandlerFunc(testHandler.GetSiliconBoardAgent))).ServeHTTP(w, req)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), text) != visible || strings.Contains(w.Body.String(), task) != visible {
		t.Errorf("expected transcript visible=%t, status=%d", visible, w.Code)
	}
}

func TestBoardVisibilityForPrivateConversation(t *testing.T) {
	f := newPrivateProjectFixture(t)
	platform := createPlainMember(t, f.marker+"-admin-viewer@example.test")
	dbfx.Exec(t, `INSERT INTO global_admin (user_id) VALUES ($1)`, platform)
	dbfx.Cleanup(t, `DELETE FROM global_admin WHERE user_id = $1`, platform)
	for _, id := range []string{platform, f.outsideAdmin, f.outsider} {
		addProjectMemberRow(t, f.projectID, id)
	}

	for _, projectChat := range []bool{false, true} {
		t.Run(fmt.Sprintf("project=%t", projectChat), func(t *testing.T) {
			ownerAgent := newBoardTeamAgent(t, f.marker+" chat")
			worker := newBoardTeamAgent(t, f.marker+" worker")
			fields := testutil.Cols{"creator_id": f.insider, "explicitly_created_at": testutil.Raw("now()")}
			if projectChat {
				fields["project_id"] = f.projectID
				fields["is_project_main"] = true
			}
			chat := dbfx.ChatSession(t, ownerAgent, fields)
			parent := dbfx.Task(t, ownerAgent, testutil.Cols{"runtime_id": testRuntimeID, "chat_session_id": chat})
			task := dbfx.Task(t, worker, testutil.Cols{"runtime_id": testRuntimeID, "chat_session_id": chat, "parent_task_id": parent})
			text := f.marker + " conversation message"
			dbfx.Insert(t, "task_message", testutil.Cols{"task_id": task, "seq": 1, "type": "text", "content": text})
			for _, user := range []string{f.insider, f.outsideAdmin, f.outsider, platform} {
				expectBoardTranscript(t, user, worker, task, text, user == f.insider)
			}
			if projectChat {
				removeProjectMemberRow(t, f.projectID, f.insider)
				expectBoardTranscript(t, f.insider, worker, task, text, false)
				addProjectMemberRow(t, f.projectID, f.insider)
				expectBoardTranscript(t, f.insider, worker, task, text, true)
			}
			dbfx.Exec(t, `UPDATE agent SET permission_mode='private', visibility='private' WHERE id=$1`, ownerAgent)
			expectBoardTranscript(t, f.insider, worker, task, text, false)
		})
	}
}

func TestBoardVisibilityForDocumentRuns(t *testing.T) {
	f := newPrivateProjectFixture(t)
	agent := newBoardTeamAgent(t, f.marker+" document")
	doc := dbfx.Insert(t, "doc", testutil.Cols{
		"workspace_id": testWorkspaceID, "title": f.marker + " document", "content": "",
		"visibility": "private", "owner_id": f.insider,
		"created_by_id": f.insider, "created_by_type": "member",
		"updated_by_id": f.insider, "updated_by_type": "member",
	})
	task := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id": testRuntimeID, "doc_id": doc, "doc_thread_id": doc, "doc_comment_id": doc,
		"originator_user_id": f.outsider, "accountable_user_id": f.outsider, "originator_source": "human",
		"context": fmt.Sprintf(`{"type":"doc_comment","workspace_id":"%s"}`, testWorkspaceID),
	})
	text := f.marker + " document message"
	dbfx.Insert(t, "task_message", testutil.Cols{"task_id": task, "seq": 1, "type": "text", "content": text})
	for _, deleted := range []bool{false, true} {
		viewer := f.insider
		if deleted {
			dbfx.Exec(t, `DELETE FROM doc WHERE id=$1`, doc)
			viewer = f.outsider
		}
		for _, user := range []string{f.insider, f.outsideAdmin, f.outsider} {
			expectBoardTranscript(t, user, agent, task, text, user == viewer)
		}
	}
}

func TestBoardVisibilityForStandaloneRuns(t *testing.T) {
	f := newPrivateProjectFixture(t)
	for _, tc := range []struct {
		kind                   string
		ctx                    map[string]string
		visibleToProjectMember bool
	}{
		{"quick-create", map[string]string{"type": "quick_create", "workspace_id": testWorkspaceID, "project_id": f.projectID}, true},
		{"parent", map[string]string{"type": "quick_create", "workspace_id": testWorkspaceID, "parent_issue_id": f.secretIssue}, true},
		{"workbench", map[string]string{"type": "workbench_assistant", "workspace_id": testWorkspaceID, "requester_user_id": f.insider, "project_id": f.projectID, "prompt": "sample"}, true},
		{"other-workspace", map[string]string{"type": "quick_create", "workspace_id": f.projectID}, false},
		{"unresolved", map[string]string{}, false},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			agent := newBoardTeamAgent(t, f.marker+" "+tc.kind)
			encoded, err := json.Marshal(tc.ctx)
			if err != nil {
				t.Fatal(err)
			}
			task := dbfx.Task(t, agent, testutil.Cols{"runtime_id": testRuntimeID, "context": string(encoded)})
			text := f.marker + " message"
			dbfx.Insert(t, "task_message", testutil.Cols{"task_id": task, "seq": 1, "type": "text", "content": text})
			expectBoardTranscript(t, f.insider, agent, task, text, tc.visibleToProjectMember)
			expectBoardTranscript(t, f.outsideAdmin, agent, task, text, false)
		})
	}
}

func TestBoardVisibilityForHistoricalModelTotals(t *testing.T) {
	f := newCompanyUsageFixture(t, "historical")
	runtime := f.adminFx.Runtime(t, "history")
	// Use a fresh identifier without a current agent record.
	missing := f.otherID
	model := "historical-" + f.adminID
	f.adminFx.InsertNoID(t, "task_usage_hourly", testutil.Cols{
		"bucket_hour": f.now.Add(-time.Hour), "workspace_id": f.adminID,
		"runtime_id": runtime, "agent_id": missing, "provider": "example", "model": model,
		"input_tokens": 73, "task_count": 1, "event_count": 1,
	}, "workspace_id = $1", f.adminID)
	for _, user := range []string{f.owner, f.member} {
		activity := f.activity(t, user, f.adminID, "scope="+f.adminID)
		ws := companyWorkspaceOf(t, activity, f.adminID)
		if len(ws.UsageAgents) != 0 {
			t.Error("unavailable agent in detail rows")
		}
		if user == f.owner {
			if len(ws.Models) != 1 || ws.Models[0].Model != model || ws.Models[0].InputTokens != 73 {
				t.Error("historical model missing from administrator totals")
			}
		} else if len(ws.Models) != 0 {
			t.Error("unexpected historical agent usage")
		}
		w := f.request(t, testHandler.GetAiDeliveryBoard, user, f.adminID, "ai-delivery-board?workspace="+f.adminID)
		if w.Code != http.StatusOK || strings.Contains(w.Body.String(), model) != (user == f.owner) {
			t.Errorf("model totals mismatch, status %d", w.Code)
		}
	}
}

func TestBoardVisibilityForRecentMerges(t *testing.T) {
	f := newPrivateProjectFixture(t)
	now := dayWindowNow()
	create := func(number int, title string, issues ...string) {
		t.Helper()
		updated := now.Add(-time.Duration(number) * time.Minute)
		pr := dbfx.Insert(t, "vcs_pull_request", testutil.Cols{
			"workspace_id": testWorkspaceID, "connection_id": testWorkspaceID, "provider": "gitlab",
			"repo_owner": "example", "repo_name": f.marker, "pr_number": number,
			"title": title, "state": "merged", "html_url": "https://example.test/change",
			"pr_created_at": updated, "pr_updated_at": updated, "merged_at": updated,
		})
		for _, id := range issues {
			dbfx.InsertNoID(t, "issue_vcs_pull_request", testutil.Cols{"issue_id": id, "pull_request_id": pr}, "issue_id=$1 AND pull_request_id=$2", id, pr)
		}
	}
	create(1, "restricted change", f.secretIssue)
	create(2, "mixed change", f.publicIssue, f.secretIssue)
	create(3, "public change", f.publicIssue)
	create(4, "unlinked change")
	for _, user := range []string{f.insider, f.outsider, f.outsideAdmin} {
		req := newRequestAs(user, http.MethodGet, "/api/company/ai-delivery-board?period=7d&workspace="+testWorkspaceID, nil)
		req.Header.Set("X-Workspace-ID", testWorkspaceID)
		w := httptest.NewRecorder()
		testHandler.GetAiDeliveryBoard(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("delivery status %d", w.Code)
		}
		for _, title := range []string{"restricted change", "mixed change", "public change", "unlinked change"} {
			allowed := title != "restricted change" || user == f.insider
			if strings.Contains(w.Body.String(), title) != allowed {
				t.Errorf("unexpected visibility for %q", title)
			}
		}
	}
}

func TestBoardVisibilityForDeliveryCounts(t *testing.T) {
	f := newPrivateProjectFixture(t)
	agent := newBoardTeamAgent(t, f.marker+" developer")
	for range 2 {
		dbfx.Task(t, agent, testutil.Cols{"runtime_id": testRuntimeID, "issue_id": f.secretIssue, "status": "completed", "completed_at": time.Now()})
	}
	for _, tc := range []struct {
		user string
		ids  []pgtype.UUID
		want int64
	}{
		{f.insider, []pgtype.UUID{parseUUID(f.secretIssue)}, 1},
		{f.outsider, []pgtype.UUID{parseUUID(f.secretIssue)}, 0},
		{f.insider, []pgtype.UUID{}, 0},
	} {
		req := newRequestAs(tc.user, http.MethodGet, "/api/company/ai-delivery-board", nil)
		req.Header.Set("X-Workspace-ID", testWorkspaceID)
		access, err := testHandler.boardAccess(req)
		if err != nil || !access.allowed() {
			t.Fatalf("board access: %v", err)
		}
		ctx := access.view.Context(t.Context())
		total, _, _, _, err := testHandler.readAiDeliveryAgentStatusCounts(ctx, tc.ids)
		if err != nil || total != tc.want {
			t.Fatalf("status total = %d, want %d, err = %v", total, tc.want, err)
		}
		roles, err := testHandler.readAiDeliveryAgentRoleCounts(ctx, tc.ids)
		if err != nil || roles != (aiDeliveryAgentRoleCounts{Dev: tc.want}) {
			t.Fatalf("roles = %+v, want %d developers, err = %v", roles, tc.want, err)
		}
	}
}

func TestBoardVisibilityMeasureSettingsAreLocal(t *testing.T) {
	f := newCompanyUsageFixture(t, "local-settings")
	req := newRequestAs(f.member, http.MethodGet, "/api/company/member-activity", nil)
	req.Header.Set("X-Workspace-ID", f.adminID)
	access, err := testHandler.boardAccess(req)
	if err != nil || !access.allowed() {
		t.Fatalf("board access: %v", err)
	}
	ctx := access.view.Context(t.Context())
	conn, err := testPool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	const settings = "SELECT current_setting('jit'), current_setting('transaction_read_only')"
	var before, after [2]string
	if err := conn.QueryRow(ctx, settings).Scan(&before[0], &before[1]); err != nil {
		t.Fatal(err)
	}
	h := &Handler{TxStarter: conn}
	_, err = readCompanyStat(ctx, h, memberActivityStatementTimeout, func(ctx context.Context, tx pgx.Tx) ([]string, error) {
		var jit, readOnly string
		if err := tx.QueryRow(ctx, settings).Scan(&jit, &readOnly); err != nil {
			return nil, err
		}
		if jit != "off" || readOnly != "on" {
			t.Errorf("unexpected board settings: jit=%s read_only=%s", jit, readOnly)
		}
		return nil, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := conn.QueryRow(ctx, settings).Scan(&after[0], &after[1]); err != nil || before != after {
		t.Fatalf("session settings changed from %v to %v, err = %v", before, after, err)
	}
}
