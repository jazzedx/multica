package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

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

func TestCompanyAccess_OnlyAdminWorkspace(t *testing.T) {
	f := newCompanyUsageFixture(t, "access-ws")
	if !f.access(t, f.owner, f.adminID) {
		t.Error("owner of the admin workspace must see the entry")
	}
	if !f.access(t, f.admin, f.adminID) {
		t.Error("admin of the admin workspace must see the entry")
	}
	if f.access(t, f.otherMember, f.otherID) {
		t.Error("the other workspace must not show the entry")
	}
	// The owner is not a member of the other workspace at all.
	if f.access(t, f.owner, f.otherID) {
		t.Error("the admin workspace owner outside the admin workspace must not see the entry")
	}
	if f.access(t, f.outsider, f.otherID) {
		t.Error("a member of the other workspace must not see the entry")
	}
}

func TestCompanyAccess_OnlyOwnerOrAdmin(t *testing.T) {
	f := newCompanyUsageFixture(t, "access-role")
	if f.access(t, f.member, f.adminID) {
		t.Error("a plain member of the admin workspace must not see the entry")
	}
	guest := dbfx.User(t, "Company guest", fmt.Sprintf("company-guest-%d@company-usage.test", time.Now().UnixNano()))
	dbfx.Member(t, f.adminID, guest, "guest")
	if f.access(t, guest, f.adminID) {
		t.Error("a guest of the admin workspace must not see the entry")
	}
	outsider := dbfx.User(t, "Company outsider", fmt.Sprintf("company-outsider-%d@company-usage.test", time.Now().UnixNano()))
	if f.access(t, outsider, f.adminID) {
		t.Error("someone outside the admin workspace must not see the entry")
	}
}

func TestCompanyMemberActivity_ForbiddenOutsideAdminWorkspace(t *testing.T) {
	f := newCompanyUsageFixture(t, "forbidden")
	for name, tc := range map[string]struct {
		user, workspace string
	}{
		"other workspace":       {f.otherMember, f.otherID},
		"admin ws plain member": {f.member, f.adminID},
		"admin ws outsider":     {f.outsider, f.adminID},
	} {
		w := f.request(t, testHandler.GetCompanyMemberActivity, tc.user, tc.workspace, "member-activity?days=7&tz=UTC")
		if w.Code != http.StatusForbidden {
			t.Errorf("%s: status = %d, want 403: %s", name, w.Code, w.Body.String())
		}
	}
	for _, user := range []string{f.owner, f.admin} {
		w := f.request(t, testHandler.GetCompanyMemberActivity, user, f.adminID, "member-activity?days=7&tz=UTC")
		if w.Code != http.StatusOK {
			t.Errorf("owner/admin status = %d, want 200: %s", w.Code, w.Body.String())
		}
	}
}

func TestCompanyRoutes_RejectMachineActor(t *testing.T) {
	f := newCompanyUsageFixture(t, "machine")
	for name, handler := range map[string]http.HandlerFunc{
		"access": testHandler.GetCompanyAccess, "member-activity": testHandler.GetCompanyMemberActivity,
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
