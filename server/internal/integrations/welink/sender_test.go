package welink

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestTruncateBytesNeverSplitsRune(t *testing.T) {
	// "中" is 3 bytes; a 128-byte budget must stay valid UTF-8.
	long := strings.Repeat("中", 100)
	got := TruncateBytes(long, MaxTitleBytes)
	if len(got) > MaxTitleBytes {
		t.Fatalf("len = %d, want <= %d", len(got), MaxTitleBytes)
	}
	if !strings.HasSuffix(got, "…") {
		t.Fatalf("truncated title does not end with ellipsis: %q", got)
	}
	for _, r := range got {
		if r == '�' {
			t.Fatalf("truncation split a rune: %q", got)
		}
	}
	if got := TruncateBytes("short", MaxTitleBytes); got != "short" {
		t.Fatalf("short string changed: %q", got)
	}
}

func TestMessageNormalizedBoundsCardFields(t *testing.T) {
	msg := Message{
		Title:   strings.Repeat("a", 200),
		Content: strings.Repeat("b", 700),
		URLPath: "  https://app.example.test/ws/issues/X-1  ",
	}.Normalized()
	if len(msg.Title) > MaxTitleBytes || len(msg.Content) > MaxContentBytes {
		t.Fatalf("title=%d content=%d, want <= %d/%d", len(msg.Title), len(msg.Content), MaxTitleBytes, MaxContentBytes)
	}
	if msg.URLPath != "https://app.example.test/ws/issues/X-1" {
		t.Fatalf("urlPath = %q", msg.URLPath)
	}
}

func TestLevelFilter(t *testing.T) {
	cases := []struct {
		level, min string
		want       bool
	}{
		{LevelCritical, "warning", true},
		{LevelWarning, "warning", true},
		{LevelInfo, "warning", false},
		{LevelWarning, "critical", false},
		{LevelCritical, "", true},
		{"", "", true},
	}
	for _, tc := range cases {
		if got := LevelAtLeast(tc.level, tc.min); got != tc.want {
			t.Errorf("LevelAtLeast(%q, %q) = %v, want %v", tc.level, tc.min, got, tc.want)
		}
	}
}

func TestClassifyErrorContract(t *testing.T) {
	// 51019: the recipient has not followed the app — binding needs_follow, no retry.
	if got := Classify(Response{Code: "51019", ErrMsg: "user not followed"}, nil); got.Class != ClassNotFollowed || got.Code != "51019" {
		t.Errorf("51019 = %+v, want not followed", got)
	}
	// 48503: frequency limit — backoff retry.
	if got := Classify(Response{Code: "48503"}, nil); got.Class != ClassRetry {
		t.Errorf("48503 = %+v, want retry", got)
	}
	// network error — backoff retry.
	if got := Classify(Response{}, errors.New("dial tcp: refused")); got.Class != ClassRetry {
		t.Errorf("network error = %+v, want retry", got)
	}
	// any other non-zero code is a permanent failure.
	if got := Classify(Response{Code: "50001", ErrMsg: "invalid app"}, nil); got.Class != ClassFailed || got.Code != "50001" {
		t.Errorf("other code = %+v, want permanent failure", got)
	}
	if got := Classify(SuccessResponse(), nil); got.Class != ClassSuccess {
		t.Errorf("success = %+v", got)
	}
}

func TestBackoffGrowsAndCaps(t *testing.T) {
	base, max := 30*time.Second, 4*time.Minute
	want := []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 4 * time.Minute, 4 * time.Minute}
	for i, w := range want {
		if got := Backoff(i+1, base, max); got != w {
			t.Errorf("Backoff(%d) = %v, want %v", i+1, got, w)
		}
	}
}

func TestSenderNotificationCenterContract(t *testing.T) {
	up := &MockUpstream{}
	s := NewSender(DefaultConfig(), up)
	res := s.SendNotificationCenter(context.Background(), "wx-user-1", Message{
		Title:   strings.Repeat("T", 200),
		Content: strings.Repeat("C", 700),
		URLPath: "https://app.example.test/w/issues/1",
	})
	if res.Class != ClassSuccess {
		t.Fatalf("result = %+v, want success", res)
	}
	calls := up.Calls()
	if len(calls) != 1 {
		t.Fatalf("calls = %d, want 1", len(calls))
	}
	req := calls[0]
	if len(req.ToUserList) != 1 || req.ToUserList[0] != "wx-user-1" {
		t.Errorf("toUserList = %v", req.ToUserList)
	}
	if len(req.MsgTitle) > MaxTitleBytes || len(req.MsgContent) > MaxContentBytes {
		t.Errorf("limits not enforced: title=%d content=%d", len(req.MsgTitle), len(req.MsgContent))
	}
	// The notification center is selected by NOT sending publicAccID.
	raw, _ := json.Marshal(req)
	if strings.Contains(string(raw), "publicAccID") {
		t.Fatalf("notification-center request carries publicAccID: %s", raw)
	}
}

// TestSenderErrorMappingThroughUpstream exercises 51019 / 48503 / network
// through the same mock the worker uses.
func TestSenderErrorMappingThroughUpstream(t *testing.T) {
	cases := []struct {
		name string
		resp Response
		err  error
		want Classification
	}{
		{"not followed", Response{Code: "51019", ErrMsg: "未关注"}, nil, ClassNotFollowed},
		{"rate limited", Response{Code: "48503", ErrMsg: "too many"}, nil, ClassRetry},
		{"network", Response{}, errors.New("connection reset"), ClassRetry},
		{"permanent", Response{Code: "40001", ErrMsg: "bad request"}, nil, ClassFailed},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			up := &MockUpstream{Respond: func(NotificationRequest) (Response, error) { return tc.resp, tc.err }}
			s := NewSender(DefaultConfig(), up)
			got := s.SendNotificationCenter(context.Background(), "wx-1", Message{Title: "t", Content: "c"})
			if got.Class != tc.want {
				t.Fatalf("class = %v, want %v (%+v)", got.Class, tc.want, got)
			}
		})
	}
}

func TestSenderQuotaSchedulesRetry(t *testing.T) {
	cfg := DefaultConfig()
	cfg.QuotaPerMinute = 1
	now := time.Unix(1_700_000_000, 0)
	up := &MockUpstream{}
	s := NewSender(cfg, up)
	s.now = func() time.Time { return now }
	if got := s.SendNotificationCenter(context.Background(), "wx-1", Message{Title: "a"}); got.Class != ClassSuccess {
		t.Fatalf("first send = %+v", got)
	}
	if got := s.SendNotificationCenter(context.Background(), "wx-1", Message{Title: "b"}); got.Class != ClassRetry || got.Code != "quota" {
		t.Fatalf("second send = %+v, want quota retry", got)
	}
	if len(up.Calls()) != 1 {
		t.Fatalf("quota exceeded still called upstream %d times", len(up.Calls()))
	}
	now = now.Add(time.Minute + time.Second)
	if got := s.SendNotificationCenter(context.Background(), "wx-1", Message{Title: "c"}); got.Class != ClassSuccess {
		t.Fatalf("after window = %+v", got)
	}
}

func TestSenderGateIsExplicit(t *testing.T) {
	// mock is the inert default.
	s, err := NewSenderFromConfig(DefaultConfig(), nil)
	if err != nil || s == nil {
		t.Fatalf("mock gate = %v, %v", s, err)
	}
	// real without a wired upstream fails closed — no implicit mock fallback.
	if _, err := NewSenderFromConfig(Config{UpstreamMode: ModeReal}, nil); !errors.Is(err, ErrRealUpstreamNotConfigured) {
		t.Fatalf("real gate err = %v, want ErrRealUpstreamNotConfigured", err)
	}
	// real with an upstream is accepted.
	if _, err := NewSenderFromConfig(Config{UpstreamMode: ModeReal}, &MockUpstream{}); err != nil {
		t.Fatalf("real gate with upstream = %v", err)
	}
	if _, err := NewSenderFromConfig(Config{UpstreamMode: "bogus"}, nil); err == nil {
		t.Fatal("unknown gate accepted")
	}
}

func TestWebhookDefaultsOff(t *testing.T) {
	up := &MockUpstream{}
	s := NewSender(DefaultConfig(), up)
	if got := s.SendWebhook(context.Background(), "token", Message{Title: "hi"}, nil); got.Class != ClassFailed || got.Code != "webhook_disabled" {
		t.Fatalf("webhook default = %+v, want disabled failure", got)
	}
	cfg := DefaultConfig()
	cfg.WebhookEnabled = true
	s = NewSender(cfg, up)
	if got := s.SendWebhook(context.Background(), "token", Message{Title: "hi", Content: "body"}, nil); got.Class != ClassSuccess {
		t.Fatalf("webhook enabled = %+v", got)
	}
	if len(up.Webhooks) != 1 || up.Webhooks[0].MessageType != "text" || up.Webhooks[0].Content.Text == "" {
		t.Fatalf("webhook request = %+v", up.Webhooks)
	}
	if up.Webhooks[0].IsAt || len(up.Webhooks[0].AtAccounts) != 0 {
		t.Fatalf("webhook without accounts should not @ anyone: %+v", up.Webhooks[0])
	}
	if got := s.SendWebhook(context.Background(), "token", Message{Title: "告警", Content: "CPU 95%"}, []string{"acct-1", "acct-2", "acct-1"}); got.Class != ClassSuccess {
		t.Fatalf("webhook with mentions = %+v", got)
	}
	if len(up.Webhooks) != 2 {
		t.Fatalf("webhook calls = %d, want 2", len(up.Webhooks))
	}
	mentioned := up.Webhooks[1]
	if !mentioned.IsAt || mentioned.IsAtAll || len(mentioned.AtAccounts) != 2 || mentioned.AtAccounts[0] != "acct-1" || mentioned.AtAccounts[1] != "acct-2" {
		t.Fatalf("webhook mention fields = %+v", mentioned)
	}
	if !strings.Contains(mentioned.Content.Text, "@acct-1 @acct-2") {
		t.Fatalf("webhook mention text = %q", mentioned.Content.Text)
	}
	// atAccounts is capped at the WeLink limit of 10.
	many := make([]string, 0, 12)
	for i := 0; i < 12; i++ {
		many = append(many, fmt.Sprintf("acct-%d", i))
	}
	if got := s.SendWebhook(context.Background(), "token", Message{Title: "many"}, many); got.Class != ClassSuccess {
		t.Fatalf("webhook many mentions = %+v", got)
	}
	if len(up.Webhooks[2].AtAccounts) != MaxAtAccounts {
		t.Fatalf("atAccounts = %d, want %d", len(up.Webhooks[2].AtAccounts), MaxAtAccounts)
	}
}

func TestConfigTTLDefaults(t *testing.T) {
	cfg := DefaultConfig()
	if cfg.TTLFor(EventOpsAlert) != 2*time.Hour {
		t.Errorf("alert ttl = %v, want 2h", cfg.TTLFor(EventOpsAlert))
	}
	if cfg.TTLFor(EventBlockedTask) <= cfg.TTLFor(EventOpsAlert) {
		t.Errorf("blocked ttl %v should be relaxed beyond alert ttl %v", cfg.TTLFor(EventBlockedTask), cfg.TTLFor(EventOpsAlert))
	}
	fromEnv, err := configFrom(func(key string) string {
		return map[string]string{
			"MULTICA_WELINK_UPSTREAM":         "real",
			"MULTICA_WELINK_ALERT_TTL":        "30m",
			"MULTICA_WELINK_QUOTA_PER_MINUTE": "10",
		}[key]
	})
	if err != nil {
		t.Fatal(err)
	}
	if fromEnv.UpstreamMode != ModeReal || fromEnv.AlertTTL != 30*time.Minute || fromEnv.QuotaPerMinute != 10 {
		t.Fatalf("config from env = %+v", fromEnv)
	}
	if _, err := configFrom(func(key string) string {
		if key == "MULTICA_WELINK_UPSTREAM" {
			return "typo"
		}
		return ""
	}); err == nil {
		t.Fatal("invalid upstream mode accepted")
	}
}
