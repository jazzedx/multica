package main

import (
	"encoding/json"
	"os"
	"testing"

	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestRelayUpgradeUsesPublishedBinaryHistory(t *testing.T) {
	stubCLIBinaries(t, "linux-amd64", "windows-arm64")
	stubBuildInfo(t)
	version = "public-activity-overlay"
	path, _ := cliReleaseBinaryPath("linux", "amd64")
	const binary = "cli-for-linux-amd64"
	current := sha256Hex([]byte(binary))
	old := sha256Hex([]byte("previous official overlay"))
	custom := sha256Hex([]byte("local build"))
	r := wire.RuntimeReport{GOOS: "linux", GOARCH: "amd64", Version: "0.14.0"}
	check := func(digest, want string) {
		t.Helper()
		r.SHA256 = digest
		got, target := relayUpgradeStatus(r)
		if got != want || target != version {
			t.Fatalf("got %q, %q; want %q, %q", got, target, want, version)
		}
	}
	check(current, "current")
	check(old, "unknown")
	history := func(bound string) {
		t.Helper()
		data, _ := json.Marshal(map[string]any{"current_sha256": bound, "previous_sha256": []string{old}})
		temp := path + ".tmp"
		if err := os.WriteFile(temp, data, 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(temp, path+".relay-history.json"); err != nil {
			t.Fatal(err)
		}
	}
	history(current)
	check(old, "outdated")
	check(custom, "unknown")
	check(current, "current")
	r.GOOS, r.GOARCH = "windows", "arm64"
	check(old, "unknown")
	r.GOOS, r.GOARCH = "linux", "amd64"
	history(custom)
	check(old, "unknown")
	// A replaced image cannot inherit a stale manifest, even if size and mtime match.
	history(current)
	check(old, "outdated")
	info, _ := os.Stat(path)
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte("CLI-for-linux-amd64"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(tmp, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, path); err != nil {
		t.Fatal(err)
	}
	check(old, "unknown")
	check(current, "unknown")
	for _, platform := range [][2]string{{"linux", "arm64"}, {"plan9", "amd64"}} {
		r.GOOS, r.GOARCH = platform[0], platform[1]
		if got, target := relayUpgradeStatus(r); got != "unknown" || target != "" {
			t.Fatalf("missing/unsupported target: %s %s", got, target)
		}
	}
}
