//go:build !windows

package daemon

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestRelayCacheSharedPackSize(t *testing.T) {
	root := t.TempDir()
	a := filepath.Join(root, reposDirName, "ws", "relay.test.git")
	b := filepath.Join(root, reposDirName, "ws", "run.git")
	for _, p := range []string{a, b} {
		if err := os.MkdirAll(p, 0700); err != nil {
			t.Fatal(err)
		}
	}
	pack := filepath.Join(a, "sample.pack")
	const size = 65536
	if err := os.WriteFile(pack, bytes.Repeat([]byte("x"), size), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(pack, filepath.Join(b, "sample.pack")); err != nil {
		t.Fatal(err)
	}
	if dirSize(root) != size || dirSize(a) != 0 || dirSize(b) != 0 {
		t.Fatal("incorrect quota or eviction estimate")
	}
	info, err := os.Stat(pack)
	if err != nil {
		t.Fatal(err)
	}
	caches, logical, physical := scanRepoCaches(filepath.Join(root, reposDirName), nil)
	if len(caches) != 2 || logical != size || physical != readFilePhysicalMeta(info, pack).allocatedBytes {
		t.Fatalf("incorrect cache totals: %d, %d", logical, physical)
	}
	if err := os.Remove(pack); err != nil {
		t.Fatal(err)
	}
	if dirSize(b) != size {
		t.Fatal("remaining copy no longer counted")
	}
}
