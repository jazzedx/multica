package relayprotocol

import (
	"regexp"
	"strings"
)

// Only the authenticated control handshake carries runtime metadata.
const RuntimeHeader = "X-Multica-Relay-Runtime"

type RuntimeReport struct{ GOOS, GOARCH, Version, SHA256 string }

var runtimeVersion = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,127}$`)
var binaryDigest = regexp.MustCompile(`^[a-f0-9]{64}$`)

func SupportedPlatform(goos, goarch string) bool {
	return (goos == "linux" || goos == "windows") && (goarch == "amd64" || goarch == "arm64")
}

func ParseRuntimeReport(value string) RuntimeReport {
	if len(value) > 216 {
		return RuntimeReport{}
	}
	platform, rest, _ := strings.Cut(value, " ")
	version, digest, _ := strings.Cut(rest, " ")
	goos, goarch, _ := strings.Cut(platform, "/")
	if !SupportedPlatform(goos, goarch) || !runtimeVersion.MatchString(version) || !binaryDigest.MatchString(digest) {
		return RuntimeReport{}
	}
	return RuntimeReport{goos, goarch, version, digest}
}
