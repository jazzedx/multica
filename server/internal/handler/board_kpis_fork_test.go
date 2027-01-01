package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestBoardsShareKpiBand(t *testing.T) {
	f := newCompanyUsageFixture(t, "kpi-band")
	f.adminFx.Issue(t, "kpi band active issue", testutil.Cols{
		"created_at": f.now.Add(-time.Hour),
		"creator_id": f.member,
	})

	wantKeys := []string{"agents", "active-members", "today-output", "total-output", "today-merge", "cost", "progress"}
	check := func(name string, w *httptest.ResponseRecorder) []AiDeliveryKpi {
		t.Helper()
		if w.Code != http.StatusOK {
			t.Fatalf("%s status = %d: %s", name, w.Code, w.Body.String())
		}
		var body struct {
			KPIs []AiDeliveryKpi `json:"kpis"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatalf("%s decode: %v", name, err)
		}
		if len(body.KPIs) != len(wantKeys) {
			t.Fatalf("%s kpis = %d, want %d", name, len(body.KPIs), len(wantKeys))
		}
		for i, key := range wantKeys {
			if body.KPIs[i].Key != key {
				t.Errorf("%s kpi[%d] = %q, want %q", name, i, body.KPIs[i].Key, key)
			}
		}
		members := body.KPIs[1]
		if members.Value == "" || members.Value == "—" || members.Value == "0" {
			t.Errorf("%s members = %q, want a positive count", name, members.Value)
		}
		if members.Label != "成员数" {
			t.Errorf("%s members label = %q, want 成员数", name, members.Label)
		}
		if len(members.Side) != 1 || members.Side[0].Label != "活跃" || members.Side[0].Value == "—" {
			t.Errorf("%s active side = %+v, want 活跃 count", name, members.Side)
		}
		return body.KPIs
	}

	platformResp := f.activity(t, f.owner, f.adminID, "days=1&tz=UTC")
	if platformResp.Totals.ActiveMembers == nil {
		t.Fatal("platform active members is nil")
	}
	platformKPIs := check("member-activity", f.request(t, testHandler.GetCompanyMemberActivity, f.owner, f.adminID, "member-activity?days=1&tz=UTC"))
	if got, want := platformKPIs[1].Value, formatInt(platformResp.Totals.Members); got != want {
		t.Errorf("platform members KPI = %q, want totals members %q", got, want)
	}
	if got, want := platformKPIs[1].Side[0].Value, formatInt(*platformResp.Totals.ActiveMembers)+" 人"; got != want {
		t.Errorf("platform active side = %q, want %q", got, want)
	}

	check("ai-delivery-board", f.request(t, testHandler.GetAiDeliveryBoard, f.owner, f.adminID, "ai-delivery-board?period=today&tz=UTC"))
	check("silicon-board", f.request(t, testHandler.GetSiliconBoard, f.owner, f.adminID, "silicon-board?days=1&tz=UTC"))
}
