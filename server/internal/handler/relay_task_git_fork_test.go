package handler

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// A squad run that loses its personal repositories must leave one diagnosable
// log line, and that line must not expose the repository or any credential.
func TestSquadPersonalGitWithheldIsLogged(t *testing.T) {
	if testPool == nil {
		t.Skip("database required")
	}
	ctx := t.Context()
	t.Setenv("JWT_SECRET", strings.Repeat("k", 40))
	const host = "https://git.withheld.example.test"
	ws := dbfx.Workspace(t, "Withheld Git", "wg-"+uuid.NewString(), testutil.Cols{
		"repos": `[{"url":"` + host + `/team/one.git"},{"url":"` + host + `/team/two.git"}]`,
	})
	f := testutil.New(testPool, ws, dbfx.UserID)
	f.Member(t, ws, f.UserID, "owner")
	runtime := f.Runtime(t, "withheld git")
	agent := f.Agent(t, "withheld git", runtime)
	squad := f.Squad(t, "withheld git", agent)
	issue := f.Issue(t, "withheld git issue", testutil.Cols{"assignee_type": "squad", "assignee_id": squad})
	f.Insert(t, "vcs_connection", testutil.Cols{
		"workspace_id": ws, "provider": "gitlab", "instance_url": host, "auth_mode": "personal", "account_login": "",
		"access_token_encrypted": []byte("sealed-fixture"), "webhook_secret_encrypted": []byte("sealed-fixture"),
	})
	h := Handler{cfg: Config{PublicURL: "https://multica.example.test", VCSIntegrationEnabled: true},
		DB: testPool, TxStarter: testPool, Queries: testHandler.Queries, Bus: testHandler.Bus}
	claim := func(cols testutil.Cols) (AgentTaskResponse, string) {
		t.Helper()
		base := testutil.Cols{
			"issue_id": issue, "runtime_id": runtime, "status": "running", "dispatched_at": testutil.Raw("now()"),
			"originator_user_id": f.UserID, "accountable_user_id": f.UserID, "initiator_user_id": f.UserID,
			"originator_source": "direct_human", "trigger_evidence_kind": "issue_assignment", "trigger_evidence_ref_id": issue,
			"squad_id": squad, "is_leader_task": true,
		}
		for k, v := range cols {
			base[k] = v
		}
		task, err := h.Queries.GetAgentTask(ctx, parseUUID(f.Task(t, agent, base)))
		if err != nil {
			t.Fatal(err)
		}
		project, err := h.resolveClaimProjectContext(ctx, task.ChatSessionID, parseUUID(ws))
		if err != nil || len(project.Repos) != 2 {
			t.Fatalf("claim repositories = %d, %v", len(project.Repos), err)
		}
		var logs bytes.Buffer
		previous := slog.Default()
		slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
		defer slog.SetDefault(previous)
		resp := AgentTaskResponse{WorkspaceID: ws, Agent: &TaskAgentData{}}
		if err := h.addRelayGitForClaim(ctx, task, project, &resp); err != nil {
			t.Fatal(err)
		}
		return resp, logs.String()
	}

	if resp, logs := claim(nil); len(resp.Repos) != 2 || strings.Contains(logs, "withheld") {
		t.Fatalf("authorized squad run: repos=%d logs=%s", len(resp.Repos), logs)
	}
	source := f.Task(t, agent, testutil.Cols{"issue_id": issue, "runtime_id": runtime, "status": "failed"})
	resp, logs := claim(testutil.Cols{
		"rerun_of_task_id":      source,
		"coalesced_comment_ids": []string{uuid.NewString(), uuid.NewString()},
	})
	if len(resp.Repos) != 0 {
		t.Fatalf("unproven squad run kept %d repositories", len(resp.Repos))
	}
	var entries []map[string]any
	for line := range strings.Lines(logs) {
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatal(err)
		}
		if _, ok := entry["folded_comments"]; ok {
			entries = append(entries, entry)
		}
	}
	if len(entries) != 1 {
		t.Fatalf("withheld log lines = %d, want 1: %s", len(entries), logs)
	}
	for key, want := range map[string]any{
		"level": "WARN", "issue_id": issue, "squad_id": squad, "originator_source": "direct_human",
		"evidence_kind": "issue_assignment", "folded_comments": float64(2), "is_rerun": true, "is_retry": false,
	} {
		if entries[0][key] != want {
			t.Errorf("%s = %v, want %v", key, entries[0][key], want)
		}
	}
	if entries[0]["task_id"] == nil || strings.Contains(logs, "git.withheld") || strings.Contains(logs, "sealed-fixture") {
		t.Errorf("withheld log is incomplete or exposes the connection: %s", logs)
	}
}
