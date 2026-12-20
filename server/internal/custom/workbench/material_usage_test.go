package workbench

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func addMaterialDoc(t *testing.T, store *projectFakeStore, id, title, status, text string) {
	t.Helper()
	store.docs = append(store.docs, db.Doc{
		ID:          mustUUID(t, id),
		WorkspaceID: store.folders[0].WorkspaceID,
		FolderID:    store.folders[2].ID,
		Title:       title,
		Revision:    1,
		Content: fmt.Sprintf(
			"- 素材类型：访谈纪要\n- 来源：客户访谈\n- 采集时间：2026-12-02\n- 关联需求：无\n- 处理状态：%s\n\n## 可检索文本\n\n%s\n",
			status, text,
		),
	})
}

func TestProjectReplyScopesMaterialsAndReportsUsageAndExcerpts(t *testing.T) {
	store := projectWorkbenchStore(t)
	addMaterialDoc(t, store, "bbbbbbbb-0000-0000-0000-000000000011", "MAT-002 导出访谈", "已处理", "客户希望支持导出 CSV 报表。")
	addMaterialDoc(t, store, "bbbbbbbb-0000-0000-0000-000000000012", "MAT-003 迁移计划", "待处理", "旧系统迁移计划尚未确认。")
	model := &fakeModel{
		enabled: true,
		raw: `{
			"reply":"客户希望支持导出 CSV 报表（MAT-002）。",
			"grounded": true,
			"citations":[{"type":"material","id":"MAT-002","quote":"客户希望支持导出 CSV 报表。"}],
			"suggestedQuestions":[]
		}`,
	}

	var out projectAvailableReply
	callAssistant(t, Endpoint{
		Store:  store,
		Runner: model,
		ProjectGuard: func(_ http.ResponseWriter, _ *http.Request, _ string, _ pgtype.UUID) bool {
			return true
		},
	}, map[string]any{
		"projectId":   testProjectID,
		"stageId":     "docs.workshop",
		"message":     "导出格式是什么？",
		"materialIds": []string{"mat-002"},
	}).Want(http.StatusOK).JSON(&out)

	if !out.Available || !out.Grounded {
		t.Fatalf("response = %+v, want grounded available reply", out)
	}
	if strings.Contains(model.userPrompt, "MAT-003") || strings.Contains(model.userPrompt, "旧系统迁移") {
		t.Fatalf("prompt leaked a material outside the requested scope:\n%s", model.userPrompt)
	}
	for _, want := range []string{"MAT-002", "导出访谈", "客户希望支持导出 CSV 报表。", "已处理"} {
		if !strings.Contains(model.userPrompt, want) {
			t.Fatalf("prompt missing %q:\n%s", want, model.userPrompt)
		}
	}
	if len(out.Citations) != 1 || out.Citations[0].Quote != "客户希望支持导出 CSV 报表。" ||
		out.Citations[0].Start != 0 || out.Citations[0].End <= 0 {
		t.Fatalf("citations = %+v, want exact validated quote with offsets", out.Citations)
	}
	if out.MaterialUsage == nil {
		t.Fatal("materialUsage is nil, want available/used/unused")
	}
	if len(out.MaterialUsage.Available) != 1 || out.MaterialUsage.Available[0].ID != "MAT-002" ||
		!out.MaterialUsage.Available[0].Confirmed || out.MaterialUsage.Available[0].Excerpt != "客户希望支持导出 CSV 报表。" {
		t.Fatalf("materialUsage available = %+v", out.MaterialUsage.Available)
	}
	if len(out.MaterialUsage.Used) != 1 || out.MaterialUsage.Used[0] != "MAT-002" {
		t.Fatalf("materialUsage used = %v", out.MaterialUsage.Used)
	}
	if len(out.MaterialUsage.Unused) != 0 {
		t.Fatalf("materialUsage unused = %v, want none", out.MaterialUsage.Unused)
	}
}

func TestProjectReplyMarksUnusedAndPendingMaterials(t *testing.T) {
	store := projectWorkbenchStore(t)
	addMaterialDoc(t, store, "bbbbbbbb-0000-0000-0000-000000000013", "MAT-002 导出访谈", "已处理", "客户希望支持导出 CSV 报表。")
	addMaterialDoc(t, store, "bbbbbbbb-0000-0000-0000-000000000014", "MAT-003 迁移计划", "待处理", "旧系统迁移计划尚未确认。")
	model := &fakeModel{
		enabled: true,
		raw:     `{"reply":"签收后 7 天内可退款（MAT-001）。","grounded":true,"citations":[{"type":"material","id":"MAT-001"}],"suggestedQuestions":[]}`,
	}

	var out projectAvailableReply
	callAssistant(t, Endpoint{
		Store:  store,
		Runner: model,
		ProjectGuard: func(_ http.ResponseWriter, _ *http.Request, _ string, _ pgtype.UUID) bool {
			return true
		},
	}, projectQuestion()).Want(http.StatusOK).JSON(&out)

	if out.MaterialUsage == nil {
		t.Fatal("materialUsage is nil, want available/used/unused")
	}
	if len(out.MaterialUsage.Available) != 3 {
		t.Fatalf("available = %+v, want all three materials", out.MaterialUsage.Available)
	}
	pending := out.MaterialUsage.Available[2]
	if pending.ID != "MAT-003" || pending.Confirmed || pending.Status != "待处理" {
		t.Fatalf("pending material = %+v, want unconfirmed 待处理", pending)
	}
	if strings.Join(out.MaterialUsage.Used, ",") != "MAT-001" {
		t.Fatalf("used = %v, want MAT-001", out.MaterialUsage.Used)
	}
	if strings.Join(out.MaterialUsage.Unused, ",") != "MAT-002,MAT-003" {
		t.Fatalf("unused = %v, want MAT-002,MAT-003", out.MaterialUsage.Unused)
	}
	if out.MaterialUsage.Available[0].Excerpt != "客户希望微信渠道也能查询订单。" {
		t.Fatalf("excerpt = %q, want server-selected material chunk", out.MaterialUsage.Available[0].Excerpt)
	}
}

func TestProjectPromptReportsIndexAndRetrievalTruncation(t *testing.T) {
	facts := projectFacts{ProjectTitle: "项目", Materials: make([]projectFact, 0, indexMaxMaterials+2)}
	for i := 1; i <= indexMaxMaterials+2; i++ {
		facts.Materials = append(facts.Materials, projectFact{
			ID:      fmt.Sprintf("MAT-%03d", i),
			Title:   fmt.Sprintf("素材 %d", i),
			Meta:    "访谈纪要；处理状态：已处理",
			Status:  "已处理",
			Body:    "无关正文。",
			Related: []string{},
		})
	}
	text, info := facts.promptWithInfo("导出格式是什么？")
	if !info.truncated || len(info.notes) == 0 {
		t.Fatalf("truncation info = %+v, want truncated with notes", info)
	}
	if !strings.Contains(text, "未列出") {
		t.Fatalf("prompt missing truncation marker:\n%s", text)
	}
	foundIndexNote := false
	for _, note := range info.notes {
		if strings.Contains(note, "素材较多") {
			foundIndexNote = true
		}
	}
	if !foundIndexNote {
		t.Fatalf("notes = %v, want material index truncation note", info.notes)
	}
}

func analysisStoreWithMaterials(t *testing.T) *projectFakeStore {
	t.Helper()
	store := projectWorkbenchStore(t)
	projectID := mustUUID(t, testProjectID)
	issueID := mustUUID(t, testIssueID)
	store.fakeStore.issue = &db.Issue{
		ID:          issueID,
		WorkspaceID: store.folders[0].WorkspaceID,
		ProjectID:   projectID,
		Title:       "导出功能需求",
		Description: pgtype.Text{
			String: "支持列表导出。\n\n## 来源追溯\n\n- 来源：客户\n- 素材：MAT-001\n- 知识条目：BR-001\n",
			Valid:  true,
		},
		Status: "research",
	}
	addMaterialDoc(t, store, "bbbbbbbb-0000-0000-0000-000000000021", "MAT-002 折扣访谈", "已处理", "折扣审批需要财务复核。")
	addMaterialDoc(t, store, "bbbbbbbb-0000-0000-0000-000000000022", "MAT-003 迁移计划", "待处理", "旧系统迁移计划尚未确认。")
	return store
}

func TestAnalysisReplySelectsExtraMaterialsAndReportsUsage(t *testing.T) {
	store := analysisStoreWithMaterials(t)
	model := &fakeModel{
		enabled: true,
		raw: `{
			"reply":"折扣审批需要财务复核（MAT-002）；旧系统迁移计划待确认（MAT-003）。",
			"citations":[{"type":"material","id":"MAT-002","quote":"折扣审批需要财务复核。"}],
			"scopeDraft":["折扣审批"]
		}`,
	}
	body := map[string]any{
		"issueId":     testIssueID,
		"projectId":   testProjectID,
		"stageId":     analysisStageID,
		"message":     "折扣审批怎么走？",
		"materialIds": []string{"mat-002", "MAT-003", "MAT-999"},
	}

	var out availableReply
	callAssistant(t, Endpoint{
		Store:  store,
		Runner: model,
		ProjectGuard: func(_ http.ResponseWriter, _ *http.Request, _ string, _ pgtype.UUID) bool {
			return true
		},
	}, body).Want(http.StatusOK).JSON(&out)

	if !out.Available {
		t.Fatalf("response = %+v, want available", out)
	}
	prompt := model.userPrompt
	for _, want := range []string{
		"MAT-001",
		"MAT-002",
		"折扣审批需要财务复核。",
		"本次选择",
		"MAT-003",
		"待确认素材",
		"折扣审批怎么走？",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("analysis prompt missing %q:\n%s", want, prompt)
		}
	}
	if len(out.Citations) != 2 {
		t.Fatalf("citations = %+v, want MAT-002 quote plus synthesized MAT-003", out.Citations)
	}
	if out.Citations[0].ID != "MAT-002" || out.Citations[0].Quote != "折扣审批需要财务复核。" {
		t.Fatalf("citations[0] = %+v, want validated MAT-002 quote", out.Citations[0])
	}
	if out.Citations[1].ID != "MAT-003" || out.Citations[1].Title != "迁移计划" {
		t.Fatalf("citations[1] = %+v, want synthesized MAT-003 citation", out.Citations[1])
	}
	if out.MaterialUsage == nil {
		t.Fatal("materialUsage is nil")
	}
	if len(out.MaterialUsage.Available) != 3 {
		t.Fatalf("available = %+v, want MAT-001/002/003", out.MaterialUsage.Available)
	}
	if out.MaterialUsage.Available[0].ID != "MAT-001" || !out.MaterialUsage.Available[0].Confirmed ||
		out.MaterialUsage.Available[0].Source != "trace" {
		t.Fatalf("trace material = %+v", out.MaterialUsage.Available[0])
	}
	if out.MaterialUsage.Available[2].ID != "MAT-003" || out.MaterialUsage.Available[2].Confirmed ||
		out.MaterialUsage.Available[2].Source != "selected" {
		t.Fatalf("pending selected material = %+v", out.MaterialUsage.Available[2])
	}
	if strings.Join(out.MaterialUsage.Used, ",") != "MAT-002,MAT-003" {
		t.Fatalf("used = %v, want MAT-002,MAT-003", out.MaterialUsage.Used)
	}
	if strings.Join(out.MaterialUsage.Unused, ",") != "MAT-001" {
		t.Fatalf("unused = %v, want MAT-001", out.MaterialUsage.Unused)
	}
	// The missing selected material is reported as a gap in the prompt.
	if !strings.Contains(prompt, "本次选择的素材不存在 MAT-999") {
		t.Fatalf("prompt missing gap for MAT-999:\n%s", prompt)
	}
}

func TestAnalysisRequestRejectsEmptyMaterialIds(t *testing.T) {
	store := analysisStoreWithMaterials(t)
	model := &fakeModel{enabled: true, raw: `{"reply":"不应被调用"}`}
	body := map[string]any{
		"issueId":     testIssueID,
		"projectId":   testProjectID,
		"stageId":     analysisStageID,
		"message":     "请给出范围与 OQ 处理建议",
		"materialIds": []string{},
	}
	callAssistant(t, Endpoint{Store: store, Runner: model}, body).Want(http.StatusBadRequest)
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none", model.calls)
	}
}
