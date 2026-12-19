package workbench

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func gapQuestion() map[string]any {
	return map[string]any{"projectId": testProjectID, "intent": IntentGapQuestions}
}

func callGapQuestions(t *testing.T, endpoint Endpoint, body any) *testutil.Response {
	t.Helper()
	actor := Actor{UserID: mustUUID(t, testUserID), WorkspaceID: mustUUID(t, testWorkspaceID)}
	req := testutil.JSONRequest(http.MethodPost, "/api/workbench/assistant", body)
	return testutil.Call(t, func(w http.ResponseWriter, r *http.Request) {
		endpoint.Reply(w, r, actor)
	}, req)
}

func TestGapQuestionsAssembleProjectContextParseAndDeduplicate(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{
		enabled: true,
		raw: `{"questions":[
			{"title":"退款超期后如何处理？","content":"希望补充超期后的处理流程","gapType":"missing_rule","reason":"素材提到 7 天退款但未说明超期处理","sources":["MAT-001","BR-001","MAT-999","BR-001"],"priority":"high"},
			{"title":"退款超期后如何处理？","content":"重复问题应被去重","gapType":"missing_rule","reason":"重复","sources":["MAT-001"],"priority":"high"},
			{"title":"未知分类的问题","content":"x","gapType":"not_a_type","reason":"x","sources":["MAT-001"]},
			{"title":"只引用不存在来源的问题","content":"x","gapType":"missing_rule","reason":"x","sources":["MAT-999"]},
			{"title":"发票规则","content":"补充：是否支持专票","gapType":"missing_boundary","reason":"现有 OQ 未说明专票","sources":["MAT-001"],"priority":"low"},
			{"title":"引用不存在 OQ 的问题","content":"x","gapType":"missing_rule","reason":"x","sources":["OQ-002"]},
			{"title":"接口异常时人工如何处理？","content":"希望确认人工兜底流程","gapType":"missing_boundary","reason":"素材未说明接口失败处理","sources":["MAT-001"],"priority":"urgent"}
		]}`,
	}

	var out gapQuestionsAvailableReply
	callGapQuestions(t, Endpoint{Store: store, Model: model}, gapQuestion()).
		Want(http.StatusOK).
		JSON(&out)

	if !out.Available {
		t.Fatalf("response = %+v, want available gap questions", out)
	}
	if len(out.Questions) != 3 {
		t.Fatalf("questions = %+v, want 3 valid de-duplicated questions", out.Questions)
	}

	first := out.Questions[0]
	if first.Title != "退款超期后如何处理？" || first.GapType != "missing_rule" || first.Priority != "high" {
		t.Fatalf("first question = %+v", first)
	}
	if first.Reason != "素材提到 7 天退款但未说明超期处理" || first.Content != "希望补充超期后的处理流程" {
		t.Fatalf("first question copy = %+v", first)
	}
	if strings.Join(first.Sources, ",") != "MAT-001,BR-001" {
		t.Fatalf("first sources = %v, want MAT-001,BR-001 with unknown and duplicate ids filtered", first.Sources)
	}
	if first.ExistingOqID != "" || first.Updateable {
		t.Fatalf("first question = %+v, want a new question", first)
	}

	updated := out.Questions[1]
	if updated.Title != "发票规则" || updated.ExistingOqID != "OQ-001" || !updated.Updateable {
		t.Fatalf("matched question = %+v, want it marked updateable against OQ-001", updated)
	}
	if strings.Join(updated.Sources, ",") != "MAT-001,OQ-001" {
		t.Fatalf("matched sources = %v, want OQ-001 included", updated.Sources)
	}

	third := out.Questions[2]
	if third.Title != "接口异常时人工如何处理？" || third.Priority != "medium" {
		t.Fatalf("third question = %+v, want invalid priority clamped to medium", third)
	}

	prompt := model.userPrompt
	for _, want := range []string{
		"智能客服项目",
		"MAT-001",
		"客户访谈纪要",
		"客户希望微信渠道也能查询订单。",
		"业务规则",
		"BR-001",
		"退款时限",
		"签收后 7 天内可退款。",
		"已确认",
		"未决 OQ 列表",
		"OQ-001",
		"发票规则",
		"是否支持电子发票待确认。",
		"待确认",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("prompt does not carry %q:\n%s", want, prompt)
		}
	}
	if model.systemPrompt != gapSystemPrompt {
		t.Fatal("the model was not given the fixed gap system prompt")
	}
	for _, want := range []string{"待追问", "missing_rule", "missing_process", "missing_role", "ambiguous_term", "missing_boundary", "unresolved_conflict", "existingOq", "不得编造", "不要输出任何 HTML 注释"} {
		if !strings.Contains(model.systemPrompt, want) {
			t.Fatalf("gap system prompt does not carry %q", want)
		}
	}
}

func TestGapQuestionsScopeFiltersMaterialsAndRejectsOutOfScopeSources(t *testing.T) {
	store := projectWorkbenchStore(t)
	addTestMaterial(t, store, "201", "MAT-002 未选素材", "未选素材的机密内容不应进入提示词。")
	model := &fakeModel{
		enabled: true,
		raw: `{"questions":[
			{"title":"未选素材泄露的问题","content":"x","gapType":"missing_rule","reason":"x","sources":["MAT-002"]},
			{"title":"所选素材的问题","content":"x","gapType":"missing_rule","reason":"x","sources":["MAT-001"]}
		]}`,
	}

	var out gapQuestionsAvailableReply
	callGapQuestions(t, Endpoint{Store: store, Model: model}, map[string]any{
		"projectId":   testProjectID,
		"intent":      IntentGapQuestions,
		"materialIds": []string{"mat-001", "MAT-001"},
	}).Want(http.StatusOK).JSON(&out)

	if !out.Available || len(out.Questions) != 1 || out.Questions[0].Title != "所选素材的问题" {
		t.Fatalf("response = %+v, want only the in-scope question", out)
	}
	if strings.Contains(model.userPrompt, "MAT-002") || strings.Contains(model.userPrompt, "未选素材的机密内容") {
		t.Fatalf("prompt leaked an unselected material:\n%s", model.userPrompt)
	}
	if !strings.Contains(model.userPrompt, "MAT-001") {
		t.Fatalf("prompt is missing the selected material:\n%s", model.userPrompt)
	}
}

func TestGapQuestionsReturnEmptyWithoutModelCallWhenNoUsableMaterialText(t *testing.T) {
	store := projectWorkbenchStore(t)
	store.docs[0].Content = "- 素材类型：访谈纪要\n- 来源：客户访谈\n- 采集时间：2026-12-01\n- 关联需求：无\n- 处理状态：待处理\n\n## 可检索文本\n\n"
	model := &fakeModel{enabled: true, raw: `{"questions":[{"title":"不应返回","gapType":"missing_rule","reason":"x","sources":["MAT-001"]}]}`}

	var out gapQuestionsAvailableReply
	callGapQuestions(t, Endpoint{Store: store, Model: model}, gapQuestion()).
		Want(http.StatusOK).
		JSON(&out)
	if !out.Available || out.Questions == nil || len(out.Questions) != 0 {
		t.Fatalf("response = %+v, want available with an empty questions array", out)
	}
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none when no material has searchable text", model.calls)
	}
}

func TestGapQuestionsAcceptAnEmptyQuestionList(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"questions":[]}`}

	var out gapQuestionsAvailableReply
	callGapQuestions(t, Endpoint{Store: store, Model: model}, gapQuestion()).
		Want(http.StatusOK).
		JSON(&out)
	if !out.Available || out.Questions == nil || len(out.Questions) != 0 {
		t.Fatalf("response = %+v, want available with an empty questions array", out)
	}
}

func TestGapQuestionsReportUnusableModelOutput(t *testing.T) {
	cases := []struct {
		name string
		raw  string
	}{
		{name: "not json", raw: "not json"},
		{name: "missing questions", raw: `{"reply":"x"}`},
		{name: "only invalid gap types", raw: `{"questions":[{"title":"t","gapType":"nope","reason":"r","sources":["MAT-001"]}]}`},
		{name: "only missing sources", raw: `{"questions":[{"title":"t","gapType":"missing_rule","reason":"r","sources":["MAT-999"]}]}`},
		{name: "only empty titles", raw: `{"questions":[{"title":" ","gapType":"missing_rule","reason":"r","sources":["MAT-001"]}]}`},
		{name: "only missing descriptions", raw: `{"questions":[{"title":"t","gapType":"missing_rule","reason":" ","content":" ","sources":["MAT-001"]}]}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := projectWorkbenchStore(t)
			model := &fakeModel{enabled: true, raw: tc.raw}
			var out unavailableReply
			callGapQuestions(t, Endpoint{Store: store, Model: model}, gapQuestion()).
				Want(http.StatusOK).
				JSON(&out)
			if out.Available || out.Reason != reasonBadModelOutput {
				t.Fatalf("response = %+v, want %q", out, reasonBadModelOutput)
			}
		})
	}
}

func TestGapQuestionsReportUpstreamFailureAndUnconfiguredModel(t *testing.T) {
	t.Run("upstream failure", func(t *testing.T) {
		store := projectWorkbenchStore(t)
		model := &fakeModel{enabled: true, err: errors.New("upstream down")}
		var out unavailableReply
		callGapQuestions(t, Endpoint{Store: store, Model: model}, gapQuestion()).
			Want(http.StatusOK).
			JSON(&out)
		if out.Available || out.Reason != reasonUpstreamFailed {
			t.Fatalf("response = %+v, want %q", out, reasonUpstreamFailed)
		}
	})

	t.Run("unconfigured model", func(t *testing.T) {
		store := projectWorkbenchStore(t)
		model := &fakeModel{enabled: false, raw: `{"questions":[]}`}
		guardCalled := false
		var out unavailableReply
		callGapQuestions(t, Endpoint{
			Store: store,
			Model: model,
			ProjectGuard: func(w http.ResponseWriter, _ *http.Request, _ string, _ pgtype.UUID) bool {
				guardCalled = true
				return true
			},
		}, gapQuestion()).Want(http.StatusOK).JSON(&out)
		if out.Available || strings.TrimSpace(out.Reason) == "" {
			t.Fatalf("response = %+v, want unavailable with a reason", out)
		}
		if model.calls != 0 {
			t.Fatalf("model calls = %d, want none while unconfigured", model.calls)
		}
		if guardCalled {
			t.Fatal("project guard was called before the model availability check")
		}
		if len(store.reads) != 1 || store.reads[0] != "GetMemberByUserAndWorkspace" {
			t.Fatalf("reads = %v, want only the membership check", store.reads)
		}
	})
}

func TestGapQuestionsRejectNonMembersAndInvisibleProjects(t *testing.T) {
	t.Run("non-member", func(t *testing.T) {
		store := projectWorkbenchStore(t)
		store.fakeStore.member = nil
		model := &fakeModel{enabled: true, raw: `{"questions":[]}`}
		callGapQuestions(t, Endpoint{Store: store, Model: model}, gapQuestion()).Want(http.StatusForbidden)
		if model.calls != 0 {
			t.Fatalf("model calls = %d, want none for a non-member", model.calls)
		}
		if len(store.reads) != 1 || store.reads[0] != "GetMemberByUserAndWorkspace" {
			t.Fatalf("reads = %v, want only the membership check", store.reads)
		}
	})

	t.Run("project guard denies", func(t *testing.T) {
		store := projectWorkbenchStore(t)
		model := &fakeModel{enabled: true, raw: `{"questions":[]}`}
		callGapQuestions(t, Endpoint{
			Store: store,
			Model: model,
			ProjectGuard: func(w http.ResponseWriter, _ *http.Request, _ string, _ pgtype.UUID) bool {
				w.WriteHeader(http.StatusNotFound)
				return false
			},
		}, gapQuestion()).Want(http.StatusNotFound)
		if model.calls != 0 {
			t.Fatalf("model calls = %d, want none after a denied project", model.calls)
		}
	})

	t.Run("missing project", func(t *testing.T) {
		store := projectWorkbenchStore(t)
		store.fakeStore.project = nil
		model := &fakeModel{enabled: true, raw: `{"questions":[]}`}
		callGapQuestions(t, Endpoint{Store: store, Model: model}, gapQuestion()).Want(http.StatusNotFound)
		if model.calls != 0 {
			t.Fatalf("model calls = %d, want none for a missing project", model.calls)
		}
	})

	t.Run("missing scoped material", func(t *testing.T) {
		store := projectWorkbenchStore(t)
		model := &fakeModel{enabled: true, raw: `{"questions":[]}`}
		callGapQuestions(t, Endpoint{Store: store, Model: model}, map[string]any{
			"projectId":   testProjectID,
			"intent":      IntentGapQuestions,
			"materialIds": []string{"MAT-001", "MAT-999"},
		}).Want(http.StatusNotFound)
		if model.calls != 0 {
			t.Fatalf("model calls = %d, want none for a missing material", model.calls)
		}
	})
}

func TestGapQuestionsRejectInvalidRequestsBeforeReading(t *testing.T) {
	tooMany := make([]string, 0, maxGapMaterialIDs+1)
	for i := 0; i < maxGapMaterialIDs+1; i++ {
		tooMany = append(tooMany, fmt.Sprintf("MAT-%03d", i+1))
	}
	cases := []struct {
		name   string
		body   any
		status int
	}{
		{name: "missing project", body: map[string]any{"intent": IntentGapQuestions}, status: http.StatusBadRequest},
		{name: "issue only", body: map[string]any{"issueId": testIssueID, "intent": IntentGapQuestions}, status: http.StatusBadRequest},
		{name: "issue and project", body: map[string]any{"issueId": testIssueID, "projectId": testProjectID, "intent": IntentGapQuestions}, status: http.StatusBadRequest},
		{name: "non uuid project", body: map[string]any{"projectId": "not-a-uuid", "intent": IntentGapQuestions}, status: http.StatusBadRequest},
		{name: "unknown intent", body: map[string]any{"projectId": testProjectID, "intent": "write_knowledge"}, status: http.StatusBadRequest},
		{name: "empty material ids", body: map[string]any{"projectId": testProjectID, "intent": IntentGapQuestions, "materialIds": []string{}}, status: http.StatusBadRequest},
		{name: "too many material ids", body: map[string]any{"projectId": testProjectID, "intent": IntentGapQuestions, "materialIds": tooMany}, status: http.StatusBadRequest},
		{name: "blank material id", body: map[string]any{"projectId": testProjectID, "intent": IntentGapQuestions, "materialIds": []string{"MAT-001", " "}}, status: http.StatusBadRequest},
		{name: "material ids wrong type", body: map[string]any{"projectId": testProjectID, "intent": IntentGapQuestions, "materialIds": "MAT-001"}, status: http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := projectWorkbenchStore(t)
			model := &fakeModel{enabled: true, raw: `{"questions":[]}`}
			callGapQuestions(t, Endpoint{Store: store, Model: model}, tc.body).Want(tc.status)
			if len(store.reads) != 0 || model.calls != 0 {
				t.Fatalf("reads = %v, model calls = %d, want none for a rejected request", store.reads, model.calls)
			}
		})
	}

	t.Run("malformed json", func(t *testing.T) {
		store := projectWorkbenchStore(t)
		model := &fakeModel{enabled: true, raw: `{"questions":[]}`}
		callGapQuestions(t, Endpoint{Store: store, Model: model}, `{"projectId":`).Want(http.StatusBadRequest)
		if len(store.reads) != 0 || model.calls != 0 {
			t.Fatalf("reads = %v, model calls = %d, want none for malformed json", store.reads, model.calls)
		}
	})
}

func TestGapQuestionsCapCountAndLengths(t *testing.T) {
	store := projectWorkbenchStore(t)
	var items []string
	for i := 0; i < maxGapQuestions+3; i++ {
		items = append(items, fmt.Sprintf(`{"title":"%d-%s","content":"%s","gapType":"missing_rule","reason":"%s","sources":["MAT-001"],"priority":"high"}`,
			i, strings.Repeat("问", maxGapQuestionTitleRunes+10),
			strings.Repeat("补", maxGapQuestionContentRunes+10),
			strings.Repeat("因", maxGapQuestionReasonRunes+10)))
	}
	model := &fakeModel{enabled: true, raw: `{"questions":[` + strings.Join(items, ",") + `]}`}

	var out gapQuestionsAvailableReply
	callGapQuestions(t, Endpoint{Store: store, Model: model}, gapQuestion()).
		Want(http.StatusOK).
		JSON(&out)
	if !out.Available || len(out.Questions) != maxGapQuestions {
		t.Fatalf("response has %d questions (available=%v), want %d", len(out.Questions), out.Available, maxGapQuestions)
	}
	first := out.Questions[0]
	if got := []rune(first.Title); len(got) > maxGapQuestionTitleRunes+1 {
		t.Fatalf("title runes = %d, want <= %d", len(got), maxGapQuestionTitleRunes+1)
	}
	if got := []rune(first.Content); len(got) > maxGapQuestionContentRunes+1 {
		t.Fatalf("content runes = %d, want <= %d", len(got), maxGapQuestionContentRunes+1)
	}
	if got := []rune(first.Reason); len(got) > maxGapQuestionReasonRunes+1 {
		t.Fatalf("reason runes = %d, want <= %d", len(got), maxGapQuestionReasonRunes+1)
	}
}

func TestGapQuestionsReportModelTimeoutAsStructuredUnavailable(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, block: true}

	var out unavailableReply
	callGapQuestions(t, Endpoint{Store: store, Model: model, Timeout: 20 * time.Millisecond}, gapQuestion()).
		Want(http.StatusOK).
		JSON(&out)

	if out.Available {
		t.Fatalf("response = %+v, want unavailable on model timeout", out)
	}
	if out.Reason != reasonModelTimeout {
		t.Fatalf("reason = %q, want %q", out.Reason, reasonModelTimeout)
	}
	if !out.Retryable {
		t.Fatal("retryable = false, want true so the page can offer a retry")
	}
	if model.calls != 1 {
		t.Fatalf("model calls = %d, want 1", model.calls)
	}
}

func TestDefaultReplyTimeoutStaysUnderWebProxyLimit(t *testing.T) {
	const webProxyTimeout = 120 * time.Second
	if defaultReplyTimeout >= webProxyTimeout {
		t.Fatalf("defaultReplyTimeout = %s, want under the %s Web proxy timeout", defaultReplyTimeout, webProxyTimeout)
	}
}
