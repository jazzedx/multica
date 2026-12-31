package welinkapp

import (
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/integrations/welink"
)

func TestDecideKeepsLegacyConfirmOutOfSend(t *testing.T) {
	cases := []struct {
		level, class, rule string
		policy, reason     string
	}{
		{"read", ClassRead, "", PolicyAllow, ""},
		{"read", ClassSend, "", PolicyBlock, "read_only"},
		{"write", ClassRead, "", PolicyAllow, ""},
		{"write", ClassSend, "", PolicyAllow, ""},
		{"write", ClassSend, "allow", PolicyAllow, ""},
		{"write", ClassSend, "block", PolicyBlock, "blocked"},
		{"write", ClassSend, "confirm", PolicyBlock, "reauthorize"},
		{"confirm_writes", ClassSend, "allow", PolicyBlock, "reauthorize"},
		{"confirm_writes", ClassRead, "allow", PolicyAllow, ""},
		{"", ClassSend, "allow", PolicyBlock, "reauthorize"},
		{"read", ClassRead, "block", PolicyBlock, "blocked"},
	}
	for _, c := range cases {
		policy, reason := Decide(c.level, c.class, c.rule)
		if policy != c.policy || reason != c.reason {
			t.Errorf("Decide(%q,%q,%q) = %q,%q want %q,%q", c.level, c.class, c.rule, policy, reason, c.policy, c.reason)
		}
	}
}

func TestIsTrustedInitiator(t *testing.T) {
	cases := []struct {
		source, user string
		ok           bool
		basis        string
	}{
		{"direct_human", "u1", true, "run_initiator"},
		{"delegation", "u1", true, "run_initiator"},
		{"comment_source", "u1", true, "run_initiator"},
		{"trigger_owner", "u1", true, "automation_trigger_creator"},
		{"rule_owner", "u1", false, ""},
		{"owner_fallback", "u1", false, ""},
		{"unattributed", "u1", false, ""},
		{"backfill", "u1", false, ""},
		{"", "u1", false, ""},
		{"unknown_source", "u1", false, ""},
		{"direct_human", "", false, ""},
	}
	for _, c := range cases {
		ok, basis := IsTrustedInitiator(c.source, c.user)
		if ok != c.ok || basis != c.basis {
			t.Errorf("IsTrustedInitiator(%q,%q) = %v,%q want %v,%q", c.source, c.user, ok, basis, c.ok, c.basis)
		}
	}
}

func TestDeliveryStatusUsesPersistedMode(t *testing.T) {
	cases := []struct {
		status   string
		attempts int
		lastErr  string
		mode     string
		want     string
	}{
		{welink.QueueStatusPending, 0, "", "mock", "queued"},
		{welink.QueueStatusPending, 1, "timeout", "real", "retrying"},
		{welink.QueueStatusSent, 1, "", "mock", "simulated"},
		{welink.QueueStatusSent, 1, "", "real", "accepted"},
		{welink.QueueStatusSent, 1, "", "", "sent_unknown"},
		{welink.QueueStatusFailed, 1, "", "mock", "failed"},
		{welink.QueueStatusExpired, 0, "", "mock", "expired"},
	}
	for _, c := range cases {
		if got := DeliveryStatus(c.status, c.attempts, c.lastErr, c.mode); got != c.want {
			t.Errorf("DeliveryStatus(%q,%d,%q,%q) = %q, want %q", c.status, c.attempts, c.lastErr, c.mode, got, c.want)
		}
	}
}

func TestBindingStateOf(t *testing.T) {
	cases := []struct {
		binding *welink.UserBinding
		want    BindingState
	}{
		{nil, BindingUnbound},
		{&welink.UserBinding{Status: welink.BindingStatusUnbound, WelinkUserID: "wl-1"}, BindingUnbound},
		{&welink.UserBinding{Status: welink.BindingStatusBound, WelinkUserID: ""}, BindingUnbound},
		{&welink.UserBinding{Status: welink.BindingStatusBound, WelinkUserID: "wl-1"}, BindingBound},
		{&welink.UserBinding{Status: welink.BindingStatusNeedsFollow, WelinkUserID: "wl-1"}, BindingNeedsFollow},
	}
	for _, c := range cases {
		if got := BindingStateOf(c.binding); got != c.want {
			t.Errorf("BindingStateOf(%+v) = %q, want %q", c.binding, got, c.want)
		}
	}
}

func TestDeliveryViewDoesNotInferHistoricalMode(t *testing.T) {
	now := time.Now()
	row := &welink.AgentDelivery{ID: "d1", Status: welink.QueueStatusSent, Mode: "", Attempts: 1, CreatedAt: now, UpdatedAt: now, DeliveredAt: &now}
	view := DeliveryView(row)
	if view["status"] != "sent_unknown" || view["upstream_mode"] != "unknown" || view["simulated"] != false {
		t.Fatalf("unknown historical mode view = %v", view)
	}
	if _, ok := view["accepted_at"]; ok {
		t.Fatalf("unknown mode must not report accepted_at: %v", view)
	}
	if _, ok := view["simulated_at"]; ok {
		t.Fatalf("unknown mode must not report simulated_at: %v", view)
	}

	row.Mode = "mock"
	view = DeliveryView(row)
	if view["status"] != "simulated" || view["simulated"] != true || view["simulated_at"] == nil {
		t.Fatalf("mock view = %v", view)
	}
	if _, ok := view["accepted_at"]; ok {
		t.Fatalf("mock delivery must not report accepted_at: %v", view)
	}

	row.Mode = "real"
	view = DeliveryView(row)
	if view["status"] != "accepted" || view["simulated"] != false || view["accepted_at"] == nil {
		t.Fatalf("real view = %v", view)
	}
	if _, ok := view["simulated_at"]; ok {
		t.Fatalf("real delivery must not report simulated_at: %v", view)
	}
}
