package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/custom/platformadmin"
	"github.com/multica-ai/multica/server/internal/integrations/welink"
)

// welinkNotifyFixture builds two workspaces and the people around them. The
// platform root belongs to no workspace (the role is instance-wide); the owner
// of the admin workspace is a workspace owner only and gets no instance-wide
// power any more.
type welinkNotifyFixture struct {
	adminID, otherID string
	// root is the configured platform root, a member of no workspace.
	// appointed is a platform administrator the root appointed; it belongs to
	// no workspace either.
	root, appointed string
	// owner and admin belong to the admin workspace; owner is its owner.
	owner, admin, member, guest string
	// otherAdmin administers the other workspace; otherMember is a plain
	// member there.
	otherAdmin, otherMember string
}

func newWelinkNotifyFixture(t *testing.T, name string) welinkNotifyFixture {
	t.Helper()
	if testHandler == nil {
		t.Skip("database not available")
	}
	suffix := fmt.Sprintf("%s-%d", name, time.Now().UnixNano())
	adminSlug := "welink-admin-" + suffix
	otherSlug := "welink-other-" + suffix
	adminID := dbfx.Workspace(t, "Welink admin "+name, adminSlug)
	otherID := dbfx.Workspace(t, "Welink other "+name, otherSlug)
	user := func(who string) string {
		return dbfx.User(t, "Welink "+who, fmt.Sprintf("welink-%s-%s@welink-notify.test", who, suffix))
	}
	f := welinkNotifyFixture{adminID: adminID, otherID: otherID}
	f.root = user("root")
	f.appointed = user("appointed")
	f.owner = user("owner")
	f.admin = user("admin")
	f.member = user("member")
	f.guest = user("guest")
	f.otherAdmin = user("other-admin")
	f.otherMember = user("other-member")
	dbfx.Member(t, adminID, f.owner, "owner")
	dbfx.Member(t, adminID, f.admin, "admin")
	dbfx.Member(t, adminID, f.member, "member")
	dbfx.Member(t, adminID, f.guest, "guest")
	dbfx.Member(t, otherID, f.otherAdmin, "admin")
	dbfx.Member(t, otherID, f.otherMember, "member")
	// The admin workspace keeps its company-admin slug: being its owner must
	// not grant anything instance-wide any more.
	prevSlug := testHandler.cfg.CompanyAdminWorkspaceSlug
	testHandler.cfg.CompanyAdminWorkspaceSlug = adminSlug
	t.Cleanup(func() { testHandler.cfg.CompanyAdminWorkspaceSlug = prevSlug })
	// Only the configured root is a platform administrator; f.appointed is
	// appointed inside the tests that need one.
	prevRoots := testHandler.platformAdminRoots()
	testHandler.setPlatformRoots(platformadmin.RootsFromIDs(f.root))
	t.Cleanup(func() { testHandler.setPlatformRoots(prevRoots) })
	return f
}

func (f welinkNotifyFixture) config(t *testing.T, userID, workspaceID string) *httptest.ResponseRecorder {
	t.Helper()
	req := newRequestAs(userID, http.MethodGet, "/api/welink/notify/config?workspace_id="+workspaceID, nil)
	req.Header.Set("X-Workspace-ID", workspaceID)
	w := httptest.NewRecorder()
	testHandler.GetWelinkNotifyConfig(w, req)
	return w
}

func (f welinkNotifyFixture) save(t *testing.T, userID, workspaceID string, policies []WelinkNotifyPolicyInput) *httptest.ResponseRecorder {
	t.Helper()
	req := newRequestAs(userID, http.MethodPut, "/api/welink/notify/policies", SaveWelinkNotifyPoliciesRequest{
		WorkspaceID: workspaceID,
		Policies:    policies,
	})
	req.Header.Set("X-Workspace-ID", workspaceID)
	w := httptest.NewRecorder()
	testHandler.SaveWelinkNotifyPolicies(w, req)
	return w
}

func TestWelinkNotifyConfig_AccessMatrix(t *testing.T) {
	f := newWelinkNotifyFixture(t, "access")
	// The platform root belongs to no workspace yet may write every workspace.
	// That is the whole point of the instance-wide role.
	if w := f.config(t, f.root, f.otherID); w.Code != http.StatusOK {
		t.Fatalf("root config status = %d, want 200: %s", w.Code, w.Body.String())
	} else {
		var resp WelinkNotifyConfigResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		if resp.Access != welinkAccessWrite {
			t.Errorf("root access = %q, want write", resp.Access)
		}
		if !resp.IsGlobalAdmin {
			t.Error("root is_global_admin = false, want true")
		}
		if !resp.CanManageGlobalAdmins {
			t.Error("root can_manage_global_admins = false, want true")
		}
		if resp.Installation.Status != welinkInstallationNotConnected {
			t.Errorf("installation = %q, want not_connected", resp.Installation.Status)
		}
		if len(resp.Deliveries) != 0 {
			t.Errorf("deliveries = %d, want 0", len(resp.Deliveries))
		}
		if len(resp.Workspaces) < 2 {
			t.Errorf("root workspaces = %d, want every workspace", len(resp.Workspaces))
		}
	}
	// The target workspace's owner and admin manage their own workspace:
	// write access, no platform power, and only their own workspace listed.
	for name, tc := range map[string]struct{ user, workspace string }{
		"owner own":      {f.owner, f.adminID},
		"admin own":      {f.admin, f.adminID},
		"other ws admin": {f.otherAdmin, f.otherID},
	} {
		w := f.config(t, tc.user, tc.workspace)
		if w.Code != http.StatusOK {
			t.Fatalf("%s: status = %d, want 200: %s", name, w.Code, w.Body.String())
		}
		var resp WelinkNotifyConfigResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		if resp.Access != welinkAccessWrite {
			t.Errorf("%s: access = %q, want write", name, resp.Access)
		}
		if resp.IsGlobalAdmin || resp.CanManageGlobalAdmins {
			t.Errorf("%s: is_global_admin=%v can_manage=%v, want false/false", name, resp.IsGlobalAdmin, resp.CanManageGlobalAdmins)
		}
		if len(resp.Workspaces) != 1 || resp.Workspaces[0].ID != tc.workspace {
			t.Errorf("%s: workspaces = %+v, want only %s", name, resp.Workspaces, tc.workspace)
		}
	}
	// A workspace owner / admin has no access to another workspace.
	for name, tc := range map[string]struct{ user, workspace string }{
		"owner on other ws":       {f.owner, f.otherID},
		"admin on other ws":       {f.admin, f.otherID},
		"other admin on admin ws": {f.otherAdmin, f.adminID},
	} {
		if w := f.config(t, tc.user, tc.workspace); w.Code != http.StatusForbidden {
			t.Errorf("%s: status = %d, want 403", name, w.Code)
		}
	}
	// Plain members, guests and non-members get no access, even to a
	// workspace they belong to.
	for name, tc := range map[string]struct{ user, workspace string }{
		"admin ws member":  {f.member, f.adminID},
		"admin ws guest":   {f.guest, f.adminID},
		"other ws member":  {f.otherMember, f.otherID},
		"member elsewhere": {f.member, f.otherID},
		"guest elsewhere":  {f.guest, f.otherID},
		"member on other":  {f.otherMember, f.adminID},
	} {
		if w := f.config(t, tc.user, tc.workspace); w.Code != http.StatusForbidden {
			t.Errorf("%s: status = %d, want 403", name, w.Code)
		}
	}
}

func TestWelinkNotifyConfig_PlatformAdminWritesEveryWorkspace(t *testing.T) {
	f := newWelinkNotifyFixture(t, "platform")
	// The root appoints someone who belongs to no workspace at all.
	if w := f.appoint(t, f.root, f.appointed); w.Code != http.StatusOK {
		t.Fatalf("appoint status = %d: %s", w.Code, w.Body.String())
	}
	t.Cleanup(func() { _ = f.remove(t, f.root, f.appointed) })

	w := f.config(t, f.appointed, f.otherID)
	if w.Code != http.StatusOK {
		t.Fatalf("platform admin status = %d, want 200: %s", w.Code, w.Body.String())
	}
	var resp WelinkNotifyConfigResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Access != welinkAccessWrite || !resp.IsGlobalAdmin {
		t.Errorf("access = %q is_global_admin = %v, want write/true", resp.Access, resp.IsGlobalAdmin)
	}
	if resp.CanManageGlobalAdmins {
		t.Error("an appointed platform admin is not a root and must not manage platform administrators")
	}
	if len(resp.Workspaces) < 2 {
		t.Errorf("workspaces = %d, want every workspace", len(resp.Workspaces))
	}

	saveReq := f.save(t, f.appointed, f.otherID, []WelinkNotifyPolicyInput{
		{Event: welinkEventOpsAlert, MinLevel: strPtr("critical"), RecipientIDs: []string{f.otherMember}},
		{Event: welinkEventBlockedTask, RecipientIDs: []string{f.otherMember}},
	})
	if saveReq.Code != http.StatusOK {
		t.Fatalf("save status = %d: %s", saveReq.Code, saveReq.Body.String())
	}
	w = f.config(t, f.appointed, f.otherID)
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Policies) != 2 {
		t.Fatalf("policies = %d, want 2", len(resp.Policies))
	}
	for _, policy := range resp.Policies {
		if policy.Event == welinkEventOpsAlert {
			if policy.MinLevel == nil || *policy.MinLevel != "critical" {
				t.Errorf("ops_alert min_level = %v, want critical", policy.MinLevel)
			}
		}
		if len(policy.RecipientIDs) != 1 || policy.RecipientIDs[0] != f.otherMember {
			t.Errorf("%s recipients = %v, want [%s]", policy.Event, policy.RecipientIDs, f.otherMember)
		}
	}
}

func TestWelinkNotifyPolicies_WriteAndValidation(t *testing.T) {
	f := newWelinkNotifyFixture(t, "save")
	// A workspace owner and admin may save their own workspace.
	for name, tc := range map[string]struct {
		user, workspace, member string
	}{
		"owner own":      {f.owner, f.adminID, f.member},
		"admin own":      {f.admin, f.adminID, f.member},
		"other ws admin": {f.otherAdmin, f.otherID, f.otherMember},
	} {
		w := f.save(t, tc.user, tc.workspace, []WelinkNotifyPolicyInput{
			{Event: welinkEventBlockedTask, RecipientIDs: []string{tc.member}},
		})
		if w.Code != http.StatusOK {
			t.Errorf("%s: save status = %d, want 200: %s", name, w.Code, w.Body.String())
		}
	}
	// The same roles cannot write another workspace.
	for name, tc := range map[string]struct{ user, workspace string }{
		"owner on other ws": {f.owner, f.otherID},
		"admin on other ws": {f.admin, f.otherID},
	} {
		w := f.save(t, tc.user, tc.workspace, []WelinkNotifyPolicyInput{
			{Event: welinkEventBlockedTask, RecipientIDs: []string{f.otherMember}},
		})
		if w.Code != http.StatusForbidden {
			t.Errorf("%s: save status = %d, want 403", name, w.Code)
		}
	}
	// Plain members and guests cannot save even their own workspace.
	for name, user := range map[string]string{"member": f.member, "guest": f.guest} {
		w := f.save(t, user, f.adminID, []WelinkNotifyPolicyInput{
			{Event: welinkEventBlockedTask, RecipientIDs: []string{f.member}},
		})
		if w.Code != http.StatusForbidden {
			t.Errorf("%s save status = %d, want 403", name, w.Code)
		}
	}
	// A recipient must belong to the workspace.
	w := f.save(t, f.root, f.otherID, []WelinkNotifyPolicyInput{
		{Event: welinkEventBlockedTask, RecipientIDs: []string{f.member}},
	})
	if w.Code != http.StatusBadRequest {
		t.Errorf("non-member recipient status = %d, want 400: %s", w.Code, w.Body.String())
	}
	// The ops alert level defaults to "warning and above".
	w = f.save(t, f.root, f.otherID, []WelinkNotifyPolicyInput{
		{Event: welinkEventOpsAlert, RecipientIDs: []string{f.otherMember}},
	})
	if w.Code != http.StatusOK {
		t.Fatalf("root save status = %d: %s", w.Code, w.Body.String())
	}
	var saved struct {
		Policies []WelinkNotifyPolicy `json:"policies"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if len(saved.Policies) != 1 || saved.Policies[0].Event != welinkEventOpsAlert {
		t.Fatalf("saved policies = %+v", saved.Policies)
	}
	if saved.Policies[0].MinLevel == nil || *saved.Policies[0].MinLevel != welinkDefaultMinLevel {
		t.Errorf("default min_level = %v, want %s", saved.Policies[0].MinLevel, welinkDefaultMinLevel)
	}
	// An unknown event is refused.
	w = f.save(t, f.root, f.otherID, []WelinkNotifyPolicyInput{{Event: "unknown", RecipientIDs: []string{}}})
	if w.Code != http.StatusBadRequest {
		t.Errorf("unknown event status = %d, want 400", w.Code)
	}
	// Events left out of the next save are removed from the stored policy.
	w = f.save(t, f.root, f.otherID, []WelinkNotifyPolicyInput{
		{Event: welinkEventBlockedTask, RecipientIDs: []string{f.otherMember}},
	})
	if w.Code != http.StatusOK {
		t.Fatalf("second save status = %d: %s", w.Code, w.Body.String())
	}
	cfg := f.config(t, f.root, f.otherID)
	var resp WelinkNotifyConfigResponse
	if err := json.Unmarshal(cfg.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Policies) != 1 || resp.Policies[0].Event != welinkEventBlockedTask {
		t.Errorf("stored policies = %+v, want only blocked_task", resp.Policies)
	}
}

// Workspace teardown removes the workspace's WeLink notification policies, the
// one workspace-owned WeLink table (workspaceDeletionManifest).
func TestDeleteWorkspace_RemovesWelinkNotifyPolicies(t *testing.T) {
	if testPool == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()
	slug := fmt.Sprintf("welink-delete-%d", time.Now().UnixNano())
	wsID := createDeleteLockTestWorkspace(t, slug)
	if _, err := testPool.Exec(ctx, `
INSERT INTO welink_notify_policy (workspace_id, event, min_level, recipient_ids)
VALUES ($1, 'ops_alert', 'warning', '[]'::jsonb), ($1, 'blocked_task', NULL, '[]'::jsonb)`, wsID); err != nil {
		t.Fatalf("insert policy: %v", err)
	}
	w := httptest.NewRecorder()
	req := withURLParam(newRequestAs(testUserID, http.MethodDelete, "/api/workspaces/"+wsID, nil), "id", wsID)
	testHandler.DeleteWorkspace(w, req)
	if w.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want 204: %s", w.Code, w.Body.String())
	}
	var left int
	if err := testPool.QueryRow(ctx, `SELECT count(*) FROM welink_notify_policy WHERE workspace_id = $1`, wsID).Scan(&left); err != nil {
		t.Fatalf("count policy: %v", err)
	}
	if left != 0 {
		t.Fatalf("welink_notify_policy rows left after workspace delete: %d", left)
	}
}

func (f welinkNotifyFixture) saveGroups(t *testing.T, userID string, groups []WelinkNotifyGroupInput) *httptest.ResponseRecorder {
	t.Helper()
	return f.saveGroupsIn(t, userID, f.otherID, groups)
}

func (f welinkNotifyFixture) saveGroupsIn(t *testing.T, userID, workspaceID string, groups []WelinkNotifyGroupInput) *httptest.ResponseRecorder {
	t.Helper()
	req := newRequestAs(userID, http.MethodPut, "/api/welink/notify/groups", SaveWelinkNotifyGroupsRequest{
		WorkspaceID: workspaceID,
		Groups:      groups,
	})
	req.Header.Set("X-Workspace-ID", workspaceID)
	w := httptest.NewRecorder()
	testHandler.SaveWelinkNotifyGroups(w, req)
	return w
}

// VTX-521: a workspace may hold several policies for one event, each with its
// own frequency, enabled state, condition and recipient groups.
func TestWelinkNotifyPolicies_MultipleGroupsAndFrequency(t *testing.T) {
	f := newWelinkNotifyFixture(t, "studio")
	g := f.saveGroups(t, f.root, []WelinkNotifyGroupInput{
		{Name: "On-call", MemberIDs: []string{f.otherMember}},
		{Name: "Core", MemberIDs: []string{f.otherAdmin}},
	})
	if g.Code != http.StatusOK {
		t.Fatalf("save groups status = %d: %s", g.Code, g.Body.String())
	}
	var savedGroups struct {
		Groups []WelinkNotifyGroup `json:"groups"`
	}
	if err := json.Unmarshal(g.Body.Bytes(), &savedGroups); err != nil {
		t.Fatal(err)
	}
	if len(savedGroups.Groups) != 2 {
		t.Fatalf("saved groups = %+v", savedGroups.Groups)
	}
	groupID := savedGroups.Groups[0].ID
	disabled := false
	w := f.save(t, f.root, f.otherID, []WelinkNotifyPolicyInput{
		{
			Event:             welinkEventOpsAlert,
			Frequency:         &welink.Frequency{DedupeWindow: "2h"},
			Condition:         welink.Condition{"level": {Op: ">=", Val: "warning"}},
			RecipientGroupIDs: []string{groupID},
		},
		{
			Event:             welinkEventOpsAlert,
			Frequency:         &welink.Frequency{DedupeWindow: "15m"},
			Enabled:           &disabled,
			Condition:         welink.Condition{"level": {Op: "=", Val: "critical"}},
			RecipientGroupIDs: []string{groupID},
		},
	})
	if w.Code != http.StatusOK {
		t.Fatalf("save policies status = %d: %s", w.Code, w.Body.String())
	}
	cfg := f.config(t, f.root, f.otherID)
	var resp WelinkNotifyConfigResponse
	if err := json.Unmarshal(cfg.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Policies) != 2 {
		t.Fatalf("policies = %d, want 2 ops_alert policies", len(resp.Policies))
	}
	if resp.Policies[0].Frequency.DedupeWindow != "2h" || !resp.Policies[0].Enabled {
		t.Errorf("first policy = %+v, want enabled 2h", resp.Policies[0])
	}
	if resp.Policies[1].Frequency.DedupeWindow != "15m" || resp.Policies[1].Enabled {
		t.Errorf("second policy = %+v, want disabled 15m", resp.Policies[1])
	}
	if expr, ok := resp.Policies[0].Condition["level"]; !ok || expr.Op != ">=" {
		t.Errorf("condition = %+v, want level >=", resp.Policies[0].Condition)
	}
	if len(resp.Groups) != 2 {
		t.Errorf("config groups = %+v, want 2", resp.Groups)
	}
	// An unknown frequency is refused.
	bad := f.save(t, f.root, f.otherID, []WelinkNotifyPolicyInput{{Event: welinkEventOpsAlert, Frequency: &welink.Frequency{DedupeWindow: "hourly"}}})
	if bad.Code != http.StatusBadRequest {
		t.Errorf("unknown frequency status = %d, want 400", bad.Code)
	}
	// A group from another workspace is refused.
	bad = f.save(t, f.root, f.otherID, []WelinkNotifyPolicyInput{{Event: welinkEventOpsAlert, RecipientGroupIDs: []string{"00000000-0000-0000-0000-000000000000"}}})
	if bad.Code != http.StatusBadRequest {
		t.Errorf("unknown group status = %d, want 400", bad.Code)
	}
}

// VTX-561: a recipient group may be a WeLink group robot configured with a
// group assistant webhook instead of workspace members.
func TestWelinkNotifyGroups_WebhookRobot(t *testing.T) {
	f := newWelinkNotifyFixture(t, "webhook")
	webhook := "https://open.welink.huaweicloud.com/api/werobot/v1/webhook/send?token=group-token&channel=standard"
	g := f.saveGroups(t, f.root, []WelinkNotifyGroupInput{
		{Name: "群机器人", MemberIDs: []string{}, WebhookURL: webhook},
	})
	if g.Code != http.StatusOK {
		t.Fatalf("save webhook group status = %d: %s", g.Code, g.Body.String())
	}
	var saved struct {
		Groups []WelinkNotifyGroup `json:"groups"`
	}
	if err := json.Unmarshal(g.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if len(saved.Groups) != 1 || saved.Groups[0].WebhookURL != webhook || len(saved.Groups[0].MemberIDs) != 0 {
		t.Fatalf("saved groups = %+v, want one webhook group", saved.Groups)
	}
	cfg := f.config(t, f.root, f.otherID)
	var resp WelinkNotifyConfigResponse
	if err := json.Unmarshal(cfg.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Groups) != 1 || resp.Groups[0].WebhookURL != webhook {
		t.Fatalf("config groups = %+v, want webhook_url preserved", resp.Groups)
	}
	// An invalid webhook URL is refused.
	bad := f.saveGroups(t, f.root, []WelinkNotifyGroupInput{
		{Name: "坏机器人", MemberIDs: []string{}, WebhookURL: "https://example.com/hook?token=x"},
	})
	if bad.Code != http.StatusBadRequest {
		t.Fatalf("invalid webhook status = %d, want 400", bad.Code)
	}
	// A group with neither members nor a webhook is refused.
	empty := f.saveGroups(t, f.root, []WelinkNotifyGroupInput{{Name: "空组", MemberIDs: []string{}}})
	if empty.Code != http.StatusBadRequest {
		t.Fatalf("empty group status = %d, want 400", empty.Code)
	}
	// The group robot stores an uploaded roster and the accounts to @.
	withRoster := f.saveGroups(t, f.root, []WelinkNotifyGroupInput{
		{
			Name:       "告警群",
			MemberIDs:  []string{},
			WebhookURL: webhook,
			Roster: []welink.RosterMember{
				{Account: "acct-1", Name: "杨荣锋", EmployeeNo: "13311", Department: "CAD产品部"},
				{Account: "acct-2", Name: "廖子杰", EmployeeNo: "15140"},
			},
			AtAccounts: []string{"acct-1"},
		},
	})
	if withRoster.Code != http.StatusOK {
		t.Fatalf("save roster status = %d: %s", withRoster.Code, withRoster.Body.String())
	}
	var rosterResp struct {
		Groups []WelinkNotifyGroup `json:"groups"`
	}
	if err := json.Unmarshal(withRoster.Body.Bytes(), &rosterResp); err != nil {
		t.Fatal(err)
	}
	if len(rosterResp.Groups) != 1 || len(rosterResp.Groups[0].Roster) != 2 || len(rosterResp.Groups[0].AtAccounts) != 1 || rosterResp.Groups[0].AtAccounts[0] != "acct-1" {
		t.Fatalf("saved roster group = %+v", rosterResp.Groups)
	}
	// An account to @ that is not in the roster is refused.
	badAt := f.saveGroups(t, f.root, []WelinkNotifyGroupInput{
		{Name: "告警群", MemberIDs: []string{}, WebhookURL: webhook, AtAccounts: []string{"missing"}},
	})
	if badAt.Code != http.StatusBadRequest {
		t.Fatalf("unknown at account status = %d, want 400", badAt.Code)
	}
}

// VTX-521: the event catalog is code-maintained; the config response carries
// the catalog label/source/template declarations for the page.
func TestWelinkNotifyConfig_EventsCatalog(t *testing.T) {
	f := newWelinkNotifyFixture(t, "catalog")
	cfg := f.config(t, f.root, f.otherID)
	var resp WelinkNotifyConfigResponse
	if err := json.Unmarshal(cfg.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Events) != 2 {
		t.Fatalf("events = %d, want the two catalog events", len(resp.Events))
	}
	byEvent := map[string]welink.EventDefinition{}
	for _, def := range resp.Events {
		byEvent[def.Event] = def
	}
	ops, ok := byEvent[welinkEventOpsAlert]
	if !ok || ops.Label == "" || ops.Template.Title == "" {
		t.Errorf("ops_alert catalog = %+v, want label and template", ops)
	}
	blocked, ok := byEvent[welinkEventBlockedTask]
	if !ok || blocked.Label == "" || blocked.Template.Title == "" {
		t.Errorf("blocked_task catalog = %+v, want label and template", blocked)
	}
	if _, ok := byEvent[welink.EventAgentNotification]; ok {
		t.Errorf("agent_notification must stay out of the policy/template catalog: %+v", byEvent[welink.EventAgentNotification])
	}
	// An unknown event is refused.
	bad := f.save(t, f.root, f.otherID, []WelinkNotifyPolicyInput{{Event: "unknown"}})
	if bad.Code != http.StatusBadRequest {
		t.Errorf("unknown event status = %d, want 400", bad.Code)
	}
}

func (f welinkNotifyFixture) saveTemplates(t *testing.T, userID string, templates []WelinkNotifyTemplateInp) *httptest.ResponseRecorder {
	t.Helper()
	return f.saveTemplatesIn(t, userID, f.otherID, templates)
}

func (f welinkNotifyFixture) saveTemplatesIn(t *testing.T, userID, workspaceID string, templates []WelinkNotifyTemplateInp) *httptest.ResponseRecorder {
	t.Helper()
	req := newRequestAs(userID, http.MethodPut, "/api/welink/notify/templates", SaveWelinkNotifyTemplatesRequest{
		WorkspaceID: workspaceID,
		Templates:   templates,
	})
	req.Header.Set("X-Workspace-ID", workspaceID)
	w := httptest.NewRecorder()
	testHandler.SaveWelinkNotifyTemplates(w, req)
	return w
}

// VTX-524: notification templates are per-workspace overrides of the catalog
// defaults (title/body).
func TestWelinkNotifyTemplates_SaveAndReadBack(t *testing.T) {
	f := newWelinkNotifyFixture(t, "templates")
	cfg := f.config(t, f.root, f.otherID)
	var resp WelinkNotifyConfigResponse
	if err := json.Unmarshal(cfg.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Templates) != 2 {
		t.Fatalf("templates = %d, want defaults for both policy events", len(resp.Templates))
	}
	if resp.Templates[0].Title == "" || len(resp.Templates[0].Body) == 0 {
		t.Errorf("default template = %+v, want title and body", resp.Templates[0])
	}
	w := f.saveTemplates(t, f.root, []WelinkNotifyTemplateInp{
		{Event: welinkEventOpsAlert, Title: "自定义标题", Body: []string{"{工作区} · {场景}", "自定义正文"}},
	})
	if w.Code != http.StatusOK {
		t.Fatalf("save templates status = %d: %s", w.Code, w.Body.String())
	}
	cfg = f.config(t, f.root, f.otherID)
	if err := json.Unmarshal(cfg.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	var ops WelinkNotifyTemplate
	for _, item := range resp.Templates {
		if item.Event == welinkEventOpsAlert {
			ops = item
		}
	}
	if ops.Title != "自定义标题" || len(ops.Body) != 2 || ops.Body[1] != "自定义正文" {
		t.Errorf("saved template = %+v", ops)
	}
	// Unknown events are refused.
	bad := f.saveTemplates(t, f.root, []WelinkNotifyTemplateInp{{Event: "unknown"}})
	if bad.Code != http.StatusBadRequest {
		t.Errorf("unknown event template status = %d, want 400", bad.Code)
	}
}

// VTX-524 regression: saving a policy that already has an id must update it
// in place instead of deleting it and leaving the update with no row, which
// silently dropped every existing policy on save.
func TestWelinkNotifyPolicies_SaveKeepsUpdatedRows(t *testing.T) {
	f := newWelinkNotifyFixture(t, "keep-rows")
	disabled := false
	w := f.save(t, f.root, f.otherID, []WelinkNotifyPolicyInput{
		{Event: welinkEventOpsAlert, RecipientIDs: []string{f.otherMember}},
		{Event: welinkEventBlockedTask, RecipientIDs: []string{f.otherMember}},
	})
	if w.Code != http.StatusOK {
		t.Fatalf("initial save status = %d: %s", w.Code, w.Body.String())
	}
	cfg := f.config(t, f.root, f.otherID)
	var resp WelinkNotifyConfigResponse
	if err := json.Unmarshal(cfg.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Policies) != 2 {
		t.Fatalf("policies = %d, want 2", len(resp.Policies))
	}
	// Toggle the ops_alert row off while keeping the blocked_task row; both
	// must still exist after the save.
	var ops, blocked WelinkNotifyPolicy
	for _, p := range resp.Policies {
		if p.Event == welinkEventOpsAlert {
			ops = p
		} else {
			blocked = p
		}
	}
	w = f.save(t, f.root, f.otherID, []WelinkNotifyPolicyInput{
		{ID: ops.ID, Event: welinkEventOpsAlert, Enabled: &disabled, RecipientIDs: ops.RecipientIDs},
		{ID: blocked.ID, Event: welinkEventBlockedTask, RecipientIDs: blocked.RecipientIDs},
	})
	if w.Code != http.StatusOK {
		t.Fatalf("toggle save status = %d: %s", w.Code, w.Body.String())
	}
	cfg = f.config(t, f.root, f.otherID)
	if err := json.Unmarshal(cfg.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Policies) != 2 {
		t.Fatalf("policies after toggle = %+v, want both rows kept", resp.Policies)
	}
	for _, p := range resp.Policies {
		if p.Event == welinkEventOpsAlert && p.Enabled {
			t.Errorf("ops_alert should be disabled after toggle: %+v", p)
		}
		if p.ID != ops.ID && p.ID != blocked.ID {
			t.Errorf("policy id changed: %+v", p)
		}
	}
}

func (f welinkNotifyFixture) createPolicy(t *testing.T, userID, workspaceID string, input WelinkNotifyPolicyInput) *httptest.ResponseRecorder {
	t.Helper()
	req := newRequestAs(userID, http.MethodPost, "/api/welink/notify/policies", WelinkNotifyPolicyWriteRequest{
		WorkspaceID:             workspaceID,
		WelinkNotifyPolicyInput: input,
	})
	req.Header.Set("X-Workspace-ID", workspaceID)
	w := httptest.NewRecorder()
	testHandler.CreateWelinkNotifyPolicy(w, req)
	return w
}

func (f welinkNotifyFixture) updatePolicy(t *testing.T, userID, workspaceID, policyID string, input WelinkNotifyPolicyInput) *httptest.ResponseRecorder {
	t.Helper()
	req := withURLParam(newRequestAs(userID, http.MethodPut, "/api/welink/notify/policies/"+policyID, WelinkNotifyPolicyWriteRequest{
		WorkspaceID:             workspaceID,
		WelinkNotifyPolicyInput: input,
	}), "policyId", policyID)
	req.Header.Set("X-Workspace-ID", workspaceID)
	w := httptest.NewRecorder()
	testHandler.UpdateWelinkNotifyPolicy(w, req)
	return w
}

func (f welinkNotifyFixture) deletePolicy(t *testing.T, userID, workspaceID, policyID string) *httptest.ResponseRecorder {
	t.Helper()
	req := withURLParam(newRequestAs(userID, http.MethodDelete, "/api/welink/notify/policies/"+policyID+"?workspace_id="+workspaceID, nil), "policyId", policyID)
	req.Header.Set("X-Workspace-ID", workspaceID)
	w := httptest.NewRecorder()
	testHandler.DeleteWelinkNotifyPolicy(w, req)
	return w
}

func (f welinkNotifyFixture) createGroup(t *testing.T, userID, workspaceID string, input WelinkNotifyGroupInput) *httptest.ResponseRecorder {
	t.Helper()
	req := newRequestAs(userID, http.MethodPost, "/api/welink/notify/groups", WelinkNotifyGroupWriteRequest{
		WorkspaceID: workspaceID,
		Name:        input.Name,
		MemberIDs:   input.MemberIDs,
		WebhookURL:  input.WebhookURL,
		Roster:      input.Roster,
		AtAccounts:  input.AtAccounts,
	})
	req.Header.Set("X-Workspace-ID", workspaceID)
	w := httptest.NewRecorder()
	testHandler.CreateWelinkNotifyGroup(w, req)
	return w
}

func (f welinkNotifyFixture) updateGroup(t *testing.T, userID, workspaceID, groupID string, input WelinkNotifyGroupInput) *httptest.ResponseRecorder {
	t.Helper()
	req := withURLParam(newRequestAs(userID, http.MethodPut, "/api/welink/notify/groups/"+groupID, WelinkNotifyGroupWriteRequest{
		WorkspaceID: workspaceID,
		Name:        input.Name,
		MemberIDs:   input.MemberIDs,
		WebhookURL:  input.WebhookURL,
		Roster:      input.Roster,
		AtAccounts:  input.AtAccounts,
	}), "groupId", groupID)
	req.Header.Set("X-Workspace-ID", workspaceID)
	w := httptest.NewRecorder()
	testHandler.UpdateWelinkNotifyGroup(w, req)
	return w
}

func (f welinkNotifyFixture) deleteGroup(t *testing.T, userID, workspaceID, groupID string) *httptest.ResponseRecorder {
	t.Helper()
	req := withURLParam(newRequestAs(userID, http.MethodDelete, "/api/welink/notify/groups/"+groupID+"?workspace_id="+workspaceID, nil), "groupId", groupID)
	req.Header.Set("X-Workspace-ID", workspaceID)
	w := httptest.NewRecorder()
	testHandler.DeleteWelinkNotifyGroup(w, req)
	return w
}

func (f welinkNotifyFixture) logPage(t *testing.T, userID, workspaceID string, exporting bool) *httptest.ResponseRecorder {
	t.Helper()
	q := url.Values{}
	q.Set("workspace_id", workspaceID)
	q.Set("log_size", "10")
	q.Set("today", "2026-01-01T00:00:00Z")
	q.Set("tomorrow", "2026-01-02T00:00:00Z")
	if exporting {
		q.Set("export", "1")
	}
	req := newRequestAs(userID, http.MethodGet, "/api/welink/notify/config?"+q.Encode(), nil)
	req.Header.Set("X-Workspace-ID", workspaceID)
	w := httptest.NewRecorder()
	testHandler.GetWelinkNotifyConfig(w, req)
	return w
}

func decodePolicyID(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	var resp struct {
		Policies []WelinkNotifyPolicy `json:"policies"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode policies: %v: %s", err, w.Body.String())
	}
	if len(resp.Policies) == 0 {
		t.Fatalf("no policies in response: %s", w.Body.String())
	}
	return resp.Policies[0].ID
}

func decodeGroupID(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	var resp struct {
		Groups []WelinkNotifyGroup `json:"groups"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode groups: %v: %s", err, w.Body.String())
	}
	if len(resp.Groups) == 0 {
		t.Fatalf("no groups in response: %s", w.Body.String())
	}
	return resp.Groups[0].ID
}

// VTX-578: the target workspace's owner and admin manage that workspace's
// policies, templates and recipient groups (single and bulk), and the change
// is read back after a refresh; another workspace is untouched.
func TestWelinkNotify_WorkspaceAdminManagesOwnWorkspace(t *testing.T) {
	f := newWelinkNotifyFixture(t, "ws-admin-manage")
	// The workspace admin creates a recipient group.
	g := f.saveGroupsIn(t, f.admin, f.adminID, []WelinkNotifyGroupInput{
		{Name: "值班", MemberIDs: []string{f.member}},
	})
	if g.Code != http.StatusOK {
		t.Fatalf("admin save groups status = %d: %s", g.Code, g.Body.String())
	}
	groupID := decodeGroupID(t, g)
	// The workspace owner saves policies pointing at that group.
	p := f.save(t, f.owner, f.adminID, []WelinkNotifyPolicyInput{
		{Event: welinkEventOpsAlert, Condition: welink.Condition{"level": {Op: ">=", Val: "critical"}}, RecipientGroupIDs: []string{groupID}},
		{Event: welinkEventBlockedTask, RecipientGroupIDs: []string{groupID}},
	})
	if p.Code != http.StatusOK {
		t.Fatalf("owner save policies status = %d: %s", p.Code, p.Body.String())
	}
	// The workspace admin saves a template.
	tpl := f.saveTemplatesIn(t, f.admin, f.adminID, []WelinkNotifyTemplateInp{
		{Event: welinkEventOpsAlert, Title: "本区标题", Body: []string{"本区正文"}},
	})
	if tpl.Code != http.StatusOK {
		t.Fatalf("admin save templates status = %d: %s", tpl.Code, tpl.Body.String())
	}

	// Refresh read-back through the config endpoint.
	cfg := f.config(t, f.admin, f.adminID)
	if cfg.Code != http.StatusOK {
		t.Fatalf("admin config status = %d: %s", cfg.Code, cfg.Body.String())
	}
	var resp WelinkNotifyConfigResponse
	if err := json.Unmarshal(cfg.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Access != welinkAccessWrite || resp.IsGlobalAdmin {
		t.Errorf("admin config access=%q is_global_admin=%v, want write/false", resp.Access, resp.IsGlobalAdmin)
	}
	if len(resp.Policies) != 2 {
		t.Fatalf("policies = %+v, want 2", resp.Policies)
	}
	for _, policy := range resp.Policies {
		if len(policy.RecipientGroupIDs) != 1 || policy.RecipientGroupIDs[0] != groupID {
			t.Errorf("policy %s recipient groups = %v, want [%s]", policy.Event, policy.RecipientGroupIDs, groupID)
		}
	}
	if len(resp.Groups) != 1 || resp.Groups[0].Name != "值班" {
		t.Fatalf("groups = %+v, want the saved group", resp.Groups)
	}
	var opsTitle string
	for _, item := range resp.Templates {
		if item.Event == welinkEventOpsAlert {
			opsTitle = item.Title
		}
	}
	if opsTitle != "本区标题" {
		t.Errorf("ops_alert template title = %q, want the saved override", opsTitle)
	}

	// Single-item endpoints work for the workspace owner as well.
	created := f.createPolicy(t, f.admin, f.adminID, WelinkNotifyPolicyInput{Event: welinkEventBlockedTask, RecipientGroupIDs: []string{groupID}})
	if created.Code != http.StatusCreated {
		t.Fatalf("create policy status = %d: %s", created.Code, created.Body.String())
	}
	var createdPolicy WelinkNotifyPolicy
	if err := json.Unmarshal(created.Body.Bytes(), &createdPolicy); err != nil {
		t.Fatal(err)
	}
	updated := f.updatePolicy(t, f.admin, f.adminID, createdPolicy.ID, WelinkNotifyPolicyInput{Event: welinkEventBlockedTask, Enabled: boolPtr(false), RecipientGroupIDs: []string{groupID}})
	if updated.Code != http.StatusOK {
		t.Fatalf("update policy status = %d: %s", updated.Code, updated.Body.String())
	}
	if deleted := f.deletePolicy(t, f.admin, f.adminID, createdPolicy.ID); deleted.Code != http.StatusOK {
		t.Fatalf("delete policy status = %d: %s", deleted.Code, deleted.Body.String())
	}
	createdGroup := f.createGroup(t, f.owner, f.adminID, WelinkNotifyGroupInput{Name: "备份组", MemberIDs: []string{f.member}})
	if createdGroup.Code != http.StatusCreated {
		t.Fatalf("create group status = %d: %s", createdGroup.Code, createdGroup.Body.String())
	}
	var createdGroupResp WelinkNotifyGroup
	if err := json.Unmarshal(createdGroup.Body.Bytes(), &createdGroupResp); err != nil {
		t.Fatal(err)
	}
	if updatedGroup := f.updateGroup(t, f.owner, f.adminID, createdGroupResp.ID, WelinkNotifyGroupInput{Name: "备份组2", MemberIDs: []string{f.member}}); updatedGroup.Code != http.StatusOK {
		t.Fatalf("update group status = %d: %s", updatedGroup.Code, updatedGroup.Body.String())
	}
	if deletedGroup := f.deleteGroup(t, f.owner, f.adminID, createdGroupResp.ID); deletedGroup.Code != http.StatusOK {
		t.Fatalf("delete group status = %d: %s", deletedGroup.Code, deletedGroup.Body.String())
	}

	// The other workspace was never touched.
	otherCfg := f.config(t, f.root, f.otherID)
	if otherCfg.Code != http.StatusOK {
		t.Fatalf("other config status = %d: %s", otherCfg.Code, otherCfg.Body.String())
	}
	var otherResp WelinkNotifyConfigResponse
	if err := json.Unmarshal(otherCfg.Body.Bytes(), &otherResp); err != nil {
		t.Fatal(err)
	}
	if len(otherResp.Policies) != 0 || len(otherResp.Groups) != 0 {
		t.Errorf("other workspace policies/groups = %d/%d, want 0/0", len(otherResp.Policies), len(otherResp.Groups))
	}
	for _, item := range otherResp.Templates {
		if item.Event == welinkEventOpsAlert && item.Title == "本区标题" {
			t.Errorf("other workspace template leaked the admin workspace override")
		}
	}
}

// VTX-578: a workspace admin cannot read, write or export another workspace's
// settings, and foreign ids smuggled into a save are refused without a
// partial write.
func TestWelinkNotify_CrossWorkspaceIsolation(t *testing.T) {
	f := newWelinkNotifyFixture(t, "cross")
	// Workspace B gets a group, a policy and a template.
	bGroupResp := f.saveGroupsIn(t, f.root, f.otherID, []WelinkNotifyGroupInput{{Name: "B组", MemberIDs: []string{f.otherMember}}})
	if bGroupResp.Code != http.StatusOK {
		t.Fatalf("save B groups status = %d: %s", bGroupResp.Code, bGroupResp.Body.String())
	}
	bGroupID := decodeGroupID(t, bGroupResp)
	bPolicyResp := f.save(t, f.root, f.otherID, []WelinkNotifyPolicyInput{{Event: welinkEventBlockedTask, RecipientGroupIDs: []string{bGroupID}}})
	if bPolicyResp.Code != http.StatusOK {
		t.Fatalf("save B policies status = %d: %s", bPolicyResp.Code, bPolicyResp.Body.String())
	}
	bPolicyID := decodePolicyID(t, bPolicyResp)
	if w := f.saveTemplatesIn(t, f.root, f.otherID, []WelinkNotifyTemplateInp{{Event: welinkEventOpsAlert, Title: "B模板", Body: []string{"B正文"}}}); w.Code != http.StatusOK {
		t.Fatalf("save B templates status = %d: %s", w.Code, w.Body.String())
	}
	// Workspace A has its own group and policy.
	aGroupResp := f.saveGroupsIn(t, f.admin, f.adminID, []WelinkNotifyGroupInput{{Name: "A组", MemberIDs: []string{f.member}}})
	if aGroupResp.Code != http.StatusOK {
		t.Fatalf("save A groups status = %d: %s", aGroupResp.Code, aGroupResp.Body.String())
	}
	aGroupID := decodeGroupID(t, aGroupResp)
	aPolicyResp := f.save(t, f.admin, f.adminID, []WelinkNotifyPolicyInput{{Event: welinkEventBlockedTask, RecipientGroupIDs: []string{aGroupID}}})
	if aPolicyResp.Code != http.StatusOK {
		t.Fatalf("save A policies status = %d: %s", aPolicyResp.Code, aPolicyResp.Body.String())
	}
	aPolicyID := decodePolicyID(t, aPolicyResp)

	// Read: A admin cannot read B.
	if w := f.config(t, f.admin, f.otherID); w.Code != http.StatusForbidden {
		t.Errorf("A admin reading B config status = %d, want 403", w.Code)
	}
	// Write with B as the target workspace is refused.
	if w := f.save(t, f.admin, f.otherID, []WelinkNotifyPolicyInput{{Event: welinkEventBlockedTask, RecipientGroupIDs: []string{bGroupID}}}); w.Code != http.StatusForbidden {
		t.Errorf("A admin saving B policies status = %d, want 403", w.Code)
	}
	if w := f.saveGroupsIn(t, f.admin, f.otherID, []WelinkNotifyGroupInput{{Name: "越权", MemberIDs: []string{f.otherMember}}}); w.Code != http.StatusForbidden {
		t.Errorf("A admin saving B groups status = %d, want 403", w.Code)
	}
	if w := f.saveTemplatesIn(t, f.admin, f.otherID, []WelinkNotifyTemplateInp{{Event: welinkEventOpsAlert, Title: "越权"}}); w.Code != http.StatusForbidden {
		t.Errorf("A admin saving B templates status = %d, want 403", w.Code)
	}

	// A batch policy save smuggling B's policy id is refused and writes
	// nothing: A keeps its policy and B keeps its own.
	smuggled := f.save(t, f.admin, f.adminID, []WelinkNotifyPolicyInput{
		{ID: bPolicyID, Event: welinkEventBlockedTask, RecipientGroupIDs: []string{aGroupID}},
	})
	if smuggled.Code != http.StatusNotFound {
		t.Errorf("smuggled B policy id status = %d, want 404: %s", smuggled.Code, smuggled.Body.String())
	}
	assertPolicyIDs := func(t *testing.T, user, workspace string, want []string) {
		t.Helper()
		w := f.config(t, user, workspace)
		var resp WelinkNotifyConfigResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		got := make([]string, 0, len(resp.Policies))
		for _, p := range resp.Policies {
			got = append(got, p.ID)
		}
		if len(got) != len(want) {
			t.Fatalf("workspace %s policies = %v, want %v", workspace, got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Errorf("workspace %s policies = %v, want %v", workspace, got, want)
			}
		}
	}
	assertPolicyIDs(t, f.root, f.adminID, []string{aPolicyID})
	assertPolicyIDs(t, f.root, f.otherID, []string{bPolicyID})

	// A policy save referencing B's group or B's member is refused.
	if w := f.save(t, f.admin, f.adminID, []WelinkNotifyPolicyInput{{Event: welinkEventBlockedTask, RecipientGroupIDs: []string{bGroupID}}}); w.Code != http.StatusBadRequest {
		t.Errorf("A policy with B group status = %d, want 400: %s", w.Code, w.Body.String())
	}
	if w := f.save(t, f.admin, f.adminID, []WelinkNotifyPolicyInput{{Event: welinkEventBlockedTask, RecipientIDs: []string{f.otherMember}}}); w.Code != http.StatusBadRequest {
		t.Errorf("A policy with B member status = %d, want 400: %s", w.Code, w.Body.String())
	}
	// A group save smuggling B's group id is refused; B's group stays.
	if w := f.saveGroupsIn(t, f.admin, f.adminID, []WelinkNotifyGroupInput{{ID: bGroupID, Name: "改名", MemberIDs: []string{f.member}}}); w.Code != http.StatusNotFound {
		t.Errorf("A group save with B group id status = %d, want 404: %s", w.Code, w.Body.String())
	}
	// A group save with B's member is refused.
	if w := f.saveGroupsIn(t, f.admin, f.adminID, []WelinkNotifyGroupInput{{Name: "越权成员", MemberIDs: []string{f.otherMember}}}); w.Code != http.StatusBadRequest {
		t.Errorf("A group with B member status = %d, want 400: %s", w.Code, w.Body.String())
	}
	// A single-item update/delete aimed at B's rows with A as the workspace
	// finds nothing and leaves B untouched.
	if w := f.updatePolicy(t, f.admin, f.adminID, bPolicyID, WelinkNotifyPolicyInput{Event: welinkEventBlockedTask}); w.Code != http.StatusNotFound {
		t.Errorf("A admin updating B policy status = %d, want 404: %s", w.Code, w.Body.String())
	}
	if w := f.deletePolicy(t, f.admin, f.adminID, bPolicyID); w.Code != http.StatusNotFound {
		t.Errorf("A admin deleting B policy status = %d, want 404: %s", w.Code, w.Body.String())
	}
	if w := f.updateGroup(t, f.admin, f.adminID, bGroupID, WelinkNotifyGroupInput{Name: "改名", MemberIDs: []string{f.member}}); w.Code != http.StatusNotFound {
		t.Errorf("A admin updating B group status = %d, want 404: %s", w.Code, w.Body.String())
	}
	if w := f.deleteGroup(t, f.admin, f.adminID, bGroupID); w.Code != http.StatusNotFound {
		t.Errorf("A admin deleting B group status = %d, want 404: %s", w.Code, w.Body.String())
	}
	assertPolicyIDs(t, f.root, f.otherID, []string{bPolicyID})

	// B's group and template are intact.
	bCfg := f.config(t, f.root, f.otherID)
	var bResp WelinkNotifyConfigResponse
	if err := json.Unmarshal(bCfg.Body.Bytes(), &bResp); err != nil {
		t.Fatal(err)
	}
	if len(bResp.Groups) != 1 || bResp.Groups[0].ID != bGroupID || bResp.Groups[0].Name != "B组" {
		t.Errorf("B groups = %+v, want the original B组", bResp.Groups)
	}
	for _, item := range bResp.Templates {
		if item.Event == welinkEventOpsAlert && item.Title != "B模板" {
			t.Errorf("B ops_alert template = %q, want B模板", item.Title)
		}
	}
	aCfg := f.config(t, f.root, f.adminID)
	var aResp WelinkNotifyConfigResponse
	if err := json.Unmarshal(aCfg.Body.Bytes(), &aResp); err != nil {
		t.Fatal(err)
	}
	if len(aResp.Groups) != 1 || aResp.Groups[0].ID != aGroupID || aResp.Groups[0].Name != "A组" {
		t.Errorf("A groups = %+v, want the original A组", aResp.Groups)
	}
}

// VTX-578: delivery logs stay scoped to the target workspace for a workspace
// admin, for both the page and the export.
func TestWelinkNotify_DeliveryLogIsWorkspaceScoped(t *testing.T) {
	f := newWelinkNotifyFixture(t, "log-scope")
	ctx := context.Background()
	for _, row := range []struct {
		workspaceID, eventRef, recipient string
	}{
		{f.adminID, "log-a", f.member},
		{f.otherID, "log-b", f.otherMember},
	} {
		if _, err := testPool.Exec(ctx, `
			INSERT INTO welink_push_queue (workspace_id, event, event_ref, recipient_id, payload, status, expires_at)
			VALUES ($1, 'ops_alert', $2, $3, '{"title":"t","content":"c"}'::jsonb, 'sent', now() + interval '1 hour')`,
			row.workspaceID, row.eventRef, row.recipient); err != nil {
			t.Fatalf("insert queue row: %v", err)
		}
	}
	for _, exporting := range []bool{false, true} {
		w := f.logPage(t, f.admin, f.adminID, exporting)
		if w.Code != http.StatusOK {
			t.Fatalf("A admin log page (export=%v) status = %d: %s", exporting, w.Code, w.Body.String())
		}
		var page struct {
			Items []struct {
				Event string `json:"event"`
			} `json:"items"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
			t.Fatalf("decode log page: %v: %s", err, w.Body.String())
		}
		if len(page.Items) != 1 {
			t.Fatalf("A admin log items = %d, want only the workspace A row", len(page.Items))
		}
		// A admin cannot read or export B's log.
		if w := f.logPage(t, f.admin, f.otherID, exporting); w.Code != http.StatusForbidden {
			t.Errorf("A admin log page for B (export=%v) status = %d, want 403", exporting, w.Code)
		}
	}
}

// VTX-578: revoking the workspace admin role takes effect on the next request,
// so a page opened before the revocation can no longer submit.
func TestWelinkNotify_RevokedWorkspaceAdminIsRefused(t *testing.T) {
	f := newWelinkNotifyFixture(t, "revoked")
	if w := f.save(t, f.admin, f.adminID, []WelinkNotifyPolicyInput{{Event: welinkEventBlockedTask, RecipientIDs: []string{f.member}}}); w.Code != http.StatusOK {
		t.Fatalf("admin save before revocation status = %d: %s", w.Code, w.Body.String())
	}
	dbfx.Exec(t, `UPDATE member SET role = 'member' WHERE workspace_id = $1 AND user_id = $2`, f.adminID, f.admin)
	if w := f.config(t, f.admin, f.adminID); w.Code != http.StatusForbidden {
		t.Errorf("revoked admin config status = %d, want 403", w.Code)
	}
	if w := f.save(t, f.admin, f.adminID, []WelinkNotifyPolicyInput{{Event: welinkEventBlockedTask, RecipientIDs: []string{f.member}}}); w.Code != http.StatusForbidden {
		t.Errorf("revoked admin save policies status = %d, want 403", w.Code)
	}
	if w := f.saveGroupsIn(t, f.admin, f.adminID, []WelinkNotifyGroupInput{{Name: "组", MemberIDs: []string{f.member}}}); w.Code != http.StatusForbidden {
		t.Errorf("revoked admin save groups status = %d, want 403", w.Code)
	}
	if w := f.saveTemplatesIn(t, f.admin, f.adminID, []WelinkNotifyTemplateInp{{Event: welinkEventOpsAlert, Title: "改"}}); w.Code != http.StatusForbidden {
		t.Errorf("revoked admin save templates status = %d, want 403", w.Code)
	}
	// The workspace owner is unaffected.
	if w := f.save(t, f.owner, f.adminID, []WelinkNotifyPolicyInput{{Event: welinkEventBlockedTask, RecipientIDs: []string{f.member}}}); w.Code != http.StatusOK {
		t.Errorf("owner save after admin revocation status = %d, want 200: %s", w.Code, w.Body.String())
	}
}
