package unifiedpipeline

import "testing"

func TestDatabaseURLPrefersTheEnvironment(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://from-env")

	if got := databaseURL(); got != "postgres://from-env" {
		t.Errorf("databaseURL() = %q, want the DATABASE_URL value", got)
	}
}

func TestDatabaseURLFallsBackToTheLocalDefault(t *testing.T) {
	t.Setenv("DATABASE_URL", "")

	if got := databaseURL(); got != defaultDatabaseURL {
		t.Errorf("databaseURL() = %q, want %q", got, defaultDatabaseURL)
	}
}
