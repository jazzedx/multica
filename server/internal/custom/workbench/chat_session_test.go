package workbench

import (
	"net/http"
	"testing"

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
