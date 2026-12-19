package service

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestQuickCreateConfirmationAtCommit(t *testing.T) {
	for _, scenario := range []string{"complete", "commit race", "late failure", "cancel", "removed notice", "read notice", "removed member", "private project", "rollback", "inbox unavailable"} {
		t.Run(scenario, func(t *testing.T) {
			ctx := t.Context()
			pool := newResolveOriginatorPool(t)
			ws, user, agent, _ := seedAttributionFixture(t, pool)
			q := db.New(pool)
			bus := events.New()
			tasks := NewTaskService(q, pool, nil, bus)
			issues := NewIssueService(q, pool, bus, nil, tasks)
			payload, err := json.Marshal(QuickCreateContext{Type: QuickCreateContextType, RequesterID: user, WorkspaceID: ws, Prompt: "create"})
			if err != nil {
				t.Fatal(err)
			}
			var id pgtype.UUID
			if err := pool.QueryRow(ctx, `
				INSERT INTO agent_task_queue (agent_id, runtime_id, status, attempt, max_attempts, context, originator_user_id, accountable_user_id)
				SELECT id, runtime_id, 'running', 1, 3, $2, $3, $3 FROM agent WHERE id = $1 RETURNING id
			`, agent, payload, user).Scan(&id); err != nil {
				t.Fatal(err)
			}
			taskID := util.UUIDToString(id)
			t.Cleanup(func() {
				c := context.Background()
				_, _ = pool.Exec(c, "DELETE FROM inbox_item WHERE workspace_id = $1", ws)
				_, _ = pool.Exec(c, "DELETE FROM agent_task_queue WHERE agent_id = $1", agent)
				_, _ = pool.Exec(c, "DELETE FROM issue WHERE workspace_id = $1", ws)
			})
			params := IssueCreateParams{WorkspaceID: util.MustParseUUID(ws), CreatorID: util.MustParseUUID(agent),
				CreatorType: "agent", OriginType: pgtype.Text{String: QuickCreateContextType, Valid: true}, OriginID: id,
				Title: "Created from request", Status: "todo", Priority: "medium"}
			eventsSeen := 0
			bus.Subscribe(protocol.EventInboxNew, func(e events.Event) {
				item := e.Payload.(map[string]any)["item"].(map[string]any)
				if item["recipient_id"] != user || item["type"] != "quick_create_done" {
					t.Errorf("unexpected outcome %v", item)
				}
				eventsSeen++
			})
			complete := func() {
				t.Helper()
				if _, err := tasks.CompleteTask(ctx, id, []byte(`{"output":"finished"}`), "", "", "", false, "", ""); err != nil {
					t.Fatal(err)
				}
			}
			check := func(wantRows, wantEvents int) {
				t.Helper()
				var count, matching int
				if err := pool.QueryRow(ctx, `
					SELECT count(*), count(*) FILTER (WHERE n.recipient_id=$3 AND n.type='quick_create_done'
						AND i.origin_id::text=$2 AND i.workspace_id=n.workspace_id AND n.title=i.title)
					FROM inbox_item n LEFT JOIN issue i ON i.id=n.issue_id
					WHERE n.workspace_id=$1 AND n.details->>'task_id'=$2`, ws, taskID, user).Scan(&count, &matching); err != nil {
					t.Fatal(err)
				}
				if count != wantRows || matching != wantRows || eventsSeen != wantEvents {
					t.Fatalf("rows=%d matching=%d events=%d, want %d rows and %d events", count, matching, eventsSeen, wantRows, wantEvents)
				}
			}
			trigger := "fail_inbox_" + taskID[:8] + taskID[24:]
			dropTrigger := "DROP TRIGGER IF EXISTS " + trigger + " ON inbox_item; DROP FUNCTION IF EXISTS " + trigger + "()"
			switch scenario {
			case "commit race":
				// Callback before the create handler publishes post-commit events.
				issues.TxStarter = &afterCommitTxStarter{pool: pool, afterCommit: func() { check(1, 0); complete(); check(1, 0) }}
			case "removed member":
				if _, err := pool.Exec(ctx, "DELETE FROM member WHERE workspace_id=$1 AND user_id=$2", ws, user); err != nil {
					t.Fatal(err)
				}
			case "private project":
				if err := pool.QueryRow(ctx, "INSERT INTO project (workspace_id,title,visibility) VALUES ($1,'Restricted','private') RETURNING id", ws).Scan(&params.ProjectID); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _, _ = pool.Exec(context.Background(), "DELETE FROM project WHERE id=$1", params.ProjectID) })
			case "rollback":
				injected := errors.New("commit rejected")
				issues.TxStarter = &rejectIssueCommitTxStarter{pool: pool, err: injected}
				if _, err := issues.Create(ctx, params, IssueCreateOpts{}); !errors.Is(err, injected) {
					t.Fatalf("rollback error=%v", err)
				}
				check(0, 0)
				issues.TxStarter = pool
			case "inbox unavailable":
				// Scope the injected failure to this workspace; other packages
				// run concurrently against the same database.
				if err := testutil.ExecDDL(ctx, pool, `CREATE FUNCTION `+trigger+`() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
					RAISE EXCEPTION 'inbox unavailable'; END $$;
					CREATE TRIGGER `+trigger+` BEFORE INSERT ON inbox_item FOR EACH ROW
					WHEN (NEW.workspace_id='`+ws+`') EXECUTE FUNCTION `+trigger+`()`); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() {
					if err := testutil.ExecDDL(context.Background(), pool, dropTrigger); err != nil {
						t.Errorf("remove inbox test trigger: %v", err)
					}
				})
			}
			res, err := issues.Create(ctx, params, IssueCreateOpts{})
			if err != nil {
				t.Fatal(err)
			}
			wantRows, wantEvents := 1, 1
			if scenario == "removed member" || scenario == "private project" || scenario == "inbox unavailable" {
				wantRows, wantEvents = 0, 0
			}
			check(wantRows, wantEvents)
			task, err := q.GetAgentTask(ctx, id)
			if err != nil {
				t.Fatal(err)
			}
			if scenario != "commit race" && (task.Status != "running" || task.IssueID.Valid) {
				t.Fatal("issue creation prematurely changed the running task")
			}
			params.Title = "Second request"
			params.AllowDuplicate = true
			if _, err := issues.Create(ctx, params, IssueCreateOpts{}); !errors.Is(err, ErrQuickCreateInactive) {
				t.Fatalf("second create error=%v", err)
			}
			switch scenario {
			case "late failure":
				if _, err := tasks.FailTask(ctx, id, "connection closed", "", "", "", "runtime_offline", false, "", ""); err != nil {
					t.Fatal(err)
				}
				failed, err := q.GetAgentTask(ctx, id)
				if err != nil || failed.IssueID != res.Issue.ID || retryEligible("runtime_offline", failed) {
					t.Fatalf("invalid failed task outcome, err=%v", err)
				}
			case "cancel":
				if _, err := tasks.CancelTask(ctx, id); err != nil {
					t.Fatal(err)
				}
			case "read notice":
				if _, err := pool.Exec(ctx, "UPDATE inbox_item SET read=true WHERE workspace_id=$1", ws); err != nil {
					t.Fatal(err)
				}
				complete()
				var read bool
				if err := pool.QueryRow(ctx, "SELECT read FROM inbox_item WHERE workspace_id=$1", ws).Scan(&read); err != nil || !read {
					t.Fatalf("notice read=%t, error=%v", read, err)
				}
			case "removed notice":
				if _, err := pool.Exec(ctx, "DELETE FROM inbox_item WHERE workspace_id=$1", ws); err != nil {
					t.Fatal(err)
				}
				wantRows = 0
				complete()
			case "inbox unavailable":
				if err := testutil.ExecDDL(ctx, pool, dropTrigger); err != nil {
					t.Fatal(err)
				}
				wantRows, wantEvents = 1, 1
				complete()
			default:
				complete()
			}
			check(wantRows, wantEvents)
		})
	}
}
