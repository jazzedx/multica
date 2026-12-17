package workbench

import (
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func draftQuestion() map[string]string {
	return map[string]string{"projectId": testProjectID, "materialId": "MAT-001"}
}

func callDrafts(t *testing.T, endpoint Endpoint, body any) *testutil.Response {
	t.Helper()
	actor := Actor{UserID: mustUUID(t, testUserID), WorkspaceID: mustUUID(t, testWorkspaceID)}
	req := testutil.JSONRequest(http.MethodPost, "/api/workbench/knowledge-drafts", body)
	return testutil.Call(t, func(w http.ResponseWriter, r *http.Request) {
		endpoint.ExtractDrafts(w, r, actor)
	}, req)
}

func TestExtractDraftsAnswersFromMaterialAndForcesSource(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{
		enabled: true,
		raw: `{"entries":[
			{"category":"business_rule","title":"退款时限","content":"签收后 7 天内可退款","source":"模型伪造"},
			{"category":"unknown","title":"忽略","content":"未知分类"},
			{"category":"open_question","title":"发票规则","content":"是否支持电子发票"},
			{"category":"business_rule","title":"退款时限","content":"重复标题"}
		]}`,
	}
	guardCalled := false

	var out draftsAvailableReply
	callDrafts(t, Endpoint{
		Store: store,
		Model: model,
		ProjectGuard: func(_ http.ResponseWriter, _ *http.Request, workspaceID string, _ pgtype.UUID) bool {
			guardCalled = true
			return workspaceID == testWorkspaceID
		},
	}, draftQuestion()).Want(http.StatusOK).JSON(&out)

	if !guardCalled {
		t.Fatal("project guard was not called")
	}
	if !out.Available {
		t.Fatalf("response = %+v, want available drafts", out)
	}
	if len(out.Entries) != 2 {
		t.Fatalf("entries = %+v, want 2 valid de-duplicated drafts", out.Entries)
	}
	if out.Entries[0].Category != "business_rule" || out.Entries[0].Title != "退款时限" {
		t.Fatalf("first draft = %+v", out.Entries[0])
	}
	if out.Entries[0].Source != "MAT-001" {
		t.Fatalf("draft source = %q, want material id MAT-001", out.Entries[0].Source)
	}
	if out.Entries[1].Category != "open_question" || out.Entries[1].Source != "MAT-001" {
		t.Fatalf("second draft = %+v", out.Entries[1])
	}

	prompt := model.userPrompt
	for _, want := range []string{
		"智能客服项目",
		"MAT-001",
		"客户访谈纪要",
		"访谈纪要",
		"客户访谈",
		"2026-12-01",
		"客户希望微信渠道也能查询订单。",
		"BR-001",
		"退款时限",
		"签收后 7 天内可退款。",
		"OQ-001",
		"发票规则",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("prompt does not carry %q:\n%s", want, prompt)
		}
	}
	if model.systemPrompt != draftSystemPrompt {
		t.Fatal("the model was not given the fixed draft system prompt")
	}
	for _, want := range []string{"business_rule", "open_question", "待确认问题", "不要编造"} {
		if !strings.Contains(model.systemPrompt, want) {
			t.Fatalf("draft system prompt does not carry %q", want)
		}
	}
}

func TestExtractDraftsShortCircuitsWhenTheModelIsUnconfigured(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: false, raw: `{"entries":[]}`}
	guardCalled := false

	var out unavailableReply
	callDrafts(t, Endpoint{
		Store: store,
		Model: model,
		ProjectGuard: func(w http.ResponseWriter, _ *http.Request, _ string, _ pgtype.UUID) bool {
			guardCalled = true
			return true
		},
	}, draftQuestion()).Want(http.StatusOK).JSON(&out)

	if out.Available || strings.TrimSpace(out.Reason) == "" {
		t.Fatalf("response = %+v, want unavailable with a reason", out)
	}
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none while the model is unconfigured", model.calls)
	}
	if guardCalled {
		t.Fatal("project guard was called before the model availability check")
	}
	if len(store.reads) != 1 || store.reads[0] != "GetMemberByUserAndWorkspace" {
		t.Fatalf("reads = %v, want only the membership check", store.reads)
	}
}

func TestExtractDraftsRefusesANonMember(t *testing.T) {
	store := projectWorkbenchStore(t)
	store.fakeStore.member = nil
	model := &fakeModel{enabled: true, raw: `{"entries":[]}`}

	callDrafts(t, Endpoint{Store: store, Model: model}, draftQuestion()).Want(http.StatusForbidden)
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none for a non-member", model.calls)
	}
}

func TestExtractDraftsStopsWhenGuardDenies(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"entries":[]}`}

	callDrafts(t, Endpoint{
		Store: store,
		Model: model,
		ProjectGuard: func(w http.ResponseWriter, _ *http.Request, _ string, _ pgtype.UUID) bool {
			w.WriteHeader(http.StatusNotFound)
			return false
		},
	}, draftQuestion()).Want(http.StatusNotFound)
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none after a denied project", model.calls)
	}
}

func TestExtractDraftsReportsMissingProjectAndMaterial(t *testing.T) {
	t.Run("missing project", func(t *testing.T) {
		store := projectWorkbenchStore(t)
		store.fakeStore.project = nil
		model := &fakeModel{enabled: true, raw: `{"entries":[]}`}
		callDrafts(t, Endpoint{Store: store, Model: model}, draftQuestion()).Want(http.StatusNotFound)
		if model.calls != 0 {
			t.Fatalf("model calls = %d, want none for a missing project", model.calls)
		}
	})
	t.Run("missing material", func(t *testing.T) {
		store := projectWorkbenchStore(t)
		model := &fakeModel{enabled: true, raw: `{"entries":[]}`}
		callDrafts(t, Endpoint{Store: store, Model: model}, map[string]string{
			"projectId":  testProjectID,
			"materialId": "MAT-999",
		}).Want(http.StatusNotFound)
		if model.calls != 0 {
			t.Fatalf("model calls = %d, want none for a missing material", model.calls)
		}
	})
}

func TestExtractDraftsRejectsBadRequests(t *testing.T) {
	cases := []struct {
		name string
		body any
	}{
		{name: "bad project id", body: map[string]string{"projectId": "not-a-uuid", "materialId": "MAT-001"}},
		{name: "missing project id", body: map[string]string{"materialId": "MAT-001"}},
		{name: "missing material id", body: map[string]string{"projectId": testProjectID}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := projectWorkbenchStore(t)
			model := &fakeModel{enabled: true, raw: `{"entries":[]}`}
			callDrafts(t, Endpoint{Store: store, Model: model}, tc.body).Want(http.StatusBadRequest)
			if model.calls != 0 {
				t.Fatalf("model calls = %d, want none for a rejected request", model.calls)
			}
		})
	}
}

func TestExtractDraftsReturnsEmptyWithoutModelCallWhenMaterialHasNoText(t *testing.T) {
	store := projectWorkbenchStore(t)
	store.docs[0].Content = "- 素材类型：访谈纪要\n- 来源：客户访谈\n- 采集时间：2026-12-01\n- 关联需求：无\n- 处理状态：待处理\n"
	model := &fakeModel{enabled: true, raw: `{"entries":[{"category":"business_rule","title":"x","content":"y"}]}`}

	var out draftsAvailableReply
	callDrafts(t, Endpoint{Store: store, Model: model}, draftQuestion()).Want(http.StatusOK).JSON(&out)
	if !out.Available || len(out.Entries) != 0 {
		t.Fatalf("response = %+v, want available with no drafts", out)
	}
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none when the material has no searchable text", model.calls)
	}
}

func TestExtractDraftsAcceptsAnEmptyEntryList(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"entries":[]}`}

	var out draftsAvailableReply
	callDrafts(t, Endpoint{Store: store, Model: model}, draftQuestion()).Want(http.StatusOK).JSON(&out)
	if !out.Available || out.Entries == nil || len(out.Entries) != 0 {
		t.Fatalf("response = %+v, want available with an empty entries array", out)
	}
}

func TestExtractDraftsReportsUnusableModelOutput(t *testing.T) {
	cases := []struct {
		name string
		raw  string
	}{
		{name: "not json", raw: "not json"},
		{name: "missing entries", raw: `{"reply":"x"}`},
		{name: "only unknown categories", raw: `{"entries":[{"category":"nope","title":"t","content":"c"}]}`},
		{name: "only empty entries", raw: `{"entries":[{"category":"business_rule","title":" ","content":"c"}]}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := projectWorkbenchStore(t)
			model := &fakeModel{enabled: true, raw: tc.raw}
			var out unavailableReply
			callDrafts(t, Endpoint{Store: store, Model: model}, draftQuestion()).Want(http.StatusOK).JSON(&out)
			if out.Available || out.Reason != reasonBadModelOutput {
				t.Fatalf("response = %+v, want %q", out, reasonBadModelOutput)
			}
		})
	}
}

func TestExtractDraftsReportsUpstreamFailure(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, err: errors.New("upstream down")}
	var out unavailableReply
	callDrafts(t, Endpoint{Store: store, Model: model}, draftQuestion()).Want(http.StatusOK).JSON(&out)
	if out.Available || out.Reason != reasonUpstreamFailed {
		t.Fatalf("response = %+v, want %q", out, reasonUpstreamFailed)
	}
}
