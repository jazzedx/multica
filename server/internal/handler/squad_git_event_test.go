package handler

import (
	"fmt"
	"strings"
	"testing"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// Queue the same mix of concurrent delegations, replies, human interventions
// and one-shot watches. Exercise the real scheduler and the daemon claim path.
func TestSquadGitEventHandoffs(t *testing.T) {
	ctx := t.Context()
	t.Setenv("JWT_SECRET", strings.Repeat("k", 40))
	ws := dbfx.Workspace(t, "Event Git", "eg-"+uuid.NewString())
	f := testutil.New(testPool, ws, dbfx.UserID)
	f.Member(t, ws, f.UserID, "owner")
	runtime := f.Runtime(t, "squad")
	agents := []string{f.Agent(t, "leader", runtime)}
	squad := f.Squad(t, "team", agents[0])
	for i := range 8 {
		worker := f.Agent(t, fmt.Sprintf("worker-%d", i), runtime)
		f.SquadMember(t, squad, "agent", worker)
		agents = append(agents, worker)
	}
	project := f.Project(t, "project")
	issue := f.Issue(t, "review", testutil.Cols{"project_id": project, "assignee_type": "squad", "assignee_id": squad})
	station := f.Insert(t, "workspace_relay", testutil.Cols{"id": uuid.NewString(), "workspace_id": ws, "name": "test"})
	f.Insert(t, "vcs_connection", testutil.Cols{
		"workspace_id": ws, "provider": "gitlab", "instance_url": "https://git.example.test", "relay_id": station,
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
	h.RelaySessions = relay.NewSessions(testPool)
	svc := service.IssueWakeupService{Tasks: h.TaskService}
	f.Cleanup(t, "DELETE FROM issue_wakeup WHERE issue_id=$1", issue)
	f.Cleanup(t, "DELETE FROM issue_wakeup_receipt WHERE wakeup_id IN (SELECT id FROM issue_wakeup WHERE issue_id=$1)", issue)
	f.Cleanup(t, "DELETE FROM agent_task_queue WHERE issue_id=$1", issue)
	tick := func() {
		t.Helper()
		if err := svc.TickWorkspaces(ctx, parseUUID(ws)); err != nil {
			t.Fatal(err)
		}
	}

	// Indices are one-based. The third column is the last claim before
	// completion. A worker can reply while its task is still running.
	steps := []struct{ role, parent, finish int }{
		{},
		{0, 0, 3}, {1, 1, 5}, {2, 1, 4}, {0, 3, 4}, {0, 2, 6},
		{3, 5, 7}, {0, 6, 9}, {1, 7, 10}, {2, 7, 10}, {0, 9, 11},
		{3, 10, 13}, {0, 8, 12}, {0, 11, 14}, {4, 13, 15}, {0, 14, 15},
		{0, 13, 17}, {4, 16, 19}, {0, 0, 18}, {0, 17, 20}, {5, 19, 21},
		{0, 20, 22}, {3, 21, 23}, {0, 22, 26}, {6, 23, 27}, {4, 23, 27},
		{5, 23, 27}, {0, 25, 28}, {5, 27, 30}, {0, 26, 29}, {0, 28, 31},
		{7, 30, 32}, {0, 31, 33}, {2, 32, 34}, {0, 33, 35}, {7, 34, 37},
		{0, 0, 36}, {0, 35, 38}, {7, 36, 40}, {0, 34, 39}, {0, 38, 41},
		{2, 40, 42}, {0, 41, 43}, {2, 42, 44}, {0, 43, 44}, {0, 0, 46},
		{8, 45, 47}, {0, 46, 48}, {8, 47, 49}, {0, 48, 49},
	}
	ids, triggers := make([]string, len(steps)), make([]string, len(steps))
	replies := map[int]string{}
	reply := func(src int) string {
		t.Helper()
		if replies[src] == "" {
			cols := testutil.Cols{"author_type": "agent", "author_id": agents[steps[src].role], "source_task_id": ids[src]}
			if triggers[src] != "" {
				cols["parent_id"] = triggers[src]
			}
			replies[src] = f.Comment(t, issue, "handoff", cols)
		}
		return replies[src]
	}
	watches := map[int]pgtype.UUID{}
	key, err := relayGitKey()
	if err != nil {
		t.Fatal(err)
	}
	for n := 1; n < len(steps); n++ {
		step := steps[n]
		agent := agents[step.role]
		switch n {
		case 16, 39:
			tick()
			w, err := h.Queries.LocklessWakeup(ctx, watches[step.parent+1])
			if err != nil || !w.LastTaskID.Valid {
				t.Fatalf("step %d: missing event task: %v", n, err)
			}
			ids[n] = w.LastTaskID.String()
		default:
			cols := testutil.Cols{"issue_id": issue, "runtime_id": runtime, "usage_squad_id": squad,
				"originator_user_id": f.UserID, "accountable_user_id": f.UserID, "context": "{}"}
			if step.role == 0 {
				cols["squad_id"], cols["is_leader_task"] = squad, true
			}
			if step.parent == 0 {
				cols["originator_source"], cols["initiator_user_id"] = "direct_human", f.UserID
				if n == 18 || n == 36 {
					triggers[n] = f.Comment(t, issue, "continue")
				} else {
					cols["trigger_evidence_kind"], cols["trigger_evidence_ref_id"] = "issue_assignment", issue
				}
			} else {
				triggers[n] = reply(step.parent)
				cols["originator_source"], cols["delegated_from_task_id"] = "delegation", ids[step.parent]
				if n == 29 {
					cols["originator_source"] = "comment_source"
					cols["coalesced_comment_ids"] = []pgtype.UUID{parseUUID(reply(24))}
				}
			}
			if triggers[n] != "" {
				cols["trigger_evidence_kind"], cols["trigger_evidence_ref_id"], cols["trigger_comment_id"] = "comment", triggers[n], triggers[n]
			}
			ids[n] = f.Task(t, agent, cols)
		}
		switch n {
		case 8, 9, 14, 24, 25, 26, 35:
			w, err := svc.Create(ctx, parseUUID(issue), parseUUID(f.UserID), parseUUID(ids[step.parent]), service.WakeupInput{
				AgentID: agents[0], Kind: "event", Mode: "once", FilterTaskID: ids[n], Instruction: "Review the result",
				EventTypes: []string{"task.completed", "task.failed", "task.cancelled"},
			})
			if err != nil {
				t.Fatalf("step %d watch: %v", n, err)
			}
			watches[n] = w.ID
		}
		req := newOwnerDaemonRequest("POST", "/api/daemon/runtimes/"+runtime+"/tasks/claim", nil)
		req.Header.Set("X-Workspace-ID", ws)
		req.Header.Set("X-Client-Capabilities", protocol.DaemonCapabilityJoinedWakeupsV1)
		var result struct {
			Task AgentTaskResponse `json:"task"`
		}
		testutil.Call(t, h.ClaimTaskByRuntime, withURLParam(req, "runtimeId", runtime)).Want(200).JSON(&result)
		task := result.Task
		if task.ID != ids[n] || task.AgentID != agent {
			t.Fatalf("step %d: unexpected claim", n)
		}
		t.Logf("step %02d: repositories=%d resources=%d tokens=%d", n, len(task.Repos), len(task.ProjectResources), len(task.RelayGitTokens))
		f.Exec(t, "UPDATE agent_task_queue SET status='running', started_at=now() WHERE id=$1", task.ID)
		if n == 12 || n == 29 {
			tick()
			if got := f.Count(t, "SELECT count(*) FROM issue_wakeup WHERE last_task_id=$1", task.ID); got != map[int]int{12: 2, 29: 3}[n] {
				t.Fatalf("step %d: joined %d watches", n, got)
			}
		}
		if len(task.Repos) != repos || len(task.ProjectResources) != repos || len(task.RelayGitTokens) != repos {
			t.Errorf("step %d: missing repositories", n)
		} else {
			seen := map[string]bool{}
			var claims relayGitClaims
			for _, repo := range task.Repos {
				claims = relayGitClaims{}
				_, err := jwt.ParseWithClaims(task.RelayGitTokens[repo.URL], &claims, func(*jwt.Token) (any, error) {
					return key, nil
				}, jwt.WithValidMethods([]string{"HS256"}))
				if err != nil || claims.Run.Task != task.ID || claims.Run.User != f.UserID || claims.Run.Squad != squad ||
					claims.Relay != station || claims.Project != project || seen[claims.Repository] ||
					task.RelayGitUpstreams[repo.URL] != "https://git.example.test/"+claims.Repository+".git" {
					t.Fatalf("step %d: invalid or duplicate grant: %v", n, err)
				}
				seen[claims.Repository] = true
			}
			for i := range repos {
				if !seen[fmt.Sprintf("team/repo-%d", i)] {
					t.Fatalf("step %d: missing repository %d", n, i)
				}
			}
			if _, status, _ := h.taskGitConnection(ctx, claims, "fetch"); status != 200 {
				t.Fatalf("step %d: fetch status %d", n, status)
			}
			switch n {
			case 16, 17, 19, 29, 37, 39:
				for op, want := range map[string]int{"discover_fetch": 200, "push": 403, "discover_push": 403, "": 403} {
					if _, got, _ := h.taskGitConnection(ctx, claims, op); got != want {
						t.Fatalf("step %d: %q status %d, want %d", n, op, got, want)
					}
				}
			}
			// Revalidate previously issued credentials when evidence changes.
			denied := func(reason string) {
				t.Helper()
				if _, status, _ := h.taskGitConnection(ctx, claims, "fetch"); status != 403 {
					t.Fatalf("step %d: %s yielded status %d", n, reason, status)
				}
			}
			switch n {
			case 16:
				f.Exec(t, "UPDATE issue_wakeup_receipt SET task_id=NULL WHERE wakeup_id=$1", watches[14])
				denied("missing receipt")
				f.Exec(t, "UPDATE issue_wakeup_receipt SET task_id=$2 WHERE wakeup_id=$1", watches[14], task.ID)
				f.Exec(t, "UPDATE issue_wakeup_receipt SET event_type='wakeup.timeout' WHERE wakeup_id=$1", watches[14])
				denied("timeout instead of completion")
				f.Exec(t, "UPDATE issue_wakeup_receipt SET event_type='task.completed' WHERE wakeup_id=$1", watches[14])
				f.Exec(t, "UPDATE issue_wakeup SET filter_task_id=$2 WHERE id=$1", watches[14], ids[6])
				denied("unrelated watch")
				f.Exec(t, "UPDATE issue_wakeup SET filter_task_id=$2 WHERE id=$1", watches[14], ids[14])
			case 17:
				f.Exec(t, "UPDATE issue_wakeup SET disabled_at=now() WHERE id=$1", watches[14])
				denied("disabled ancestor watch")
				f.Exec(t, "UPDATE issue_wakeup SET disabled_at=NULL WHERE id=$1", watches[14])
			case 29:
				f.Exec(t, "UPDATE comment SET deleted_at=now() WHERE id=$1", replies[24])
				denied("deleted sibling reply")
				f.Exec(t, "UPDATE comment SET deleted_at=NULL WHERE id=$1", replies[24])
				f.Exec(t, "UPDATE squad_member SET use_personal_runtime=true WHERE squad_id=$1 AND member_id=$2", squad, agents[6])
				denied("sibling no longer available as assigned")
				f.Exec(t, "UPDATE squad_member SET use_personal_runtime=false WHERE squad_id=$1 AND member_id=$2", squad, agents[6])
				f.Exec(t, "UPDATE agent_task_queue SET trigger_comment_id=$2,trigger_evidence_ref_id=$2 WHERE id=$1", ids[24], triggers[22])
				denied("sibling from a different dispatch")
				f.Exec(t, "UPDATE agent_task_queue SET trigger_comment_id=$2,trigger_evidence_ref_id=$2 WHERE id=$1", ids[24], triggers[24])
			case 37:
				f.Exec(t, "UPDATE comment SET deleted_at=now() WHERE id=$1", triggers[2])
				denied("first delegation deleted")
				f.Exec(t, "UPDATE comment SET deleted_at=NULL WHERE id=$1", triggers[2])
				// Keep authors and task IDs consistent, but point a reply
				// back into its own branch instead of the original member.
				f.Exec(t, "UPDATE comment SET source_task_id=$2,author_id=$3 WHERE id=$1", triggers[34], ids[35], agents[7])
				f.Exec(t, "UPDATE agent_task_queue SET delegated_from_task_id=$2 WHERE id=$1", ids[34], ids[35])
				denied("cyclic delegation")
				f.Exec(t, "UPDATE comment SET source_task_id=$2,author_id=$3 WHERE id=$1", triggers[34], ids[33], agents[2])
				f.Exec(t, "UPDATE agent_task_queue SET delegated_from_task_id=$2 WHERE id=$1", ids[34], ids[33])
			case 39:
				f.Exec(t, "UPDATE issue_wakeup SET revision=revision+1 WHERE id=$1", watches[14])
				denied("stale nested watch")
				f.Exec(t, "UPDATE issue_wakeup SET revision=revision-1 WHERE id=$1", watches[14])
			}
			switch n {
			case 16, 17, 29, 37, 39:
				if _, status, _ := h.taskGitConnection(ctx, claims, "fetch"); status != 200 {
					t.Fatalf("step %d: restored evidence yielded %d", n, status)
				}
			}
		}
		for i := 1; i <= n; i++ {
			if steps[i].finish == n {
				f.Exec(t, "UPDATE agent_task_queue SET status='completed',completed_at=now() WHERE id=$1", ids[i])
			}
		}
	}
}
