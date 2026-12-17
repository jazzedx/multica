package handler

import (
	"context"
	"testing"

	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func taskRequesterTimezone(t *testing.T, ctx context.Context, taskID string) string {
	t.Helper()
	var tz *string
	if err := testPool.QueryRow(ctx, `SELECT requester_timezone FROM agent_task_queue WHERE id = $1`, taskID).Scan(&tz); err != nil {
		t.Fatalf("read requester_timezone: %v", err)
	}
	if tz == nil {
		return ""
	}
	return *tz
}

// VTX-141: the chat sender's timezone is persisted on the task so the prompt
// and the footer can use one zone. The client value wins; an invalid or
// missing one falls back to the sender's saved user.timezone; neither leaves
// it unset (the prompt then states UTC only).
func TestSendDirectChatMessageStoresRequesterTimezone(t *testing.T) {
	ctx := context.Background()
	_, sessionID, _, _ := setupDirectChatSession(t, ctx, "requester timezone")

	var prev *string
	if err := testPool.QueryRow(ctx, `SELECT timezone FROM "user" WHERE id = $1`, testUserID).Scan(&prev); err != nil {
		t.Fatalf("read user timezone: %v", err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(ctx, `UPDATE "user" SET timezone = $1 WHERE id = $2`, prev, testUserID)
	})
	setUserTimezone := func(v *string) {
		if _, err := testPool.Exec(ctx, `UPDATE "user" SET timezone = $1 WHERE id = $2`, v, testUserID); err != nil {
			t.Fatalf("set user timezone: %v", err)
		}
	}
	send := func(sendCtx context.Context) string {
		sess, err := testHandler.Queries.GetChatSession(ctx, parseUUID(sessionID))
		if err != nil {
			t.Fatalf("load chat session: %v", err)
		}
		ag, err := testHandler.Queries.GetAgent(ctx, sess.AgentID)
		if err != nil {
			t.Fatalf("load agent: %v", err)
		}
		res, err := testHandler.TaskService.SendDirectChatMessage(sendCtx, sess, ag, parseUUID(testUserID), "hi", nil, "member", parseUUID(testUserID))
		if err != nil {
			t.Fatalf("SendDirectChatMessage: %v", err)
		}
		return uuidToString(res.Task.ID)
	}
	str := func(s string) *string { return &s }

	t.Run("client timezone is stored on the task", func(t *testing.T) {
		setUserTimezone(nil)
		taskID := send(service.WithRequesterTimezone(ctx, "Asia/Shanghai"))
		if got := taskRequesterTimezone(t, ctx, taskID); got != "Asia/Shanghai" {
			t.Fatalf("requester_timezone = %q, want Asia/Shanghai", got)
		}
	})

	t.Run("invalid client timezone falls back to the saved preference", func(t *testing.T) {
		setUserTimezone(str("America/Los_Angeles"))
		taskID := send(service.WithRequesterTimezone(ctx, "Not/AZone"))
		if got := taskRequesterTimezone(t, ctx, taskID); got != "America/Los_Angeles" {
			t.Fatalf("requester_timezone = %q, want America/Los_Angeles", got)
		}
	})

	t.Run("missing client timezone falls back to the saved preference", func(t *testing.T) {
		setUserTimezone(str("Asia/Tokyo"))
		taskID := send(ctx)
		if got := taskRequesterTimezone(t, ctx, taskID); got != "Asia/Tokyo" {
			t.Fatalf("requester_timezone = %q, want Asia/Tokyo", got)
		}
	})

	t.Run("no source leaves the column empty", func(t *testing.T) {
		setUserTimezone(nil)
		taskID := send(ctx)
		if got := taskRequesterTimezone(t, ctx, taskID); got != "" {
			t.Fatalf("requester_timezone = %q, want empty", got)
		}
	})
}

// VTX-141: the claim payload carries the stored timezone to the daemon, and
// omits it for tasks that have none.
func TestClaimChatTaskCarriesRequesterTimezone(t *testing.T) {
	agentID, sessionID, runtimeID := newChatSourceSession(t)
	taskID := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id":         runtimeID,
		"chat_session_id":    sessionID,
		"requester_timezone": "Asia/Shanghai",
	})
	claimed := claimTaskSource(t, runtimeID)
	if claimed.ID != taskID || claimed.RequesterTimezone != "Asia/Shanghai" {
		t.Fatalf("claimed task timezone = %q, want Asia/Shanghai", claimed.RequesterTimezone)
	}
}

func TestClaimChatTaskWithoutRequesterTimezone(t *testing.T) {
	agentID, sessionID, runtimeID := newChatSourceSession(t)
	taskID := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id":      runtimeID,
		"chat_session_id": sessionID,
	})
	claimed := claimTaskSource(t, runtimeID)
	if claimed.ID != taskID || claimed.RequesterTimezone != "" {
		t.Fatalf("claimed task timezone = %q, want empty", claimed.RequesterTimezone)
	}
}
