package gitenv

import (
	"os/exec"
	"strings"
	"testing"
)

func TestSanitizedEnvRepairsBrokenCountedConfig(t *testing.T) {
	env := []string{
		"PATH=/bin",
		"GIT_CONFIG_COUNT=3",
		"GIT_CONFIG_KEY_0=",
		"GIT_CONFIG_VALUE_0=x",
		"GIT_CONFIG_KEY_1=user.name",
		"GIT_CONFIG_VALUE_1=Agent",
		"GIT_CONFIG_KEY_2=missing.value",
	}
	got := SanitizedEnv(env)
	joined := strings.Join(got, "\n")
	if !strings.Contains(joined, "GIT_CONFIG_COUNT=1") {
		t.Fatalf("expected one surviving entry, got:\n%s", joined)
	}
	if !strings.Contains(joined, "GIT_CONFIG_KEY_0=user.name") || !strings.Contains(joined, "GIT_CONFIG_VALUE_0=Agent") {
		t.Fatalf("valid entry lost or not renumbered:\n%s", joined)
	}
	for _, bad := range []string{"GIT_CONFIG_KEY_0=\n", "GIT_CONFIG_KEY_1=", "missing.value"} {
		if strings.Contains(joined+"\n", bad) {
			t.Fatalf("malformed entry kept (%q):\n%s", bad, joined)
		}
	}
	if !strings.Contains(joined, "PATH=/bin") {
		t.Fatalf("unrelated entry lost:\n%s", joined)
	}
}

func TestSanitizeParametersDropsEmptyKey(t *testing.T) {
	cases := map[string]string{
		"'credential.https://host.helper'='' 'http.https://host/r.git.extraHeader'='Authorization: Bearer t'": "'credential.https://host.helper'='' 'http.https://host/r.git.extraHeader'='Authorization: Bearer t'",
		"''='x' 'user.name'='Agent'": "'user.name'='Agent'",
		"'user.name'='O'\\''Brien'":  "'user.name'='O'\\''Brien'",
		"":                           "",
		"garbage":                    "",
	}
	for in, want := range cases {
		if got := SanitizeParameters(in); got != want {
			t.Errorf("SanitizeParameters(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestResolveCountedMergesOverridesAndInherited(t *testing.T) {
	inherited := []string{
		"GIT_CONFIG_COUNT=2",
		"GIT_CONFIG_KEY_0=init.defaultBranch",
		"GIT_CONFIG_VALUE_0=main",
		"GIT_CONFIG_KEY_1=user.name",
		"GIT_CONFIG_VALUE_1=Host",
	}
	overrides := map[string]string{"GIT_CONFIG_COUNT": "2", "GIT_CONFIG_KEY_1": "user.email", "GIT_CONFIG_VALUE_1": "a@example.test"}
	pairs := ResolveCounted(overrides, inherited)
	if len(pairs) != 2 {
		t.Fatalf("pairs = %v, want 2", pairs)
	}
	if pairs[0].Key != "init.defaultBranch" || pairs[1].Key != "user.email" || pairs[1].Value != "a@example.test" {
		t.Fatalf("unexpected merged pairs: %v", pairs)
	}
}

func TestSanitizedEnvIsUsableByGit(t *testing.T) {
	git, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git not installed")
	}
	env := SanitizedEnv([]string{
		"GIT_CONFIG_COUNT=2",
		"GIT_CONFIG_KEY_0=",
		"GIT_CONFIG_VALUE_0=x",
		"GIT_CONFIG_KEY_1=user.name",
		"GIT_CONFIG_VALUE_1=Agent",
		"GIT_CONFIG_PARAMETERS=''='x' 'core.abbrev'='12'",
		"GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_CONFIG_NOSYSTEM=1",
	})
	cmd := exec.Command(git, "config", "--get", "user.name")
	cmd.Env = env
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git config failed: %v: %s", err, out)
	}
	if strings.TrimSpace(string(out)) != "Agent" {
		t.Fatalf("user.name = %q, want Agent", out)
	}
}
