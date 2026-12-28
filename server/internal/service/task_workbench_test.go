package service

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/multica-ai/multica/server/internal/custom/workbench"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestWorkbenchCarrierContextWrapsPatchAndStampsSession(t *testing.T) {
	const (
		workspaceID = "11111111-1111-1111-1111-111111111111"
		userID      = "22222222-2222-2222-2222-222222222222"
		taskID      = "33333333-3333-3333-3333-333333333333"
		sessionID   = "44444444-4444-4444-4444-444444444444"
	)
	patch, err := json.Marshal(workbench.TaskContext{
		Type:         workbench.ChatTurnContextType,
		RequestID:    taskID,
		WorkspaceID:  workspaceID,
		RequesterID:  userID,
		Step:         workbench.StepDrafts,
		ResponseMode: workbench.ModeDraftsEndpoint,
	})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := workbenchCarrierContext(patch, util.MustParseUUID(sessionID))
	if err != nil {
		t.Fatal(err)
	}
	parsed, ok := workbench.ParseTaskContext(raw)
	if !ok {
		t.Fatalf("carrier context is not a workbench task context: %s", raw)
	}
	if parsed.Type != workbench.ChatTurnContextType || parsed.CarrierChatSessionID != sessionID {
		t.Fatalf("carrier context = %+v, want chat turn with carrier session %s", parsed, sessionID)
	}
	if parsed.RequestID != taskID || parsed.Step != workbench.StepDrafts {
		t.Fatalf("carrier metadata lost: %+v", parsed)
	}
	if !workbench.IsChatCarrierTaskContext(raw) {
		t.Fatal("carrier context must be recognized by IsChatCarrierTaskContext")
	}

	// The legacy task shape is untouched and never treated as a carrier.
	legacy, _ := json.Marshal(workbench.TaskContext{
		Type:        workbench.TaskContextType,
		WorkspaceID: workspaceID,
		RequesterID: userID,
		Prompt:      "legacy",
	})
	task := db.AgentTaskQueue{Context: legacy, ChatSessionID: pgtype.UUID{}}
	if IsWorkbenchCarrierTask(task) {
		t.Fatal("legacy workbench task must not be treated as a chat carrier")
	}
}

type workbenchCarrierFixture struct {
	fx        *testutil.Fixture
	pool      *pgxpool.Pool
	q         *db.Queries
	svc       *TaskService
	bus       *events.Bus
	userID    string
	workspace string
	agentID   string
	runtimeID string
	visible   string
	agent     db.Agent
	project   string
}

func newWorkbenchCarrierFixture(t *testing.T) *workbenchCarrierFixture {
	t.Helper()
	pool := sharedTestPool(t)
	fx := testutil.New(pool, "", "")
	suffix := fmt.Sprint(time.Now().UnixNano())
	owner := fx.User(t, "Workbench owner", "workbench-"+suffix+"@example.test")
	ws := fx.Workspace(t, "Workbench ws", "workbench-"+suffix)
	fx.UserID, fx.WorkspaceID = owner, ws
	fx.Member(t, ws, owner, "owner")
	runtimeID := fx.Runtime(t, "Workbench runtime")
	agentID := fx.Agent(t, "Workbench agent", runtimeID, testutil.Cols{
		"visibility":      "workspace",
		"permission_mode": "public_to",
		"instructions":    "",
		"custom_env":      testutil.Raw(`'{}'::jsonb`),
		"custom_args":     testutil.Raw(`'[]'::jsonb`),
		"mcp_config":      testutil.Raw(`'[]'::jsonb`),
	})
	fx.Exec(t, `INSERT INTO agent_invocation_target (agent_id, target_type, target_id) VALUES ($1, 'workspace', $2) ON CONFLICT DO NOTHING`, agentID, ws)
	visible := fx.ChatSession(t, agentID, testutil.Cols{"title": "Visible transcript", "runtime_id": runtimeID})
	fx.Insert(t, "chat_message", testutil.Cols{
		"chat_session_id": visible,
		"role":            "user",
		"content":         "可见用户原文",
	})
	project := fx.Project(t, "Workbench project")

	q := db.New(pool)
	agent, err := q.GetAgent(context.Background(), util.MustParseUUID(agentID))
	if err != nil {
		t.Fatalf("load workbench agent: %v", err)
	}
	bus := events.New()
	return &workbenchCarrierFixture{
		fx:        fx,
		pool:      pool,
		q:         q,
		svc:       &TaskService{Queries: q, TxStarter: pool, Bus: bus},
		bus:       bus,
		userID:    owner,
		workspace: ws,
		agentID:   agentID,
		runtimeID: runtimeID,
		visible:   visible,
		agent:     agent,
		project:   project,
	}
}

func (f *workbenchCarrierFixture) sendCarrier(t *testing.T, mutate func(*workbench.TaskContext)) (db.AgentTaskQueue, db.ChatSession) {
	t.Helper()
	ctx := context.Background()
	taskID := dbid.NewV7()
	taskIDString := util.UUIDToString(taskID)
	tc := workbench.TaskContext{
		Type:          workbench.ChatTurnContextType,
		RequestID:     taskIDString,
		WorkspaceID:   f.workspace,
		RequesterID:   f.userID,
		Step:          workbench.StepQuestion,
		ResponseMode:  workbench.ModeIssue,
		ChatSessionID: f.visible,
		Chain:         []workbench.ChainEntry{{TaskID: taskIDString, Step: workbench.StepQuestion}},
	}
	if mutate != nil {
		mutate(&tc)
	}
	patch, err := json.Marshal(tc)
	if err != nil {
		t.Fatal(err)
	}
	task, session, err := f.svc.SendWorkbenchChatTurn(ctx, WorkbenchChatTurnParams{
		TaskID:          taskID,
		Agent:           f.agent,
		WorkspaceID:     util.MustParseUUID(f.workspace),
		InitiatorUserID: util.MustParseUUID(f.userID),
		Title:           "工作台助手 · research_question",
		Prompt:          "SYSTEM PROMPT\n\n---\n\nUSER CONTEXT\n\n【执行要求】",
		ContextPatch:    patch,
	})
	if err != nil {
		t.Fatalf("SendWorkbenchChatTurn: %v", err)
	}
	t.Cleanup(func() {
		cleanupCtx := context.Background()
		f.pool.Exec(cleanupCtx, `DELETE FROM agent_task_queue WHERE id = $1`, task.ID)
		f.pool.Exec(cleanupCtx, `DELETE FROM chat_session WHERE id = $1`, session.ID)
	})
	return task, session
}

func (f *workbenchCarrierFixture) markRunning(t *testing.T, taskID pgtype.UUID) {
	t.Helper()
	f.fx.Exec(t, `UPDATE agent_task_queue SET status = 'running', started_at = now() WHERE id = $1`, taskID)
}

func (f *workbenchCarrierFixture) countMessages(t *testing.T, sessionID pgtype.UUID, role string) int {
	t.Helper()
	return f.fx.Count(t, `SELECT count(*) FROM chat_message WHERE chat_session_id = $1 AND role = $2`, sessionID, role)
}

func (f *workbenchCarrierFixture) visibleMessages(t *testing.T) []db.ChatMessage {
	t.Helper()
	rows, err := f.pool.Query(context.Background(), `
		SELECT id, chat_session_id, role, content, failure_reason, task_id
		FROM chat_message WHERE chat_session_id = $1 ORDER BY created_at, id
	`, util.MustParseUUID(f.visible))
	if err != nil {
		t.Fatalf("list visible messages: %v", err)
	}
	defer rows.Close()
	var out []db.ChatMessage
	for rows.Next() {
		var row db.ChatMessage
		if err := rows.Scan(&row.ID, &row.ChatSessionID, &row.Role, &row.Content, &row.FailureReason, &row.TaskID); err != nil {
			t.Fatal(err)
		}
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestSendWorkbenchChatTurnCreatesHiddenCarrierSessionAndChatTask(t *testing.T) {
	f := newWorkbenchCarrierFixture(t)
	task, session := f.sendCarrier(t, func(tc *workbench.TaskContext) {
		tc.AttachProjectResources = true
		tc.ProjectID = f.project
		tc.Step = workbench.StepQuestion
	})
	ctx := context.Background()

	if session.Origin != "workbench" || session.Title != "工作台助手 · research_question" {
		t.Fatalf("hidden session = %+v, want origin=workbench with title", session)
	}
	if util.UUIDToString(session.CreatorID) != f.userID || util.UUIDToString(session.AgentID) != f.agentID {
		t.Fatalf("hidden session owner/agent = %s/%s", util.UUIDToString(session.CreatorID), util.UUIDToString(session.AgentID))
	}
	if util.UUIDToString(session.RuntimeID) != f.runtimeID {
		t.Fatalf("hidden session runtime = %s, want %s", util.UUIDToString(session.RuntimeID), f.runtimeID)
	}

	stored, err := f.q.GetAgentTask(ctx, task.ID)
	if err != nil {
		t.Fatalf("load task: %v", err)
	}
	if stored.Status != "queued" || stored.ChatSessionID != session.ID {
		t.Fatalf("task status/session = %s/%s, want queued/%s", stored.Status, util.UUIDToString(stored.ChatSessionID), util.UUIDToString(session.ID))
	}
	if !stored.ChatInputTaskID.Valid || stored.ChatInputTaskID != stored.ID {
		t.Fatalf("chat_input_task_id = %v, want task id %s", stored.ChatInputTaskID, util.UUIDToString(stored.ID))
	}
	parsed, ok := workbench.ParseTaskContext(stored.Context)
	if !ok {
		t.Fatalf("task context is not a workbench context: %s", stored.Context)
	}
	if parsed.Type != workbench.ChatTurnContextType || parsed.CarrierChatSessionID != util.UUIDToString(session.ID) {
		t.Fatalf("carrier metadata = %+v, want carrier session %s", parsed, util.UUIDToString(session.ID))
	}
	if parsed.ChatSessionID != f.visible {
		t.Fatalf("transcript chat session = %q, want %s", parsed.ChatSessionID, f.visible)
	}
	if !parsed.AttachProjectResources || parsed.ProjectID != f.project {
		t.Fatalf("project mounting metadata = attach:%t project:%q", parsed.AttachProjectResources, parsed.ProjectID)
	}

	if got := f.fx.Count(t, `SELECT count(*) FROM chat_message WHERE chat_session_id = $1`, session.ID); got != 1 {
		t.Fatalf("hidden session message count = %d, want the single prompt row", got)
	}
	var role, content string
	var messageTaskID pgtype.UUID
	if err := f.pool.QueryRow(ctx, `
		SELECT role, content, task_id FROM chat_message WHERE chat_session_id = $1
	`, session.ID).Scan(&role, &content, &messageTaskID); err != nil {
		t.Fatal(err)
	}
	if role != "user" || content != "SYSTEM PROMPT\n\n---\n\nUSER CONTEXT\n\n【执行要求】" || messageTaskID != stored.ID {
		t.Fatalf("prompt message = role:%q content:%q task:%s", role, content, util.UUIDToString(messageTaskID))
	}

	// Hidden sessions never appear in either user-facing chat list.
	sessions, err := f.q.ListChatSessionsByCreator(ctx, db.ListChatSessionsByCreatorParams{
		WorkspaceID: util.MustParseUUID(f.workspace),
		CreatorID:   util.MustParseUUID(f.userID),
	})
	if err != nil {
		t.Fatalf("list sessions: %v", err)
	}
	all, err := f.q.ListAllChatSessionsByCreator(ctx, db.ListAllChatSessionsByCreatorParams{
		WorkspaceID: util.MustParseUUID(f.workspace),
		CreatorID:   util.MustParseUUID(f.userID),
	})
	if err != nil {
		t.Fatalf("list all sessions: %v", err)
	}
	foundVisible := false
	for _, row := range sessions {
		if row.ID == session.ID {
			t.Fatal("hidden workbench session leaked into ListChatSessionsByCreator")
		}
		if util.UUIDToString(row.ID) == f.visible {
			foundVisible = true
		}
	}
	for _, row := range all {
		if row.ID == session.ID {
			t.Fatal("hidden workbench session leaked into ListAllChatSessionsByCreator")
		}
	}
	if !foundVisible {
		t.Fatal("visible shared session missing from ListChatSessionsByCreator")
	}
}

func TestWorkbenchCarrierCompletionIsSilentAndRecordsVisibleTurnOnce(t *testing.T) {
	f := newWorkbenchCarrierFixture(t)
	task, session := f.sendCarrier(t, nil)
	f.markRunning(t, task.ID)

	chatDone := 0
	f.bus.Subscribe(protocol.EventChatDone, func(events.Event) { chatDone++ })

	result, _ := json.Marshal(map[string]string{"output": `{"reply":"来自智能体的回复"}`})
	completed, transitioned, err := f.svc.CompleteTaskWithTransition(context.Background(), task.ID, result, "", "", "", false, "", "")
	if err != nil {
		t.Fatalf("CompleteTaskWithTransition: %v", err)
	}
	if !transitioned || completed.Status != "completed" {
		t.Fatalf("completed transition = %t status=%s", transitioned, completed.Status)
	}

	if got := f.countMessages(t, session.ID, "assistant"); got != 0 {
		t.Fatalf("hidden carrier session received %d assistant message(s), want 0", got)
	}
	msgs := f.visibleMessages(t)
	if len(msgs) != 2 {
		t.Fatalf("visible transcript messages = %d, want user + assistant", len(msgs))
	}
	if msgs[1].Role != "assistant" || msgs[1].Content != "来自智能体的回复" || msgs[1].TaskID != task.ID {
		t.Fatalf("visible assistant turn = %+v", msgs[1])
	}
	if chatDone != 0 {
		t.Fatalf("chat:done emitted %d time(s) for a carrier task, want 0", chatDone)
	}

	// Repeated terminal callbacks must not duplicate the visible transcript turn.
	stored, err := f.q.GetAgentTask(context.Background(), task.ID)
	if err != nil {
		t.Fatal(err)
	}
	f.svc.recordWorkbenchChatTurn(context.Background(), stored)
	if got := len(f.visibleMessages(t)); got != 2 {
		t.Fatalf("repeated visible transcript record produced %d messages, want 2", got)
	}
}

func TestWorkbenchCarrierFailureIsSilentAndSkipsAutoRetry(t *testing.T) {
	f := newWorkbenchCarrierFixture(t)
	task, session := f.sendCarrier(t, nil)
	f.markRunning(t, task.ID)

	chatDone := 0
	f.bus.Subscribe(protocol.EventChatDone, func(events.Event) { chatDone++ })

	if _, err := f.svc.FailTask(context.Background(), task.ID, "timeout waiting for model", "", "", "", "timeout", false, "", ""); err != nil {
		t.Fatalf("FailTask: %v", err)
	}
	stored, err := f.q.GetAgentTask(context.Background(), task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Status != "failed" {
		t.Fatalf("task status = %s, want failed", stored.Status)
	}
	if got := f.fx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE agent_id = $1`, util.MustParseUUID(f.agentID)); got != 1 {
		t.Fatalf("agent task count = %d, want 1: carrier failure must not auto-retry", got)
	}
	if got := f.countMessages(t, session.ID, "assistant"); got != 0 {
		t.Fatalf("hidden carrier session received %d assistant message(s), want 0", got)
	}
	msgs := f.visibleMessages(t)
	if len(msgs) != 2 || msgs[1].Role != "assistant" || msgs[1].Content != workbench.ReasonModelTimeout {
		t.Fatalf("visible transcript after failure = %+v, want one failure turn", msgs)
	}
	if chatDone != 0 {
		t.Fatalf("chat:done emitted %d time(s) for a failed carrier task, want 0", chatDone)
	}
}

func TestWorkbenchCarrierCancellationIsSilent(t *testing.T) {
	f := newWorkbenchCarrierFixture(t)
	task, session := f.sendCarrier(t, nil)
	f.markRunning(t, task.ID)

	chatDone := 0
	f.bus.Subscribe(protocol.EventChatDone, func(events.Event) { chatDone++ })

	result, err := f.svc.CancelTaskWithResult(context.Background(), task.ID, CancelTaskOptions{
		UserInitiated: true,
		CancelledBy:   TaskCancellationActor{Type: "member", ID: util.MustParseUUID(f.userID)},
	})
	if err != nil {
		t.Fatalf("CancelTaskWithResult: %v", err)
	}
	if result.Task.Status != "cancelled" {
		t.Fatalf("cancelled task status = %s", result.Task.Status)
	}
	if got := f.countMessages(t, session.ID, "assistant"); got != 0 {
		t.Fatalf("hidden carrier session received %d assistant message(s), want 0", got)
	}
	msgs := f.visibleMessages(t)
	if len(msgs) != 2 || msgs[1].Role != "assistant" || msgs[1].Content != workbench.ReasonAgentCancelled {
		t.Fatalf("visible transcript after cancel = %+v, want closing cancellation turn", msgs)
	}
	reloaded, err := f.q.GetChatSession(context.Background(), session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if reloaded.SessionID.Valid {
		t.Fatalf("cancelled carrier session resume pointer = %q, want untouched", reloaded.SessionID.String)
	}
	if chatDone != 0 {
		t.Fatalf("chat:done emitted %d time(s) for a cancelled carrier task, want 0", chatDone)
	}
}
