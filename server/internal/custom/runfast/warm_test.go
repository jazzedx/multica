package runfast

import "testing"

func TestWarmReuseMatrix(t *testing.T) {
	tests := []struct {
		name           string
		envReused      bool
		resumedSession bool
		freshRetry     bool
		want           string
	}{
		{name: "fresh retry overrides everything", envReused: true, resumedSession: true, freshRetry: true, want: WarmReuseFallbackFresh},
		{name: "fresh retry alone", freshRetry: true, want: WarmReuseFallbackFresh},
		{name: "env and session reused", envReused: true, resumedSession: true, want: WarmReuseReusedSessionWorkdir},
		{name: "env reused only", envReused: true, want: WarmReuseReusedWorkdir},
		{name: "session resumed only", resumedSession: true, want: WarmReuseReusedSession},
		{name: "cold", want: WarmReuseCold},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := WarmReuse(tt.envReused, tt.resumedSession, tt.freshRetry); got != tt.want {
				t.Fatalf("WarmReuse(%v, %v, %v) = %q, want %q", tt.envReused, tt.resumedSession, tt.freshRetry, got, tt.want)
			}
		})
	}
}

func TestIsValidWarmReuse(t *testing.T) {
	for _, value := range []string{
		WarmReuseFallbackFresh,
		WarmReuseReusedSessionWorkdir,
		WarmReuseReusedWorkdir,
		WarmReuseReusedSession,
		WarmReuseCold,
	} {
		if !IsValidWarmReuse(value) {
			t.Fatalf("IsValidWarmReuse(%q) = false, want true", value)
		}
	}
	for _, value := range []string{"", "warm", "reused_worktree", "COLD"} {
		if IsValidWarmReuse(value) {
			t.Fatalf("IsValidWarmReuse(%q) = true, want false", value)
		}
	}
}
