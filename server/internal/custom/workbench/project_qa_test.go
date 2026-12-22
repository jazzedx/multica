package workbench

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
)

// A grounded project answer keeps only citations backed by the server's own
// projection, fills canonical titles/types itself, dedupes and caps the
// structured fields, and never trusts a model-supplied title or unknown ID.
func TestProjectReplyReturnsValidatedStructuredFields(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{
		"reply": "签收后 7 天内可退款（BR-001，已确认）。",
		"grounded": true,
		"citations": [
			{"type":"material","id":"mat-001"},
			{"type":"knowledge","id":"BR-001","title":"模型编造标题"},
			{"type":"material","id":"MAT-001"},
			{"type":"knowledge","id":"BR-999","title":"不存在"},
			{"type":"open_question","id":"OQ-001"},
			"bogus",
			{"id":"BP-404"}
		],
		"suggestedQuestions": [
			{"question":"  退款超时如何处理？ ","reason":"  知识库未说明超时规则 "},
			{"question":"退款超时如何处理？","reason":"重复"},
			{"question":"   "},
			"bad",
			{"question":"退款是否需要审批？"},
			{"question":"退款流程是什么？","reason":"补充流程"},
			{"question":"第四条问句？","reason":"超过上限"}
		]
	}`}

	var out projectAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, projectQuestion()).
		Want(http.StatusOK).
		JSON(&out)

	if !out.Available || out.Reply != "签收后 7 天内可退款（BR-001，已确认）。" {
		t.Fatalf("response = %+v, want the reply", out)
	}
	if !out.Grounded {
		t.Fatal("grounded = false, want true with valid citations")
	}
	if len(out.Citations) != 3 {
		t.Fatalf("citations = %+v, want three validated citations", out.Citations)
	}
	wantCitations := []projectCitation{
		{Type: "material", ID: "MAT-001", Title: "客户访谈纪要"},
		{Type: "knowledge", ID: "BR-001", Title: "退款时限"},
		{Type: "open_question", ID: "OQ-001", Title: "发票规则"},
	}
	for index, want := range wantCitations {
		if out.Citations[index] != want {
			t.Fatalf("citation[%d] = %+v, want %+v", index, out.Citations[index], want)
		}
	}
	if len(out.SuggestedQuestions) != 3 {
		t.Fatalf("suggestedQuestions = %+v, want three capped questions", out.SuggestedQuestions)
	}
	if out.SuggestedQuestions[0].Question != "退款超时如何处理？" ||
		out.SuggestedQuestions[0].Reason != "知识库未说明超时规则" {
		t.Fatalf("suggestedQuestions[0] = %+v, want trimmed question and reason", out.SuggestedQuestions[0])
	}
	if out.SuggestedQuestions[1].Question != "退款是否需要审批？" ||
		out.SuggestedQuestions[1].Reason != "" {
		t.Fatalf("suggestedQuestions[1] = %+v, want the question with an empty reason", out.SuggestedQuestions[1])
	}
	if out.SuggestedQuestions[2].Question != "退款流程是什么？" {
		t.Fatalf("suggestedQuestions[2] = %+v, want the third unique question", out.SuggestedQuestions[2])
	}

	if !strings.Contains(model.systemPrompt, "grounded") ||
		!strings.Contains(model.systemPrompt, "suggestedQuestions") ||
		!strings.Contains(model.systemPrompt, "没有找到依据") {
		t.Fatalf("project system prompt is missing structured-answer rules:\n%s", model.systemPrompt)
	}
}

// When the model reports no basis, the answer stays ungrounded, citations are
// dropped and the suggested follow-up questions remain available. A model
// claiming grounding without any real citation is downgraded to ungrounded.
func TestProjectReplyUngroundedAnswerAndFakeGrounding(t *testing.T) {
	cases := map[string]struct {
		raw          string
		wantQuestion int
	}{
		"explicit ungrounded": {
			raw: `{
				"reply": "知识库中没有找到关于退货的依据。",
				"grounded": false,
				"citations": [{"type":"material","id":"MAT-001"}],
				"suggestedQuestions": [
					{"question":"客户对退货的具体规则是什么？","reason":"素材中没有提到退货"},
					{"question":"退货规则是否适用于所有渠道？"}
				]
			}`,
			wantQuestion: 2,
		},
		"claimed grounded with only fabricated citations": {
			raw: `{
				"reply": "签收后 30 天内可退款。",
				"grounded": true,
				"citations": [{"type":"knowledge","id":"BR-999"},{"type":"material","id":"MAT-404"}],
				"suggestedQuestions": [
					{"question":"退款时限究竟是多久？","reason":"知识库没有该依据"}
				]
			}`,
			wantQuestion: 1,
		},
	}
	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			store := projectWorkbenchStore(t)
			model := &fakeModel{enabled: true, raw: testCase.raw}

			var out projectAvailableReply
			callAssistant(t, Endpoint{Store: store, Runner: model}, projectQuestion()).
				Want(http.StatusOK).
				JSON(&out)

			if !out.Available || strings.TrimSpace(out.Reply) == "" {
				t.Fatalf("response = %+v, want an available reply", out)
			}
			if out.Grounded {
				t.Fatal("grounded = true, want false when there is no valid citation")
			}
			if len(out.Citations) != 0 {
				t.Fatalf("citations = %+v, want none for an ungrounded answer", out.Citations)
			}
			if len(out.SuggestedQuestions) != testCase.wantQuestion {
				t.Fatalf("suggestedQuestions = %+v, want %d", out.SuggestedQuestions, testCase.wantQuestion)
			}
		})
	}
}

// A legacy model reply without structured fields still produces the old
// available/reply contract, with empty structured arrays for new clients.
func TestProjectReplyIsBackwardCompatibleWithPlainReplyModelOutput(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"reply":"签收后 7 天内可退款。"}`}

	response := callAssistant(t, Endpoint{Store: store, Runner: model}, projectQuestion()).
		Want(http.StatusOK)

	var raw map[string]any
	if err := json.Unmarshal([]byte(response.Body.String()), &raw); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if raw["available"] != true || raw["reply"] != "签收后 7 天内可退款。" {
		t.Fatalf("response = %v, want available/reply preserved", raw)
	}
	if raw["grounded"] != false {
		t.Fatalf("grounded = %v, want false without structured grounding", raw["grounded"])
	}
	if citations, ok := raw["citations"].([]any); !ok || len(citations) != 0 {
		t.Fatalf("citations = %v, want an empty array", raw["citations"])
	}
	if suggestions, ok := raw["suggestedQuestions"].([]any); !ok || len(suggestions) != 0 {
		t.Fatalf("suggestedQuestions = %v, want an empty array", raw["suggestedQuestions"])
	}
}

// Project-scoped model failures and unusable output keep the existing
// unavailable shape and never carry fake suggestions.
func TestProjectReplyUnavailableHasNoStructuredAnswer(t *testing.T) {
	cases := map[string]struct {
		raw string
		err error
	}{
		"upstream failure": {err: errors.New("upstream refused")},
		"not json":         {raw: "抱歉，我无法回答。"},
		"no reply":         {raw: `{"reply":"  ","grounded":false,"suggestedQuestions":[{"question":"不该出现"}]}`},
		"wrong shape":      {raw: `{"answer":"可以"}`},
	}
	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			store := projectWorkbenchStore(t)
			model := &fakeModel{enabled: true, raw: testCase.raw, err: testCase.err}

			var out unavailableReply
			callAssistant(t, Endpoint{Store: store, Runner: model}, projectQuestion()).
				Want(http.StatusOK).
				JSON(&out)
			if out.Available || strings.TrimSpace(out.Reason) == "" {
				t.Fatalf("response = %+v, want unavailable with a reason", out)
			}
		})
	}
}

// docs.spec free-form Q&A (the docs workbench homepage chat) must use the
// generic project Q&A prompt and parse the reply field; it must not receive
// the PRD draft prompt whose JSON shape has no reply.
func TestDocsSpecFreeFormQuestionUsesQAPromptAndParsesReply(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{
		enabled: true,
		raw:     `{"reply":"上次你完成了 MULT-226 的方案设计。","grounded":false,"citations":[],"suggestedQuestions":[]}`,
	}
	request := map[string]string{
		"projectId": testProjectID,
		"stageId":   SpecStageID,
		"message":   "上次我做啥了",
	}

	var out projectAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, request).
		Want(http.StatusOK).
		JSON(&out)

	if !out.Available || out.Reply != "上次你完成了 MULT-226 的方案设计。" {
		t.Fatalf("response = %+v, want the parsed reply", out)
	}
	if model.systemPrompt != projectSystemPrompt {
		t.Fatal("docs.spec free-form Q&A did not use the generic project Q&A prompt")
	}
	if !strings.Contains(model.systemPrompt, `"reply"`) || strings.Contains(model.systemPrompt, "Given-When-Then") {
		t.Fatalf("docs.spec Q&A prompt has the wrong shape:\n%s", model.systemPrompt)
	}
}

// A PRD draft shape still is not a valid project Q&A answer: when the model
// really returns non-conforming JSON, the structured unavailable reason is
// kept instead of being misread as a reply.
func TestParseProjectReplyAcceptsReplyShapeAndRejectsSpecDraftShape(t *testing.T) {
	parsed, ok := parseProjectReply(
		`{"reply":"上次你完成了 MULT-226 的方案设计。","grounded":false,"citations":[],"suggestedQuestions":[]}`,
		projectFacts{},
	)
	if !ok || strings.TrimSpace(parsed.Reply) == "" {
		t.Fatalf("parseProjectReply(reply shape) = (%+v, %v), want ok with a reply", parsed, ok)
	}
	if _, ok := parseProjectReply(
		`{"requirements":[{"title":"列表导出"}],"citations":[],"pending":["待确认：导出上限"]}`,
		projectFacts{},
	); ok {
		t.Fatal("parseProjectReply(spec draft shape) = ok, want unavailable for missing reply")
	}
}

func TestDocsSpecFreeFormQuestionKeepsUnavailableReasonForDraftShape(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{
		enabled: true,
		raw:     `{"requirements":[{"title":"列表导出"}],"citations":[],"pending":["待确认：导出上限"]}`,
	}
	request := map[string]string{
		"projectId": testProjectID,
		"stageId":   SpecStageID,
		"message":   "上次我做啥了",
	}

	var out unavailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, request).
		Want(http.StatusOK).
		JSON(&out)
	if out.Available || out.Reason != ReasonBadModelOutput {
		t.Fatalf("response = %+v, want %q", out, ReasonBadModelOutput)
	}
}
