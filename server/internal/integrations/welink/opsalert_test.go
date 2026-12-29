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
	msg := OpsAlertMessage(cfg, "测试工作区", "s1", critical, "https://app.example.test/ws/boards?view=ops")
	if msg.Title != "【Multica通知】您有一条运维告警" {
		t.Errorf("critical title = %q", msg.Title)
	}
	if !strings.Contains(msg.Content, "测试工作区 · 运维看板 · s1") {
		t.Errorf("critical content = %q, want the workspace, ops board scene and object", msg.Content)
	}
	if !strings.Contains(msg.Content, critical.Title) {
		t.Errorf("critical content = %q, want the alert title", msg.Content)
	}
	if !strings.Contains(msg.Content, critical.Content) || !strings.Contains(msg.Content, criticalFallbackNote) {
		t.Errorf("critical content = %q, want the alert detail and fallback note", msg.Content)
	}
	if !strings.Contains(msg.Content, "详细请访问: https://app.example.test") {
		t.Errorf("critical content = %q, want the app home link", msg.Content)
	}
	if msg.URLPath != "https://app.example.test/ws/boards?view=ops" {
		t.Errorf("urlPath = %q", msg.URLPath)
	}
	// A warning is not escalated, and an approved strong reminder turns the
	// fallback copy off.
	warning := OpsAlert{Key: "cpu", Level: LevelWarning, Title: "warning", Content: "CPU 85%"}
	got := OpsAlertMessage(cfg, "测试工作区", "s1", warning, "")
	if got.Title != "【Multica通知】您有一条运维告警" || !strings.Contains(got.Content, "测试工作区 · 运维看板 · s1") || !strings.Contains(got.Content, "warning") {
		t.Errorf("warning message changed: %+v", got)
	}
	if strings.Contains(got.Content, criticalFallbackNote) {
		t.Errorf("warning content = %q, should not carry the critical note", got.Content)
	}
	cfg.StrongReminder = true
	if got := OpsAlertMessage(cfg, "测试工作区", "s1", critical, ""); strings.Contains(got.Content, criticalFallbackNote) {
		t.Errorf("strong-reminder content = %q, want no fallback note", got.Content)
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
