//go:build linux || windows

package relayclient

import (
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"runtime"

	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func runningReport(version string) string {
	if version == "" || !relayprotocol.SupportedPlatform(runtime.GOOS, runtime.GOARCH) {
		return ""
	}
	path, err := os.Executable()
	if runtime.GOOS == "linux" {
		// The installed pathname can already point to the next build before restart.
		path = "/proc/self/exe"
	} else if err != nil {
		return ""
	}
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, f); err != nil {
		return ""
	}
	value := fmt.Sprintf("%s/%s %s %x", runtime.GOOS, runtime.GOARCH, version, hash.Sum(nil))
	if relayprotocol.ParseRuntimeReport(value).Version == "" {
		return ""
	}
	return value
}
