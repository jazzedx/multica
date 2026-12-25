package welink

import (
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
