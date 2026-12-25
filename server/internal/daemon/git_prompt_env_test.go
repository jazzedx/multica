package daemon

import "testing"

func TestDisableInteractiveGitCredentials(t *testing.T) {
	// An agent's custom_env must not be able to leave a task's git able to open
	// a credential dialog: runTask applies this after custom_env is layered.
	env := map[string]string{
		"GIT_TERMINAL_PROMPT": "1",
		"GCM_INTERACTIVE":     "always",
		"PATH":                "/usr/bin",
	}
	disableInteractiveGitCredentials(env)
	if got := env["GIT_TERMINAL_PROMPT"]; got != "0" {
		t.Fatalf("GIT_TERMINAL_PROMPT = %q, want %q", got, "0")
	}
	if got := env["GCM_INTERACTIVE"]; got != "never" {
		t.Fatalf("GCM_INTERACTIVE = %q, want %q", got, "never")
	}
	if got := env["PATH"]; got != "/usr/bin" {
		t.Fatalf("PATH = %q, want it untouched", got)
	}
}
