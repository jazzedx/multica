package handler

import (
	"encoding/json"
	"net/http"
	"testing"
)

func TestAiDeliveryBoardHelpers(t *testing.T) {
	if got := classifyAgent("规划智能体2"); got != "req" {
		t.Fatalf("classifyAgent(规划智能体2) = %q, want req", got)
	}
	if got := classifyAgent("方案设计智能体"); got != "design" {
		t.Fatalf("classifyAgent(方案设计智能体) = %q, want design", got)
	}
	if got := classifyAgent("测试智能体2"); got != "test" {
		t.Fatalf("classifyAgent(测试智能体2) = %q, want test", got)
	}
	if got := classifyAgent("开发四组总调度"); got != "deliver" {
		t.Fatalf("classifyAgent(开发四组总调度) = %q, want deliver", got)
	}
	if got := classifyAgent("流水线开发智能体"); got != "dev" {
		t.Fatalf("classifyAgent(流水线开发智能体) = %q, want dev", got)
	}
	if got := classifyAgent("巡检监工"); got != "fix" {
		t.Fatalf("classifyAgent(巡检监工) = %q, want fix", got)
	}
	if value, unit := formatLineCount(12345); value != "1.23" || unit != "万行" {
		t.Fatalf("formatLineCount(12345) = %q %q", value, unit)
	}
	if value, unit := formatLineCount(999); value != "999" || unit != "行" {
		t.Fatalf("formatLineCount(999) = %q %q", value, unit)
	}
	if got := formatInt(1234567); got != "1,234,567" {
		t.Fatalf("formatInt = %q", got)
	}
	if got := statusLabel("in_review"); got != "审核中" {
		t.Fatalf("statusLabel(in_review) = %q", got)
	}
}

func TestGetAiDeliveryBoardAccess(t *testing.T) {
	f := newCompanyUsageFixture(t, "ai-delivery-board")
	resp := f.request(t, testHandler.GetAiDeliveryBoard, f.owner, f.adminID, "ai-delivery-board")
	if resp.Code != http.StatusOK {
		t.Fatalf("platform admin status = %d, body = %s", resp.Code, resp.Body.String())
	}
	var body struct {
		KPIs       []json.RawMessage `json:"kpis"`
		Pipeline   json.RawMessage   `json:"pipeline"`
		Workspace  string            `json:"workspace"`
		Period     string            `json:"period"`
		Workspaces []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"workspaces"`
	}
	if err := json.Unmarshal(resp.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(body.KPIs) != 6 {
		t.Fatalf("kpis = %d, want 6", len(body.KPIs))
	}
	if len(body.Pipeline) == 0 {
		t.Fatal("pipeline is missing")
	}
	if body.Workspace != "all" {
		t.Fatalf("workspace = %q, want all", body.Workspace)
	}
	if body.Period != "today" {
		t.Fatalf("period = %q, want today", body.Period)
	}
	for _, period := range []string{"7d", "30d", "90d"} {
		resp := f.request(t, testHandler.GetAiDeliveryBoard, f.owner, f.adminID, "ai-delivery-board?period="+period)
		if resp.Code != http.StatusOK {
			t.Fatalf("period %q status = %d, body = %s", period, resp.Code, resp.Body.String())
		}
		var periodBody struct {
			Period string `json:"period"`
		}
		if err := json.Unmarshal(resp.Body.Bytes(), &periodBody); err != nil {
			t.Fatalf("decode period response: %v", err)
		}
		if periodBody.Period != period {
			t.Fatalf("period = %q, want %q", periodBody.Period, period)
		}
	}
	unknownPeriod := f.request(t, testHandler.GetAiDeliveryBoard, f.owner, f.adminID, "ai-delivery-board?period=1y")
	if unknownPeriod.Code != http.StatusBadRequest {
		t.Fatalf("unknown period status = %d, want 400; body = %s", unknownPeriod.Code, unknownPeriod.Body.String())
	}
	if len(body.Workspaces) > 0 {
		id := body.Workspaces[0].ID
		filtered := f.request(t, testHandler.GetAiDeliveryBoard, f.owner, f.adminID, "ai-delivery-board?workspace="+id)
		if filtered.Code != http.StatusOK {
			t.Fatalf("workspace %q status = %d, body = %s", id, filtered.Code, filtered.Body.String())
		}
		var filteredBody struct {
			Workspace string `json:"workspace"`
		}
		if err := json.Unmarshal(filtered.Body.Bytes(), &filteredBody); err != nil {
			t.Fatalf("decode filtered response: %v", err)
		}
		if filteredBody.Workspace != id {
			t.Fatalf("filtered workspace = %q, want %q", filteredBody.Workspace, id)
		}
	}

	unknown := f.request(t, testHandler.GetAiDeliveryBoard, f.owner, f.adminID, "ai-delivery-board?workspace=no-such-workspace")
	if unknown.Code != http.StatusBadRequest {
		t.Fatalf("unknown workspace status = %d, want 400; body = %s", unknown.Code, unknown.Body.String())
	}

	resp = f.request(t, testHandler.GetAiDeliveryBoard, f.member, f.adminID, "ai-delivery-board")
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
	// A non-administrator asking for another workspace is refused.
	resp = f.request(t, testHandler.GetAiDeliveryBoard, f.member, f.adminID, "ai-delivery-board?workspace="+f.otherID)
	if resp.Code != http.StatusForbidden {
		t.Fatalf("member other workspace status = %d, want 403; body = %s", resp.Code, resp.Body.String())
	}
}
