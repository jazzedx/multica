package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/spf13/cobra"
)

func newIssueExportTestCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "export"}
	cmd.Flags().String("format", "markdown", "")
	cmd.Flags().StringP("output-file", "o", "", "")
	return cmd
}

func TestIssueExportCommandWritesStdout(t *testing.T) {
	isolateIssueContextTestEnv(t)

	body := "# VTX-411 context\n"
	var gotPath, gotQuery string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotQuery = r.URL.RawQuery
		if r.Method != http.MethodGet {
			t.Errorf("method = %s, want GET", r.Method)
		}
		w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
		_, _ = w.Write([]byte(body))
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	cmd := newIssueExportTestCmd()
	cmd.RunE = runIssueExport
	cmd.SetArgs([]string{"MUL-123"})
	out, err := captureStdout(t, func() error { return cmd.Execute() })
	if err != nil {
		t.Fatalf("execute: %v", err)
	}
	if gotPath != "/api/issues/MUL-123/context/export" {
		t.Fatalf("path = %q", gotPath)
	}
	if gotQuery != "format=markdown" {
		t.Fatalf("query = %q", gotQuery)
	}
	if out != body {
		t.Fatalf("stdout = %q, want %q", out, body)
	}
}

func TestIssueExportCommandWritesFile(t *testing.T) {
	isolateIssueContextTestEnv(t)

	body := "# VTX-411 context\n"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(body))
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	dest := filepath.Join(t.TempDir(), "nested", "VTX-411-context.md")
	cmd := newIssueExportTestCmd()
	cmd.RunE = runIssueExport
	cmd.SetArgs([]string{"MUL-123", "-o", dest})
	out, err := captureStdout(t, func() error { return cmd.Execute() })
	if err != nil {
		t.Fatalf("execute: %v", err)
	}
	if out != "" {
		t.Fatalf("stdout = %q, want empty when writing a file", out)
	}
	data, err := os.ReadFile(dest)
	if err != nil {
		t.Fatalf("read export file: %v", err)
	}
	if string(data) != body {
		t.Fatalf("file content = %q, want %q", data, body)
	}
}

func TestIssueExportCommandRejectsBadFormat(t *testing.T) {
	isolateIssueContextTestEnv(t)
	called := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		http.NotFound(w, r)
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	cmd := newIssueExportTestCmd()
	cmd.RunE = runIssueExport
	cmd.SetArgs([]string{"MUL-123", "--format", "json"})
	err := cmd.Execute()
	if err == nil || !strings.Contains(err.Error(), "markdown") {
		t.Fatalf("err = %v, want format error", err)
	}
	if called {
		t.Fatal("request was sent for an unsupported format")
	}
}
