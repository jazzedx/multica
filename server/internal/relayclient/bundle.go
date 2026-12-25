//go:build linux || windows

package relayclient

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/multica-ai/multica/server/internal/daemon/poisson"
)

// adapterBundle writes the embedded MCP adapter bundle into the private relay
// directory, keyed by content, and returns its path. Older copies are removed.
func adapterBundle(relayDir string) (string, error) {
	files := map[string][]byte{}
	sum := sha256.New()
	err := fs.WalkDir(poisson.Bundle, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := poisson.Bundle.ReadFile(name)
		if err != nil {
			return err
		}
		files[name] = data
		sum.Write([]byte(name))
		sum.Write([]byte{0})
		sum.Write(data)
		return nil
	})
	if err != nil || len(files) == 0 {
		return "", errors.New("embedded adapter bundle unavailable")
	}
	name := "adapters-" + hex.EncodeToString(sum.Sum(nil))[:16]
	root := filepath.Join(relayDir, name)
	if bundleMatches(root, files) {
		return root, nil
	}
	_ = os.RemoveAll(root)
	tmp, err := os.MkdirTemp(relayDir, ".adapters-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	for file, data := range files {
		target := filepath.Join(tmp, filepath.FromSlash(file))
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			return "", err
		}
		if err := os.WriteFile(target, data, 0o600); err != nil {
			return "", err
		}
	}
	if err := os.Rename(tmp, root); err != nil && !bundleMatches(root, files) {
		return "", err
	}
	if entries, err := os.ReadDir(relayDir); err == nil {
		for _, e := range entries {
			if e.IsDir() && e.Name() != name && strings.HasPrefix(e.Name(), "adapters-") {
				_ = os.RemoveAll(filepath.Join(relayDir, e.Name()))
			}
		}
	}
	return root, nil
}

func bundleMatches(root string, files map[string][]byte) bool {
	for file, data := range files {
		got, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(file)))
		if err != nil || !bytes.Equal(got, data) {
			return false
		}
	}
	return true
}

func defaultPython() (string, error) {
	names := []string{"python3", "python"}
	if runtime.GOOS == "windows" {
		names = []string{"python", "py"}
	}
	for _, n := range names {
		if p, err := exec.LookPath(n); err == nil {
			if abs, err := filepath.Abs(p); err == nil {
				return abs, nil
			}
		}
	}
	return "", errors.New("no python found on PATH for the MCP adapters; set python in resources.json")
}
