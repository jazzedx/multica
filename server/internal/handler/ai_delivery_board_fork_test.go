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
		KPIs      []json.RawMessage `json:"kpis"`
		Pipeline  json.RawMessage   `json:"pipeline"`
		Workflow  string            `json:"workflow"`
		Workflows []struct {
			Name string `json:"name"`
		} `json:"workflows"`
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
	if body.Workflow != "all" {
		t.Fatalf("workflow = %q, want all", body.Workflow)
	}
	if len(body.Workflows) > 0 {
		name := body.Workflows[0].Name
		filtered := f.request(t, testHandler.GetAiDeliveryBoard, f.owner, f.adminID, "ai-delivery-board?workflow="+name)
		if filtered.Code != http.StatusOK {
			t.Fatalf("workflow %q status = %d, body = %s", name, filtered.Code, filtered.Body.String())
		}
		var filteredBody struct {
			Workflow string `json:"workflow"`
		}
		if err := json.Unmarshal(filtered.Body.Bytes(), &filteredBody); err != nil {
			t.Fatalf("decode filtered response: %v", err)
		}
		if filteredBody.Workflow != name {
			t.Fatalf("filtered workflow = %q, want %q", filteredBody.Workflow, name)
		}
	}

	unknown := f.request(t, testHandler.GetAiDeliveryBoard, f.owner, f.adminID, "ai-delivery-board?workflow=no-such-workflow")
	if unknown.Code != http.StatusBadRequest {
		t.Fatalf("unknown workflow status = %d, want 400; body = %s", unknown.Code, unknown.Body.String())
	}

	resp = f.request(t, testHandler.GetAiDeliveryBoard, f.member, f.adminID, "ai-delivery-board")
	if resp.Code != http.StatusForbidden {
		t.Fatalf("member status = %d, want 403; body = %s", resp.Code, resp.Body.String())
	}
}
