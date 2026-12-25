package welink

import (
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/serverconn"
)

func TestEvaluateSampleOpsAlerts(t *testing.T) {
	cpu := 95.0
	mem := &serverconn.Bytes{Total: 100, Used: 85}
	sample := serverconn.Sample{
		Status: "available",
		CPU:    &cpu,
		Memory: mem,
		Storage: []serverconn.Disk{
			{Mount: "/", Bytes: serverconn.Bytes{Total: 100, Used: 92}},
			{Mount: "/dev/shm", Bytes: serverconn.Bytes{Total: 100, Used: 99}},
			{Mount: "/data/docker/overlay2/abc/merged", Bytes: serverconn.Bytes{Total: 100, Used: 99}},
		},
		Services: []serverconn.Service{
			{Name: "docker.service", State: "failed"},
			{Name: "systemd-udevd.service", State: "failed"},
		},
	}
	alerts := EvaluateSample("d4-server", sample)
	byKey := map[string]OpsAlert{}
	for _, alert := range alerts {
		byKey[alert.Key] = alert
	}
	if a, ok := byKey["cpu"]; !ok || a.Level != LevelCritical {
		t.Errorf("cpu alert = %+v, want critical", a)
	}
	if a, ok := byKey["memory"]; !ok || a.Level != LevelWarning {
		t.Errorf("memory alert = %+v, want warning", a)
	}
	if a, ok := byKey["disk:/"]; !ok || a.Level != LevelCritical {
		t.Errorf("root disk alert = %+v, want critical", a)
	}
	if _, ok := byKey["disk:/dev/shm"]; ok {
		t.Error("pseudo mount /dev/shm should not alert")
	}
	if _, ok := byKey["disk:/data/docker/overlay2/abc/merged"]; ok {
		t.Error("docker overlay mount should not alert")
	}
	if _, ok := byKey["biz_failed:docker.service"]; !ok {
		t.Error("failed business service should alert")
	}
	if _, ok := byKey["biz_failed:systemd-udevd.service"]; ok {
		t.Error("failed system service should not alert")
	}
}

func TestOpsAlertMessageStrongReminderFallback(t *testing.T) {
	cfg := DefaultConfig()
	critical := OpsAlert{Key: "cpu", Level: LevelCritical, Title: "s1 CPU 使用率过高", Content: "CPU 95%"}
	msg := OpsAlertMessage(cfg, critical, "https://app.example.test/ws/boards")
	if msg.Title != criticalTitlePrefix+critical.Title {
		t.Errorf("critical title = %q, want prefix %q", msg.Title, criticalTitlePrefix)
	}
	if msg.Content == critical.Content || !strings.Contains(msg.Content, criticalFallbackNote) {
		t.Errorf("critical content = %q, want the fallback note", msg.Content)
	}
	if msg.URLPath != "https://app.example.test/ws/boards" {
		t.Errorf("urlPath = %q", msg.URLPath)
	}
	// A warning is not escalated, and an approved strong reminder turns the
	// fallback copy off.
	warning := OpsAlert{Key: "cpu", Level: LevelWarning, Title: "warning", Content: "CPU 85%"}
	if got := OpsAlertMessage(cfg, warning, ""); got.Title != warning.Title || got.Content != warning.Content {
		t.Errorf("warning message changed: %+v", got)
	}
	cfg.StrongReminder = true
	if got := OpsAlertMessage(cfg, critical, ""); got.Title != critical.Title {
		t.Errorf("strong-reminder title = %q, want unprefixed", got.Title)
	}
}

func TestEvaluateSampleUnavailableAndStaleAreCritical(t *testing.T) {
	unavailable := EvaluateSample("s1", serverconn.Sample{Status: "unavailable", Reason: "unreachable"})
	if len(unavailable) != 1 || unavailable[0].Key != "sample_failed" || unavailable[0].Level != LevelCritical {
		t.Fatalf("unavailable alerts = %+v", unavailable)
	}
	stale := EvaluateSample("s2", serverconn.Sample{Status: "stale", Reason: "timeout"})
	if len(stale) != 1 || stale[0].Key != "stale" || stale[0].Level != LevelCritical {
		t.Fatalf("stale alerts = %+v", stale)
	}
	if ok := EvaluateSample("s3", serverconn.Sample{Status: "available"}); len(ok) != 0 {
		t.Fatalf("healthy sample produced alerts: %+v", ok)
	}
}
