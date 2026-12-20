package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/multica-ai/multica/server/internal/cli"
)

func TestUpdateFromSelfHostReportsServerWithoutCLI(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(srv.Close)

	err := updateFromSelfHost(srv.URL, "mul_test")
	if !errors.Is(err, cli.ErrServerPublishesNoCLI) {
		t.Fatalf("updateFromSelfHost error = %v, want errNoCLIPlaceholder", err)
	}
}

func TestUpdateFromSelfHostRefusesUnstampedServerCLI(t *testing.T) {
	var archiveRequests atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/archive") {
			archiveRequests.Add(1)
			http.Error(w, "unexpected", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"version":"0.0.0","commit":"unknown"}`))
	}))
	t.Cleanup(srv.Close)

	origCommit := commit
	commit = "unknown"
	t.Cleanup(func() { commit = origCommit })

	err := updateFromSelfHost(srv.URL, "mul_test")
	if err == nil {
		t.Fatal("updateFromSelfHost reported success for a server CLI without a commit")
	}
	if errors.Is(err, cli.ErrServerPublishesNoCLI) {
		t.Fatalf("updateFromSelfHost error = %v, want a different error than a missing CLI", err)
	}
	if n := archiveRequests.Load(); n != 0 {
		t.Fatalf("downloaded the archive %d time(s) for an unstampable build", n)
	}
}
