package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/spf13/cobra"

	"github.com/multica-ai/multica/server/internal/cli"
)

func newFeedbackListTestCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "list"}
	cmd.Flags().String("q", "", "")
	cmd.Flags().String("search-in", "all", "")
	cmd.Flags().String("type", "", "")
	cmd.Flags().String("scene", "", "")
	cmd.Flags().StringSlice("status", nil, "")
	cmd.Flags().String("reporter", "", "")
	cmd.Flags().String("handler", "", "")
	addFeedbackRangeFlags(cmd)
	cmd.Flags().Int("page", 1, "")
	cmd.Flags().Int("page-size", 20, "")
	cmd.Flags().Bool("all", false, "")
	cmd.Flags().String("output", "table", "")
	return cmd
}

func newFeedbackSearchTestCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "search"}
	cmd.Flags().String("type", "", "")
	cmd.Flags().String("scene", "", "")
	cmd.Flags().StringSlice("status", nil, "")
	cmd.Flags().String("reporter", "", "")
	cmd.Flags().String("handler", "", "")
	addFeedbackRangeFlags(cmd)
	cmd.Flags().String("output", "table", "")
	return cmd
}

func newFeedbackCreateTestCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "create"}
	cmd.Flags().String("type", "", "")
	cmd.Flags().String("title", "", "")
	cmd.Flags().String("body", "", "")
	cmd.Flags().String("body-file", "", "")
	cmd.Flags().String("scene", "", "")
	cmd.Flags().StringArray("attach", nil, "")
	cmd.Flags().String("idempotency-key", "", "")
	cmd.Flags().String("output", "table", "")
	return cmd
}

func newFeedbackEditTestCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "edit"}
	cmd.Flags().String("type", "", "")
	cmd.Flags().String("title", "", "")
	cmd.Flags().String("body", "", "")
	cmd.Flags().String("body-file", "", "")
	cmd.Flags().String("scene", "", "")
	cmd.Flags().String("output", "table", "")
	return cmd
}

func newFeedbackTransitionTestCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "transition"}
	cmd.Flags().String("action", "", "")
	cmd.Flags().String("to-status", "", "")
	cmd.Flags().String("note", "", "")
	cmd.Flags().String("handler-type", "", "")
	cmd.Flags().String("handler-id", "", "")
	cmd.Flags().String("issue", "", "")
	cmd.Flags().String("output", "table", "")
	return cmd
}

func feedbackTestItem(displayID string) map[string]any {
	return map[string]any{
		"id":         "00000000-0000-0000-0000-00000000000" + displayID[len(displayID)-1:],
		"display_id": displayID,
		"type_key":   "requirement",
		"title":      "title of " + displayID,
		"scene_key":  "feedback.hub",
		"status":     "pending",
		"created_at": "2026-01-02T03:04:05Z",
		"updated_at": "2026-01-02T03:04:05Z",
		"reporter":   map[string]any{"type": "member", "id": "u-1", "name": "Dana"},
		"handler":    nil,
		"transitions": []any{
			map[string]any{"to_status": "accepted", "action": "accept"},
		},
	}
}

func TestFeedbackSearchFindsMatchOnPageTwo(t *testing.T) {
	var mu sync.Mutex
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/workspaces/ws-1/experience-feedback" {
			t.Errorf("path = %q", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		q := r.URL.Query()
		if q.Get("search_in") != "all" {
			t.Errorf("search_in = %q, want all", q.Get("search_in"))
		}
		if q.Get("page_size") != "50" {
			t.Errorf("page_size = %q, want 50", q.Get("page_size"))
		}
		if q.Get("q") != "共享智能体 运行时" {
			t.Errorf("q = %q", q.Get("q"))
		}
		mu.Lock()
		seen = append(seen, q.Get("page"))
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch q.Get("page") {
		case "1":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"items": []any{feedbackTestItem("VERT-FEAT-1")}, "total": 2, "page": 1, "page_size": 50,
			})
		case "2":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"items": []any{feedbackTestItem("VERT-FEAT-2")}, "total": 2, "page": 2, "page_size": 50,
			})
		default:
			t.Errorf("unexpected page %q", q.Get("page"))
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	cmd := newFeedbackSearchTestCmd()
	_ = cmd.Flags().Set("output", "json")
	out, err := captureStdout(t, func() error { return runFeedbackSearch(cmd, []string{"共享智能体 运行时"}) })
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	var got struct {
		Query    string           `json:"query"`
		Total    int              `json:"total"`
		Complete bool             `json:"complete"`
		Items    []map[string]any `json:"items"`
	}
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("decode output %q: %v", out, err)
	}
	if !got.Complete {
		t.Fatalf("complete = false, want true; output:\n%s", out)
	}
	if got.Total != 2 || len(got.Items) != 2 {
		t.Fatalf("total=%d items=%d, want 2 and 2", got.Total, len(got.Items))
	}
	found := false
	for _, it := range got.Items {
		if it["display_id"] == "VERT-FEAT-2" {
			found = true
		}
	}
	if !found {
		t.Fatalf("page-2 item missing from result: %v", got.Items)
	}
	if len(seen) != 2 {
		t.Fatalf("pages requested = %v, want 1 and 2", seen)
	}
}

func TestFeedbackSearchFailsWhenLaterPageFails(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Query().Get("page") == "1" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"items": []any{feedbackTestItem("VERT-FEAT-1")}, "total": 2, "page": 1, "page_size": 50,
			})
			return
		}
		http.Error(w, `{"error":"boom"}`, http.StatusInternalServerError)
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	cmd := newFeedbackSearchTestCmd()
	_ = cmd.Flags().Set("output", "json")
	out, err := captureStdout(t, func() error { return runFeedbackSearch(cmd, []string{"shared runtime"}) })
	if err == nil {
		t.Fatalf("expected error when page 2 fails, got output:\n%s", out)
	}
	if cli.ExitCodeFor(err) == 0 {
		t.Fatalf("exit code for %v = 0, want non-zero", err)
	}
	if !strings.Contains(err.Error(), "incomplete") {
		t.Fatalf("error should say the result is incomplete: %v", err)
	}
	if strings.TrimSpace(out) != "" {
		t.Fatalf("must not print a successful result on a failed page, got:\n%s", out)
	}
}

func TestFeedbackSearchNotFoundExitCode(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.NotFound(w, r)
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	cmd := newFeedbackSearchTestCmd()
	_, err := captureStdout(t, func() error { return runFeedbackSearch(cmd, []string{"anything"}) })
	if err == nil {
		t.Fatal("expected error on 404")
	}
	if code := cli.ExitCodeFor(err); code != cli.ExitNotFound {
		t.Fatalf("exit code = %d, want %d (%v)", code, cli.ExitNotFound, err)
	}
}

func TestFeedbackCreateSendsIdempotencyKeyBodyFileAttachmentAndReplays(t *testing.T) {
	dir := t.TempDir()
	bodyFile := filepath.Join(dir, "body.md")
	if err := os.WriteFile(bodyFile, []byte("line one\nline two\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	attachFile := filepath.Join(dir, "shot.png")
	if err := os.WriteFile(attachFile, []byte("png-bytes"), 0o600); err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	var uploadCalls, createCalls int
	var gotHeader string
	var gotBody map[string]any
	replayed := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/upload-file":
			mu.Lock()
			uploadCalls++
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id": "att-1", "url": "https://files.example/att-1", "filename": "shot.png",
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/workspaces/ws-1/experience-feedback":
			mu.Lock()
			createCalls++
			calls := createCalls
			gotHeader = r.Header.Get("Idempotency-Key")
			replayed = calls > 1
			mu.Unlock()
			if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
				t.Errorf("decode create body: %v", err)
			}
			status := http.StatusCreated
			if calls > 1 {
				status = http.StatusOK
			}
			w.WriteHeader(status)
			item := feedbackTestItem("VERT-FEAT-12")
			item["body"] = gotBody["body"]
			item["events"] = []any{}
			item["attachments"] = []any{}
			item["replayed"] = replayed
			item["idempotency_key"] = gotHeader
			_ = json.NewEncoder(w).Encode(item)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	run := func() map[string]any {
		cmd := newFeedbackCreateTestCmd()
		_ = cmd.Flags().Set("type", "requirement")
		_ = cmd.Flags().Set("title", "共享智能体运行时")
		_ = cmd.Flags().Set("body-file", bodyFile)
		_ = cmd.Flags().Set("scene", "feedback.hub")
		_ = cmd.Flags().Set("attach", attachFile)
		_ = cmd.Flags().Set("idempotency-key", "key-123")
		_ = cmd.Flags().Set("output", "json")
		out, err := captureStdout(t, func() error { return runFeedbackCreate(cmd, nil) })
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		var resp map[string]any
		if err := json.Unmarshal([]byte(out), &resp); err != nil {
			t.Fatalf("decode output %q: %v", out, err)
		}
		return resp
	}

	first := run()
	if gotHeader != "key-123" {
		t.Fatalf("Idempotency-Key header = %q, want key-123", gotHeader)
	}
	if uploadCalls != 1 {
		t.Fatalf("upload calls = %d, want 1", uploadCalls)
	}
	if gotBody["type_key"] != "requirement" || gotBody["scene_key"] != "feedback.hub" {
		t.Fatalf("create body = %v", gotBody)
	}
	if gotBody["title"] != "共享智能体运行时" {
		t.Fatalf("title = %v", gotBody["title"])
	}
	if gotBody["body"] != "line one\nline two\n" {
		t.Fatalf("body from --body-file = %q", gotBody["body"])
	}
	ids, _ := gotBody["attachment_ids"].([]any)
	if len(ids) != 1 || ids[0] != "att-1" {
		t.Fatalf("attachment_ids = %v, want [att-1]", gotBody["attachment_ids"])
	}
	if first["replayed"] != false {
		t.Fatalf("first create replayed = %v, want false", first["replayed"])
	}
	if first["idempotency_key"] != "key-123" {
		t.Fatalf("first create idempotency_key = %v", first["idempotency_key"])
	}

	second := run()
	if second["replayed"] != true {
		t.Fatalf("replay replayed = %v, want true", second["replayed"])
	}
	if createCalls != 2 {
		t.Fatalf("create calls = %d, want 2", createCalls)
	}
}

func TestFeedbackTransitionPostsActionAndToStatus(t *testing.T) {
	var method, path string
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode body: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		item := feedbackTestItem("VERT-FEAT-12")
		item["status"] = "accepted"
		item["transitions"] = []any{
			map[string]any{"to_status": "in_progress", "action": "start_progress"},
		}
		_ = json.NewEncoder(w).Encode(item)
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	cmd := newFeedbackTransitionTestCmd()
	_ = cmd.Flags().Set("action", "accept")
	_ = cmd.Flags().Set("to-status", "accepted")
	_ = cmd.Flags().Set("note", "picked up")
	out, err := captureStdout(t, func() error { return runFeedbackTransition(cmd, []string{"VERT-FEAT-12"}) })
	if err != nil {
		t.Fatalf("transition: %v", err)
	}
	if method != http.MethodPost || path != "/api/workspaces/ws-1/experience-feedback/VERT-FEAT-12/transitions" {
		t.Fatalf("request = %s %s", method, path)
	}
	if body["action"] != "accept" || body["to_status"] != "accepted" || body["note"] != "picked up" {
		t.Fatalf("transition body = %v", body)
	}
	if !strings.Contains(out, "accepted") || !strings.Contains(out, "start_progress -> in_progress") {
		t.Fatalf("output missing status/transitions:\n%s", out)
	}
}

func TestFeedbackEditMergesFieldsFromPriorGet(t *testing.T) {
	var putBody map[string]any
	var putCalled bool
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path != "/api/workspaces/ws-1/experience-feedback/VERT-FEAT-12" {
			t.Errorf("path = %q", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		switch r.Method {
		case http.MethodGet:
			detail := feedbackTestItem("VERT-FEAT-12")
			detail["title"] = "Original title"
			detail["body"] = "original body text"
			detail["events"] = []any{}
			detail["attachments"] = []any{}
			_ = json.NewEncoder(w).Encode(detail)
		case http.MethodPut:
			mu.Lock()
			putCalled = true
			mu.Unlock()
			if err := json.NewDecoder(r.Body).Decode(&putBody); err != nil {
				t.Errorf("decode put body: %v", err)
			}
			item := feedbackTestItem("VERT-FEAT-12")
			item["title"] = putBody["title"]
			_ = json.NewEncoder(w).Encode(item)
		default:
			t.Errorf("unexpected method %s", r.Method)
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	cmd := newFeedbackEditTestCmd()
	_ = cmd.Flags().Set("title", "New title")
	_ = cmd.Flags().Set("output", "json")
	if _, err := captureStdout(t, func() error { return runFeedbackEdit(cmd, []string{"VERT-FEAT-12"}) }); err != nil {
		t.Fatalf("edit: %v", err)
	}
	if !putCalled {
		t.Fatal("PUT was not called")
	}
	if putBody["title"] != "New title" {
		t.Fatalf("title = %v, want New title", putBody["title"])
	}
	if putBody["body"] != "original body text" {
		t.Fatalf("body = %v, want the preserved original", putBody["body"])
	}
	if putBody["scene_key"] != "feedback.hub" {
		t.Fatalf("scene_key = %v, want the preserved scene", putBody["scene_key"])
	}
	if _, ok := putBody["type_key"]; ok {
		t.Fatal("an unrelated edit must not overwrite the current type")
	}
}

func TestFeedbackEditTypeOnly(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		item := feedbackTestItem("VERT-BUG-7")
		item["type_key"] = "problem"
		if r.Method == http.MethodPut {
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if body["type_key"] != "optimization" || body["scene_key"] != item["scene_key"] || body["title"] != item["title"] {
				t.Errorf("unexpected edit: %+v", body)
			}
			item["type_key"] = body["type_key"]
		}
		_ = json.NewEncoder(w).Encode(item)
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)
	cmd := newFeedbackEditTestCmd()
	_ = cmd.Flags().Set("type", "optimization")
	if _, err := captureStdout(t, func() error { return runFeedbackEdit(cmd, []string{"VERT-BUG-7"}) }); err != nil {
		t.Fatal(err)
	}
}

func TestFeedbackEditWithoutChangesIsAnError(t *testing.T) {
	cmd := newFeedbackEditTestCmd()
	if _, err := captureStdout(t, func() error { return runFeedbackEdit(cmd, []string{"VERT-FEAT-12"}) }); err == nil {
		t.Fatal("expected error when nothing is changed")
	}
}

func TestFeedbackCreateRequiresFlags(t *testing.T) {
	cmd := newFeedbackCreateTestCmd()
	_ = cmd.Flags().Set("title", "only a title")
	_, err := captureStdout(t, func() error { return runFeedbackCreate(cmd, nil) })
	if err == nil || !strings.Contains(err.Error(), "--type is required") {
		t.Fatalf("err = %v, want --type required", err)
	}
	if code := cli.ExitCodeFor(err); code != cli.ExitGeneric {
		t.Fatalf("exit code = %d, want %d", code, cli.ExitGeneric)
	}
}

func TestFeedbackSearchRejectsIncompletePages(t *testing.T) {
	for _, tc := range []struct {
		name  string
		pages []string
	}{
		{"missing_fields", []string{`{}`}},
		{"empty_first_page", []string{`{"total":1,"page":1,"page_size":50,"items":[]}`}},
		{"empty_later_page", []string{`{"total":2,"page":1,"page_size":50,"items":[{"id":"a"}]}`, `{"total":2,"page":2,"page_size":50,"items":[]}`}},
		{"duplicate_item", []string{`{"total":2,"page":1,"page_size":50,"items":[{"id":"a"}]}`, `{"total":2,"page":2,"page_size":50,"items":[{"id":"a"}]}`}},
		{"malformed_items", []string{`{"total":1,"page":1,"page_size":50,"items":["broken"]}`}},
		{"wrong_page_number", []string{`{"total":1,"page":2,"page_size":50,"items":[{"id":"a"}]}`}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				page, _ := strconv.Atoi(r.URL.Query().Get("page"))
				if page < 1 || page > len(tc.pages) {
					http.Error(w, "no more pages", http.StatusInternalServerError)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(tc.pages[page-1]))
			}))
			defer srv.Close()
			setCLITestServerEnv(t, srv.URL)
			cmd := newFeedbackSearchTestCmd()
			_ = cmd.Flags().Set("output", "json")
			out, err := captureStdout(t, func() error { return runFeedbackSearch(cmd, []string{"example"}) })
			if err == nil {
				t.Fatalf("expected incomplete search to fail, got output=%s", out)
			}
			if strings.TrimSpace(out) != "" {
				t.Fatalf("must not print a successful result on an incomplete page, got:\n%s", out)
			}
			if !strings.Contains(err.Error(), "incomplete") {
				t.Fatalf("error should say the result is incomplete: %v", err)
			}
		})
	}
}

func TestFeedbackSearchTokenizesWordsThroughServer(t *testing.T) {
	// The CLI sends the query untouched; the server turns its words into an
	// ordered LIKE pattern so "共享智能体 运行时" finds "共享智能体运行时".
	var gotQuery string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotQuery = r.URL.Query().Get("q")
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"items": []any{}, "total": 0, "page": 1, "page_size": 50,
		})
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)
	cmd := newFeedbackSearchTestCmd()
	_ = cmd.Flags().Set("output", "json")
	if _, err := captureStdout(t, func() error { return runFeedbackSearch(cmd, []string{"共享智能体 运行时"}) }); err != nil {
		t.Fatalf("search: %v", err)
	}
	if gotQuery != "共享智能体 运行时" {
		t.Fatalf("q = %q, want the query unchanged", gotQuery)
	}
}

func TestFeedbackLinkRequiresExplicitIssue(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if body["action"] != "link_issue" || body["issue_id"] == nil {
			t.Errorf("missing link fields: %v", body)
		}
		_ = json.NewEncoder(w).Encode(body)
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)
	for _, v := range []string{"omitted", "   ", "ABC-123", ""} {
		cmd := newFeedbackTransitionTestCmd()
		_ = cmd.Flags().Set("action", "link_issue")
		_ = cmd.Flags().Set("output", "json")
		if v != "omitted" {
			_ = cmd.Flags().Set("issue", v)
		}
		out, err := captureStdout(t, func() error { return runFeedbackTransition(cmd, []string{"VERT-FEAT-12"}) })
		if v == "omitted" || v == "   " {
			if err == nil || !strings.Contains(err.Error(), "--issue") {
				t.Fatalf("expected usage error, got %v", err)
			}
			continue
		}
		var got map[string]any
		if err != nil || json.Unmarshal([]byte(out), &got) != nil || got["issue_id"] != v {
			t.Fatalf("issue %q: %s %v", v, out, err)
		}
	}
}

func TestFeedbackAddAndRemoveIssueSendIssueID(t *testing.T) {
	var got []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		got = append(got, body)
		_ = json.NewEncoder(w).Encode(body)
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)
	for _, action := range []string{"add_issue", "remove_issue"} {
		cmd := newFeedbackTransitionTestCmd()
		_ = cmd.Flags().Set("action", action)
		_ = cmd.Flags().Set("output", "json")
		_ = cmd.Flags().Set("issue", " ABC-124 ")
		if _, err := captureStdout(t, func() error { return runFeedbackTransition(cmd, []string{"VERT-FEAT-12"}) }); err != nil {
			t.Fatalf("%s: %v", action, err)
		}
	}
	if len(got) != 2 || got[0]["action"] != "add_issue" || got[0]["issue_id"] != "ABC-124" ||
		got[1]["action"] != "remove_issue" || got[1]["issue_id"] != "ABC-124" {
		t.Fatalf("payloads = %v, want add_issue and remove_issue with ABC-124", got)
	}

	// add/remove name one issue: omitted or empty --issue is a usage error,
	// and --issue stays refused for unrelated actions.
	for _, tc := range []struct{ action, issue string }{
		{"add_issue", "omitted"}, {"add_issue", ""}, {"remove_issue", "  "}, {"accept", "ABC-1"},
	} {
		cmd := newFeedbackTransitionTestCmd()
		_ = cmd.Flags().Set("action", tc.action)
		if tc.issue != "omitted" {
			_ = cmd.Flags().Set("issue", tc.issue)
		}
		err := runFeedbackTransition(cmd, []string{"VERT-FEAT-12"})
		if err == nil || !strings.Contains(err.Error(), "--issue") {
			t.Fatalf("%s with issue %q: err = %v, want a --issue usage error", tc.action, tc.issue, err)
		}
	}
	if len(got) != 2 {
		t.Fatalf("refused commands reached the server: %v", got[2:])
	}
}

func TestFeedbackWorkflowExtensibleJSON(t *testing.T) {
	// Unknown statuses, actions and review fields must survive a JSON round trip.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet {
			_ = json.NewEncoder(w).Encode(map[string]any{"status": "awaiting_verification", "verification": map[string]string{"reporter": "approved", "handler": "pending"}, "transitions": []any{map[string]string{"action": "set_status", "to_status": "not_reproduced"}}})
			return
		}
		var body map[string]string
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if body["action"] != "set_status" || body["to_status"] != "not_reproduced" {
			t.Errorf("unexpected request %v", body)
		}
		switch body["note"] {
		case "forbidden":
			w.WriteHeader(http.StatusForbidden)
		case "conflict":
			w.WriteHeader(http.StatusConflict)
		case "checked":
			_ = json.NewEncoder(w).Encode(map[string]string{"status": "not_reproduced"})
		default:
			t.Error("missing note")
		}
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)
	get := &cobra.Command{Use: "get"}
	get.Flags().String("output", "json", "")
	ref := []string{"VERT-FEAT-12"}
	out, err := captureStdout(t, func() error { return runFeedbackGet(get, ref) })
	var detail struct {
		Verification map[string]string
		Transitions  []map[string]string
	}
	if err != nil || json.Unmarshal([]byte(out), &detail) != nil || detail.Verification["reporter"] != "approved" || detail.Verification["handler"] != "pending" || len(detail.Transitions) != 1 {
		t.Fatalf("get: %s %v", out, err)
	}
	for _, note := range []string{"checked", "forbidden", "conflict"} {
		cmd := newFeedbackTransitionTestCmd()
		_ = cmd.Flags().Set("action", detail.Transitions[0]["action"])
		_ = cmd.Flags().Set("to-status", detail.Transitions[0]["to_status"])
		_ = cmd.Flags().Set("note", note)
		out, err := captureStdout(t, func() error { return runFeedbackTransition(cmd, ref) })
		if note == "checked" {
			if err != nil || !strings.Contains(out, "not_reproduced") {
				t.Fatalf("transition: %s %v", out, err)
			}
		} else if err == nil || out != "" {
			t.Fatalf("%s was not rejected: %s %v", note, out, err)
		}
	}
}

func TestFeedbackListClampsPageSizeToServerCap(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.URL.Query().Get("page_size"); got != "50" {
			t.Errorf("page_size = %q, want 50", got)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"items": []any{feedbackTestItem("VERT-FEAT-1")}, "total": 1, "page": 1, "page_size": 50,
		})
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	cmd := newFeedbackListTestCmd()
	_ = cmd.Flags().Set("page-size", "100")
	_ = cmd.Flags().Set("output", "json")
	out, err := captureStdout(t, func() error { return runFeedbackList(cmd, nil) })
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	var got struct {
		PageSize int `json:"page_size"`
	}
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("decode output %q: %v", out, err)
	}
	if got.PageSize != 50 {
		t.Fatalf("page_size = %d, want 50", got.PageSize)
	}
}

func TestFeedbackListShowsStatusSince(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		known := feedbackTestItem("VERT-FEAT-1")
		known["status_changed_at"] = "2026-01-09T12:00:00Z"
		_ = json.NewEncoder(w).Encode(map[string]any{
			"items": []any{known, feedbackTestItem("VERT-FEAT-2")}, "total": 2, "page": 1, "page_size": 20,
		})
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	out, err := captureStdout(t, func() error { return runFeedbackList(newFeedbackListTestCmd(), nil) })
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) != 3 || !strings.Contains(lines[0], "STATUS SINCE") {
		t.Fatalf("table without a STATUS SINCE column:\n%s", out)
	}
	if !strings.Contains(lines[1], "2026-01-09") || strings.Contains(lines[2], "2026-01-09") {
		t.Fatalf("status since is not on the item that has it:\n%s", out)
	}
}

// Feedback is handled by people: the command says so itself instead of
// passing an agent on for the server to refuse.
func TestFeedbackTransitionHandlerIsAMember(t *testing.T) {
	var got []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		got = append(got, body)
		_ = json.NewEncoder(w).Encode(feedbackTestItem("VERT-FEAT-1"))
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)
	run := func(handlerType string) error {
		cmd := newFeedbackTransitionTestCmd()
		_ = cmd.Flags().Set("action", "set_handler")
		_ = cmd.Flags().Set("handler-type", handlerType)
		_ = cmd.Flags().Set("handler-id", "u-1")
		_, err := captureStdout(t, func() error { return runFeedbackTransition(cmd, []string{"VERT-FEAT-1"}) })
		return err
	}
	if err := run("agent"); err == nil || !strings.Contains(err.Error(), "--handler-type member") {
		t.Fatalf("agent handler: err = %v, want a hint to use a member", err)
	}
	if len(got) != 0 {
		t.Fatalf("agent handler reached the server: %v", got)
	}
	if err := run("member"); err != nil {
		t.Fatalf("member handler: %v", err)
	}
	if len(got) != 1 || got[0]["handler_type"] != "member" || got[0]["handler_id"] != "u-1" {
		t.Fatalf("payloads = %v, want the member handler", got)
	}
	if help := feedbackTransitionCmd.Long + feedbackTransitionCmd.Example; strings.Contains(help, "--handler-type agent") || strings.Contains(help, "member|agent") {
		t.Fatalf("help still offers an agent handler:\n%s", help)
	}
}
