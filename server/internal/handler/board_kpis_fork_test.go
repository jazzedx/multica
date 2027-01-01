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

	wantKeys := []string{"agents", "today-output", "total-output", "today-merge", "cost", "progress", "active-members"}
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
		active := body.KPIs[len(body.KPIs)-1]
		if active.Value == "" || active.Value == "—" || active.Value == "0" {
			t.Errorf("%s active members = %q, want a positive count", name, active.Value)
		}
		if active.Label != "活跃成员" {
			t.Errorf("%s active members label = %q, want 活跃成员", name, active.Label)
		}
		return body.KPIs
	}

	platformResp := f.activity(t, f.owner, f.adminID, "days=1&tz=UTC")
	if platformResp.Totals.ActiveMembers == nil {
		t.Fatal("platform active members is nil")
	}
	platformKPIs := check("member-activity", f.request(t, testHandler.GetCompanyMemberActivity, f.owner, f.adminID, "member-activity?days=1&tz=UTC"))
	if got, want := platformKPIs[len(platformKPIs)-1].Value, formatInt(*platformResp.Totals.ActiveMembers); got != want {
		t.Errorf("platform active members KPI = %q, want totals active members %q", got, want)
	}

	check("ai-delivery-board", f.request(t, testHandler.GetAiDeliveryBoard, f.owner, f.adminID, "ai-delivery-board?period=today&tz=UTC"))
	check("silicon-board", f.request(t, testHandler.GetSiliconBoard, f.owner, f.adminID, "silicon-board?days=1&tz=UTC"))
}
