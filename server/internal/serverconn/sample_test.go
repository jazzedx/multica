package serverconn

import (
	"bytes"
	"net/netip"
	"strings"
	"testing"
)

func TestSampleContainers(t *testing.T) {
	raw := "@docker\n2ed73ee16861|gitea-runner|gitea/runner:5.4.1-dind|Up 10 days\n" +
		"a1b2c3d4e5f6|api|registry.example/api:1.4|Exited (0) 2 days ago\n" +
		"broken-line-without-pipes\n" +
		"||sha256:orphan|\n" +
		"c0ffee000000|fresh|scratch|Created\n" +
		"@docker-ok\n@end\n"
	s := parseSample(Target{Protocol: "ssh"}, raw)
	if !s.ContainersAvailable || len(s.Containers) != 3 {
		t.Fatal(s.ContainersAvailable, s.Containers)
	}
	want := []Container{
		{ID: "2ed73ee16861", Name: "gitea-runner", Image: "gitea/runner:5.4.1-dind", State: "running", Status: "Up 10 days"},
		{ID: "a1b2c3d4e5f6", Name: "api", Image: "registry.example/api:1.4", State: "exited", Status: "Exited (0) 2 days ago"},
		{ID: "c0ffee000000", Name: "fresh", Image: "scratch", State: "created", Status: "Created"},
	}
	for i, w := range want {
		if s.Containers[i] != w {
			t.Fatalf("container %d: got %+v want %+v", i, s.Containers[i], w)
		}
	}
}

func TestSampleContainersUnavailable(t *testing.T) {
	for _, raw := range []string{"", "@docker\ndocker: command not found\n", "@end\n"} {
		s := parseSample(Target{Protocol: "ssh"}, raw)
		if s.ContainersAvailable || len(s.Containers) != 0 || s.Containers == nil {
			t.Fatal(raw, s.ContainersAvailable, s.Containers)
		}
	}
	if transferSample(Target{Protocol: "sftp"}).Containers == nil {
		t.Fatal("transfer sample must carry an empty container list")
	}
}

func TestContainerStateMatrix(t *testing.T) {
	for status, want := range map[string]string{
		"Up 3 hours (healthy)":         "running",
		"up 5 seconds":                 "running",
		"Exited (137) 4 weeks ago":     "exited",
		"Created":                      "created",
		"Restarting (1) 2 seconds ago": "restarting",
		"Paused":                       "paused",
		"Dead":                         "dead",
		"Removal In Progress":          "unknown",
		"":                             "unknown",
	} {
		if got := containerState(status); got != want {
			t.Fatalf("%q: got %q want %q", status, got, want)
		}
	}
}

func TestSampleUnitListenStreamPorts(t *testing.T) {
	raw := "@uptime\n100.00 42.00\n@units\nId=multica-relay.service\nActiveState=active\nListenStream=127.0.0.1:8080\nListenStream=9090\n@units-ok\n@ports\n@ports-ok\n"
	s := parseSample(Target{Protocol: "ssh"}, raw)
	if len(s.Services) != 1 || len(s.Services[0].Ports) != 2 {
		t.Fatal(s.Services)
	}
	if s.Services[0].Ports[0].Port != 8080 || s.Services[0].Ports[1].Port != 9090 {
		t.Fatal(s.Services[0].Ports)
	}
}

func TestSampleHealthRequiresEvidence(t *testing.T) {
	for _, tc := range []struct{ state, details, health string }{
		{"inactive", "", "unknown"}, {"active", "", "unknown"}, {"failed", "", "unhealthy"},
		{"active", "WatchdogUSec=5s\nWatchdogTimestampMonotonic=99000000\n", "healthy"},
		{"active", "WatchdogUSec=5s\nWatchdogTimestampMonotonic=50000000\n", "unhealthy"},
	} {
		s := parseSample(Target{Protocol: "ssh"}, "@uptime\n100.00 42.00\n@units\nId=fixture.service\nActiveState="+tc.state+"\n"+tc.details+"\n@units-ok\n@ports\n@ports-ok\n")
		if len(s.Services) != 1 || s.Services[0].Health != tc.health || len(s.Services[0].Ports) != 0 || s.Services[0].SampledAt.IsZero() || !s.PortsAvailable {
			t.Fatal(tc, s)
		}
	}
	for _, raw := range []string{"", "@load\nNaN 0 0\n", "@load\n1 0 Inf\n", "@load\n-1 0 0\n"} {
		s := parseSample(Target{Protocol: "ssh"}, raw)
		if s.Status != "unavailable" || s.CPU != nil || s.LoadAverage != nil || s.PortsAvailable || s.ServicesAvailable || s.LastSuccess != nil {
			t.Fatal(raw, s)
		}
	}
}
func TestRemoteResourceBounds(t *testing.T) {
	v, e := readFile(strings.NewReader(strings.Repeat("x", maxFile+5)))
	if e != nil || !v.Truncated || len(v.Content) != maxFile {
		t.Fatal(e, len(v.Content))
	}
	l := Listing{}
	for range maxEntries + 1 {
		l.add("/", "x", "file")
	}
	if len(l.Entries) != maxEntries || !l.Truncated {
		t.Fatal(len(l.Entries))
	}
	for _, ip := range []string{"127.0.0.1", "::ffff:127.0.0.1", "169.254.169.254", "fd00:ec2::254", "168.63.129.16"} {
		if AllowedTargetIP(netip.MustParseAddr(ip)) {
			t.Fatal(ip)
		}
	}
	for _, protocol := range []string{"ftp", "telnet"} {
		tgt := Target{Protocol: protocol}
		if tgt.ValidateCredential(string(bytes.Repeat([]byte{'x'}, 65537))) == nil || tgt.ValidateCredential("word\r\n") == nil {
			t.Fatal(protocol)
		}
	}
}

func TestParseContainerLines(t *testing.T) {
	raw := "2ed73ee16861|gitea-runner|gitea/runner:5.4.1-dind|Up 10 days\n" +
		"broken-line\n" +
		"||sha256:orphan|\n" +
		"c0ffee000000|fresh|scratch|Created\n"
	got := ParseContainerLines(raw)
	want := []Container{
		{ID: "2ed73ee16861", Name: "gitea-runner", Image: "gitea/runner:5.4.1-dind", State: "running", Status: "Up 10 days"},
		{ID: "c0ffee000000", Name: "fresh", Image: "scratch", State: "created", Status: "Created"},
	}
	if len(got) != len(want) {
		t.Fatalf("got %+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("container %d: got %+v want %+v", i, got[i], want[i])
		}
	}
	if empty := ParseContainerLines(""); empty == nil || len(empty) != 0 {
		t.Fatalf("empty output must still report a known empty list: %+v", empty)
	}
}

func TestContainerCommandListsEveryContainer(t *testing.T) {
	cmd := ContainerCommand()
	if !strings.Contains(cmd, "docker ps -a") || !strings.Contains(cmd, "{{.Names}}") {
		t.Fatalf("container command does not list every container: %q", cmd)
	}
	if _, err := (Operation{Operation: "exec", Command: cmd}).validExec(), error(nil); err != nil {
		t.Fatalf("container command is not a valid exec: %v", err)
	}
}
