package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"sync"

	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// The distribution endpoint hashes the archive. Stations can only identify
// the executable inside it. Cache that separate digest per installed binary.
var relayReleases = struct {
	sync.Mutex
	byPlatform map[string]relayReleaseFile
}{byPlatform: make(map[string]relayReleaseFile)}

type relayReleaseFile struct {
	binary, history os.FileInfo
	sum             string
	previous        map[string]bool
}

func sameReleaseFile(a, b os.FileInfo) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return os.SameFile(a, b) && a.Size() == b.Size() && a.ModTime() == b.ModTime()
}

func previousRelayDigests(path, sum string) map[string]bool {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	const maxBytes = 1 << 20
	raw, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil || len(raw) > maxBytes {
		return nil
	}
	var history struct {
		Current  string   `json:"current_sha256"`
		Previous []string `json:"previous_sha256"`
	}
	if json.Unmarshal(raw, &history) != nil || history.Current != sum {
		return nil
	}
	previous := make(map[string]bool, len(history.Previous))
	for _, s := range history.Previous {
		previous[s] = true
	}
	return previous
}

func relayUpgradeStatus(report wire.RuntimeReport) (status, target string) {
	if !wire.SupportedPlatform(report.GOOS, report.GOARCH) || report.SHA256 == "" {
		return "unknown", ""
	}
	path, err := cliReleaseBinaryPath(report.GOOS, report.GOARCH)
	if err != nil {
		return "unknown", ""
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return "unknown", ""
	}
	historyPath := path + ".relay-history.json"
	history, _ := os.Stat(historyPath)
	key := report.GOOS + "/" + report.GOARCH
	relayReleases.Lock()
	defer relayReleases.Unlock()
	cached := relayReleases.byPlatform[key]
	changed := !sameReleaseFile(cached.binary, info)
	if changed {
		f, err := os.Open(path)
		if err != nil {
			return "unknown", ""
		}
		defer f.Close()
		// Stat the same open descriptor used for hashing across atomic publication.
		info, err = f.Stat()
		if err != nil {
			return "unknown", ""
		}
		h := sha256.New()
		if _, err := io.Copy(h, f); err != nil {
			return "unknown", ""
		}
		cached.binary = info
		cached.sum = hex.EncodeToString(h.Sum(nil))
	}
	if changed || !sameReleaseFile(cached.history, history) {
		cached.history = history
		cached.previous = nil
		if history != nil {
			cached.previous = previousRelayDigests(historyPath, cached.sum)
		}
		relayReleases.byPlatform[key] = cached
	}
	if report.SHA256 == cached.sum {
		return "current", version
	}
	if cached.previous[report.SHA256] {
		return "outdated", version
	}
	return "unknown", version
}

func relayUpgradeArchive(goos, goarch string) ([]byte, string, string, error) {
	packed, err := loadServerCLIRelease(goos, goarch)
	if err != nil {
		return nil, "", "", err
	}
	return packed.archive, packed.release.SHA256, packed.release.Version, nil
}
