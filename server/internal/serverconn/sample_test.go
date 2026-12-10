package serverconn

import (
	"bytes"
	"net/netip"
	"strings"
	"testing"
)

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
