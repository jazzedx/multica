package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestChatShareSelectionAndBoundaries(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	h := testHandler
	agent := createPublicToAgentWithTargets(t, "Review agent", []map[string]any{{"target_type": "workspace"}})
	peer := createPermissionTestMember(t, "reviewer@multica.test")
	outsider := dbfx.User(t, "Outsider", "outside-review@multica.test")
	sid := dbfx.ChatSession(t, agent, nil)
	other := dbfx.ChatSession(t, agent, testutil.Cols{"creator_id": peer})
	t.Cleanup(func() { testPool.Exec(context.Background(), "delete from chat_share where chat_session_id=$1", sid) })
	msg := func(session, role, content, kind string) string {
		return dbfx.Insert(t, "chat_message", testutil.Cols{"chat_session_id": session, "role": role, "content": content, "message_kind": kind})
	}
	question := msg(sid, "user", "question password=hide-me", "message")
	answer := msg(sid, "assistant", "answer https://example.test/api/attachments/a/download?token=hidden", "message")
	skipped := msg(sid, "user", "omitted", "message")
	foreign := msg(other, "user", "foreign", "message")
	internal := msg(sid, "user", "internal", "onboarding_kickoff")
	var id string
	call := func(fn http.HandlerFunc, method, uid, source, ws string, body any, status int) string {
		t.Helper()
		r := withURLParam(newRequestAs(uid, method, "/api/chat/sessions/"+sid+"/shares", body), "sessionId", sid)
		if id != "" {
			chi.RouteContext(r.Context()).URLParams.Add("shareId", id)
		}
		r.Header.Set("X-Workspace-ID", ws)
		r.Header.Set("X-Actor-Source", source)
		w := httptest.NewRecorder()
		fn(w, r)
		if w.Code != status || w.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("expected private %d response, got %d %s", status, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	for _, ids := range [][]string{{foreign}, {internal}, {question, question}, {question, foreign}} {
		call(h.PreviewChatShare, "POST", testUserID, "", testWorkspaceID, map[string]any{"message_ids": ids}, 409)
	}
	body := map[string]any{"message_ids": []string{answer, question}}
	call(h.PreviewChatShare, "POST", peer, "", testWorkspaceID, body, 403)
	call(h.PreviewChatShare, "POST", testUserID, "task_token", testWorkspaceID, body, 403)
	call(h.PreviewChatShare, "POST", testUserID, "", testWorkspaceID, map[string]any{"message_ids": []string{"bad"}}, 400)
	raw := call(h.PreviewChatShare, "POST", testUserID, "", testWorkspaceID, body, 200)
	var preview chatSharePreview
	if json.Unmarshal([]byte(raw), &preview) != nil || len(preview.Messages) != 2 || preview.Messages[0].Role != "user" || preview.Fingerprint == "" || strings.Contains(raw, "hidden") || strings.Contains(raw, "hide-me") {
		t.Fatal(raw)
	}
	body["fingerprint"] = preview.Fingerprint
	body["days"] = 0
	call(h.CreateChatShare, "POST", testUserID, "", testWorkspaceID, body, 400)
	body["days"] = 7
	body["fingerprint"] = "not the preview"
	call(h.CreateChatShare, "POST", testUserID, "", testWorkspaceID, body, 409)
	body["fingerprint"] = preview.Fingerprint
	create := func() string {
		raw := call(h.CreateChatShare, "POST", testUserID, "", testWorkspaceID, body, 201)
		var item struct {
			ID string `json:"id"`
		}
		if json.Unmarshal([]byte(raw), &item) != nil || item.ID == "" {
			t.Fatal(raw)
		}
		return item.ID
	}
	id = create()
	msg(sid, "assistant", "later", "message")
	read := func(status int) string { return call(h.ReadChatShare, "GET", peer, "", testWorkspaceID, nil, status) }
	raw = read(200)
	for _, secret := range []string{skipped, question, sid, "later", "omitted", "foreign", "internal", "hide-me", "hidden", "attachments", "fingerprint", "task_id"} {
		if strings.Contains(raw, secret) {
			t.Fatalf("exposed %q", secret)
		}
	}
	if !strings.Contains(raw, "question") || !strings.Contains(raw, "answer") {
		t.Fatal(raw)
	}
	// A read that could not finish is not a revoked link.
	stopped, cancel := context.WithCancel(t.Context())
	cancel()
	if _, _, err := h.liveChatShare(stopped, parseUUID(testWorkspaceID), parseUUID(id), parseUUID(peer)); err == nil {
		t.Fatal("a failed read looked like an unavailable link")
	}
	if _, visible, err := h.liveChatShare(t.Context(), parseUUID(testWorkspaceID), parseUUID(sid), parseUUID(peer)); visible || err != nil {
		t.Fatalf("unknown link: %v %v", visible, err)
	}
	call(h.ReadChatShare, "GET", peer, "mcp", testWorkspaceID, nil, 403)
	call(h.ReadChatShare, "GET", outsider, "", testWorkspaceID, nil, 404)
	call(h.ReadChatShare, "GET", peer, "", other, nil, 404)
	call(h.ListChatShares, "GET", peer, "", testWorkspaceID, nil, 403)
	if !strings.Contains(call(h.ListChatShares, "GET", testUserID, "", testWorkspaceID, nil, 200), id) {
		t.Fatal("owner cannot manage link")
	}
	call(h.RevokeChatShare, "DELETE", peer, "", testWorkspaceID, nil, 403)
	dbfx.Exec(t, "UPDATE agent SET permission_mode='private' WHERE id=$1", agent)
	read(404)
	dbfx.Exec(t, "UPDATE agent SET permission_mode='public_to' WHERE id=$1", agent)
	read(200)
	call(h.RevokeChatShare, "DELETE", testUserID, "", testWorkspaceID, nil, 204)
	read(404)
	id = create()
	dbfx.Exec(t, "UPDATE chat_share SET expires_at=now()-interval '1 hour' WHERE id=$1", id)
	read(404)
	id = create()
	dbfx.Exec(t, "UPDATE chat_message SET content='replacement' WHERE id=$1", answer)
	read(404)
	dbfx.Exec(t, "UPDATE chat_message SET content=$2 WHERE id=$1", answer, "answer https://example.test/api/attachments/a/download?token=hidden")
	var project struct{ ID string }
	createPrivateProjectAs(t, testUserID, "review-"+sid).Want(http.StatusCreated).JSON(&project)
	dbfx.Exec(t, "UPDATE chat_session SET project_id=$2 WHERE id=$1", sid, project.ID)
	read(404)
	id = create()
	call(h.ReadChatShare, "GET", testUserID, "", testWorkspaceID, nil, 200)
	read(404)
	dbfx.Exec(t, "DELETE FROM chat_message WHERE id=$1", question)
	call(h.ReadChatShare, "GET", testUserID, "", testWorkspaceID, nil, 404)
}
