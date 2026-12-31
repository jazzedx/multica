package handler

import (
	"encoding/json"
	"net/http"
	"testing"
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
	if resp.Code != http.StatusForbidden {
		t.Fatalf("member status = %d, want 403; body = %s", resp.Code, resp.Body.String())
	}
}
