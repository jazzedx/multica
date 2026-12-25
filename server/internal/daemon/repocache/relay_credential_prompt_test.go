package repocache

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const (
	relayTaskID       = "01a27d84-0871-7ea7-890e-fcc86850b696"
	relayConnectionID = "8e4a2f5a-64fa-4277-bac4-147bb097660a"
	relayOrigin       = "https://relay.example.test"
)

func relayTestURL(host string) string {
	return host + "/api/relay/git/" + relayTaskID + "/" + relayConnectionID + "/team/repo.git"
}

// assertCredentialHelperReset checks that the checkout resets the credential
// helper list for origin, so no configured helper can raise a prompt there.
func assertCredentialHelperReset(t *testing.T, checkoutPath, origin string) {
	t.Helper()
	key := "credential." + origin + ".helper"
	out, err := runGitCombinedOutputContext(context.Background(), "-C", checkoutPath, "config", "--local", "--get", key)
	if err != nil {
		t.Fatalf("checkout does not reset %s: %v", key, err)
	}
	if got := strings.TrimSpace(string(out)); got != "" {
		t.Fatalf("%s = %q, want an empty value", key, got)
	}
}

func TestCreateWorktreeSuppressesRelayCredentialPrompts(t *testing.T) {
	t.Parallel()
	relayURL := relayTestURL(relayOrigin)
	for _, tc := range []struct {
		name     string
		isolated bool
	}{
		{name: "shared worktree"},
		{name: "isolated checkout", isolated: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			sourceRepo := createTestRepo(t)
			cache := New(t.TempDir(), testLogger())
			if err := cache.Sync("ws-1", []RepoInfo{{URL: sourceRepo}}); err != nil {
				t.Fatalf("sync failed: %v", err)
			}
			// The relay URL names the same repository, so seed its cache from the
			// synced copy: the checkout under test has to be the one a relay task
			// receives, with the relay URL as its origin.
			if err := os.Rename(cache.BarePath("ws-1", sourceRepo), cache.BarePath("ws-1", relayURL)); err != nil {
				t.Fatalf("seed relay cache: %v", err)
			}
			result, err := cache.CreateWorktree(WorktreeParams{
				WorkspaceID:         "ws-1",
				RepoURL:             relayURL,
				WorkDir:             t.TempDir(),
				AgentName:           "Dev",
				TaskID:              relayTaskID,
				IsolatedGitMetadata: tc.isolated,
			})
			if err != nil {
				t.Fatalf("CreateWorktree failed: %v", err)
			}
			assertCredentialHelperReset(t, result.Path, relayOrigin)
		})
	}
}

func TestCreateWorktreeLeavesDirectRepoCredentialPromptsAlone(t *testing.T) {
	t.Parallel()
	sourceRepo := createTestRepo(t)
	cache := New(t.TempDir(), testLogger())
	if err := cache.Sync("ws-1", []RepoInfo{{URL: sourceRepo}}); err != nil {
		t.Fatalf("sync failed: %v", err)
	}
	result, err := cache.CreateWorktree(WorktreeParams{
		WorkspaceID: "ws-1",
		RepoURL:     sourceRepo,
		WorkDir:     t.TempDir(),
		AgentName:   "Dev",
		TaskID:      relayTaskID,
	})
	if err != nil {
		t.Fatalf("CreateWorktree failed: %v", err)
	}
	// A repository that is not a relay URL must keep the machine's credential
	// helpers: those are the only way its user can authenticate.
	if out, err := runGitCombinedOutputContext(context.Background(), "-C", result.Path, "config", "--local", "--get-regexp", `^credential\.`); err == nil {
		t.Fatalf("direct checkout carries credential overrides:\n%s", out)
	}
}

// TestRelayCheckoutNeverInvokesTheConfiguredHelper is the behavior the fix
// exists for: a git command in a relay checkout that reaches the relay without
// the task header gets 401, and the machine's GUI helper must not be started by
// it. Not parallel: it points GIT_CONFIG_GLOBAL at a throwaway config.
func TestRelayCheckoutNeverInvokesTheConfiguredHelper(t *testing.T) {
	clearGitConfigEnv(t)
	dir := t.TempDir()
	if out, err := exec.Command("git", "init", dir).CombinedOutput(); err != nil {
		t.Skipf("git init failed: %s: %v", out, err)
	}
	marker := filepath.Join(t.TempDir(), "helper-invoked")
	helper := filepath.Join(t.TempDir(), "helper.sh")
	if err := os.WriteFile(helper, []byte("#!/bin/sh\n: > "+filepath.ToSlash(marker)+"\nexit 0\n"), 0o700); err != nil {
		t.Fatalf("write helper: %v", err)
	}
	globalConfig := filepath.Join(t.TempDir(), "gitconfig")
	if err := os.WriteFile(globalConfig, []byte("[credential]\n\thelper = "+helper+"\n"), 0o600); err != nil {
		t.Fatalf("write global config: %v", err)
	}

	fill := func(checkout string) {
		t.Helper()
		cmd := exec.Command("git", "-C", checkout, "credential", "fill")
		cmd.Env = append(os.Environ(),
			"GIT_CONFIG_GLOBAL="+globalConfig,
			"GIT_CONFIG_NOSYSTEM=1",
			"GIT_TERMINAL_PROMPT=0",
		)
		cmd.Stdin = strings.NewReader("protocol=https\nhost=relay.example.test\n\n")
		// No credential is available, so git exits non-zero; the helper is what
		// is under test.
		_ = cmd.Run()
	}

	// Control: without the reset the machine helper runs, so the assertion below
	// can tell "not invoked" apart from "the experiment does not work".
	fill(dir)
	if _, err := os.Stat(marker); err != nil {
		t.Fatalf("control run did not invoke the configured helper: %v", err)
	}
	_ = os.Remove(marker)

	cache := New(t.TempDir(), testLogger())
	if err := cache.suppressRelayCredentialPromptsContext(context.Background(), dir, relayTestURL(relayOrigin)); err != nil {
		t.Fatalf("suppress relay credential prompts: %v", err)
	}
	fill(dir)
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("relay checkout still invoked the configured credential helper")
	}

	// Other hosts keep their helpers, so the reset is scoped to the relay.
	cmd := exec.Command("git", "-C", dir, "credential", "fill")
	cmd.Env = append(os.Environ(),
		"GIT_CONFIG_GLOBAL="+globalConfig,
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_TERMINAL_PROMPT=0",
	)
	cmd.Stdin = strings.NewReader("protocol=https\nhost=other.example.test\n\n")
	_ = cmd.Run()
	if _, err := os.Stat(marker); err != nil {
		t.Fatalf("unrelated host lost its credential helper: %v", err)
	}
}

// TestSyncSuppressesRelayCredentialPromptsInBareCache covers checkouts that
// already existed before this build: every worktree of a repository shares its
// bare cache's config, so the reset written on sync reaches them without the
// worktree being recreated (VTX-108).
func TestSyncSuppressesRelayCredentialPromptsInBareCache(t *testing.T) {
	t.Parallel()
	sourceRepo := createTestRepo(t)
	relayURL := relayTestURL(relayOrigin)
	cache := New(t.TempDir(), testLogger())
	if err := cache.Sync("ws-1", []RepoInfo{{URL: sourceRepo}}); err != nil {
		t.Fatalf("sync failed: %v", err)
	}
	if err := os.Rename(cache.BarePath("ws-1", sourceRepo), cache.BarePath("ws-1", relayURL)); err != nil {
		t.Fatalf("seed relay cache: %v", err)
	}
	if err := cache.Sync("ws-1", []RepoInfo{{URL: relayURL}}); err != nil {
		t.Fatalf("sync failed: %v", err)
	}
	barePath := cache.Lookup("ws-1", relayURL)
	if barePath == "" {
		t.Fatal("relay repository was not cached")
	}
	key := "credential." + relayOrigin + ".helper"
	out, err := runGitCombinedOutputContext(context.Background(), "-C", barePath, "config", "--get", key)
	if err != nil {
		t.Fatalf("bare cache does not reset %s: %v", key, err)
	}
	if got := strings.TrimSpace(string(out)); got != "" {
		t.Fatalf("%s = %q, want an empty value", key, got)
	}
}

// A broken env-scoped Git config inherited from the daemon's launcher (an
// empty GIT_CONFIG_KEY_0, or a GIT_CONFIG_PARAMETERS entry with an empty key)
// made every relay clone fail with "error: empty config key" before the
// request left the machine. The relay auth entries must still produce an
// environment Git can parse.
func TestRelayGitEnvRepairsMalformedInheritedConfig(t *testing.T) {
	clearGitConfigEnv(t)
	t.Setenv("GIT_CONFIG_COUNT", "1")
	t.Setenv("GIT_CONFIG_KEY_0", "")
	t.Setenv("GIT_CONFIG_VALUE_0", "x")
	t.Setenv("GIT_CONFIG_PARAMETERS", "''='x' 'core.abbrev'='12'")

	relayURL := relayTestURL(relayOrigin)
	env := gitEnvWithAuth(withGitHTTPAuth(context.Background(), relayURL, "Bearer fixture"))
	for name, want := range map[string]string{
		"safe.directory":                    "*",
		"core.abbrev":                       "12",
		"http." + relayURL + ".extraHeader": "Authorization: Bearer fixture",
	} {
		cmd := exec.Command("git", "config", "--get", name)
		cmd.Env = env
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git config --get %s failed: %v: %s", name, err, out)
		}
		if got := strings.TrimSpace(string(out)); got != want {
			t.Fatalf("git config --get %s = %q, want %q", name, got, want)
		}
	}
}
