package relayprotocol

import (
	"strings"
	"testing"
)

func TestParseRuntimeReport(t *testing.T) {
	digest := strings.Repeat("a", 64)
	for _, value := range []string{"linux/amd64 0.14.0 " + digest, "windows/arm64 public-build-42 " + digest} {
		if report := ParseRuntimeReport(value); report.Version == "" || report.SHA256 != digest {
			t.Fatalf("report = %+v", report)
		}
	}
	for _, value := range []string{"", "linux/amd64 0.14.0", "linux/amd64 v1 x", "linux/../../foo v1 " + digest, "linux/amd64 $bad " + digest, "linux/amd64 " + strings.Repeat("a", 129) + " " + digest} {
		if report := ParseRuntimeReport(value); report != (RuntimeReport{}) {
			t.Fatalf("accepted %q", value)
		}
	}
}
