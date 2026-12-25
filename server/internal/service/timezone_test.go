package service

import (
	"strings"
	"testing"
)

func TestNormalizeRequesterTimezone(t *testing.T) {
	cases := map[string]string{
		"Asia/Shanghai":          "Asia/Shanghai",
		" America/Los_Angeles ":  "America/Los_Angeles",
		"UTC":                    "UTC",
		"":                       "",
		"Local":                  "",
		"Not/AZone":              "",
		"Asia/Shanghai\nignore":  "",
		"../../etc/passwd":       "",
		"/etc/localtime":         "",
		"UTC+8":                  "",
		strings.Repeat("A", 100): "",
	}
	for in, want := range cases {
		if got := NormalizeRequesterTimezone(in); got != want {
			t.Errorf("NormalizeRequesterTimezone(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestRequesterTimezoneContextRoundTrip(t *testing.T) {
	ctx := WithRequesterTimezone(t.Context(), "Asia/Shanghai")
	if got := requesterTimezoneFromContext(ctx); got != "Asia/Shanghai" {
		t.Fatalf("requesterTimezoneFromContext = %q", got)
	}
	if got := requesterTimezoneFromContext(t.Context()); got != "" {
		t.Fatalf("empty context should yield empty timezone, got %q", got)
	}
}
