package execenv

import (
	"strings"
	"testing"
)

// TestGitPromptSuppressedEnv checks the environment handed to git in the
// local-worktree helpers: inherited values must not be able to leave an
// interactive credential prompt enabled (VTX-108).
func TestGitPromptSuppressedEnv(t *testing.T) {
	t.Setenv("GCM_INTERACTIVE", "always")
	t.Setenv("GIT_TERMINAL_PROMPT", "1")
	env := gitPromptSuppressedEnv([]string{"GIT_INDEX_FILE=/tmp/index"})
	last := map[string]string{}
	for _, entry := range env {
		if k, v, ok := strings.Cut(entry, "="); ok {
			last[k] = v
		}
	}
	if last["GIT_TERMINAL_PROMPT"] != "0" {
		t.Fatalf("GIT_TERMINAL_PROMPT = %q, want 0", last["GIT_TERMINAL_PROMPT"])
	}
	if last["GCM_INTERACTIVE"] != "never" {
		t.Fatalf("GCM_INTERACTIVE = %q, want never", last["GCM_INTERACTIVE"])
	}
	if last["GIT_INDEX_FILE"] != "/tmp/index" {
		t.Fatalf("extra environment lost: %q", last["GIT_INDEX_FILE"])
	}
}
