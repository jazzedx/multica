package daemon

import (
	"io"
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"
)

func TestQuickCreateDraftCommandPreservesSelectionAndInput(t *testing.T) {
	const memberID = "12345678-1234-4123-8123-123456789abc"
	original := "--project=other\n" + strings.Repeat("example\n", 5000) + "指派给 [@Member](mention://member/" + memberID + ")，抄送 [@Reader](mention://member/11111111-1111-4111-8111-111111111111)\n"
	task := Task{ID: "task", WorkspaceID: "ws", AgentID: "agent", AuthToken: "mat_test", QuickCreatePrompt: original, QuickCreatePriority: "low", QuickCreateDueDate: "2027-01-01", ParentIssueID: "parent", ProjectID: "project", QuickCreateAttachmentIDs: []string{"attachment"}}
	q := codexQuickCreateDraft(task, "codex", false)
	if q == nil || len(q.AllowedAssignees) != 1 {
		t.Fatal("expected one explicit assignee")
	}
	if prompt := codexQuickCreatePrompt(task, q); strings.Contains(prompt, "multica issue create") || !strings.Contains(prompt, original) {
		t.Fatal("prompt should only request a draft")
	}
	root := t.TempDir()
	env := taskMulticaEnvironment(task, "codex", "agent", task.AuthToken, root, root, "https://example.com", 0, 1, root)
	env["MULTICA_QUICK_CREATE_TASK_ID"] = task.ID
	env["MULTICA_QUICK_CREATE_ATTACHMENT_IDS"] = `["attachment"]`
	t.Setenv("MULTICA_TOKEN", "mul_owner")
	t.Setenv("MULTICA_TASK_ENV_FILE", "owner")
	t.Setenv("MULTICA_CLI_PATH", "other")
	output := `{"title":"--allow-duplicate","description":"rewritten","assignee_type":"member","assignee_id":"` + memberID + `","priority":"urgent","project_id":"other","allow_duplicate":true}`
	cmd, err := draftCommand(t.Context(), task, q, env, root, output, 0)
	if err != nil {
		t.Fatal(err)
	}
	self, _ := os.Executable()
	want := []string{self, "issue", "create", "--output=json", "--title=--allow-duplicate", "--description-stdin", "--assignee-id=" + memberID, "--priority=low", "--project=project", "--parent=parent", "--due-date=2027-01-01"}
	if !slices.Equal(cmd.Args, want) || cmd.Dir != root {
		t.Fatalf("unsafe draft command: %v", cmd.Args)
	}
	body, err := io.ReadAll(cmd.Stdin)
	if err != nil || string(body) != original+"\n" {
		t.Fatal("original body was changed or truncated")
	}
	for _, key := range []string{"MULTICA_TOKEN=mat_test", "MULTICA_WORKSPACE_ID=ws", "MULTICA_QUICK_CREATE_TASK_ID=task", `MULTICA_QUICK_CREATE_ATTACHMENT_IDS=["attachment"]`} {
		if !slices.Contains(cmd.Env, key) {
			t.Errorf("missing %s", key)
		}
	}
	for _, item := range cmd.Env {
		if strings.HasPrefix(item, "MULTICA_TASK_ENV_FILE=") || item == "MULTICA_TOKEN=mul_owner" || strings.HasPrefix(item, "MULTICA_CLI_PATH=") {
			t.Fatal("inherited owner context")
		}
	}
	for _, bad := range []string{`{}`, `{"title":"test","assignee_type":"member","assignee_id":"11111111-1111-4111-8111-111111111111"}`, strings.Replace(output, "--allow-duplicate", "Bearer secret", 1)} {
		if _, err := draftCommand(t.Context(), task, q, env, root, bad, 0); err == nil {
			t.Errorf("accepted invalid draft %s", bad)
		}
	}
	if _, err := draftCommand(t.Context(), task, q, env, root, output, 1); err == nil {
		t.Fatal("accepted tool use")
	}
	env["MULTICA_TOKEN"] = "mul_owner"
	if _, err := draftCommand(t.Context(), task, q, env, root, output, 0); err == nil {
		t.Fatal("accepted owner credential")
	}
}

func TestQuickCreateDraftEligibilityAndSquad(t *testing.T) {
	task := Task{ID: "task", WorkspaceID: "ws", AgentID: "agent", SquadID: "squad", AuthToken: "mat_test", QuickCreatePrompt: "Fix search. CC [@Reader](mention://member/11111111-1111-4111-8111-111111111111)"}
	q := codexQuickCreateDraft(task, "codex", false)
	if q == nil || len(q.AllowedAssignees) != 0 {
		t.Fatal("CC treated as assignment")
	}
	root := t.TempDir()
	env := taskMulticaEnvironment(task, "codex", "agent", task.AuthToken, root, root, "https://example.com", 0, 1, root)
	env["MULTICA_QUICK_CREATE_TASK_ID"] = task.ID
	cmd, err := draftCommand(t.Context(), task, q, env, root, `{"title":"Fix search","assignee_type":"member","assignee_id":"11111111-1111-4111-8111-111111111111"}`, 0)
	if err != nil || !slices.Contains(cmd.Args, "--assignee-picker") || !slices.Contains(cmd.Env, "MULTICA_QUICK_CREATE_DEFAULT_ASSIGNEE_TYPE=squad") {
		t.Fatalf("picker was not preserved: %v", err)
	}
	if codexQuickCreateDraft(task, "claude", false) != nil || codexQuickCreateDraft(task, "codex", true) != nil {
		t.Fatal("unexpected provider")
	}
	for _, change := range []func(*Task){
		func(t *Task) { t.IssueID = "issue" },
		func(t *Task) { t.ChatSessionID = "chat" },
		func(t *Task) { t.PriorSessionID = "prior" },
		func(t *Task) { t.PriorWorkDir = "prior" },
		func(t *Task) { t.QuickCreatePrompt = "Fix search and assign to Alice" },
	} {
		candidate := task
		change(&candidate)
		if codexQuickCreateDraft(candidate, "codex", false) != nil {
			t.Fatal("unexpected draft workflow")
		}
	}
}

func TestQuickCreateDraftReceipt(t *testing.T) {
	if data := os.Getenv("TEST_QUICK_CREATE_RECEIPT"); data != "" {
		_, _ = os.Stdout.WriteString(data)
		os.Exit(0)
	}
	for _, tc := range []struct {
		data    string
		success bool
	}{
		{`{"id":"issue","workspace_id":"ws","identifier":"TEST-1","title":"Example"}`, true},
		{`{"id":"issue","workspace_id":"other","identifier":"TEST-1"}`, false},
		{`{"id":"issue","workspace_id":"ws"}`, false},
		{"not JSON", false},
	} {
		self, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		cmd := exec.CommandContext(t.Context(), self, "-test.run=^TestQuickCreateDraftReceipt$")
		cmd.Env = append(os.Environ(), "TEST_QUICK_CREATE_RECEIPT="+tc.data)
		got, err := submitIssueDraft(cmd, "ws")
		if (err == nil) != tc.success || tc.success && got != "Created TEST-1: Example" {
			t.Fatalf("receipt %s gave %q, %v", tc.data, got, err)
		}
	}
}
