package workbench

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"testing"
)

func outdatedRunner() *pendingRunner {
	return &pendingRunner{unavailable: &Unavailable{Reason: ReasonAssistantRuntimeOutdated}}
}

func TestOutdatedRuntimeReportsUnavailableWithoutServerFallback(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{
		enabled: true,
		raw:     `{"reply":"不应由服务端模型回答。"}`,
	}

	cases := []struct {
		name string
		body map[string]any
	}{
		{
			name: "project question",
			body: map[string]any{"projectId": testProjectID, "message": "退款时限是多久？"},
		},
		{
			name: "gap questions",
			body: map[string]any{"projectId": testProjectID, "intent": IntentGapQuestions},
		},
		{
			name: "extract drafts",
			body: map[string]any{
				"projectId": testProjectID,
				"intent":    IntentExtractDrafts,
				"message":   "整理所选素材为知识草稿",
				"context":   map[string]any{"scope": "selection", "materialIds": []string{"MAT-001"}},
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			runner := outdatedRunner()
			model.calls = 0
			var out unavailableReply
			callAssistant(t, Endpoint{Store: store, Runner: runner, Model: model}, tc.body).
				Want(http.StatusOK).JSON(&out)
			if out.Available || out.Reason != ReasonAssistantRuntimeOutdated || out.Retryable {
				t.Fatalf("response = %+v, want non-retryable outdated runtime reason", out)
			}
			if len(runner.enqueued) != 0 {
				t.Fatalf("enqueued = %d, want none for an unavailable runtime", len(runner.enqueued))
			}
			if model.calls != 0 {
				t.Fatalf("model calls = %d, want 0: server model must not be a fallback", model.calls)
			}
		})
	}
}

func TestKnowledgeDraftsWithoutServerModelUsesChatChain(t *testing.T) {
	store := projectWorkbenchStore(t)
	runner := &pendingRunner{}
	endpoint := Endpoint{Store: store, Runner: runner}

	var pending pendingReply
	callDrafts(t, endpoint, draftQuestion()).Want(http.StatusOK).JSON(&pending)
	if !pending.Pending || pending.RequestID == "" {
		t.Fatalf("submit response = %+v, want pending", pending)
	}
	if len(runner.enqueued) != 1 {
		t.Fatalf("enqueued = %d, want 1", len(runner.enqueued))
	}
	req := runner.enqueued[0]
	if req.Context.Type != ChatTurnContextType {
		t.Fatalf("task context type = %q, want %q", req.Context.Type, ChatTurnContextType)
	}
	if !strings.HasPrefix(req.Title, "工作台助手") {
		t.Fatalf("carrier session title = %q, want workbench prefix", req.Title)
	}
	if !strings.Contains(req.Prompt, draftSystemPrompt) {
		t.Fatal("chat prompt is missing the fixed draft system prompt")
	}
	if req.Context.CarrierChatSessionID != "" {
		t.Fatal("carrier chat session id is stamped by the service adapter, not the workbench package")
	}

	runner.completeAll(`{"entries":[{"category":"business_rule","title":"退款时限","content":"签收后 7 天内可退款","source":"MAT-001"}]}`)
	var done draftsAvailableReply
	pollAssistant(t, endpoint, pending.RequestID).Want(http.StatusOK).JSON(&done)
	if !done.Available || len(done.Entries) != 1 || done.Entries[0].Source != "MAT-001" {
		t.Fatalf("poll response = %+v, want one draft entry without a server model", done)
	}
}

func TestReplyWithoutServerModelUsesChatChain(t *testing.T) {
	store := workbenchStore(t)
	runner := &pendingRunner{}
	endpoint := Endpoint{Store: store, Runner: runner}

	var pending pendingReply
	callAssistant(t, endpoint, question()).Want(http.StatusOK).JSON(&pending)
	if !pending.Pending {
		t.Fatalf("submit response = %+v, want pending", pending)
	}
	if len(runner.enqueued) != 1 {
		t.Fatalf("enqueued = %d, want 1", len(runner.enqueued))
	}
	if runner.enqueued[0].Context.Type != ChatTurnContextType || runner.enqueued[0].Prompt == "" {
		t.Fatalf("enqueued chat turn = %+v, want chat turn context and prompt", runner.enqueued[0])
	}
	runner.completeAll(`{"reply":"可以派发 PRD 草案。"}`)
	var done availableReply
	pollAssistant(t, endpoint, pending.RequestID).Want(http.StatusOK).JSON(&done)
	if !done.Available || done.Reply != "可以派发 PRD 草案。" {
		t.Fatalf("poll response = %+v, want available reply", done)
	}
}

func TestParseTaskContextSupportsLegacyAndChatTurnShapes(t *testing.T) {
	legacy, err := json.Marshal(TaskContext{
		Type:         TaskContextType,
		WorkspaceID:  testWorkspaceID,
		RequesterID:  testUserID,
		Step:         StepQuestion,
		ResponseMode: ModeIssue,
		Prompt:       "legacy prompt",
	})
	if err != nil {
		t.Fatal(err)
	}
	parsed, ok := ParseTaskContext(legacy)
	if !ok || parsed.Type != TaskContextType || parsed.Prompt != "legacy prompt" {
		t.Fatalf("legacy parse = %+v ok=%t", parsed, ok)
	}
	if IsChatCarrierTaskContext(legacy) {
		t.Fatal("legacy workbench task must not be treated as a chat carrier task")
	}

	turn := TaskContext{
		Type:          ChatTurnContextType,
		RequestID:     "task-1",
		WorkspaceID:   testWorkspaceID,
		RequesterID:   testUserID,
		Step:          StepDrafts,
		ResponseMode:  ModeDraftsEndpoint,
		ChatSessionID: testChatSessionID,
	}
	envelope, err := MarshalChatTurnContext(turn)
	if err != nil {
		t.Fatal(err)
	}
	parsed, ok = ParseTaskContext(envelope)
	if !ok || parsed.Type != ChatTurnContextType || parsed.Step != StepDrafts || parsed.ChatSessionID != testChatSessionID {
		t.Fatalf("chat turn parse = %+v ok=%t", parsed, ok)
	}
	if !IsChatCarrierTaskContext(envelope) {
		t.Fatal("chat turn envelope must be recognized as a carrier task context")
	}

	missingRequester, _ := MarshalChatTurnContext(TaskContext{
		Type:        ChatTurnContextType,
		WorkspaceID: testWorkspaceID,
	})
	if _, ok := ParseTaskContext(missingRequester); ok {
		t.Fatal("chat turn context without requester_user_id must not parse")
	}

	other, _ := json.Marshal(map[string]any{"chat_input_actor_type": "member"})
	if _, ok := ParseTaskContext(other); ok {
		t.Fatal("plugin style chat context must not parse as a workbench task")
	}
}

func TestVisibleTranscriptWritesEmitRecordedLog(t *testing.T) {
	store := chatSessionStore(t, testUserID, testAgentID)
	runner := &pendingRunner{}
	endpoint := Endpoint{Store: store, Runner: runner}

	var buf bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelInfo})))
	t.Cleanup(func() { slog.SetDefault(previous) })

	var pending pendingReply
	callAssistant(t, endpoint, linkedQuestion()).Want(http.StatusOK).JSON(&pending)
	runner.completeAll(`{"reply":"可以派发 PRD 草案。"}`)
	var done availableReply
	pollAssistant(t, endpoint, pending.RequestID).Want(http.StatusOK).JSON(&done)
	if !done.Available {
		t.Fatalf("poll response = %+v, want available", done)
	}

	logs := buf.String()
	for _, want := range []string{
		"workbench assistant chat transcript recorded",
		"chat_session_id=" + testChatSessionID,
		"task_id=" + pending.RequestID,
		"role=user",
		"role=assistant",
	} {
		if !strings.Contains(logs, want) {
			t.Fatalf("transcript logs missing %q:\n%s", want, logs)
		}
	}
}

func TestAssistantChatTurnContextCarriesVisibleTranscriptSession(t *testing.T) {
	store := chatSessionStore(t, testUserID, testAgentID)
	runner := &pendingRunner{}
	endpoint := Endpoint{Store: store, Runner: runner}

	req := linkedQuestion()
	var pending pendingReply
	callAssistant(t, endpoint, req).Want(http.StatusOK).JSON(&pending)
	if len(runner.enqueued) != 1 {
		t.Fatalf("enqueued = %d, want 1", len(runner.enqueued))
	}
	tc, ok := ParseTaskContext(runner.tasks[pending.RequestID].Context)
	if !ok {
		t.Fatal("stored task context is not a workbench task context")
	}
	if tc.ChatSessionID != testChatSessionID {
		t.Fatalf("transcript chat session = %q, want visible shared session %s", tc.ChatSessionID, testChatSessionID)
	}
	if tc.CarrierChatSessionID != testCarrierChatSessionID {
		t.Fatalf("carrier chat session = %q, want hidden carrier session", tc.CarrierChatSessionID)
	}
}
