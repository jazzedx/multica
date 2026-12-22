package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestAgentEditorBoundariesAndUndo(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	editor := createPermissionTestMember(t, "agent-editor@multica.test")
	peer := createPermissionTestMember(t, "agent-peer@multica.test")
	admin := createPermissionTestMember(t, "agent-editor-admin@multica.test")
	dbfx.Exec(t, "UPDATE member SET role='admin' WHERE workspace_id=$1 AND user_id=$2", testWorkspaceID, admin)
	targets := []map[string]any{{"target_type": "member", "target_id": editor}}
	a := createPublicToAgentWithTargets(t, "Editor target", targets)
	b := createPublicToAgentWithTargets(t, "Other agent", []map[string]any{{"target_type": "workspace"}})
	t.Cleanup(func() {
		for _, id := range []string{a, b} {
			testPool.Exec(context.Background(), "DELETE FROM agent_editor WHERE agent_id=$1", id)
			testPool.Exec(context.Background(), "DELETE FROM agent_editor_revision WHERE agent_id=$1", id)
		}
	})
	call := func(uid, id, actor string, handler http.HandlerFunc, body any, want int, params ...string) string {
		t.Helper()
		r := withURLParam(newRequestAs(uid, "PUT", "/api/agents/"+id, body), "id", id)
		if actor != "" {
			r.Header.Set("X-Actor-Source", actor)
		}
		for i := 0; i < len(params); i += 2 {
			chi.RouteContext(r.Context()).URLParams.Add(params[i], params[i+1])
		}
		w := httptest.NewRecorder()
		handler(w, r)
		if w.Code != want {
			t.Fatalf("request %v by %s: expected %d, got %d: %s", body, uid, want, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	grant := func(actor, uid string, enabled bool, want int) {
		t.Helper()
		call(actor, a, "", testHandler.SetAgentEditor, map[string]bool{"enabled": enabled}, want, "userID", uid)
	}
	update := testHandler.UpdateAgent
	edit := map[string]string{"instructions": "shared instructions", "description": "edited profile"}
	grant(testUserID, peer, true, 403)
	grant(admin, editor, true, 403)
	grant(editor, editor, true, 403)
	call(testUserID, a, "task_token", testHandler.SetAgentEditor, map[string]bool{"enabled": true}, 403, "userID", editor)
	call(editor, a, "", update, edit, 403)
	grant(testUserID, editor, true, 204)
	if !canMemberInvoke(t, a, editor) || canMemberInvoke(t, a, peer) {
		t.Fatal("grant changed the audience")
	}
	wrongWorkspace := withURLParam(newRequestAs(editor, "PUT", "/api/agents/"+a, edit), "id", a)
	wrongWorkspace.Header.Set("X-Workspace-ID", b)
	rec := httptest.NewRecorder()
	update(rec, wrongWorkspace)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("wrong workspace returned %d", rec.Code)
	}
	call(testUserID, b, "", testHandler.SetAgentEditor, map[string]bool{"enabled": true}, 400, "userID", admin)
	call(testUserID, b, "", testHandler.SetAgentEditor, map[string]bool{"enabled": true}, 204, "userID", peer)
	call(peer, b, "", update, map[string]string{"name": "Only the second agent"}, 200)
	call(peer, a, "", update, edit, 403)
	roster := func(uid, ws, actor string, want int) map[string]string {
		t.Helper()
		r := newRequestAs(uid, "GET", "/api/agents/editor-roster?owner_id="+testUserID, nil)
		r.Header.Set("X-Workspace-ID", ws)
		r.Header.Set("X-Actor-Source", actor)
		w := httptest.NewRecorder()
		testHandler.ListOwnedAgentEditors(w, r)
		if w.Code != want {
			t.Fatalf("expected roster status %d, got %d: %s", want, w.Code, w.Body.String())
		}
		if want != 200 {
			return nil
		}
		var data struct {
			Editors []struct {
				Agent string `json:"agent_id"`
				User  string `json:"user_id"`
			} `json:"editors"`
		}
		if json.Unmarshal(w.Body.Bytes(), &data) != nil || data.Editors == nil || w.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("unexpected roster response: %s", w.Body.String())
		}
		result := make(map[string]string)
		for _, e := range data.Editors {
			result[e.Agent] = e.User
		}
		return result
	}
	if got := roster(testUserID, testWorkspaceID, "", 200); got[a] != editor || got[b] != peer {
		t.Fatalf("unexpected editor roster: %v", got)
	}
	for _, uid := range []string{editor, peer, admin} {
		if got := roster(uid, testWorkspaceID, "", 200); len(got) != 0 {
			t.Fatal("other member can see the owner's roster")
		}
	}
	roster(testUserID, b, "", 404)
	roster(testUserID, testWorkspaceID, "task_token", 403)
	roster(testUserID, testWorkspaceID, "mcp", 403)
	call(editor, b, "", update, edit, 403)
	call(editor, a, "task_token", update, edit, 403)
	call(editor, a, "mcp", update, edit, 403)
	call(editor, a, "", testHandler.ArchiveAgent, nil, 403)
	call(editor, a, "", testHandler.GetAgentEnv, nil, 403)
	grant(editor, peer, true, 403)
	for _, key := range []string{"model", "Runtime_ID", "runtime_config", "permission_mode", "invocation_targets", "custom_env", "mcp_config", "custom_args", "share_definition", "composio_toolkit_allowlist", "tool_details_visibility", "avatar_url", "status", "owner_id", "skills"} {
		call(editor, a, "", update, map[string]any{"name": "forbidden change", key: nil}, 403)
	}
	call(editor, a, "", update, map[string]string{"description": strings.Repeat("a", 256)}, 400)
	dbfx.Exec(t, "UPDATE agent SET mcp_config=$2 WHERE id=$1", a, leakedMcpConfig)
	if result := call(editor, a, "", update, edit, 200); strings.Contains(result, "sk-secret") || !strings.Contains(result, "mcp_config_redacted") {
		t.Fatal("editor received private configuration")
	}
	call(testUserID, a, "", update, map[string]string{"name": "Owner rename"}, 200)
	history := func() string {
		t.Helper()
		raw := call(testUserID, a, "", testHandler.GetAgentEditors, nil, 200)
		var data struct {
			History []struct {
				ID    string `json:"id"`
				Actor string `json:"actor_id"`
			} `json:"history"`
		}
		if json.Unmarshal([]byte(raw), &data) != nil || len(data.History) < 1 || data.History[0].Actor != editor || strings.Contains(raw, "shared instructions") {
			t.Fatalf("bad history: %s", raw)
		}
		return data.History[0].ID
	}
	rev := history()
	raw := call(editor, a, "", testHandler.GetAgentEditors, nil, 200)
	if strings.Contains(raw, "history") || strings.Contains(raw, "editor_ids") || !strings.Contains(raw, "true") {
		t.Fatal(raw)
	}
	restore := testHandler.RestoreAgentEditorRevision
	call(editor, a, "", restore, nil, 403, "revisionID", rev)
	call(testUserID, b, "", restore, nil, 404, "revisionID", rev)
	call(testUserID, a, "", restore, nil, 204, "revisionID", rev)
	after, err := testHandler.Queries.GetAgent(t.Context(), parseUUID(a))
	if err != nil || after.Name != "Owner rename" || after.Instructions != "" || after.Description != "" {
		t.Fatalf("restore changed unrelated fields: %v", err)
	}
	skill := insertHandlerTestSkill(t, "editor-skill", "test skill")
	add := map[string]any{"skill_ids": []string{skill}}
	call(editor, b, "", testHandler.AddAgentSkills, add, 403)
	call(editor, a, "", testHandler.AddAgentSkills, add, 200)
	call(editor, a, "", testHandler.SetAgentSkillEnabled, map[string]bool{"enabled": false}, 200, "skillId", skill)
	call(editor, a, "", testHandler.RemoveAgentSkill, nil, 200, "skillId", skill)
	call(testUserID, a, "", restore, nil, 204, "revisionID", history())
	bindings, err := testHandler.Queries.ListEditorSkillBindings(t.Context(), parseUUID(a))
	if err != nil || len(bindings) != 1 || bindings[0].Enabled || bindings[0].SkillID != parseUUID(skill) {
		t.Fatalf("restore lost disabled skill: %v", err)
	}
	call(editor, a, "", testHandler.SetAgentSkills, map[string]any{"skill_ids": []string{}}, 200)
	// A shared definition can be maintained without letting the editor run it as its owner.
	call(testUserID, a, "", update, map[string]bool{"share_definition": true}, 200)
	call(editor, a, "", update, edit, 200)
	if canMemberInvoke(t, a, editor) {
		t.Fatal("editing let the member run the shared source directly")
	}
	call(testUserID, a, "", update, map[string]bool{"share_definition": false}, 200)
	grant(testUserID, editor, false, 204)
	if got := roster(testUserID, testWorkspaceID, "", 200); got[a] != "" || got[b] != peer {
		t.Fatalf("revoked grant remained or unrelated grant lost: %v", got)
	}
	call(editor, a, "", update, edit, 403)
	call(editor, a, "", testHandler.SetAgentSkills, add, 403)
	if !canMemberInvoke(t, a, editor) {
		t.Fatal("revoking editing also revoked use")
	}
	grant(testUserID, editor, true, 204)
	call(testUserID, a, "", update, map[string]string{"permission_mode": "private"}, 200)
	call(testUserID, a, "", update, map[string]any{"permission_mode": "public_to", "invocation_targets": targets}, 200)
	call(editor, a, "", update, edit, 403)
	grant(testUserID, editor, true, 204)
	var mid string
	dbfx.QueryRow(t, "SELECT id FROM member WHERE workspace_id=$1 AND user_id=$2", testWorkspaceID, editor).Scan(&mid)
	if _, err := testHandler.revokeAndRemoveMember(t.Context(), parseUUID(testWorkspaceID), parseUUID(editor), parseUUID(mid), parseUUID(testUserID)); err != nil {
		t.Fatal(err)
	}
	var count int
	dbfx.QueryRow(t, "SELECT count(*) FROM agent_editor WHERE workspace_id=$1 AND agent_id=$2", testWorkspaceID, a).Scan(&count)
	if count != 0 {
		t.Fatalf("removed member still has %d grants", count)
	}
}
