package handler

import (
	"fmt"
	"strings"
	"testing"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestSquadGitScheduledHandoff(t *testing.T) {
	ctx := t.Context()
	t.Setenv("JWT_SECRET", strings.Repeat("k", 40))
	ws := dbfx.Workspace(t, "Scheduled Git", "sg-"+uuid.NewString())
	f := testutil.New(testPool, ws, dbfx.UserID)
	f.Member(t, ws, f.UserID, "owner")
	runtime := f.Runtime(t, "squad")
	leader, worker := f.Agent(t, "leader", runtime), f.Agent(t, "worker", runtime)
	squad := f.Squad(t, "team", leader)
	f.SquadMember(t, squad, "agent", worker)
	project := f.Project(t, "project")
	issue := f.Issue(t, "review", testutil.Cols{"project_id": project, "assignee_type": "squad", "assignee_id": squad})
	f.Insert(t, "vcs_connection", testutil.Cols{
		"workspace_id": ws, "provider": "gitlab", "instance_url": "https://git.example.test",
		"auth_mode": "personal", "access_token_encrypted": "", "webhook_secret_encrypted": "fixture", "account_login": "",
	})
	const repos = 46
	for n := range repos {
		f.Insert(t, "project_resource", testutil.Cols{
			"workspace_id": ws, "project_id": project, "resource_type": "github_repo", "position": n,
			"resource_ref": fmt.Sprintf(`{"url":"https://git.example.test/team/repo-%d.git"}`, n),
		})
	}
	h := New(testHandler.Queries, testPool, testHandler.Hub, testHandler.Bus, testHandler.EmailService, nil, nil, nil,
		Config{PublicURL: "https://multica.example.test", VCSIntegrationEnabled: true})
	svc := service.IssueWakeupService{Tasks: h.TaskService}
	w, err := svc.Create(ctx, parseUUID(issue), parseUUID(f.UserID), pgtype.UUID{}, service.WakeupInput{
		AgentID: leader, Instruction: "Review the project", Kind: "at", AfterSeconds: 3600,
	})
	if err != nil {
		t.Fatal(err)
	}
	f.Cleanup(t, "DELETE FROM issue_wakeup WHERE id=$1", w.ID)
	f.Cleanup(t, "DELETE FROM issue_wakeup_receipt WHERE wakeup_id=$1", w.ID)
	f.Cleanup(t, "DELETE FROM agent_task_queue WHERE issue_id=$1", issue)
	f.Exec(t, "UPDATE issue_wakeup SET next_fire_at=now()-interval '1 second' WHERE id=$1", w.ID)
	if err := svc.TickWorkspaces(ctx, parseUUID(ws)); err != nil {
		t.Fatal(err)
	}
	w, err = h.Queries.LocklessWakeup(ctx, w.ID)
	if err != nil || w.Enabled || !w.LastTaskID.Valid {
		t.Fatalf("expected a consumed one-shot wakeup: %v", err)
	}
	root := w.LastTaskID.String()
	claim := func(agent string) string {
		t.Helper()
		req := newOwnerDaemonRequest("POST", "/api/daemon/runtimes/"+runtime+"/tasks/claim", nil)
		req.Header.Set("X-Workspace-ID", ws)
		var result struct {
			Task AgentTaskResponse `json:"task"`
		}
		testutil.Call(t, h.ClaimTaskByRuntime, withURLParam(req, "runtimeId", runtime)).Want(200).JSON(&result)
		task := result.Task
		if task.AgentID != agent || len(task.Repos) != repos || len(task.ProjectResources) != repos || len(task.RelayGitTokens) != repos {
			t.Fatalf("claimed agent=%s, repositories/resources/tokens=%d/%d/%d", task.AgentID, len(task.Repos), len(task.ProjectResources), len(task.RelayGitTokens))
		}
		f.Exec(t, "UPDATE agent_task_queue SET status='running' WHERE id=$1", task.ID)
		return task.ID
	}
	if claim(leader) != root {
		t.Fatal("unexpected scheduled task")
	}

	var lastClaim relayGitClaims
	check := func(id string, want int) {
		t.Helper()
		bound, task, ok := h.relayGitRun(ctx, id, false)
		if !ok {
			t.Fatal("missing live task")
		}
		p, err := h.currentGitProject(ctx, bound, task)
		if err != nil || len(p.Repos) != repos {
			t.Fatalf("project has %d repositories: %v", len(p.Repos), err)
		}
		resp := AgentTaskResponse{WorkspaceID: ws}
		p.applyTo(&resp)
		if err := h.addRelayGitForClaim(ctx, task, p, &resp); err != nil {
			t.Fatal(err)
		}
		if len(resp.Repos) != want || len(resp.ProjectResources) != want || len(resp.RelayGitTokens) != want {
			t.Fatalf("claim repositories/resources/tokens = %d/%d/%d, want %d", len(resp.Repos), len(resp.ProjectResources), len(resp.RelayGitTokens), want)
		}
		run, _, allowed := h.relayGitRunForOperation(ctx, id, true, "fetch")
		if allowed != (want > 0) || allowed && (run.User != f.UserID || run.Task != id || run.Squad != squad) {
			t.Fatal("unexpected Git principal")
		}
		for _, op := range []string{"push", "discover_push", ""} {
			if _, _, ok := h.relayGitRunForOperation(ctx, id, true, op); ok {
				t.Fatalf("scheduled read granted operation %q", op)
			}
		}
		if id == root {
			if _, ok := h.relayPersonalPrincipalForBroker(ctx, id); ok {
				t.Fatal("scheduled leader must not receive other personal tools")
			}
		}
		if want > 0 {
			key, err := relayGitKey()
			if err != nil {
				t.Fatal(err)
			}
			lastClaim = relayGitClaims{}
			if _, err := jwt.ParseWithClaims(resp.RelayGitTokens[resp.Repos[0].URL], &lastClaim, func(*jwt.Token) (any, error) {
				return key, nil
			}, jwt.WithValidMethods([]string{"HS256"})); err != nil {
				t.Fatal(err)
			}
		}
		for _, op := range []string{"discover_fetch", "fetch", "discover_push", "push"} {
			_, status, _ := h.taskGitConnection(ctx, lastClaim, op)
			expected := 403
			if want > 0 && (op == "discover_fetch" || op == "fetch") {
				expected = 200
			}
			if status != expected {
				t.Fatalf("live %s status %d, want %d", op, status, expected)
			}
		}
		t.Logf("%s: %d repositories", task.OriginatorSource.String, len(resp.Repos))
	}
	check(root, repos)
	post := func(agent, parent, recipient, message string) {
		t.Helper()
		task, err := h.Queries.GetAgentTask(ctx, parseUUID(parent))
		if err != nil {
			t.Fatal(err)
		}
		body := map[string]any{"content": handoffMention("agent", "teammate", recipient) + " " + message}
		if task.TriggerCommentID.Valid {
			body["parent_id"] = task.TriggerCommentID.String()
		}
		req := newRequest("POST", "/api/issues/"+issue+"/comments", body)
		req.Header.Set("X-Workspace-ID", ws)
		req.Header.Set("X-Agent-ID", agent)
		req.Header.Set("X-Task-ID", parent)
		testutil.Call(t, h.CreateComment, withURLParam(req, "id", issue)).Want(201)
	}
	f.Cleanup(t, "DELETE FROM comment WHERE issue_id=$1", issue)
	post(leader, root, worker, "review the project")
	f.Exec(t, "UPDATE agent_task_queue SET status='completed' WHERE id=$1", root)
	member := claim(worker)
	check(member, repos)

	// Two replies from one worker can be delivered together. Reject a
	// different source or a stale reply even after the task was claimed.
	post(worker, member, leader, "first result")
	post(worker, member, leader, "second result")
	back := claim(leader)
	check(back, repos)
	row, err := h.Queries.GetAgentTask(ctx, parseUUID(back))
	if err != nil || len(row.CoalescedCommentIds) != 1 {
		t.Fatalf("expected folded replies: %v, %d", err, len(row.CoalescedCommentIds))
	}
	reply := row.CoalescedCommentIds[0]
	f.Exec(t, "UPDATE comment SET source_task_id=$2 WHERE id=$1", reply, root)
	check(back, 0)
	f.Exec(t, "UPDATE comment SET source_task_id=$2, deleted_at=now() WHERE id=$1", reply, member)
	check(back, 0)
	f.Exec(t, "UPDATE comment SET deleted_at=NULL WHERE id=$1", reply)
	f.Exec(t, "UPDATE agent_task_queue SET status='completed' WHERE id=$1", back)
	post(worker, member, leader, "final result")
	f.Exec(t, "UPDATE agent_task_queue SET status='completed' WHERE id=$1", member)
	last := claim(leader)
	check(last, repos)
	f.Exec(t, "UPDATE agent_task_queue SET originator_source='comment_source' WHERE id=$1", last)
	check(last, repos)

	f.Exec(t, "UPDATE squad SET leader_id=$2 WHERE id=$1", squad, worker)
	check(last, 0)
	f.Exec(t, "UPDATE squad SET leader_id=$2 WHERE id=$1", squad, leader)
	f.Exec(t, "UPDATE issue_wakeup SET created_by=$2 WHERE id=$1", w.ID, uuid.NewString())
	check(last, 0)
	f.Exec(t, "UPDATE issue_wakeup SET created_by=$2,revision=revision+1 WHERE id=$1", w.ID, f.UserID)
	check(last, 0)
	f.Exec(t, "UPDATE issue_wakeup SET revision=revision-1,source_task_id=$2 WHERE id=$1", w.ID, member)
	check(last, 0)
	f.Exec(t, "UPDATE issue_wakeup SET source_task_id=NULL,last_task_id=$2 WHERE id=$1", w.ID, member)
	check(last, 0)
	f.Exec(t, "UPDATE issue_wakeup SET last_task_id=$2,disabled_at=now() WHERE id=$1", w.ID, root)
	check(last, 0)
	f.Exec(t, "UPDATE issue_wakeup SET disabled_at=NULL WHERE id=$1", w.ID)
	check(last, repos)
	f.Exec(t, "UPDATE agent_task_queue SET context='{}' WHERE id=$1", root)
	check(last, 0)
}
