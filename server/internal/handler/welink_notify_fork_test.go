package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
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
	owner, admin, member string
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
	f.otherAdmin = user("other-admin")
	f.otherMember = user("other-member")
	dbfx.Member(t, adminID, f.owner, "owner")
	dbfx.Member(t, adminID, f.admin, "admin")
	dbfx.Member(t, adminID, f.member, "member")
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
	}
	// The owner of the admin workspace is a plain workspace owner now: they
	// read their own workspace and cannot write any.
	if w := f.config(t, f.owner, f.adminID); w.Code != http.StatusOK {
		t.Fatalf("admin workspace owner own config status = %d, want 200: %s", w.Code, w.Body.String())
	} else {
		var resp WelinkNotifyConfigResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		if resp.Access != welinkAccessRead {
			t.Errorf("admin workspace owner access = %q, want read", resp.Access)
		}
		if resp.IsGlobalAdmin || resp.CanManageGlobalAdmins {
			t.Errorf("admin workspace owner is_global_admin=%v can_manage=%v, want false/false", resp.IsGlobalAdmin, resp.CanManageGlobalAdmins)
		}
	}
	if w := f.config(t, f.owner, f.otherID); w.Code != http.StatusForbidden {
		t.Errorf("admin workspace owner on another workspace status = %d, want 403", w.Code)
	}
	// A workspace admin reads their own workspace, read-only.
	if w := f.config(t, f.otherAdmin, f.otherID); w.Code != http.StatusOK {
		t.Fatalf("workspace admin status = %d, want 200: %s", w.Code, w.Body.String())
	} else {
		var resp WelinkNotifyConfigResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		if resp.Access != welinkAccessRead {
			t.Errorf("workspace admin access = %q, want read", resp.Access)
		}
	}
	// A workspace admin of another workspace cannot read this one.
	if w := f.config(t, f.otherAdmin, f.adminID); w.Code != http.StatusForbidden {
		t.Errorf("other workspace admin status = %d, want 403", w.Code)
	}
	// A plain member has no access, even to their own workspace.
	for name, tc := range map[string]struct{ user, workspace string }{
		"admin ws member":    {f.member, f.adminID},
		"other ws member":    {f.otherMember, f.otherID},
		"member elsewhere":   {f.member, f.otherID},
		"admin ws admin own": {f.admin, f.adminID},
	} {
		w := f.config(t, tc.user, tc.workspace)
		if name == "admin ws admin own" {
			// The admin workspace's admin is a workspace admin of that
			// workspace, so it reads it (read-only).
			if w.Code != http.StatusOK {
				t.Errorf("%s: status = %d, want 200", name, w.Code)
			}
			continue
		}
		if w.Code != http.StatusForbidden {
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
	// A workspace admin is read-only and cannot save.
	w := f.save(t, f.otherAdmin, f.otherID, []WelinkNotifyPolicyInput{
		{Event: welinkEventBlockedTask, RecipientIDs: []string{f.otherMember}},
	})
	if w.Code != http.StatusForbidden {
		t.Errorf("workspace admin save status = %d, want 403", w.Code)
	}
	// The owner of the admin workspace is read-only as well: the role no
	// longer grants instance-wide write.
	w = f.save(t, f.owner, f.otherID, []WelinkNotifyPolicyInput{
		{Event: welinkEventBlockedTask, RecipientIDs: []string{f.otherMember}},
	})
	if w.Code != http.StatusForbidden {
		t.Errorf("admin workspace owner save status = %d, want 403", w.Code)
	}
	// A plain member cannot save either.
	w = f.save(t, f.member, f.adminID, []WelinkNotifyPolicyInput{
		{Event: welinkEventBlockedTask, RecipientIDs: []string{f.member}},
	})
	if w.Code != http.StatusForbidden {
		t.Errorf("member save status = %d, want 403", w.Code)
	}
	// A recipient must belong to the workspace.
	w = f.save(t, f.root, f.otherID, []WelinkNotifyPolicyInput{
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
	req := newRequestAs(userID, http.MethodPut, "/api/welink/notify/groups", SaveWelinkNotifyGroupsRequest{
		WorkspaceID: f.otherID,
		Groups:      groups,
	})
	req.Header.Set("X-Workspace-ID", f.otherID)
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
	if len(resp.Events) != 3 {
		t.Fatalf("events = %d, want the three catalog events", len(resp.Events))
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
	agentNotification, ok := byEvent[welink.EventAgentNotification]
	if !ok || agentNotification.Label == "" || agentNotification.Template.Title == "" {
		t.Errorf("agent_notification catalog = %+v, want label and template", agentNotification)
	}
	// An unknown event is refused.
	bad := f.save(t, f.root, f.otherID, []WelinkNotifyPolicyInput{{Event: "unknown"}})
	if bad.Code != http.StatusBadRequest {
		t.Errorf("unknown event status = %d, want 400", bad.Code)
	}
}

func (f welinkNotifyFixture) saveTemplates(t *testing.T, userID string, templates []WelinkNotifyTemplateInp) *httptest.ResponseRecorder {
	t.Helper()
	req := newRequestAs(userID, http.MethodPut, "/api/welink/notify/templates", SaveWelinkNotifyTemplatesRequest{
		WorkspaceID: f.otherID,
		Templates:   templates,
	})
	req.Header.Set("X-Workspace-ID", f.otherID)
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
	if len(resp.Templates) != 3 {
		t.Fatalf("templates = %d, want defaults for every catalog event", len(resp.Templates))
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
