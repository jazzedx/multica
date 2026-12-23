package workbench

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
)

// scriptedModel returns one canned reply per fixed system prompt so a
// multi-step auto request can be served without the agent queue.
type scriptedModel struct {
	enabled   bool
	responses map[string]string
	calls     int
	systems   []string
	prompts   []string
}

func (m *scriptedModel) Enabled() bool { return m.enabled }

func (m *scriptedModel) GenerateJSON(_ context.Context, _ string, systemPrompt, userPrompt string, _ float64, _ int64) (string, error) {
	m.calls++
	m.systems = append(m.systems, systemPrompt)
	m.prompts = append(m.prompts, userPrompt)
	raw, ok := m.responses[systemPrompt]
	if !ok {
		return "", fmt.Errorf("unexpected system prompt")
	}
	return raw, nil
}

func outdatedRunner() *pendingRunner {
	return &pendingRunner{unavailable: &Unavailable{Reason: ReasonAssistantRuntimeOutdated}}
}

func TestOutdatedRuntimeFallsBackToServerModelForProjectQuestion(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{
		enabled: true,
		raw:     `{"reply":"签收后 7 天内可退款。","grounded":true,"citations":[{"type":"knowledge","id":"BR-001"}],"suggestedQuestions":[]}`,
	}
	runner := outdatedRunner()

	var out projectAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: runner, Model: model}, projectQuestion()).
		Want(http.StatusOK).JSON(&out)

	if !out.Available || out.Reply != "签收后 7 天内可退款。" || !out.Grounded {
		t.Fatalf("response = %+v, want a grounded available reply", out)
	}
	if len(out.Citations) != 1 || out.Citations[0].ID != "BR-001" {
		t.Fatalf("citations = %+v, want BR-001", out.Citations)
	}
	if len(runner.enqueued) != 0 {
		t.Fatalf("enqueued = %d, want none for an outdated runtime", len(runner.enqueued))
	}
	if model.calls != 1 {
		t.Fatalf("model calls = %d, want 1 direct project answer", model.calls)
	}
	if model.systemPrompt != projectSystemPrompt {
		t.Fatal("project question fallback did not use the fixed project system prompt")
	}
	for _, want := range []string{"智能客服项目", "MAT-001", "BR-001", "退款时限是多久？"} {
		if !strings.Contains(model.userPrompt, want) {
			t.Fatalf("project prompt missing %q:\n%s", want, model.userPrompt)
		}
	}
}

func TestOutdatedRuntimeFallsBackToServerModelForGapQuestions(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{
		enabled: true,
		raw: `{"questions":[{
			"title":"退款超期后如何处理？",
			"content":"希望补充超期后的处理流程",
			"gapType":"missing_rule",
			"reason":"素材未说明超期处理",
			"sources":["MAT-001"],
			"priority":"high"
		}]}`,
	}
	runner := outdatedRunner()

	var out gapQuestionsAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: runner, Model: model}, gapQuestion()).
		Want(http.StatusOK).JSON(&out)

	if !out.Available || out.Intent != IntentGapQuestions || len(out.Questions) != 1 {
		t.Fatalf("response = %+v, want one available gap question", out)
	}
	if out.Questions[0].Title != "退款超期后如何处理？" || out.Questions[0].GapType != "missing_rule" {
		t.Fatalf("question = %+v", out.Questions[0])
	}
	if out.Reply == "" || len(out.Results) != 1 || out.Results[0].Kind != "gap_questions" {
		t.Fatalf("response shaping = %+v, want unified gap_questions result", out)
	}
	if len(runner.enqueued) != 0 {
		t.Fatalf("enqueued = %d, want none for an outdated runtime", len(runner.enqueued))
	}
	if model.calls != 1 {
		t.Fatalf("model calls = %d, want 1 direct gap scan", model.calls)
	}
	if model.systemPrompt != gapSystemPrompt {
		t.Fatal("gap fallback did not use the fixed gap system prompt")
	}
	if !strings.Contains(model.userPrompt, "MAT-001") {
		t.Fatalf("gap prompt missing the project material:\n%s", model.userPrompt)
	}
}

func TestOutdatedRuntimeFallsBackToServerModelForIssueQuestion(t *testing.T) {
	store := workbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"reply":"可以派发 PRD 草案。"}`}
	runner := outdatedRunner()

	var out availableReply
	callAssistant(t, Endpoint{Store: store, Runner: runner, Model: model}, question()).
		Want(http.StatusOK).JSON(&out)

	if !out.Available || out.Reply != "可以派发 PRD 草案。" {
		t.Fatalf("response = %+v, want available issue reply", out)
	}
	if len(runner.enqueued) != 0 {
		t.Fatalf("enqueued = %d, want none for an outdated runtime", len(runner.enqueued))
	}
	if model.calls != 1 {
		t.Fatalf("model calls = %d, want 1 direct issue answer", model.calls)
	}
	if model.systemPrompt != systemPrompt {
		t.Fatal("issue question fallback did not use the fixed issue system prompt")
	}
}

func TestOutdatedRuntimeFallsBackToServerModelForRequirementAnalysis(t *testing.T) {
	store := workbenchStore(t)
	store.issue.Description = pgtype.Text{
		String: `支持列表导出。

## 来源追溯

- 来源：客户
- 素材：MAT-001
- 知识条目：BR-001、OQ-001
- 阶段文档：[导出 PRD](mention://doc/doc-prd)
`,
		Valid: true,
	}
	model := &fakeModel{
		enabled: true,
		raw:     `{"reply":"建议先确认 OQ-001。","scopeDraft":["列表导出"],"exclusionDraft":["导入"],"oqSuggestions":[{"id":"OQ-001","decision":"延后","owner":"张三"}]}`,
	}
	runner := outdatedRunner()

	var out availableReply
	callAssistant(t, Endpoint{Store: store, Runner: runner, Model: model}, analysisQuestion()).
		Want(http.StatusOK).JSON(&out)

	if !out.Available || out.Reply != "建议先确认 OQ-001。" {
		t.Fatalf("response = %+v, want available analysis reply", out)
	}
	if len(out.ScopeDraft) != 1 || out.ScopeDraft[0] != "列表导出" || len(out.ExclusionDraft) != 1 {
		t.Fatalf("analysis draft fields = %+v", out)
	}
	if len(out.OQSuggestions) != 1 || out.OQSuggestions[0].ID != "OQ-001" || out.OQSuggestions[0].Owner != "张三" {
		t.Fatalf("oq suggestions = %+v", out.OQSuggestions)
	}
	if len(runner.enqueued) != 0 {
		t.Fatalf("enqueued = %d, want none for an outdated runtime", len(runner.enqueued))
	}
	if model.systemPrompt != analysisSystemPrompt {
		t.Fatal("analysis fallback did not use the fixed analysis system prompt")
	}
	for _, want := range []string{"【来源追溯】", "MAT-001", "BR-001", "OQ-001", "【本次提问】"} {
		if !strings.Contains(model.userPrompt, want) {
			t.Fatalf("analysis prompt missing %q:\n%s", want, model.userPrompt)
		}
	}
}

func TestOutdatedRuntimeFallsBackToServerModelForAutoMultiIntent(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &scriptedModel{
		enabled: true,
		responses: map[string]string{
			draftSystemPrompt: `{"entries":[{"category":"business_rule","title":"退款时限","content":"签收后 7 天内可退款","source":"MAT-001"}]}`,
			gapSystemPrompt:   `{"questions":[{"title":"退款超期后如何处理？","content":"补充超期处理","gapType":"missing_rule","reason":"素材未说明","sources":["MAT-001"],"priority":"medium"}]}`,
		},
	}
	runner := outdatedRunner()

	var out assistantIntentAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: runner, Model: model}, map[string]any{
		"projectId": testProjectID,
		"intent":    IntentAuto,
		"message":   "整理素材草稿并扫描缺口",
	}).Want(http.StatusOK).JSON(&out)

	if !out.Available || out.Intent != IntentAuto || len(out.Results) != 2 {
		t.Fatalf("response = %+v, want available auto reply with two results", out)
	}
	if out.Results[0].Kind != "drafts" || !out.Results[0].Available || len(out.Results[0].Entries) != 1 {
		t.Fatalf("first result = %+v, want one available draft", out.Results[0])
	}
	if out.Results[1].Kind != "gap_questions" || !out.Results[1].Available || len(out.Results[1].Questions) != 1 {
		t.Fatalf("second result = %+v, want one available gap question", out.Results[1])
	}
	if model.calls != 2 {
		t.Fatalf("model calls = %d, want 2 direct steps", model.calls)
	}
	if len(runner.enqueued) != 0 {
		t.Fatalf("enqueued = %d, want none for an outdated runtime", len(runner.enqueued))
	}
}

func TestOutdatedRuntimeFallsBackToServerModelForSpecDraft(t *testing.T) {
	store := specStore(t)
	model := &fakeModel{
		enabled: true,
		raw: `{
			"requirements":[{
				"id":"REQ-001",
				"title":"列表导出",
				"priority":"P1",
				"ruleRefs":["BR-001"],
				"description":"支持按条件导出列表（来源：MAT-001）",
				"coreFlow":["选择条件后导出（来源：MAT-001）"],
				"exceptions":["超期超过 30 天禁止申请（待确认）"],
				"fields":[{"name":"导出范围","control":"下拉选择","validation":"必填","ruleRefs":["BR-001"]}],
				"interactions":["IF 未选择范围 -> 禁用导出按钮"],
				"acceptance":["Given 已选择范围，When 点击导出，Then 生成导出文件（来源：BR-001）"],
				"nonFunctional":{"performance":"待确认","security":"待确认","usability":"待确认","compatibility":"待确认","observability":"待确认","maintainability":"待确认"},
				"sources":["MAT-001","BR-001"],
				"pending":["待确认：导出格式"]
			}],
			"citations":[{"type":"material","id":"MAT-001","quote":"客户希望微信渠道也能查询订单。"}],
			"pending":["待确认：导出上限"]
		}`,
	}
	runner := outdatedRunner()

	var out specDraftAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: runner, Model: model}, specDraftRequest("prd")).
		Want(http.StatusOK).JSON(&out)

	if !out.Available || out.Kind != DraftKindPRD || !strings.Contains(out.Body, "### REQ-001 列表导出") {
		t.Fatalf("response = %+v, want an available PRD draft", out)
	}
	if len(out.Citations) != 1 || out.Citations[0].ID != "MAT-001" {
		t.Fatalf("citations = %+v, want validated MAT-001", out.Citations)
	}
	if len(runner.enqueued) != 0 {
		t.Fatalf("enqueued = %d, want none for an outdated runtime", len(runner.enqueued))
	}
	if model.calls != 1 {
		t.Fatalf("model calls = %d, want 1 direct spec draft", model.calls)
	}
	if model.systemPrompt != specPrdSystemPrompt {
		t.Fatal("spec_draft fallback did not use the dedicated PRD prompt")
	}
}

func TestOutdatedRuntimeFallbackReportsFailuresAndHonorsGuard(t *testing.T) {
	store := projectWorkbenchStore(t)
	runner := outdatedRunner()

	t.Run("upstream failure", func(t *testing.T) {
		model := &fakeModel{enabled: true, err: errors.New("upstream down")}
		var out unavailableReply
		callAssistant(t, Endpoint{Store: store, Runner: runner, Model: model}, projectQuestion()).
			Want(http.StatusOK).JSON(&out)
		if out.Available || out.Reason != ReasonUpstreamFailed || !out.Retryable {
			t.Fatalf("response = %+v, want retryable upstream failure", out)
		}
		if len(runner.enqueued) != 0 {
			t.Fatalf("enqueued = %d, want none for an outdated runtime", len(runner.enqueued))
		}
	})

	t.Run("project guard", func(t *testing.T) {
		model := &fakeModel{enabled: true, raw: `{"reply":"不应被调用"}`}
		callAssistant(t, Endpoint{
			Store:  store,
			Runner: runner,
			Model:  model,
			ProjectGuard: func(w http.ResponseWriter, _ *http.Request, _ string, _ pgtype.UUID) bool {
				w.WriteHeader(http.StatusNotFound)
				return false
			},
		}, projectQuestion()).Want(http.StatusNotFound)
		if model.calls != 0 {
			t.Fatalf("model calls = %d, want none when the project is not visible", model.calls)
		}
	})

	t.Run("model disabled keeps outdated reason", func(t *testing.T) {
		model := &fakeModel{enabled: false}
		var out unavailableReply
		callAssistant(t, Endpoint{Store: store, Runner: runner, Model: model}, projectQuestion()).
			Want(http.StatusOK).JSON(&out)
		if out.Available || out.Reason != ReasonAssistantRuntimeOutdated || out.Retryable {
			t.Fatalf("response = %+v, want non-retryable outdated runtime reason", out)
		}
		if model.calls != 0 {
			t.Fatalf("model calls = %d, want none while the model is unconfigured", model.calls)
		}
	})
}
