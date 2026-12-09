package daemon

import (
	"os"
	"path/filepath"
	"testing"

	"gopkg.in/yaml.v3"
)

func TestWriteDshSandboxPatchGrantsPhysicalRepoCache(t *testing.T) {
	base := t.TempDir()
	physicalRoot := filepath.Join(base, "physical")
	if err := os.MkdirAll(physicalRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	linkedRoot := filepath.Join(base, "workspaces")
	if err := os.Symlink(physicalRoot, linkedRoot); err != nil {
		t.Skipf("symlink: %v", err)
	}
	taskRoot := t.TempDir()

	path, err := writeDshSandboxPatch(taskRoot, filepath.Join(linkedRoot, ".repos", "ws-1"))
	if err != nil {
		t.Fatal(err)
	}
	if path != filepath.Join(taskRoot, dshSandboxPatchName) {
		t.Fatalf("patch path = %q", path)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("patch mode = %v", info.Mode().Perm())
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var rows []struct {
		ID     string `yaml:"id"`
		Config struct {
			Mode                    yaml.Node `yaml:"mode"`
			WorkspaceRoot           yaml.Node `yaml:"workspaceRoot"`
			AdditionalWritableRoots []string  `yaml:"additionalWritableRoots"`
		} `yaml:"config"`
	}
	if err := yaml.Unmarshal(raw, &rows); err != nil {
		t.Fatalf("patch is not YAML: %v\n%s", err, raw)
	}
	if len(rows) != 1 || rows[0].ID != "sandbox-policy" {
		t.Fatalf("rows = %#v", rows)
	}
	cfg := rows[0].Config
	if cfg.Mode.Tag != "!!js" || cfg.WorkspaceRoot.Tag != "!!js" {
		t.Fatalf("base defaults not restated: mode=%q root=%q", cfg.Mode.Tag, cfg.WorkspaceRoot.Tag)
	}
	resolvedRoot, err := filepath.EvalSymlinks(physicalRoot)
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(resolvedRoot, ".repos", "ws-1")
	if len(cfg.AdditionalWritableRoots) != 1 || cfg.AdditionalWritableRoots[0] != want {
		t.Fatalf("writable roots = %#v, want [%q]", cfg.AdditionalWritableRoots, want)
	}
	if st, err := os.Stat(want); err != nil || !st.IsDir() {
		t.Fatalf("repo cache dir not created: %v", err)
	}
}
