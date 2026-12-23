package workbench

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func importRequest(message string) map[string]string {
	body := map[string]string{"projectId": testProjectID, "intent": "import_resources"}
	if message != "" {
		body["message"] = message
	}
	return body
}

func TestParseImportMaterialsValidatesCandidates(t *testing.T) {
	if _, ok := parseImportMaterials("not json"); ok {
		t.Fatal("parseImportMaterials accepted malformed JSON")
	}

	candidates := []map[string]string{
		{"path": "./docs\\rules.md", "title": "", "materialType": "规则表或表格", "content": " 第一条规则 "},
		{"path": "DOCS/rules.md", "title": "重复", "materialType": "PDF", "content": "重复内容"},
		{"path": "../secret.md", "title": "越界", "materialType": "PDF", "content": "内容"},
		{"path": "", "title": "缺路径", "materialType": "PDF", "content": "内容"},
		{"path": "docs/empty.md", "title": "空", "materialType": "PDF", "content": "   "},
		{"path": "docs/guide.pdf", "title": "操作手册", "materialType": "未知类型", "content": "手册正文"},
	}
	for index := 0; index < 10; index++ {
		candidates = append(candidates, map[string]string{
			"path":         "docs/extra-" + string(rune('a'+index)) + ".md",
			"title":        "补充",
			"materialType": "项目背景",
			"content":      "补充正文",
		})
	}
	encoded, err := json.Marshal(map[string]any{"materials": candidates})
	if err != nil {
		t.Fatal(err)
	}

	materials, ok := parseImportMaterials(string(encoded))
	if !ok {
		t.Fatal("parseImportMaterials rejected a valid payload")
	}
	if len(materials) != maxImportMaterials {
		t.Fatalf("materials = %d, want capped at %d", len(materials), maxImportMaterials)
	}
	wantFirst := projectImportMaterial{
		Path:         "docs/rules.md",
		Title:        "rules",
		MaterialType: "规则表或表格",
		Content:      "第一条规则",
	}
	if materials[0] != wantFirst {
		t.Fatalf("materials[0] = %+v, want %+v", materials[0], wantFirst)
	}
	wantSecond := projectImportMaterial{
		Path:         "docs/guide.pdf",
		Title:        "操作手册",
		MaterialType: "PDF",
		Content:      "手册正文",
	}
	if materials[1] != wantSecond {
		t.Fatalf("materials[1] = %+v, want %+v", materials[1], wantSecond)
	}
	for _, material := range materials {
		if strings.Contains(material.Path, "..") || strings.HasPrefix(material.Path, "/") {
			t.Fatalf("material path %q was not normalized", material.Path)
		}
	}
}

func TestParseImportMaterialsTruncatesLongContentAndTitle(t *testing.T) {
	longContent := strings.Repeat("字", maxImportContentRunes+50)
	longTitle := strings.Repeat("标", maxImportTitleRunes+20)
	encoded, err := json.Marshal(map[string]any{
		"materials": []map[string]string{{
			"path":         "docs/a.md",
			"title":        longTitle,
			"materialType": "项目背景",
			"content":      longContent,
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	materials, ok := parseImportMaterials(string(encoded))
	if !ok || len(materials) != 1 {
		t.Fatalf("materials = %+v, ok = %t, want one", materials, ok)
	}
	if got := utf8.RuneCountInString(materials[0].Content); got != maxImportContentRunes+1 {
		t.Fatalf("content runes = %d, want %d plus ellipsis", got, maxImportContentRunes)
	}
	if got := utf8.RuneCountInString(materials[0].Title); got != maxImportTitleRunes+1 {
		t.Fatalf("title runes = %d, want %d plus ellipsis", got, maxImportTitleRunes)
	}
}

func TestImportResourcesReturnsEmptyImmediatelyWithoutResources(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"materials":[{"path":"docs/a.md","content":"不应被读取"}]}`}

	var out projectImportAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, importRequest("")).Want(http.StatusOK).JSON(&out)
	if !out.Available || len(out.Materials) != 0 {
		t.Fatalf("response = %+v, want an available empty import list", out)
	}
	if !strings.Contains(out.Reply, "没有找到") {
		t.Fatalf("reply = %q, want an empty-resource message", out.Reply)
	}
	if model.calls != 0 {
		t.Fatalf("runner calls = %d, want none for an immediate empty import", model.calls)
	}
}

func TestImportResourcesQueuesAgentWithProjectResources(t *testing.T) {
	store := projectWorkbenchStore(t)
	store.fakeStore.resources = []db.ProjectResource{
		projectResourceRow("github_repo", "主仓库", []byte(`{"url":"https://github.com/acme/app.git","ref":"main"}`)),
		projectResourceRow("local_directory", "", []byte(`{"local_path":"D:/work/app","label":"本地工作区","execution_mode":"in_place"}`)),
	}
	runner := &pendingRunner{}
	endpoint := Endpoint{Store: store, Runner: runner}

	var pending pendingReply
	callAssistant(t, endpoint, importRequest("只看 docs/")).Want(http.StatusOK).JSON(&pending)
	if !pending.Pending || pending.RequestID == "" {
		t.Fatalf("submit response = %+v, want pending with requestId", pending)
	}
	if len(runner.resolvedKinds) != 1 || runner.resolvedKinds[0] != KindResearchQuestion {
		t.Fatalf("resolved kinds = %v, want [%s]", runner.resolvedKinds, KindResearchQuestion)
	}
	if len(runner.enqueued) != 1 {
		t.Fatalf("enqueued %d tasks, want 1", len(runner.enqueued))
	}
	tc, ok := ParseTaskContext(runner.enqueued[0].Context)
	if !ok {
		t.Fatal("enqueued task context is not a workbench task context")
	}
	if tc.Step != StepImportResources || tc.ResponseMode != ModeProjectImport || tc.Intent != IntentImportResources {
		t.Fatalf("task context step/mode/intent = %q/%q/%q, want import_resources/project_import/import_resources", tc.Step, tc.ResponseMode, tc.Intent)
	}
	if !tc.AttachProjectResources || tc.ProjectID != testProjectID {
		t.Fatalf("task context project = %q attach = %t, want %q with resources", tc.ProjectID, tc.AttachProjectResources, testProjectID)
	}
	if tc.SystemPrompt != importSystemPrompt {
		t.Fatal("import task did not use the fixed import system prompt")
	}
	for _, want := range []string{"智能客服项目", "【项目资源】", "https://github.com/acme/app.git", "D:/work/app", "只看 docs/"} {
		if !strings.Contains(tc.UserPrompt, want) {
			t.Fatalf("import prompt missing %q:\n%s", want, tc.UserPrompt)
		}
	}

	runner.completeAll(`{"materials":[{"path":"./docs\\rules.md","title":"规则文档","materialType":"规则表或表格","content":"规则正文"},{"path":"../secret.md","content":"越界"}]}`)
	var done projectImportAvailableReply
	pollAssistant(t, endpoint, pending.RequestID).Want(http.StatusOK).JSON(&done)
	if !done.Available || len(done.Materials) != 1 {
		t.Fatalf("poll response = %+v, want one normalized material", done)
	}
	want := projectImportMaterial{
		Path:         "docs/rules.md",
		Title:        "规则文档",
		MaterialType: "规则表或表格",
		Content:      "规则正文",
	}
	if done.Materials[0] != want {
		t.Fatalf("material = %+v, want %+v", done.Materials[0], want)
	}
	if !strings.Contains(done.Reply, "1") {
		t.Fatalf("reply = %q, want the material count", done.Reply)
	}
}

func TestImportResourcesReportsBadModelOutput(t *testing.T) {
	store := projectWorkbenchStore(t)
	store.fakeStore.resources = []db.ProjectResource{
		projectResourceRow("github_repo", "主仓库", []byte(`{"url":"https://github.com/acme/app.git"}`)),
	}
	model := &fakeModel{enabled: true, raw: "not json"}

	var out unavailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, importRequest("")).Want(http.StatusOK).JSON(&out)
	if out.Available || out.Reason != reasonBadModelOutput {
		t.Fatalf("response = %+v, want unavailable bad model output", out)
	}
}

func TestImportResourcesRejectsIssueID(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"materials":[]}`}

	callAssistant(t, Endpoint{Store: store, Runner: model}, map[string]string{
		"projectId": testProjectID,
		"intent":    "import_resources",
		"issueId":   testIssueID,
	}).Want(http.StatusBadRequest)
	if model.calls != 0 {
		t.Fatalf("runner calls = %d, want none for a rejected request", model.calls)
	}
}

func TestOutdatedRuntimeReportsImportResourcesUnavailable(t *testing.T) {
	store := projectWorkbenchStore(t)
	store.fakeStore.resources = []db.ProjectResource{
		projectResourceRow("github_repo", "主仓库", []byte(`{"url":"https://github.com/acme/app.git"}`)),
	}
	runner := outdatedRunner()
	model := &fakeModel{enabled: true, raw: `{"materials":[]}`}

	var out unavailableReply
	callAssistant(t, Endpoint{Store: store, Runner: runner, Model: model}, importRequest("")).Want(http.StatusOK).JSON(&out)
	if out.Available || out.Reason != ReasonAssistantRuntimeOutdated {
		t.Fatalf("response = %+v, want outdated runtime unavailable", out)
	}
	if model.calls != 0 || len(runner.enqueued) != 0 {
		t.Fatalf("model calls = %d, enqueued = %d, want none", model.calls, len(runner.enqueued))
	}
}
