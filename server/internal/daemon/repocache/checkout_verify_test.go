package repocache

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestVerifyFullCheckoutDetectsMissingTrackedFile(t *testing.T) {
	t.Parallel()
	source := createTestRepo(t)
	writeFile(t, source, "src/main/resources/META-INF/additional-spring-configuration-metadata.json", "{}\n")
	runGitAuthored(t, source, "add", ".")
	runGitAuthored(t, source, "commit", "-q", "-m", "add deep file")

	cache := New(t.TempDir(), testLogger())
	if err := cache.Sync("ws-1", []RepoInfo{{URL: source}}); err != nil {
		t.Fatalf("sync: %v", err)
	}
	result, err := cache.CreateWorktree(WorktreeParams{
		WorkspaceID: "ws-1",
		RepoURL:     source,
		WorkDir:     t.TempDir(),
		AgentName:   "verify",
		TaskID:      "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
	})
	if err != nil {
		t.Fatalf("CreateWorktree: %v", err)
	}
	missing := filepath.Join(result.Path, "src", "main", "resources", "META-INF", "additional-spring-configuration-metadata.json")
	if err := os.Remove(missing); err != nil {
		t.Fatalf("remove tracked file: %v", err)
	}
	err = verifyFullCheckoutContext(t.Context(), result.Path)
	if err == nil || !strings.Contains(err.Error(), "checkout incomplete") {
		t.Fatalf("verifyFullCheckoutContext = %v, want incomplete error", err)
	}
}

func TestVerifyFullCheckoutIgnoresSparseSkipWorktreePaths(t *testing.T) {
	t.Parallel()
	source := createTestRepo(t)
	writeFile(t, source, "a/keep.txt", "keep\n")
	writeFile(t, source, "b/skip.txt", "skip\n")
	runGitAuthored(t, source, "add", ".")
	runGitAuthored(t, source, "commit", "-q", "-m", "sparse layout")

	cache := New(t.TempDir(), testLogger())
	if err := cache.Sync("ws-1", []RepoInfo{{URL: source}}); err != nil {
		t.Fatalf("sync: %v", err)
	}
	result, err := cache.CreateWorktree(WorktreeParams{
		WorkspaceID: "ws-1",
		RepoURL:     source,
		WorkDir:     t.TempDir(),
		AgentName:   "sparse",
		TaskID:      "b2c3d4e5-f6a7-8901-bcde-f12345678901",
		SparsePaths: []string{"a"},
	})
	if err != nil {
		t.Fatalf("CreateWorktree sparse: %v", err)
	}
	if err := verifyFullCheckoutContext(t.Context(), result.Path); err != nil {
		t.Fatalf("sparse checkout should verify: %v", err)
	}
	if err := os.Remove(filepath.Join(result.Path, "a", "keep.txt")); err != nil {
		t.Fatal(err)
	}
	if err := verifyFullCheckoutContext(t.Context(), result.Path); err == nil {
		t.Fatal("missing materialized file was not detected")
	}
}

func writeFile(t *testing.T, root, rel, content string) {
	t.Helper()
	path := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}
