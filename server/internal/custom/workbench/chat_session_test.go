package workbench

import (
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func chatSessionStore(t *testing.T, creatorID, agentID string) *fakeStore {
	t.Helper()
	store := workbenchStore(t)
	store.chatSessions = map[string]db.ChatSession{
		testChatSessionID: {
			ID:          mustUUID(t, testChatSessionID),
			WorkspaceID: mustUUID(t, testWorkspaceID),
			AgentID:     mustUUID(t, agentID),
			CreatorID:   mustUUID(t, creatorID),
			Status:      "active",
		},
	}
	return store
}

const (
	testChatSessionID = "c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1"
	testOtherUserID   = "d2d2d2d2-d2d2-d2d2-d2d2-d2d2d2d2d2d2"
)

func linkedQuestion() map[string]string {
	q := question()
	q["chatSessionId"] = testChatSessionID
	q["agentId"] = testAgentID
	return q
}

func TestReplyWithChatSessionWritesBothTurnsOnce(t *testing.T) {
	store := chatSessionStore(t, testUserID, testAgentID)
	runner := &pendingRunner{}
	endpoint := Endpoint{Store: store, Runner: runner}

	var pending pendingReply
	callAssistant(t, endpoint, linkedQuestion()).Want(http.StatusOK).JSON(&pending)
	if !pending.Pending {
		t.Fatalf("submit response = %+v, want pending", pending)
	}
	if len(store.chatMessages) != 1 || store.chatMessages[0].Role != "user" || store.chatMessages[0].Content != "PRD 草案现在可以派发吗？" {
		t.Fatalf("chat messages after submit = %+v, want one user turn", store.chatMessages)
	}

	runner.completeAll(`{"reply":"可以派发 PRD 草案。"}`)
	var done availableReply
	pollAssistant(t, endpoint, pending.RequestID).Want(http.StatusOK).JSON(&done)
	if !done.Available || done.Reply != "可以派发 PRD 草案。" {
		t.Fatalf("poll response = %+v", done)
	}
	if len(store.chatMessages) != 2 || store.chatMessages[1].Role != "assistant" || store.chatMessages[1].Content != "可以派发 PRD 草案。" {
		t.Fatalf("chat messages after poll = %+v, want assistant turn appended", store.chatMessages)
	}

	// Polling again must not append the same reply twice.
	pollAssistant(t, endpoint, pending.RequestID).Want(http.StatusOK)
	if len(store.chatMessages) != 2 {
		t.Fatalf("duplicate poll appended messages: %+v", store.chatMessages)
	}
}

func TestReplyRejectsForeignOrMismatchedChatSession(t *testing.T) {
	store := chatSessionStore(t, testOtherUserID, testAgentID)
	runner := &pendingRunner{}
	endpoint := Endpoint{Store: store, Runner: runner}

	resp := callAssistant(t, endpoint, linkedQuestion())
	if resp.Code != http.StatusForbidden {
		t.Fatalf("foreign session status = %d, want 403", resp.Code)
	}

	store = chatSessionStore(t, testUserID, testMemberAgent)
	resp = callAssistant(t, Endpoint{Store: store, Runner: runner}, linkedQuestion())
	if resp.Code != http.StatusBadRequest {
		t.Fatalf("mismatched agent status = %d, want 400", resp.Code)
	}
	if len(store.chatMessages) != 0 || len(runner.enqueued) != 0 {
		t.Fatal("rejected request must not enqueue or write chat messages")
	}
}

func TestReplyChatSessionDefaultsAgentFromSession(t *testing.T) {
	store := chatSessionStore(t, testUserID, testAgentID)
	runner := &pendingRunner{}
	endpoint := Endpoint{Store: store, Runner: runner}

	req := question()
	req["chatSessionId"] = testChatSessionID
	callAssistant(t, endpoint, req).Want(http.StatusOK)
	if len(runner.resolvedIDs) != 1 || runner.resolvedIDs[0] != testAgentID {
		t.Fatalf("resolved agent ids = %v, want session agent", runner.resolvedIDs)
	}
}

const linkedSpecPRDRaw = `{
	"requirements":[{
		"id":"REQ-001",
		"title":"列表导出",
		"priority":"P1",
		"ruleRefs":["BR-001"],
		"description":"支持按条件导出列表",
		"coreFlow":["选择条件后导出"],
		"exceptions":["超期超过 30 天禁止申请（待确认）"],
		"fields":[{"name":"导出范围","control":"下拉选择","validation":"必填","ruleRefs":["BR-001"]}],
		"interactions":["IF 未选择范围 -> 禁用导出按钮"],
		"acceptance":["Given 已选择范围，When 点击导出，Then 生成导出文件"],
		"nonFunctional":{"performance":"导出 1 万行不超过 5 秒（待确认）","security":"仅本人可见","usability":"一键导出","compatibility":"主流浏览器","observability":"记录操作日志","maintainability":"复用导出服务"},
		"sources":["MAT-001","BR-001"],
		"pending":["待确认：导出格式"]
	}],
	"citations":[{"type":"material","id":"MAT-001","quote":"客户希望导出列表。"}],
	"pending":["待确认：导出上限"]
}`

func linkedSpecEndpoint(t *testing.T, model *fakeModel) (Endpoint, *projectFakeStore) {
	t.Helper()
	store := specStore(t)
	store.chatSessions = map[string]db.ChatSession{
		testChatSessionID: {
			ID:          mustUUID(t, testChatSessionID),
			WorkspaceID: mustUUID(t, testWorkspaceID),
			AgentID:     mustUUID(t, testAgentID),
			CreatorID:   mustUUID(t, testUserID),
			Status:      "active",
		},
	}
	return Endpoint{
		Store:  store,
		Runner: model,
		ProjectGuard: func(_ http.ResponseWriter, _ *http.Request, workspaceID string, _ pgtype.UUID) bool {
			return workspaceID == testWorkspaceID
		},
	}, store
}

func linkedSpecRequest() map[string]string {
	req := specDraftRequest("prd")
	req["chatSessionId"] = testChatSessionID
	req["agentId"] = testAgentID
	req["message"] = "帮我写一份 PRD 草案"
	req["userMessage"] = "帮我写一份 PRD 草案"
	return req
}

func TestSpecDraftWithChatSessionWritesBothTurns(t *testing.T) {
	model := &fakeModel{enabled: true, raw: linkedSpecPRDRaw}
	endpoint, store := linkedSpecEndpoint(t, model)

	var out specDraftAvailableReply
	callAssistant(t, endpoint, linkedSpecRequest()).Want(http.StatusOK).JSON(&out)
	if !out.Available {
		t.Fatalf("response = %+v, want an available PRD draft", out)
	}
	if len(store.chatMessages) != 2 {
		t.Fatalf("chat messages = %+v, want one user turn and one assistant turn", store.chatMessages)
	}
	if store.chatMessages[0].Role != "user" || store.chatMessages[0].Content != "帮我写一份 PRD 草案" {
		t.Fatalf("user turn = %+v, want the reader's own text", store.chatMessages[0])
	}
	if store.chatMessages[1].Role != "assistant" || store.chatMessages[1].Content == "" {
		t.Fatalf("assistant turn = %+v, want the PRD reply", store.chatMessages[1])
	}
}

func TestSpecDraftWithChatSessionKeepsMessageWhenNoUserText(t *testing.T) {
	model := &fakeModel{enabled: true, raw: linkedSpecPRDRaw}
	endpoint, store := linkedSpecEndpoint(t, model)
	req := linkedSpecRequest()
	delete(req, "userMessage")

	callAssistant(t, endpoint, req).Want(http.StatusOK)
	if len(store.chatMessages) != 2 {
		t.Fatalf("chat messages = %+v, want both turns", store.chatMessages)
	}
	if store.chatMessages[0].Role != "user" || store.chatMessages[0].Content != "帮我写一份 PRD 草案" {
		t.Fatalf("user turn = %+v, want the original message before decode clears it", store.chatMessages[0])
	}
}

func TestSpecDraftChatPromptKeepsEnrichedMessageSeparateFromUserText(t *testing.T) {
	model := &fakeModel{enabled: true, raw: linkedSpecPRDRaw}
	endpoint, store := linkedSpecEndpoint(t, model)
	req := linkedSpecRequest()
	req["message"] = "引用来源：需求文档\n帮我写一份 PRD 草案\n请按 PRD 模板输出"
	req["userMessage"] = "帮我写一份 PRD 草案"

	callAssistant(t, endpoint, req).Want(http.StatusOK)
	if len(store.chatMessages) != 2 || store.chatMessages[0].Content != "帮我写一份 PRD 草案" {
		t.Fatalf("chat messages = %+v, want the user's own text without the enriched prompt", store.chatMessages)
	}
	if strings.Contains(model.userPrompt, "请按 PRD 模板输出") {
		t.Fatal("userMessage must never enter the model prompt")
	}
}
