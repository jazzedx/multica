package workbench

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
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
		Store:  store,
		Runner: model,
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
		Store:  store,
		Runner: model,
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

	callDrafts(t, Endpoint{Store: store, Runner: model}, draftQuestion()).Want(http.StatusForbidden)
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none for a non-member", model.calls)
	}
}

func TestExtractDraftsStopsWhenGuardDenies(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"entries":[]}`}

	callDrafts(t, Endpoint{
		Store:  store,
		Runner: model,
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
		callDrafts(t, Endpoint{Store: store, Runner: model}, draftQuestion()).Want(http.StatusNotFound)
		if model.calls != 0 {
			t.Fatalf("model calls = %d, want none for a missing project", model.calls)
		}
	})
	t.Run("missing material", func(t *testing.T) {
		store := projectWorkbenchStore(t)
		model := &fakeModel{enabled: true, raw: `{"entries":[]}`}
		callDrafts(t, Endpoint{Store: store, Runner: model}, map[string]string{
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
			callDrafts(t, Endpoint{Store: store, Runner: model}, tc.body).Want(http.StatusBadRequest)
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
	callDrafts(t, Endpoint{Store: store, Runner: model}, draftQuestion()).Want(http.StatusOK).JSON(&out)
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
	callDrafts(t, Endpoint{Store: store, Runner: model}, draftQuestion()).Want(http.StatusOK).JSON(&out)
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
			callDrafts(t, Endpoint{Store: store, Runner: model}, draftQuestion()).Want(http.StatusOK).JSON(&out)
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
	callDrafts(t, Endpoint{Store: store, Runner: model}, draftQuestion()).Want(http.StatusOK).JSON(&out)
	if out.Available || out.Reason != reasonUpstreamFailed {
		t.Fatalf("response = %+v, want %q", out, reasonUpstreamFailed)
	}
}

func addTestMaterial(t *testing.T, store *projectFakeStore, suffix, title, text string) {
	t.Helper()
	workspace := store.folders[0].WorkspaceID
	materialsFolder := store.folders[2].ID
	store.docs = append(store.docs, db.Doc{
		ID:          mustUUID(t, "bbbbbbbb-0000-0000-0000-000000000"+suffix),
		WorkspaceID: workspace,
		FolderID:    materialsFolder,
		Title:       title,
		Revision:    1,
		Content:     "- 素材类型：访谈纪要\n- 来源：客户访谈\n- 采集时间：2026-12-02\n- 关联需求：无\n- 处理状态：已处理\n\n## 可检索文本\n\n" + text + "\n",
	})
}

func TestExtractDraftsMergesRequestedMaterialsAndValidatesSources(t *testing.T) {
	store := projectWorkbenchStore(t)
	addTestMaterial(t, store, "101", "MAT-002 工单访谈", "工单需要在 24 小时内响应。")
	addTestMaterial(t, store, "102", "MAT-003 未选素材", "未选素材的机密内容不应进入提示词。")
	model := &fakeModel{
		enabled: true,
		raw: `{"entries":[
			{"category":"business_rule","title":"退款时限","content":"签收后 7 天内可退款","source":"MAT-002"},
			{"category":"business_rule","title":"退款时限","content":"重复标题应被去重","source":"MAT-001"},
			{"category":"open_question","title":"发票规则","content":"是否支持电子发票待确认","source":"MAT-003"},
			{"category":"business_process","title":"工单响应","content":"工单 24 小时内响应","source":"mat-003"},
			{"category":"business_term","title":"SLA","content":"服务级别约定","source":"mat-001"}
		]}`,
	}

	var out draftsAvailableReply
	callDrafts(t, Endpoint{Store: store, Runner: model}, map[string]any{
		"projectId":   testProjectID,
		"materialIds": []string{"MAT-002", "mat-001", "MAT-002"},
	}).Want(http.StatusOK).JSON(&out)

	if !out.Available {
		t.Fatalf("response = %+v, want available drafts", out)
	}
	if len(out.Entries) != 4 {
		t.Fatalf("entries = %+v, want 4 merged de-duplicated drafts", out.Entries)
	}
	sources := make([]string, 0, len(out.Entries))
	for _, entry := range out.Entries {
		sources = append(sources, entry.Source)
	}
	wantSources := []string{"MAT-002", "MAT-002", "MAT-002", "MAT-001"}
	for i, want := range wantSources {
		if sources[i] != want {
			t.Fatalf("sources = %v, want %v", sources, wantSources)
		}
	}
	for _, entry := range out.Entries {
		if entry.Source == "MAT-003" {
			t.Fatalf("entry %+v leaked an unrequested material source", entry)
		}
	}

	prompt := model.userPrompt
	for _, want := range []string{
		"智能客服项目",
		"MAT-001",
		"MAT-002",
		"客户希望微信渠道也能查询订单。",
		"工单需要在 24 小时内响应。",
		"本次合并多份素材整理",
		"只能从这些 MAT 编号中选择",
		"BR-001",
		"退款时限",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("prompt does not carry %q:\n%s", want, prompt)
		}
	}
	if strings.Contains(prompt, "MAT-003") || strings.Contains(prompt, "未选素材的机密内容") {
		t.Fatalf("prompt leaked a material outside the requested scope:\n%s", prompt)
	}
	if model.systemPrompt != draftSystemPrompt {
		t.Fatal("the model was not given the fixed draft system prompt")
	}
	for _, want := range []string{"source", "MAT-NNN", "不要编造"} {
		if !strings.Contains(model.systemPrompt, want) {
			t.Fatalf("draft system prompt does not carry %q", want)
		}
	}
}

func TestExtractDraftsRejectsInvalidMaterialScopes(t *testing.T) {
	tooMany := make([]string, 0, maxDraftMaterials+1)
	for i := 0; i < maxDraftMaterials+1; i++ {
		tooMany = append(tooMany, fmt.Sprintf("MAT-%03d", i+1))
	}
	cases := []struct {
		name   string
		body   any
		status int
	}{
		{name: "too many material ids", body: map[string]any{"projectId": testProjectID, "materialIds": tooMany}, status: http.StatusBadRequest},
		{name: "empty material ids", body: map[string]any{"projectId": testProjectID, "materialIds": []string{}}, status: http.StatusBadRequest},
		{name: "blank material id", body: map[string]any{"projectId": testProjectID, "materialIds": []string{"MAT-001", " "}}, status: http.StatusBadRequest},
		{name: "material ids wrong type", body: map[string]any{"projectId": testProjectID, "materialIds": "MAT-001"}, status: http.StatusBadRequest},
		{name: "unknown material id", body: map[string]any{"projectId": testProjectID, "materialIds": []string{"MAT-001", "MAT-999"}}, status: http.StatusNotFound},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := projectWorkbenchStore(t)
			model := &fakeModel{enabled: true, raw: `{"entries":[]}`}
			callDrafts(t, Endpoint{Store: store, Runner: model}, tc.body).Want(tc.status)
			if model.calls != 0 {
				t.Fatalf("model calls = %d, want none for a rejected material scope", model.calls)
			}
		})
	}
}

func TestExtractDraftsReturnsEmptyWhenAllSelectedMaterialsHaveNoText(t *testing.T) {
	store := projectWorkbenchStore(t)
	store.docs[0].Content = "- 素材类型：访谈纪要\n- 来源：客户访谈\n- 采集时间：2026-12-01\n- 关联需求：无\n- 处理状态：待处理\n"
	addTestMaterial(t, store, "103", "MAT-004 空文本素材", " ")
	store.docs[len(store.docs)-1].Content = "- 素材类型：访谈纪要\n- 来源：客户访谈\n- 采集时间：2026-12-02\n- 关联需求：无\n- 处理状态：待处理\n\n## 可检索文本\n\n"
	model := &fakeModel{enabled: true, raw: `{"entries":[{"category":"business_rule","title":"x","content":"y"}]}`}

	var out draftsAvailableReply
	callDrafts(t, Endpoint{Store: store, Runner: model}, map[string]any{
		"projectId":   testProjectID,
		"materialIds": []string{"MAT-001", "MAT-004"},
	}).Want(http.StatusOK).JSON(&out)
	if !out.Available || len(out.Entries) != 0 {
		t.Fatalf("response = %+v, want available with no drafts", out)
	}
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none when no selected material has searchable text", model.calls)
	}
}

func TestExtractDraftsSkipsEmptyMaterialsWhenOtherSelectedMaterialsHaveText(t *testing.T) {
	store := projectWorkbenchStore(t)
	addTestMaterial(t, store, "104", "MAT-005 空文本素材", " ")
	store.docs[len(store.docs)-1].Content = "- 素材类型：访谈纪要\n- 来源：客户访谈\n- 采集时间：2026-12-02\n- 关联需求：无\n- 处理状态：待处理\n\n## 可检索文本\n\n"
	model := &fakeModel{
		enabled: true,
		raw:     `{"entries":[{"category":"business_rule","title":"空素材来源","content":"内容","source":"MAT-005"}]}`,
	}

	var out draftsAvailableReply
	callDrafts(t, Endpoint{Store: store, Runner: model}, map[string]any{
		"projectId":   testProjectID,
		"materialIds": []string{"MAT-001", "MAT-005"},
	}).Want(http.StatusOK).JSON(&out)
	if !out.Available || len(out.Entries) != 1 {
		t.Fatalf("response = %+v, want one draft", out)
	}
	if out.Entries[0].Source != "MAT-001" {
		t.Fatalf("source = %q, want the usable requested material MAT-001", out.Entries[0].Source)
	}
	if strings.Contains(model.userPrompt, "MAT-005") || strings.Contains(model.userPrompt, "空文本素材") {
		t.Fatalf("prompt included a material without searchable text:\n%s", model.userPrompt)
	}
}

func TestExtractDraftsValidatesConflictMarkers(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{
		enabled: true,
		raw: `{"entries":[
			{"category":"business_rule","title":"退款新口径","content":"14 天内可退款","source":"MAT-001","conflictWith":"br-001","conflictReason":"与现行 7 天口径冲突"},
			{"category":"business_rule","title":"越界冲突","content":"未知旧条目","source":"MAT-001","conflictWith":"BR-999","conflictReason":"不存在的条目"}
		]}`,
	}

	var out draftsAvailableReply
	callDrafts(t, Endpoint{Store: store, Runner: model}, draftQuestion()).Want(http.StatusOK).JSON(&out)
	if !out.Available || len(out.Entries) != 2 {
		t.Fatalf("response = %+v, want two drafts", out)
	}
	if out.Entries[0].ConflictWith != "BR-001" || out.Entries[0].ConflictReason != "与现行 7 天口径冲突" {
		t.Fatalf("valid conflict marker must be canonicalized and kept: %+v", out.Entries[0])
	}
	if out.Entries[1].ConflictWith != "" || out.Entries[1].ConflictReason != "" {
		t.Fatalf("unknown conflict target must be cleared: %+v", out.Entries[1])
	}
	for _, want := range []string{"conflictWith", "conflictReason"} {
		if !strings.Contains(draftSystemPrompt, want) {
			t.Fatalf("draft system prompt must mention %q", want)
		}
	}
}

func TestExtractDraftsRefusesANonMemberForMaterialScope(t *testing.T) {
	store := projectWorkbenchStore(t)
	store.fakeStore.member = nil
	model := &fakeModel{enabled: true, raw: `{"entries":[]}`}

	callDrafts(t, Endpoint{Store: store, Runner: model}, map[string]any{
		"projectId":   testProjectID,
		"materialIds": []string{"MAT-001"},
	}).Want(http.StatusForbidden)
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none for a non-member", model.calls)
	}
}

func TestExtractDraftsReportModelTimeoutAsStructuredUnavailable(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, block: true}

	var out unavailableReply
	callDrafts(t, Endpoint{Store: store, Runner: model, Timeout: 20 * time.Millisecond}, draftQuestion()).
		Want(http.StatusOK).
		JSON(&out)

	if out.Available || out.Reason != ReasonAssistantSubmitTimeout || !out.Retryable {
		t.Fatalf("response = %+v, want retryable %q", out, ReasonAssistantSubmitTimeout)
	}
}

func TestExtractDraftsReportsOutdatedRuntimeWithoutServerFallback(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{
		enabled: true,
		raw:     `{"entries":[{"category":"business_rule","title":"退款时限","content":"签收后 7 天内可退款","source":"MAT-001"}]}`,
	}
	runner := &pendingRunner{unavailable: &Unavailable{Reason: ReasonAssistantRuntimeOutdated}}

	var out unavailableReply
	callDrafts(t, Endpoint{Store: store, Runner: runner, Model: model}, draftQuestion()).
		Want(http.StatusOK).
		JSON(&out)
	if out.Available || out.Reason != ReasonAssistantRuntimeOutdated || out.Retryable {
		t.Fatalf("response = %+v, want non-retryable outdated runtime reason", out)
	}
	if len(runner.enqueued) != 0 {
		t.Fatalf("enqueued = %d, want none for an unavailable runtime", len(runner.enqueued))
	}
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want 0: text materials must not fall back to the server model", model.calls)
	}
}

func TestExtractDraftsReportsOutdatedWhenRuntimeUnavailableAndModelDisabled(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: false}
	runner := &pendingRunner{unavailable: &Unavailable{Reason: ReasonAssistantRuntimeOutdated}}

	var out unavailableReply
	callDrafts(t, Endpoint{Store: store, Runner: runner, Model: model}, draftQuestion()).
		Want(http.StatusOK).
		JSON(&out)
	if out.Available || out.Reason != ReasonAssistantRuntimeOutdated || out.Retryable {
		t.Fatalf("response = %+v, want non-retryable outdated runtime reason", out)
	}
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none while the model is unconfigured", model.calls)
	}
	if len(runner.enqueued) != 0 {
		t.Fatalf("enqueued = %d, want none for an outdated runtime", len(runner.enqueued))
	}
}

func TestExtractDraftsValidatesQuoteConfidenceAndExtras(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{
		enabled: true,
		raw: `{"entries":[
			{"category":"business_rule","title":"渠道查询","content":"客户希望微信渠道也能查询订单","source":"MAT-001","quote":"客户希望微信渠道也能查询订单。","confidence":"高","secondaryType":"系统","flowStage":"AS-IS"},
			{"category":"business_rule","title":"改写引文","content":"客户需要微信查单","source":"MAT-001","quote":"客户需要在微信上查询订单","confidence":"高"},
			{"category":"business_process","title":"订单查询流程","content":"客户在微信渠道查询订单","source":"MAT-001","quote":"客户希望微信渠道也能查询订单。","confidence":"很高","secondaryType":"系统","flowStage":"as-is"},
			{"category":"pain_goal","title":"渠道痛点","content":"现有渠道覆盖不足","source":"MAT-001","secondaryType":"数据对象","flowStage":"TO-BE"}
		]}`,
	}

	var out draftsAvailableReply
	callDrafts(t, Endpoint{Store: store, Runner: model}, draftQuestion()).Want(http.StatusOK).JSON(&out)

	if !out.Available || len(out.Entries) != 4 {
		t.Fatalf("response = %+v, want 4 entries", out)
	}

	verbatim := out.Entries[0]
	if verbatim.Quote != "客户希望微信渠道也能查询订单。" {
		t.Fatalf("verbatim quote = %q, want the source excerpt", verbatim.Quote)
	}
	if verbatim.Confidence != "高" {
		t.Fatalf("verbatim confidence = %q, want 高", verbatim.Confidence)
	}
	if verbatim.SecondaryType != "" || verbatim.FlowStage != "" {
		t.Fatalf("business_rule extras = %q/%q, want both cleared", verbatim.SecondaryType, verbatim.FlowStage)
	}

	paraphrase := out.Entries[1]
	if paraphrase.Quote != "" {
		t.Fatalf("paraphrase quote = %q, want cleared", paraphrase.Quote)
	}
	if paraphrase.Confidence != "低" {
		t.Fatalf("paraphrase confidence = %q, want 低", paraphrase.Confidence)
	}

	process := out.Entries[2]
	if process.Quote != "客户希望微信渠道也能查询订单。" {
		t.Fatalf("process quote = %q", process.Quote)
	}
	if process.Confidence != "中" {
		t.Fatalf("unknown confidence = %q, want 中", process.Confidence)
	}
	if process.SecondaryType != "系统" || process.FlowStage != "AS-IS" {
		t.Fatalf("business_process extras = %q/%q, want 系统/AS-IS", process.SecondaryType, process.FlowStage)
	}

	pain := out.Entries[3]
	if pain.Quote != "" || pain.Confidence != "低" {
		t.Fatalf("no-quote entry = %q/%q, want empty quote and 低", pain.Quote, pain.Confidence)
	}
	if pain.SecondaryType != "" || pain.FlowStage != "" {
		t.Fatalf("pain_goal extras = %q/%q, want 数据对象/TO-BE rejected", pain.SecondaryType, pain.FlowStage)
	}
}

func TestValidateDraftExtrasFoldsWhitespaceWhenMatchingQuotes(t *testing.T) {
	prep := draftPrep{usable: []knowledgebase.MaterialDoc{{
		MaterialID:     "MAT-001",
		SearchableText: "客户希望\n微信渠道也能查询订单。",
	}}}
	drafts := []draftItem{
		{Category: "business_rule", Quote: "客户希望 微信渠道也能查询订单。", Confidence: "高"},
		{Category: "business_rule", Quote: "客户希望\u3000微信渠道也能查询订单。", Confidence: "高"},
		{Category: "business_rule", Quote: "微信渠道也能下单。", Confidence: "高"},
	}
	prep.validateDraftExtras(drafts)

	if drafts[0].Quote == "" || drafts[0].Confidence != "高" {
		t.Fatalf("folded quote = %q/%q, want kept", drafts[0].Quote, drafts[0].Confidence)
	}
	if drafts[1].Quote == "" || drafts[1].Confidence != "高" {
		t.Fatalf("full-width space quote = %q/%q, want kept", drafts[1].Quote, drafts[1].Confidence)
	}
	if drafts[2].Quote != "" || drafts[2].Confidence != "低" {
		t.Fatalf("partial quote = %q/%q, want cleared and 低", drafts[2].Quote, drafts[2].Confidence)
	}
	if got := collapseDraftWhitespace(" a\n b\u3000c "); got != "a b c" {
		t.Fatalf("collapseDraftWhitespace = %q", got)
	}
}
