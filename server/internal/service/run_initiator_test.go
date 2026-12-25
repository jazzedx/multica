package service

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestRunInitiatorIsTheMemberWhoseActionStartsTheRun(t *testing.T) {
	ctx := context.Background()
	pool := newResolveOriginatorPool(t)
	q := db.New(pool)
	bootstrap := testutil.New(pool, "", "")
	suffix := time.Now().UnixNano()
	userID := bootstrap.User(t, "initiator", fmt.Sprintf("initiator-%d@example.com", suffix))
	workspaceID := bootstrap.Workspace(t, "run initiator", fmt.Sprintf("run-initiator-%d", suffix))
	f := testutil.New(pool, workspaceID, userID)
	f.Member(t, workspaceID, userID, "owner")
	if err := q.SeedIssueStatusEntries(ctx, util.MustParseUUID(workspaceID)); err != nil {
		t.Fatalf("seed statuses: %v", err)
	}
	agentID := f.Agent(t, "initiator agent", f.Runtime(t, "initiator runtime"))
	svc := &IssueService{Queries: q, TaskService: NewTaskService(q, pool, nil, events.New())}
	issue := func(t *testing.T) db.Issue {
		t.Helper()
		row, err := q.GetIssue(ctx, util.MustParseUUID(f.Issue(t, "initiator issue", testutil.Cols{
			"creator_type": "member", "creator_id": userID,
			"assignee_type": "agent", "assignee_id": agentID, "status": "todo",
		})))
		if err != nil {
			t.Fatalf("load issue: %v", err)
		}
		return row
	}
	initiator := func(t *testing.T, taskID string) string {
		t.Helper()
		var got *string
		if err := pool.QueryRow(ctx, `SELECT initiator_user_id::text FROM agent_task_queue WHERE id = $1`, taskID).Scan(&got); err != nil {
			t.Fatalf("read task: %v", err)
		}
		if got == nil {
			return ""
		}
		return *got
	}

	t.Run("member creates the issue already assigned", func(t *testing.T) {
		row := issue(t)
		taskID := svc.maybeEnqueueOnAssign(ctx, row, "member", userID, time.Time{})
		if !taskID.Valid {
			t.Fatal("create-with-assignee enqueued no run")
		}
		if got := initiator(t, util.UUIDToString(taskID)); got != userID {
			t.Fatalf("initiator = %q, want creator %s", got, userID)
		}
	})

	t.Run("automatic retry keeps the member", func(t *testing.T) {
		row := issue(t)
		parent, err := svc.TaskService.EnqueueTaskForIssueByActor(ctx, row, util.MustParseUUID(userID))
		if err != nil {
			t.Fatalf("enqueue: %v", err)
		}
		if _, err := pool.Exec(ctx, `UPDATE agent_task_queue SET status = 'failed', failure_reason = 'runtime_offline' WHERE id = $1`, parent.ID); err != nil {
			t.Fatalf("fail parent: %v", err)
		}
		child, err := q.CreateRetryTask(ctx, db.CreateRetryTaskParams{ID: parent.ID})
		if err != nil {
			t.Fatalf("CreateRetryTask: %v", err)
		}
		if got := initiator(t, util.UUIDToString(child.ID)); got != userID {
			t.Fatalf("retry initiator = %q, want %s", got, userID)
		}
	})

	for _, tc := range []struct {
		author, authorID, want string
	}{
		{"member", userID, userID},
		{"agent", agentID, ""},
	} {
		t.Run(tc.author+" comment triggers the run", func(t *testing.T) {
			row := issue(t)
			var commentID string
			if err := pool.QueryRow(ctx, `
				INSERT INTO comment (issue_id, workspace_id, author_type, author_id, content)
				VALUES ($1, $2, $3, $4, 'go') RETURNING id`, util.UUIDToString(row.ID), workspaceID, tc.author, tc.authorID).Scan(&commentID); err != nil {
				t.Fatalf("seed comment: %v", err)
			}
			task, err := svc.TaskService.EnqueueTaskForIssue(ctx, row, util.MustParseUUID(commentID))
			if err != nil {
				t.Fatalf("EnqueueTaskForIssue: %v", err)
			}
			if got := initiator(t, util.UUIDToString(task.ID)); got != tc.want {
				t.Fatalf("initiator = %q, want %q", got, tc.want)
			}
		})
	}
}
