package welink

import (
	"fmt"
	"testing"
	"time"
)

func TestEvaluateConditionByCatalogSchema(t *testing.T) {
	ops, ok := LookupEvent(EventOpsAlert)
	if !ok {
		t.Fatal("ops_alert not in catalog")
	}
	blocked, ok := LookupEvent(EventBlockedTask)
	if !ok {
		t.Fatal("blocked_task not in catalog")
	}
	cond := Condition{"level": {Op: ">=", Val: "warning"}}
	cases := []struct {
		fields map[string]string
		want   bool
	}{
		{map[string]string{"level": "critical"}, true},
		{map[string]string{"level": "warning"}, true},
		{map[string]string{"level": "info"}, false},
		{map[string]string{}, false},
	}
	for _, tc := range cases {
		if got := EvaluateCondition(ops, cond, tc.fields); got != tc.want {
			t.Errorf("ops_alert >= warning on %v = %v, want %v", tc.fields, got, tc.want)
		}
	}
	exact := Condition{"level": {Op: "=", Val: "critical"}}
	if !EvaluateCondition(ops, exact, map[string]string{"level": "critical"}) {
		t.Error("= critical should match critical")
	}
	if EvaluateCondition(ops, exact, map[string]string{"level": "warning"}) {
		t.Error("= critical should not match warning")
	}
	// blocked_task declares no condition schema, so an empty condition matches
	// and any field condition is rejected at validation.
	if !EvaluateCondition(blocked, Condition{}, map[string]string{}) {
		t.Error("blocked_task with no condition should match")
	}
	if err := ValidateCondition(blocked, Condition{"level": {Op: ">=", Val: "warning"}}); err == nil {
		t.Error("blocked_task should reject a level condition")
	}
	if err := ValidateCondition(ops, Condition{"level": {Op: ">=", Val: "unknown"}}); err == nil {
		t.Error("ops_alert should reject an unknown level value")
	}
	if err := ValidateCondition(ops, Condition{"level": {Op: ">", Val: "warning"}}); err == nil {
		t.Error("ops_alert only declares >= and = operators")
	}
}

func TestExpandGroupMembers(t *testing.T) {
	groups := []Group{
		{ID: "g1", Name: "值班", MemberIDs: []string{"u1", "u2"}},
		{ID: "g2", Name: "运维", MemberIDs: []string{"u2", "u3"}},
	}
	got := ExpandGroupMembers(groups, []string{"g1", "g2", "missing"})
	want := []string{"u1", "u2", "u3"}
	if len(got) != len(want) {
		t.Fatalf("expanded = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("expanded = %v, want %v", got, want)
		}
	}
	if len(ExpandGroupMembers(groups, nil)) != 0 {
		t.Error("empty group selection should expand to nobody")
	}
}

func TestExpandGroupRecipients(t *testing.T) {
	groups := []Group{
		{ID: "g1", Name: "值班", MemberIDs: []string{"u1", "u2"}},
		{ID: "g2", Name: "群机器人", WebhookURL: "https://open.welink.huaweicloud.com/api/werobot/v1/webhook/send?token=tok"},
	}
	got := ExpandGroupRecipients(groups, []string{"g1", "g2", "missing"})
	want := []Recipient{
		{Kind: RecipientKindDM, ID: "u1"},
		{Kind: RecipientKindDM, ID: "u2"},
		{Kind: RecipientKindGroup, ID: "g2"},
	}
	if len(got) != len(want) {
		t.Fatalf("recipients = %+v, want %+v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("recipients = %+v, want %+v", got, want)
		}
	}
	if len(ExpandGroupRecipients(groups, nil)) != 0 {
		t.Error("empty group selection should expand to nobody")
	}
}

func TestValidateGroupRoster(t *testing.T) {
	webhook := "https://open.welink.huaweicloud.com/api/werobot/v1/webhook/send?token=tok"
	roster, at, err := ValidateGroupRoster(webhook, []RosterMember{
		{Account: " acct-1 ", Name: "张三", EmployeeNo: "1001"},
		{Account: "acct-1", Name: "重复"},
		{Account: "acct-2", Name: "李四"},
		{Account: "  "},
	}, []string{"acct-2", "acct-2", " "})
	if err != nil {
		t.Fatal(err)
	}
	if len(roster) != 2 || roster[0].Account != "acct-1" || roster[0].Name != "张三" || roster[1].Account != "acct-2" {
		t.Fatalf("roster = %+v", roster)
	}
	if len(at) != 1 || at[0] != "acct-2" {
		t.Fatalf("at accounts = %+v", at)
	}
	// An unknown mentioned account is refused.
	if _, _, err := ValidateGroupRoster(webhook, roster, []string{"missing"}); err == nil {
		t.Error("unknown mentioned account accepted")
	}
	// A roster without a webhook is refused.
	if _, _, err := ValidateGroupRoster("", roster, nil); err == nil {
		t.Error("roster without webhook accepted")
	}
	// More than 10 mentioned accounts is refused.
	tooMany := make([]string, 0, MaxAtAccounts+1)
	members := make([]RosterMember, 0, MaxAtAccounts+1)
	for i := 0; i <= MaxAtAccounts; i++ {
		account := fmt.Sprintf("acct-%d", i)
		tooMany = append(tooMany, account)
		members = append(members, RosterMember{Account: account})
	}
	if _, _, err := ValidateGroupRoster(webhook, members, tooMany); err == nil {
		t.Error("more than 10 mentioned accounts accepted")
	}
}

func TestParseWebhookURL(t *testing.T) {
	token, err := ParseWebhookURL("https://open.welink.huaweicloud.com/api/werobot/v1/webhook/send?token=abc123&channel=standard")
	if err != nil || token != "abc123" {
		t.Fatalf("token=%q err=%v, want abc123", token, err)
	}
	for _, raw := range []string{
		"",
		"http://open.welink.huaweicloud.com/api/werobot/v1/webhook/send?token=abc",
		"https://example.com/api/werobot/v1/webhook/send?token=abc",
		"https://open.welink.huaweicloud.com/api/werobot/v1/webhook/send?channel=standard",
	} {
		if _, err := ParseWebhookURL(raw); err == nil {
			t.Errorf("ParseWebhookURL(%q) accepted, want error", raw)
		}
	}
}

func TestMoveMembersEnforcesExclusivity(t *testing.T) {
	groups := []Group{
		{ID: "g1", Name: "值班", MemberIDs: []string{"u1", "u2"}},
		{ID: "g2", Name: "运维", MemberIDs: []string{"u3"}},
	}
	moved := MoveMembers(groups, "g2", []string{"u2", "u3", "u2"})
	byID := map[string][]string{}
	for _, group := range moved {
		byID[group.ID] = group.MemberIDs
	}
	if len(byID["g1"]) != 1 || byID["g1"][0] != "u1" {
		t.Errorf("g1 members = %v, want [u1]", byID["g1"])
	}
	if len(byID["g2"]) != 2 || byID["g2"][0] != "u2" || byID["g2"][1] != "u3" {
		t.Errorf("g2 members = %v, want [u2 u3]", byID["g2"])
	}
	// A new group is appended when the target does not exist yet.
	added := MoveMembers(groups, "g3", []string{"u1"})
	if len(added) != 3 || added[2].ID != "g3" || len(added[0].MemberIDs) != 1 {
		t.Errorf("added group result = %+v", added)
	}
}

func TestDedupeWindow(t *testing.T) {
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	window := Frequency{DedupeWindow: "2h"}
	cutoff, once, err := window.DedupeCutoff(now)
	if err != nil || once || !cutoff.Equal(now.Add(-2*time.Hour)) {
		t.Errorf("2h cutoff = %v once=%v err=%v", cutoff, once, err)
	}
	onceFreq := Frequency{DedupeWindow: DedupeWindowOnce}
	cutoff, once, err = onceFreq.DedupeCutoff(now)
	if err != nil || !once || !cutoff.IsZero() {
		t.Errorf("once cutoff = %v once=%v err=%v", cutoff, once, err)
	}
	// An empty window means no dedupe: the cutoff is now, so an older row never
	// suppresses.
	cutoff, _, err = Frequency{}.DedupeCutoff(now)
	if err != nil || !cutoff.Equal(now) {
		t.Errorf("empty cutoff = %v err=%v", cutoff, err)
	}
	if _, err := NormalizeFrequency(EventOpsAlert, Frequency{}); err != nil {
		t.Errorf("default ops_alert frequency: %v", err)
	}
	if freq, _ := NormalizeFrequency(EventOpsAlert, Frequency{}); freq.DedupeWindow != "2h" {
		t.Errorf("ops_alert default window = %q, want 2h", freq.DedupeWindow)
	}
	if freq, _ := NormalizeFrequency(EventBlockedTask, Frequency{}); freq.DedupeWindow != DedupeWindowOnce {
		t.Errorf("blocked_task default window = %q, want once", freq.DedupeWindow)
	}
	if _, err := NormalizeFrequency(EventOpsAlert, Frequency{DedupeWindow: "-1h"}); err == nil {
		t.Error("negative window should be rejected")
	}
}

func TestRenderTemplateWorkspaceVariable(t *testing.T) {
	ops, _ := LookupEvent(EventOpsAlert)
	msg := RenderTemplate(ops, map[string]string{
		"工作区": "测试工作区",
		"对象":  "s1",
		"告警项": "CPU 过高",
		"明细":  "CPU 95%",
		"站点":  "https://app.example.test",
	})
	if msg.Title != "【Multica通知】您有一条运维告警" {
		t.Errorf("title = %q", msg.Title)
	}
	want := "测试工作区 · 运维看板 · s1\nCPU 过高\nCPU 95%\n详细请访问: https://app.example.test"
	if msg.Content != want {
		t.Errorf("content = %q, want %q", msg.Content, want)
	}
	// Missing variables drop their segment/line instead of leaving stray
	// separators.
	blocked, _ := LookupEvent(EventBlockedTask)
	partial := RenderTemplate(blocked, map[string]string{"工作区": "测试工作区", "标题": "只有标题"})
	if partial.Content != "测试工作区 · 只有标题" {
		t.Errorf("partial blocked content = %q", partial.Content)
	}
}
