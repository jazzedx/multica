package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestSiliconBoardHelpers(t *testing.T) {
	cases := []struct {
		text, want string
	}{
		{"方案设计智能体", "design"},
		{"需求分析助手", "requirement"},
		{"测试智能体2", "test"},
		{"缺陷修复小组", "fix"},
		{"开发二组·代码审查", "review"},
		{"PLM-AI代码合并智能体", "ops"},
		{"开发四组总调度", "delivery"},
		{"性能调优", "quality"},
		{"安全扫描", "quality"},
		{"文档整理", "docs"},
		{"前端界面开发", "frontend"},
		{"架构师", "architecture"},
		{"流水线开发智能体", "dev"},
		{"未知助手", ""},
	}
	for _, tc := range cases {
		if got := siliconStageFromText(tc.text); got != tc.want {
			t.Fatalf("siliconStageFromText(%q) = %q, want %q", tc.text, got, tc.want)
		}
	}
	if got := siliconNormalizedStatus("working", false); got != "working" {
		t.Fatalf("siliconNormalizedStatus(working) = %q", got)
	}
	if got := siliconNormalizedStatus("idle", true); got != "working" {
		t.Fatalf("siliconNormalizedStatus(idle, active) = %q", got)
	}
	if got := siliconNormalizedStatus("idle", false); got != "idle" {
		t.Fatalf("siliconNormalizedStatus(idle) = %q", got)
	}
	if got := siliconNormalizedStatus("offline", false); got != "offline" {
		t.Fatalf("siliconNormalizedStatus(offline) = %q", got)
	}
}

func TestGetSiliconBoardAccess(t *testing.T) {
	f := newCompanyUsageFixture(t, "silicon-board")
	resp := f.request(t, testHandler.GetSiliconBoard, f.owner, f.adminID, "silicon-board")
	if resp.Code != http.StatusOK {
		t.Fatalf("platform admin status = %d, body = %s", resp.Code, resp.Body.String())
	}
	var body struct {
		TotalAgents int64           `json:"totalAgents"`
		Stages      json.RawMessage `json:"stages"`
		Agents      json.RawMessage `json:"agents"`
		Edges       json.RawMessage `json:"edges"`
	}
	if err := json.Unmarshal(resp.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(body.Stages) == 0 || len(body.Agents) == 0 || len(body.Edges) == 0 {
		t.Fatalf("response is missing stages/agents/edges: %s", resp.Body.String())
	}

	resp = f.request(t, testHandler.GetSiliconBoard, f.member, f.adminID, "silicon-board")
	if resp.Code != http.StatusOK {
		t.Fatalf("member status = %d, want 200; body = %s", resp.Code, resp.Body.String())
	}
	var memberBody struct {
		Workspace      string `json:"workspace"`
		WorkspaceTotal int64  `json:"workspaceTotal"`
		Workspaces     []struct {
			ID string `json:"id"`
		} `json:"workspaces"`
	}
	if err := json.Unmarshal(resp.Body.Bytes(), &memberBody); err != nil {
		t.Fatalf("decode member response: %v", err)
	}
	if memberBody.Workspace != f.adminID {
		t.Fatalf("member workspace = %q, want own workspace %s", memberBody.Workspace, f.adminID)
	}
	if memberBody.WorkspaceTotal != 1 || len(memberBody.Workspaces) != 1 || memberBody.Workspaces[0].ID != f.adminID {
		t.Fatalf("member workspaces = %+v total %d, want only %s", memberBody.Workspaces, memberBody.WorkspaceTotal, f.adminID)
	}
	resp = f.request(t, testHandler.GetSiliconBoard, f.member, f.adminID, "silicon-board?workspace="+f.otherID)
	if resp.Code != http.StatusForbidden {
		t.Fatalf("member other workspace status = %d, want 403; body = %s", resp.Code, resp.Body.String())
	}
}

func TestGetSiliconBoardAgentScopedToWorkspace(t *testing.T) {
	f := newCompanyUsageFixture(t, "silicon-agent-scope")
	insertAgent := func(fx *testutil.Fixture, name string) string {
		id := fx.Insert(t, "agent", testutil.Cols{
			"workspace_id":         fx.WorkspaceID,
			"name":                 name,
			"runtime_mode":         "cloud",
			"runtime_config":       testutil.Raw("'{}'::jsonb"),
			"visibility":           "workspace",
			"permission_mode":      "public_to",
			"max_concurrent_tasks": 1,
			"status":               "idle",
		})
		fx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": id, "target_type": "workspace", "target_id": fx.WorkspaceID})
		return id
	}
	ownAgent := insertAgent(f.adminFx, "own-agent")
	otherAgent := insertAgent(f.otherFx, "other-agent")
	request := func(user, workspace, agentID string) *httptest.ResponseRecorder {
		req := withURLParam(newRequestAs(user, http.MethodGet, "/api/company/silicon-board/agent/"+agentID, nil), "agentId", agentID)
		req.Header.Set("X-Workspace-ID", workspace)
		w := httptest.NewRecorder()
		testHandler.GetSiliconBoardAgent(w, req)
		return w
	}
	if w := request(f.member, f.adminID, ownAgent); w.Code != http.StatusOK {
		t.Fatalf("own workspace agent status = %d, want 200: %s", w.Code, w.Body.String())
	}
	if w := request(f.member, f.adminID, otherAgent); w.Code != http.StatusNotFound {
		t.Fatalf("other workspace agent status = %d, want 404: %s", w.Code, w.Body.String())
	}
	if w := request(f.owner, f.adminID, otherAgent); w.Code != http.StatusOK {
		t.Fatalf("platform admin other workspace agent status = %d, want 200: %s", w.Code, w.Body.String())
	}
}
