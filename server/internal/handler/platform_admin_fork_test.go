package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/custom/platformadmin"
)

func (f welinkNotifyFixture) listGlobal(t *testing.T, actor string) *httptest.ResponseRecorder {
	t.Helper()
	req := newRequestAs(actor, http.MethodGet, "/api/global-admins", nil)
	w := httptest.NewRecorder()
	testHandler.ListGlobalAdmins(w, req)
	return w
}

func (f welinkNotifyFixture) appoint(t *testing.T, actor, target string) *httptest.ResponseRecorder {
	t.Helper()
	req := withURLParam(newRequestAs(actor, http.MethodPut, "/api/global-admins/"+target, nil), "userId", target)
	w := httptest.NewRecorder()
	testHandler.AppointGlobalAdmin(w, req)
	return w
}

func (f welinkNotifyFixture) remove(t *testing.T, actor, target string) *httptest.ResponseRecorder {
	t.Helper()
	req := withURLParam(newRequestAs(actor, http.MethodDelete, "/api/global-admins/"+target, nil), "userId", target)
	w := httptest.NewRecorder()
	testHandler.RemoveGlobalAdmin(w, req)
	return w
}

func (f welinkNotifyFixture) platformAdmins(t *testing.T, actor string) *httptest.ResponseRecorder {
	t.Helper()
	req := newRequestAs(actor, http.MethodGet, "/api/platform/admins", nil)
	w := httptest.NewRecorder()
	testHandler.GetPlatformAdmins(w, req)
	return w
}

func (f welinkNotifyFixture) searchUsers(t *testing.T, actor, q string, limit int) *httptest.ResponseRecorder {
	t.Helper()
	query := url.Values{}
	query.Set("q", q)
	if limit != 0 {
		query.Set("limit", strconv.Itoa(limit))
	}
	req := newRequestAs(actor, http.MethodGet, "/api/platform/users?"+query.Encode(), nil)
	w := httptest.NewRecorder()
	testHandler.SearchPlatformUsers(w, req)
	return w
}

func decodeGlobalAdmins(t *testing.T, w *httptest.ResponseRecorder) GlobalAdminsResponse {
	t.Helper()
	var resp GlobalAdminsResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode %s: %v", w.Body.String(), err)
	}
	return resp
}

func decodePlatformAdmins(t *testing.T, w *httptest.ResponseRecorder) PlatformAdminsResponse {
	t.Helper()
	var resp PlatformAdminsResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode %s: %v", w.Body.String(), err)
	}
	return resp
}

func containsID(ids []string, id string) bool {
	for _, candidate := range ids {
		if candidate == id {
			return true
		}
	}
	return false
}

// The root appoints a user who belongs to no workspace; the appointment takes
// effect at once and the appointed person may read the platform admin list.
func TestGlobalAdmins_RootAppointsAnyUser(t *testing.T) {
	f := newWelinkNotifyFixture(t, "appoint-any")
	if w := f.appoint(t, f.root, f.appointed); w.Code != http.StatusOK {
		t.Fatalf("root appoint status = %d: %s", w.Code, w.Body.String())
	}
	t.Cleanup(func() { _ = f.remove(t, f.root, f.appointed) })
	var resp GlobalAdminsResponse
	if err := json.Unmarshal(f.listGlobal(t, f.root).Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !containsID(resp.GlobalAdminUserIDs, f.appointed) {
		t.Errorf("appointed user %s missing from %v", f.appointed, resp.GlobalAdminUserIDs)
	}

	// Immediately: the appointed person reads the platform administrator list.
	w := f.platformAdmins(t, f.appointed)
	if w.Code != http.StatusOK {
		t.Fatalf("appointed platform admins status = %d: %s", w.Code, w.Body.String())
	}
	page := decodePlatformAdmins(t, w)
	if page.CanManage {
		t.Error("an appointed platform admin must not manage platform administrators")
	}
	found := false
	for _, admin := range page.Admins {
		if admin.UserID == f.appointed {
			found = true
			if admin.Source != "appointed" {
				t.Errorf("appointed source = %q, want appointed", admin.Source)
			}
			if admin.Removable {
				t.Error("an appointed admin seen by a non-root must not be removable")
			}
		}
	}
	if !found {
		t.Errorf("appointed user missing from platform admin list: %+v", page.Admins)
	}
}

func TestGlobalAdmins_RemoveTakesEffect(t *testing.T) {
	f := newWelinkNotifyFixture(t, "remove")
	if w := f.appoint(t, f.root, f.appointed); w.Code != http.StatusOK {
		t.Fatalf("appoint status = %d: %s", w.Code, w.Body.String())
	}
	if w := f.platformAdmins(t, f.appointed); w.Code != http.StatusOK {
		t.Fatalf("appointed platform admins status = %d: %s", w.Code, w.Body.String())
	}
	if w := f.remove(t, f.root, f.appointed); w.Code != http.StatusOK {
		t.Fatalf("remove status = %d: %s", w.Code, w.Body.String())
	}
	if w := f.platformAdmins(t, f.appointed); w.Code != http.StatusForbidden {
		t.Errorf("removed platform admin list status = %d, want 403", w.Code)
	}
	if w := f.config(t, f.appointed, f.otherID); w.Code != http.StatusForbidden {
		t.Errorf("removed platform admin config status = %d, want 403", w.Code)
	}
	// Removing again is a no-op, not an error.
	if w := f.remove(t, f.root, f.appointed); w.Code != http.StatusOK {
		t.Errorf("second remove status = %d, want 200", w.Code)
	}
}

func TestGlobalAdmins_RootCannotBeRemoved(t *testing.T) {
	f := newWelinkNotifyFixture(t, "root-immutable")
	w := f.remove(t, f.root, f.root)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("remove root status = %d, want 400: %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "MULTICA_PLATFORM_ROOT_EMAILS") {
		t.Errorf("remove root body = %s, want it to name MULTICA_PLATFORM_ROOT_EMAILS", w.Body.String())
	}
	page := decodePlatformAdmins(t, f.platformAdmins(t, f.root))
	if len(page.Admins) == 0 || page.Admins[0].UserID != f.root {
		t.Fatalf("root missing after refused removal: %+v", page.Admins)
	}
	if page.Admins[0].Source != "root" || page.Admins[0].Removable {
		t.Errorf("root entry = %+v, want source root and not removable", page.Admins[0])
	}
}

func TestGlobalAdmins_NonRootForbidden(t *testing.T) {
	f := newWelinkNotifyFixture(t, "non-root")
	// The owner of the admin workspace, its admin and a plain member are all
	// non-roots: none may appoint, remove or search.
	for name, actor := range map[string]string{
		"admin workspace owner": f.owner,
		"workspace admin":       f.admin,
		"plain member":          f.member,
		"unrelated admin":       f.otherAdmin,
	} {
		if w := f.appoint(t, actor, f.appointed); w.Code != http.StatusForbidden {
			t.Errorf("%s appoint status = %d, want 403", name, w.Code)
		}
		if w := f.remove(t, actor, f.otherMember); w.Code != http.StatusForbidden {
			t.Errorf("%s remove status = %d, want 403", name, w.Code)
		}
		if w := f.searchUsers(t, actor, "Welink", 5); w.Code != http.StatusForbidden {
			t.Errorf("%s search status = %d, want 403", name, w.Code)
		}
		// Reading the full platform admin list is also for platform admins.
		if w := f.platformAdmins(t, actor); w.Code != http.StatusForbidden {
			t.Errorf("%s platform admins status = %d, want 403", name, w.Code)
		}
		// The id list stays readable for member badges, without management.
		w := f.listGlobal(t, actor)
		if w.Code != http.StatusOK {
			t.Errorf("%s list status = %d, want 200", name, w.Code)
			continue
		}
		resp := decodeGlobalAdmins(t, w)
		if resp.CanManage {
			t.Errorf("%s list can_manage = true, want false", name)
		}
		if resp.IsPlatformAdmin {
			t.Errorf("%s list is_platform_admin = true, want false", name)
		}
	}
}

func TestGlobalAdmins_NoRootConfigured(t *testing.T) {
	f := newWelinkNotifyFixture(t, "no-root")
	testHandler.setPlatformRoots(platformadmin.Roots{})

	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelInfo})))
	t.Cleanup(func() { slog.SetDefault(prev) })
	// Resolving an empty configuration logs the hint once.
	testHandler.ResolvePlatformAdmins(context.Background())
	if !strings.Contains(logs.String(), "MULTICA_PLATFORM_ROOT_EMAILS is empty") {
		t.Errorf("empty root config log = %q, want the empty-configuration hint", logs.String())
	}

	// Even the previously configured root is nobody now.
	if w := f.appoint(t, f.root, f.appointed); w.Code != http.StatusForbidden {
		t.Errorf("appoint with no root status = %d, want 403", w.Code)
	}
	if w := f.remove(t, f.root, f.appointed); w.Code != http.StatusForbidden {
		t.Errorf("remove with no root status = %d, want 403", w.Code)
	}
	if w := f.searchUsers(t, f.root, "Welink", 5); w.Code != http.StatusForbidden {
		t.Errorf("search with no root status = %d, want 403", w.Code)
	}
	if w := f.platformAdmins(t, f.root); w.Code != http.StatusForbidden {
		t.Errorf("platform admins with no root status = %d, want 403", w.Code)
	}
	resp := decodeGlobalAdmins(t, f.listGlobal(t, f.root))
	if resp.CanManage || resp.IsPlatformAdmin {
		t.Errorf("list with no root = %+v, want can_manage/is_platform_admin false", resp)
	}
}

// Ownership of a workspace is a plain workspace role: transferring it grants no
// appointment power and does not change who is a platform administrator.
func TestGlobalAdmins_OwnerRoleChangeDoesNotGrantAppointment(t *testing.T) {
	f := newWelinkNotifyFixture(t, "ownership")
	// Hand the admin workspace's ownership to its admin.
	dbfx.Exec(t, `UPDATE member SET role = 'member' WHERE workspace_id = $1 AND user_id = $2`, f.adminID, f.owner)
	dbfx.Exec(t, `UPDATE member SET role = 'owner' WHERE workspace_id = $1 AND user_id = $2`, f.adminID, f.admin)
	t.Cleanup(func() {
		dbfx.Exec(t, `UPDATE member SET role = 'owner' WHERE workspace_id = $1 AND user_id = $2`, f.adminID, f.owner)
		dbfx.Exec(t, `UPDATE member SET role = 'admin' WHERE workspace_id = $1 AND user_id = $2`, f.adminID, f.admin)
	})
	if w := f.appoint(t, f.admin, f.appointed); w.Code != http.StatusForbidden {
		t.Errorf("new workspace owner appoint status = %d, want 403", w.Code)
	}
	if w := f.appoint(t, f.root, f.appointed); w.Code != http.StatusOK {
		t.Fatalf("root appoint after ownership change status = %d: %s", w.Code, w.Body.String())
	}
	t.Cleanup(func() { _ = f.remove(t, f.root, f.appointed) })
}

// Rows appointed before this change (VTX-329) keep working: a global_admin row
// alone makes its user a platform administrator, with no migration.
func TestGlobalAdmins_LegacyRowIsPlatformAdmin(t *testing.T) {
	f := newWelinkNotifyFixture(t, "legacy")
	dbfx.Exec(t, `INSERT INTO global_admin (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, f.appointed)
	dbfx.Cleanup(t, `DELETE FROM global_admin WHERE user_id = $1`, f.appointed)

	if w := f.platformAdmins(t, f.appointed); w.Code != http.StatusOK {
		t.Fatalf("legacy row platform admins status = %d: %s", w.Code, w.Body.String())
	}
	if w := f.config(t, f.appointed, f.otherID); w.Code != http.StatusOK {
		t.Fatalf("legacy row config status = %d: %s", w.Code, w.Body.String())
	}
	if resp := decodeGlobalAdmins(t, f.listGlobal(t, f.appointed)); !resp.IsPlatformAdmin {
		t.Error("legacy row is_platform_admin = false, want true")
	}
}

func TestPlatformAdmins_PageDataForbiddenForMember(t *testing.T) {
	f := newWelinkNotifyFixture(t, "page-forbidden")
	if w := f.platformAdmins(t, f.member); w.Code != http.StatusForbidden {
		t.Errorf("member platform admins status = %d, want 403", w.Code)
	}
	// A platform administrator sees the roots first, then the appointed in
	// appointment order, and the root's view marks appointed rows removable.
	if w := f.appoint(t, f.root, f.appointed); w.Code != http.StatusOK {
		t.Fatalf("appoint status = %d: %s", w.Code, w.Body.String())
	}
	t.Cleanup(func() { _ = f.remove(t, f.root, f.appointed) })
	if w := f.appoint(t, f.root, f.member); w.Code != http.StatusOK {
		t.Fatalf("second appoint status = %d: %s", w.Code, w.Body.String())
	}
	t.Cleanup(func() { _ = f.remove(t, f.root, f.member) })

	page := decodePlatformAdmins(t, f.platformAdmins(t, f.root))
	if len(page.Admins) == 0 {
		t.Fatal("empty platform admin list")
	}
	if page.Admins[0].Source != "root" || page.Admins[0].UserID != f.root {
		t.Errorf("first admin = %+v, want the root first", page.Admins[0])
	}
	if !page.CanManage {
		t.Error("root can_manage = false, want true")
	}
	sources := []string{}
	for _, admin := range page.Admins {
		sources = append(sources, admin.Source)
		if admin.Source == "appointed" && !admin.Removable {
			t.Errorf("appointed admin %s not removable for the root", admin.UserID)
		}
		if admin.Source == "root" && admin.Removable {
			t.Errorf("root %s must not be removable", admin.UserID)
		}
	}
	if len(sources) != 3 || sources[0] != "root" || sources[1] != "appointed" || sources[2] != "appointed" {
		t.Errorf("admin sources = %v, want root then two appointed", sources)
	}
}

func TestPlatformUsers_SearchEscapesWildcard(t *testing.T) {
	f := newWelinkNotifyFixture(t, "search")
	// Two pairs of names that only the escaped pattern tells apart.
	literalPercent := dbfx.User(t, "查 百分号%字面", "search-percent-literal@welink-notify.test")
	wildcardPercent := dbfx.User(t, "查 百分号X字面", "search-percent-other@welink-notify.test")
	literalUnderscore := dbfx.User(t, "查 下划线_字面", "search-score-literal@welink-notify.test")
	wildcardUnderscore := dbfx.User(t, "查 下划线X字面", "search-score-other@welink-notify.test")

	type usersResponse struct {
		Users []platformadmin.UserCandidate `json:"users"`
	}
	search := func(q string) []string {
		t.Helper()
		w := f.searchUsers(t, f.root, q, 20)
		if w.Code != http.StatusOK {
			t.Fatalf("search %q status = %d: %s", q, w.Code, w.Body.String())
		}
		var resp usersResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		ids := []string{}
		for _, user := range resp.Users {
			ids = append(ids, user.ID)
		}
		return ids
	}
	if ids := search("百分号%字面"); !containsID(ids, literalPercent) || containsID(ids, wildcardPercent) {
		t.Errorf("percent search = %v, want only %s", ids, literalPercent)
	}
	if ids := search("下划线_字面"); !containsID(ids, literalUnderscore) || containsID(ids, wildcardUnderscore) {
		t.Errorf("underscore search = %v, want only %s", ids, literalUnderscore)
	}
	// A term that matches nothing returns an empty list, not every user.
	if ids := search("没有这样的用户"); len(ids) != 0 {
		t.Errorf("no-match search = %v, want empty", ids)
	}
	// Marks people who already are platform administrators.
	rows := search("Welink root")
	if len(rows) == 0 {
		t.Fatal("root not found by name")
	}
	w := f.searchUsers(t, f.root, "Welink root", 20)
	var resp usersResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	marked := false
	for _, user := range resp.Users {
		if user.ID == f.root {
			marked = true
			if !user.IsPlatformAdmin || !user.IsRoot {
				t.Errorf("root candidate = %+v, want is_platform_admin and is_root", user)
			}
		}
	}
	if !marked {
		t.Errorf("root %s missing from search results", f.root)
	}
}

func TestPlatformUsers_EmptyQueryReturnsEmpty(t *testing.T) {
	f := newWelinkNotifyFixture(t, "search-empty")
	w := f.searchUsers(t, f.root, "   ", 20)
	if w.Code != http.StatusOK {
		t.Fatalf("empty query status = %d: %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), `"users":[]`) {
		t.Errorf("empty query body = %s, want an empty users list", w.Body.String())
	}
	// Limit is clamped, never rejected.
	if w := f.searchUsers(t, f.root, "Welink", 500); w.Code != http.StatusOK {
		t.Errorf("oversized limit status = %d, want 200", w.Code)
	}
	if w := f.searchUsers(t, f.root, "Welink", -3); w.Code != http.StatusOK {
		t.Errorf("negative limit status = %d, want 200", w.Code)
	}
	// An appointed platform admin who is not a root cannot search.
	if w := f.appoint(t, f.root, f.appointed); w.Code != http.StatusOK {
		t.Fatalf("appoint status = %d: %s", w.Code, w.Body.String())
	}
	t.Cleanup(func() { _ = f.remove(t, f.root, f.appointed) })
	if w := f.searchUsers(t, f.appointed, "Welink", 20); w.Code != http.StatusForbidden {
		t.Errorf("appointed search status = %d, want 403", w.Code)
	}
}

func TestGlobalAdmins_AppointErrors(t *testing.T) {
	f := newWelinkNotifyFixture(t, "appoint-errors")
	// An id that names no account is a 404, not a silent success.
	w := f.appoint(t, f.root, "00000000-0000-4000-8000-000000000000")
	if w.Code != http.StatusNotFound {
		t.Errorf("appoint unknown user status = %d, want 404: %s", w.Code, w.Body.String())
	}
	// A malformed id is refused before any lookup.
	req := withURLParam(newRequestAs(f.root, http.MethodPut, "/api/global-admins/nope", nil), "userId", "nope")
	rec := httptest.NewRecorder()
	testHandler.AppointGlobalAdmin(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("appoint malformed id status = %d, want 400", rec.Code)
	}
}
