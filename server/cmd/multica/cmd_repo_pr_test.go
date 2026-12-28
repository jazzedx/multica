package main

import (
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/cli"
)

func TestRepoPRErrorShowsServerReason(t *testing.T) {
	refused := &cli.HTTPError{StatusCode: 403, Body: `{"error":"active workspace task required"}`}
	if got := cli.FormatError(repoPRError(refused), false); !strings.Contains(got, "active workspace task required") {
		t.Fatalf("403 message = %q", got)
	}
	scoped := &cli.HTTPError{StatusCode: 403, Body: `{"error":"repository is not in this task's project"}`}
	if got := cli.FormatError(repoPRError(scoped), false); !strings.Contains(got, "repository is not in this task's project") {
		t.Fatalf("scoped message = %q", got)
	}
	signIn := &cli.HTTPError{StatusCode: 401, Body: `{"error":"invalid token"}`}
	if got := cli.FormatError(repoPRError(signIn), false); strings.Contains(got, "invalid token") {
		t.Fatalf("401 should keep the sign-in guidance, got %q", got)
	}
}
