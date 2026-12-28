package workbench

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// sequenceModel returns scripted responses in order so one test can drive
// compound capability calls deterministically.
type sequenceModel struct {
	enabled   bool
	responses []string
	calls     int
	prompts   []string
	systems   []string
	tasks     map[string]TaskState
}

func (m *sequenceModel) ResolveAssistant(_ context.Context, _ Actor, _ string, _ string) (AgentRef, *Unavailable) {
	if !m.enabled {
		return AgentRef{}, &Unavailable{Reason: ReasonAssistantUnconfigured}
	}
	return AgentRef{}, nil
}

func (m *sequenceModel) EnqueueWorkbenchChat(_ context.Context, req ChatTurnEnqueue) (ChatTurnReceipt, error) {
	index := m.calls
	if index >= len(m.responses) {
		index = len(m.responses) - 1
	}
	m.calls++
	m.prompts = append(m.prompts, req.Context.UserPrompt)
	m.systems = append(m.systems, req.Context.SystemPrompt)
	if m.tasks == nil {
		m.tasks = map[string]TaskState{}
	}
	raw := ""
	if len(m.responses) > 0 && index >= 0 {
		raw = m.responses[index]
	}
	result, _ := json.Marshal(map[string]string{"output": raw})
	tc := req.Context
	tc.CarrierChatSessionID = testCarrierChatSessionID
	ctxRaw, err := MarshalChatTurnContext(tc)
	if err != nil {
		return ChatTurnReceipt{}, err
	}
	m.tasks[req.TaskID] = TaskState{ID: req.TaskID, Status: "completed", Context: ctxRaw, Result: result}
	return ChatTurnReceipt{TaskID: req.TaskID, ChatSessionID: testCarrierChatSessionID}, nil
}

func (m *sequenceModel) LoadTask(_ context.Context, taskID string) (TaskState, error) {
	if task, ok := m.tasks[taskID]; ok {
		return task, nil
	}
	return TaskState{}, ErrTaskNotFound
}

func (m *sequenceModel) CancelTask(_ context.Context, _ Actor, taskID string) error {
	if task, ok := m.tasks[taskID]; ok {
		task.Status = "cancelled"
		m.tasks[taskID] = task
	}
	return nil
}

func TestAssistantExtractDraftsIntentReturnsResultsAndValidatesScope(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{
		enabled: true,
		raw: `{"entries":[
			{"category":"business_rule","title":"退款时限","content":"签收后 7 天内可退款","source":"MAT-001"},
			{"category":"open_question","title":"发票规则","content":"是否支持电子发票待确认","source":"MAT-001"}
		]}`,
	}

	var out assistantIntentAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, map[string]any{
		"projectId": testProjectID,
		"intent":    IntentExtractDrafts,
		"message":   "整理所选素材为知识草稿",
		"context": map[string]any{
			"scope":             "preview",
			"materialIds":       []string{"mat-001", "MAT-001"},
			"previewMaterialId": "MAT-001",
		},
	}).Want(http.StatusOK).JSON(&out)

	if !out.Available || out.Intent != IntentExtractDrafts || len(out.Results) != 1 {
		t.Fatalf("response = %+v, want one extract_drafts result", out)
	}
	result := out.Results[0]
	if result.Kind != "drafts" || !result.Available || len(result.Entries) != 2 {
		t.Fatalf("result = %+v, want two drafts", result)
	}
	if out.Reply == "" || len(out.Entries) != 2 {
		t.Fatalf("response = %+v, want reply copy and legacy top-level entries", out)
	}
	if !strings.Contains(model.userPrompt, "MAT-001") {
		t.Fatalf("draft prompt is missing the selected material:\n%s", model.userPrompt)
	}

	cases := []struct {
		name   string
		body   any
		status int
	}{
		{
			name: "empty selection scope",
			body: map[string]any{
				"projectId": testProjectID,
				"intent":    IntentExtractDrafts,
				"context":   map[string]any{"scope": "selection", "materialIds": []string{}},
			},
			status: http.StatusBadRequest,
		},
		{
			name: "unknown context scope",
			body: map[string]any{
				"projectId": testProjectID,
				"intent":    IntentExtractDrafts,
				"context":   map[string]any{"scope": "everything", "materialIds": []string{"MAT-001"}},
			},
			status: http.StatusBadRequest,
		},
		{
			name: "missing selected material",
			body: map[string]any{
				"projectId": testProjectID,
				"intent":    IntentExtractDrafts,
				"context":   map[string]any{"scope": "selection", "materialIds": []string{"MAT-001", "MAT-999"}},
			},
			status: http.StatusNotFound,
		},
		{
			name: "issue id unsupported",
			body: map[string]any{
				"projectId": testProjectID,
				"issueId":   testIssueID,
				"intent":    IntentExtractDrafts,
			},
			status: http.StatusBadRequest,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			freshStore := projectWorkbenchStore(t)
			freshModel := &fakeModel{enabled: true, raw: `{"entries":[]}`}
			callAssistant(t, Endpoint{Store: freshStore, Runner: freshModel}, tc.body).Want(tc.status)
			if freshModel.calls != 0 {
				t.Fatalf("model calls = %d, want none for a rejected request", freshModel.calls)
			}
		})
	}
}

func TestAssistantAutoIntentRoutesDeterministicCompoundSteps(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &sequenceModel{
		enabled: true,
		responses: []string{
			`{"entries":[{"category":"business_rule","title":"退款时限","content":"签收后 7 天内可退款","source":"MAT-001"}]}`,
			`{"questions":[{"title":"退款超期如何处理？","content":"补充超期处理","gapType":"missing_rule","reason":"未说明超期","sources":["MAT-001"],"priority":"high"}]}`,
		},
	}

	var out assistantIntentAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, map[string]any{
		"projectId": testProjectID,
		"intent":    IntentAuto,
		"message":   "先整理所选素材，再扫描知识缺口",
		"context": map[string]any{
			"scope":       "preview",
			"materialIds": []string{"MAT-001"},
		},
	}).Want(http.StatusOK).JSON(&out)

	if !out.Available || out.Intent != IntentAuto {
		t.Fatalf("response = %+v, want an available auto compound reply", out)
	}
	if len(out.Results) != 2 || out.Results[0].Kind != "drafts" || out.Results[1].Kind != "gap_questions" {
		t.Fatalf("results = %+v, want drafts then gap_questions in order", out.Results)
	}
	if !out.Results[0].Available || len(out.Results[0].Entries) != 1 {
		t.Fatalf("draft result = %+v, want one draft", out.Results[0])
	}
	if !out.Results[1].Available || len(out.Results[1].Questions) != 1 {
		t.Fatalf("gap result = %+v, want one gap question", out.Results[1])
	}
	if model.calls != 2 {
		t.Fatalf("model calls = %d, want 2 (draft + gap)", model.calls)
	}
	if !strings.Contains(model.prompts[0], "MAT-001") || !strings.Contains(model.prompts[1], "MAT-001") {
		t.Fatalf("compound prompts should stay within MAT-001 scope: %#v", model.prompts)
	}
}

func TestAssistantAutoIntentRoutesWithoutServerModel(t *testing.T) {
	t.Run("ambiguous message defaults to a project question", func(t *testing.T) {
		store := projectWorkbenchStore(t)
		model := &sequenceModel{
			enabled: true,
			responses: []string{
				`{"reply":"知识库中说明了签收后 7 天内可退款。","grounded":true,"citations":[{"type":"knowledge","id":"BR-001"}],"suggestedQuestions":[]}`,
			},
		}
		var out projectAvailableReply
		callAssistant(t, Endpoint{Store: store, Runner: model}, map[string]any{
			"projectId": testProjectID,
			"intent":    IntentAuto,
			"message":   "随便聊聊",
		}).Want(http.StatusOK).JSON(&out)
		if !out.Available || !strings.Contains(out.Reply, "签收后 7 天内可退款") {
			t.Fatalf("response = %+v, want project question reply", out)
		}
		if len(out.Citations) != 1 || out.Citations[0].ID != "BR-001" {
			t.Fatalf("citations = %+v, want validated BR-001 citation", out.Citations)
		}
		if model.calls != 1 {
			t.Fatalf("model calls = %d, want only the question call", model.calls)
		}
	})

	t.Run("explicit gap phrasing routes gap questions directly", func(t *testing.T) {
		store := projectWorkbenchStore(t)
		model := &sequenceModel{
			enabled: true,
			responses: []string{
				`{"questions":[{"title":"接口异常如何处理？","content":"补充","gapType":"missing_rule","reason":"未说明","sources":["MAT-001"],"priority":"medium"}]}`,
			},
		}
		var out assistantIntentAvailableReply
		callAssistant(t, Endpoint{Store: store, Runner: model}, map[string]any{
			"projectId": testProjectID,
			"intent":    IntentAuto,
			"message":   "帮我扫描知识缺口",
		}).Want(http.StatusOK).JSON(&out)
		if !out.Available || out.Intent != IntentGapQuestions || len(out.Results) != 1 {
			t.Fatalf("response = %+v, want gap_questions intent", out)
		}
		if out.Results[0].Kind != "gap_questions" || len(out.Results[0].Questions) != 1 {
			t.Fatalf("results = %+v, want one gap question", out.Results)
		}
		if model.calls != 1 {
			t.Fatalf("model calls = %d, want only the gap call", model.calls)
		}
	})

	t.Run("rules route explicit extraction without classifier", func(t *testing.T) {
		store := projectWorkbenchStore(t)
		model := &sequenceModel{
			enabled: true,
			responses: []string{
				`{"entries":[{"category":"business_rule","title":"退款时限","content":"签收后 7 天内可退款","source":"MAT-001"}]}`,
			},
		}
		var out assistantIntentAvailableReply
		callAssistant(t, Endpoint{Store: store, Runner: model}, map[string]any{
			"projectId": testProjectID,
			"intent":    IntentAuto,
			"message":   "请把这份访谈整理成知识草稿",
			"context":   map[string]any{"scope": "global"},
		}).Want(http.StatusOK).JSON(&out)
		if !out.Available || out.Intent != IntentExtractDrafts || len(out.Results) != 1 {
			t.Fatalf("response = %+v, want extract_drafts from rule routing", out)
		}
		if model.calls != 1 {
			t.Fatalf("model calls = %d, want only the extraction call", model.calls)
		}
	})
}

func TestAssistantQuestionContextFiltersMaterialsAndValidatesQuotes(t *testing.T) {
	store := projectWorkbenchStore(t)
	addTestMaterial(t, store, "201", "MAT-002 未选素材", "未选素材的机密内容不应进入提示词。")
	model := &fakeModel{
		enabled: true,
		raw: `{
			"reply": "仅基于所选素材回答。",
			"grounded": true,
			"citations": [
				{"type":"material","id":"MAT-001","quote":"客户希望微信渠道也能查询订单。"},
				{"type":"material","id":"MAT-002","quote":"伪造的引文"}
			],
			"suggestedQuestions": []
		}`,
	}

	var out projectAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, map[string]any{
		"projectId": testProjectID,
		"intent":    IntentQuestion,
		"message":   "客户希望怎样查询订单？",
		"context": map[string]any{
			"scope":       "selection",
			"materialIds": []string{"MAT-001", "MAT-002"},
		},
	}).Want(http.StatusOK).JSON(&out)

	if !out.Available || len(out.Citations) != 2 {
		t.Fatalf("response = %+v, want two material citations", out)
	}
	if out.Citations[0].Quote != "客户希望微信渠道也能查询订单。" || out.Citations[0].End <= out.Citations[0].Start {
		t.Fatalf("first citation = %+v, want validated quote with rune offsets", out.Citations[0])
	}
	if out.Citations[1].Quote != "" || out.Citations[1].End != 0 {
		t.Fatalf("second citation = %+v, want fabricated quote dropped", out.Citations[1])
	}

	// Narrow scope again: only MAT-001 should reach the prompt.
	model2 := &fakeModel{enabled: true, raw: `{"reply":"回答。","grounded":false,"citations":[],"suggestedQuestions":[]}`}
	var scoped projectAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model2}, map[string]any{
		"projectId": testProjectID,
		"intent":    IntentQuestion,
		"message":   "未选素材说了什么？",
		"context": map[string]any{
			"scope":       "selection",
			"materialIds": []string{"MAT-001"},
		},
	}).Want(http.StatusOK).JSON(&scoped)
	if !scoped.Available {
		t.Fatalf("scoped response = %+v, want available", scoped)
	}
	if strings.Contains(model2.userPrompt, "MAT-002") || strings.Contains(model2.userPrompt, "未选素材的机密内容") {
		t.Fatalf("selected-scope prompt leaked an unselected material:\n%s", model2.userPrompt)
	}
	if !strings.Contains(model2.userPrompt, "MAT-001") {
		t.Fatalf("selected-scope prompt is missing MAT-001:\n%s", model2.userPrompt)
	}
}

func TestAssistantRejectsMalformedContextBeforeReading(t *testing.T) {
	tooMany := make([]string, 0, maxDraftMaterials+1)
	for i := 0; i < maxDraftMaterials+1; i++ {
		tooMany = append(tooMany, "MAT-001")
	}
	raw, err := json.Marshal(map[string]any{
		"projectId": testProjectID,
		"intent":    IntentQuestion,
		"message":   "问题",
		"context":   map[string]any{"scope": "selection", "materialIds": tooMany},
	})
	if err != nil {
		t.Fatal(err)
	}
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"reply":"不应被调用"}`}
	req := testutil.JSONRequest(http.MethodPost, "/api/workbench/assistant", string(raw))
	actor := Actor{UserID: mustUUID(t, testUserID), WorkspaceID: mustUUID(t, testWorkspaceID)}
	testutil.Call(t, func(w http.ResponseWriter, r *http.Request) {
		Endpoint{Store: store, Runner: model}.Reply(w, r, actor)
	}, req).Want(http.StatusBadRequest)
	if len(store.reads) != 0 || model.calls != 0 {
		t.Fatalf("reads = %v, model calls = %d, want none for rejected context", store.reads, model.calls)
	}
}
