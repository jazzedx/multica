package execenv

import (
	"os/exec"
	"strings"
	"testing"
)

func TestFoldGitConfigEnvSurvivesDroppedKeyNames(t *testing.T) {
	git, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git not installed")
	}
	repo := "https://public.example.test/api/relay/git/task/conn/a/b.git"
	env := map[string]string{
		"GIT_CONFIG_COUNT":      "3",
		"GIT_CONFIG_KEY_1":      "http." + repo + ".extraHeader",
		"GIT_CONFIG_VALUE_1":    "Authorization: Bearer fixture",
		"GIT_CONFIG_KEY_2":      "user.name",
		"GIT_CONFIG_VALUE_2":    "O'Brien",
		"GIT_CONFIG_PARAMETERS": "'core.abbrev'='12'",
	}
	inherited := []string{"GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=init.defaultBranch", "GIT_CONFIG_VALUE_0=main", "HOME=" + t.TempDir()}
	FoldGitConfigEnv(env, inherited)
	for key := range env {
		if strings.Contains(key, "KEY") {
			t.Fatalf("%s left for an agent shell to drop", key)
		}
	}
	if env["GIT_CONFIG_COUNT"] != "0" {
		t.Fatalf("inherited count not neutralized: %q", env["GIT_CONFIG_COUNT"])
	}

	// An agent shell that strips every *KEY* name still hands git a complete config.
	var child []string
	for _, entry := range inherited {
		if !strings.Contains(strings.SplitN(entry, "=", 2)[0], "KEY") {
			child = append(child, entry)
		}
	}
	for key, value := range env {
		child = append(child, key+"="+value)
	}
	for name, want := range map[string]string{
		"http." + repo + ".extraheader": "Authorization: Bearer fixture",
		"init.defaultbranch":            "main",
		"user.name":                     "O'Brien",
		"core.abbrev":                   "12",
	} {
		cmd := exec.Command(git, "config", "--get", name)
		cmd.Env = child
		out, err := cmd.CombinedOutput()
		if err != nil || strings.TrimSpace(string(out)) != want {
			t.Fatalf("git config %s = %q, %v; want %q", name, out, err, want)
		}
	}
}

func TestFoldGitConfigEnvLeavesMalformedConfigForGit(t *testing.T) {
	env := map[string]string{"GIT_CONFIG_COUNT": "2", "GIT_CONFIG_KEY_0": "a.b", "GIT_CONFIG_VALUE_0": "c"}
	FoldGitConfigEnv(env, nil)
	if env["GIT_CONFIG_COUNT"] != "2" || env["GIT_CONFIG_KEY_0"] != "a.b" || env["GIT_CONFIG_PARAMETERS"] != "" {
		t.Fatalf("malformed config rewritten: %v", env)
	}
	none := map[string]string{"PATH": "/bin"}
	FoldGitConfigEnv(none, nil)
	if len(none) != 1 {
		t.Fatalf("env without git config changed: %v", none)
	}
}
