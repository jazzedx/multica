package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/spf13/cobra"
)

func newIssueContextTestCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "context"}
	cmd.Flags().String("output", "json", "")
	cmd.Flags().String("fields", "", "")
	cmd.Flags().Int("comment-limit", 20, "")
	return cmd
}

func isolateIssueContextTestEnv(t *testing.T) {
	t.Helper()
	t.Chdir(t.TempDir())
	t.Setenv("MULTICA_AGENT_ID", "")
	t.Setenv("MULTICA_TASK_ID", "")
	t.Setenv("MULTICA_DAEMON_PORT", "")
}

func TestIssueContextCommandDefaultAndFlags(t *testing.T) {
	isolateIssueContextTestEnv(t)

	var gotPath, gotQuery string
	payload := map[string]any{
		"issue": map[string]any{
			"id": "issue-1", "identifier": "MUL-117", "title": "context test",
			"status": "todo", "priority": "high", "description": "desc",
			"description_truncated": false,
		},
		"comments": map[string]any{
			"roots": []any{map[string]any{
				"id": "c1", "pinned": true, "excerpt": "hello", "excerpt_truncated": false,
			}},
			"limit": 20, "has_more": false, "budget_truncated": false,
		},
		"generated_at": "2026-12-18T00:00:00Z",
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotQuery = r.URL.RawQuery
		if r.Method != http.MethodGet {
			t.Errorf("method = %s, want GET", r.Method)
		}
		if r.Header.Get("X-Workspace-ID") != "ws-1" {
			t.Errorf("X-Workspace-ID = %q, want ws-1", r.Header.Get("X-Workspace-ID"))
		}
		_ = json.NewEncoder(w).Encode(payload)
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	cmd := newIssueContextTestCmd()
	cmd.RunE = runIssueContext
	cmd.SetArgs([]string{"MUL-117"})
	out, err := captureStdout(t, func() error { return cmd.Execute() })
	if err != nil {
		t.Fatalf("execute: %v", err)
	}
	if gotPath != "/api/issues/MUL-117/context" {
		t.Fatalf("path = %q", gotPath)
	}
	if gotQuery != "comment_limit=20" {
		t.Fatalf("query = %q, want comment_limit=20", gotQuery)
	}
	var decoded map[string]any
	if err := json.Unmarshal([]byte(out), &decoded); err != nil {
		t.Fatalf("decode output: %v (output %q)", err, out)
	}
	if decoded["generated_at"] != "2026-12-18T00:00:00Z" {
		t.Fatalf("decoded = %v", decoded)
	}

	cmd = newIssueContextTestCmd()
	cmd.RunE = runIssueContext
	cmd.SetArgs([]string{"MUL-117", "--fields", "workflow,issue", "--comment-limit", "5"})
	if _, err := captureStdout(t, func() error { return cmd.Execute() }); err != nil {
		t.Fatalf("execute with flags: %v", err)
	}
	if gotQuery != "comment_limit=5&fields=issue%2Cworkflow" {
		t.Fatalf("query = %q, want canonical fields and limit", gotQuery)
	}

	cmd = newIssueContextTestCmd()
	cmd.RunE = runIssueContext
	cmd.SetArgs([]string{"MUL-117", "--output", "table"})
	tableOut, err := captureStdout(t, func() error { return cmd.Execute() })
	if err != nil {
		t.Fatalf("execute table: %v", err)
	}
	if !strings.Contains(tableOut, "MUL-117") || !strings.Contains(tableOut, "hello") {
		t.Fatalf("table output missing issue/comment data: %q", tableOut)
	}
}

func TestIssueContextCommandRejectsBadParams(t *testing.T) {
	isolateIssueContextTestEnv(t)

	called := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		http.NotFound(w, r)
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	cases := []struct {
		name    string
		args    []string
		wantErr string
	}{
		{name: "empty issue", args: []string{"  "}, wantErr: "issue 标识不能为空"},
		{name: "bad fields", args: []string{"MUL-117", "--fields", "issue,,comments"}, wantErr: "--fields"},
		{name: "unknown field", args: []string{"MUL-117", "--fields", "bogus"}, wantErr: "--fields"},
		{name: "limit zero", args: []string{"MUL-117", "--comment-limit", "0"}, wantErr: "--comment-limit"},
		{name: "limit too high", args: []string{"MUL-117", "--comment-limit", "101"}, wantErr: "--comment-limit"},
		{name: "bad output", args: []string{"MUL-117", "--output", "yaml"}, wantErr: "输出格式"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			called = false
			cmd := newIssueContextTestCmd()
			cmd.RunE = runIssueContext
			cmd.SetArgs(tc.args)
			_, err := captureStdout(t, func() error { return cmd.Execute() })
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("error = %v, want substring %q", err, tc.wantErr)
			}
			if called {
				t.Fatal("invalid parameters must not call the API")
			}
		})
	}
}

func TestIssueContextCommandSurfacesAPIError(t *testing.T) {
	isolateIssueContextTestEnv(t)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":"issue not found"}`))
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	cmd := newIssueContextTestCmd()
	cmd.RunE = runIssueContext
	cmd.SetArgs([]string{"MUL-404"})
	_, err := captureStdout(t, func() error { return cmd.Execute() })
	if err == nil || !strings.Contains(err.Error(), "获取 issue 上下文失败") {
		t.Fatalf("error = %v, want chinese API error prefix", err)
	}
}
