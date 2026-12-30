package handler

import (
	"encoding/json"
	"net/http"
	"testing"
)

func TestSiliconBoardHelpers(t *testing.T) {
	cases := []struct {
		status, name, want string
	}{
		{"in_review", "In Review", "等复核"},
		{"in_progress", "In Progress", "开发中"},
		{"backlog", "Backlog", "待办"},
		{"todo", "Todo", "待办"},
		{"blocked", "Blocked", "阻塞"},
		{"started_2", "待验证", "待验证"},
		{"started_3", "", "方案设计"},
		{"dai_ren_que_ren", "待人确认", "待人确认"},
	}
	for _, tc := range cases {
		if got := siliconStatusLabel(tc.status, tc.name); got != tc.want {
			t.Fatalf("siliconStatusLabel(%q, %q) = %q, want %q", tc.status, tc.name, got, tc.want)
		}
	}
	if got := siliconClusterState("in_review"); got != "review" {
		t.Fatalf("siliconClusterState(in_review) = %q", got)
	}
	if got := siliconClusterState("blocked"); got != "blocked" {
		t.Fatalf("siliconClusterState(blocked) = %q", got)
	}
	if got := siliconClusterState("backlog"); got != "idle" {
		t.Fatalf("siliconClusterState(backlog) = %q", got)
	}
	if got := siliconClusterState("in_progress"); got != "work" {
		t.Fatalf("siliconClusterState(in_progress) = %q", got)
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
		Teams       json.RawMessage `json:"teams"`
		Heart       json.RawMessage `json:"heart"`
		Queue       json.RawMessage `json:"queue"`
	}
	if err := json.Unmarshal(resp.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(body.Teams) == 0 || len(body.Heart) == 0 || len(body.Queue) == 0 {
		t.Fatalf("response is missing teams/heart/queue: %s", resp.Body.String())
	}

	resp = f.request(t, testHandler.GetSiliconBoard, f.member, f.adminID, "silicon-board")
	if resp.Code != http.StatusForbidden {
		t.Fatalf("member status = %d, want 403; body = %s", resp.Code, resp.Body.String())
	}
}
