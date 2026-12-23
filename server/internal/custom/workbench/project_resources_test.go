package workbench

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func projectResourceRow(resourceType, label string, ref []byte) db.ProjectResource {
	row := db.ProjectResource{ResourceType: resourceType, ResourceRef: ref}
	if label != "" {
		row.Label = pgtype.Text{String: label, Valid: true}
	}
	return row
}

func TestProjectResourceFactsNormalizesRows(t *testing.T) {
	rows := []db.ProjectResource{
		projectResourceRow("github_repo", "主仓库", []byte(`{"url":" https://github.com/acme/app.git ","ref":" develop "}`)),
		projectResourceRow("github_repo", "", []byte(`{"url":""}`)),
		projectResourceRow("github_repo", "", []byte(`not-json`)),
		projectResourceRow("local_directory", "", []byte(`{"local_path":"D:/work/app","label":"本地工作区","execution_mode":"worktree"}`)),
		projectResourceRow("local_directory", "", []byte(`{"local_path":""}`)),
		projectResourceRow("unknown", "忽略", []byte(`{"url":"https://example.test"}`)),
	}
	got := projectResourceFacts(rows)
	want := []projectResourceFact{
		{Type: "github_repo", URL: "https://github.com/acme/app.git", Ref: "develop", Label: "主仓库"},
		{Type: "local_directory", LocalPath: "D:/work/app", Label: "本地工作区", ExecutionMode: "worktree"},
	}
	if len(got) != len(want) {
		t.Fatalf("facts = %+v, want %+v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("fact[%d] = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestWriteProjectResourcesRendersReadOnlyPointers(t *testing.T) {
	var b strings.Builder
	if writeProjectResources(&b, nil) {
		t.Fatal("writeProjectResources returned true with no resources")
	}
	if b.Len() != 0 {
		t.Fatalf("builder = %q, want empty", b.String())
	}
	ok := writeProjectResources(&b, []projectResourceFact{
		{Type: "github_repo", URL: "https://github.com/acme/app.git", Ref: "main", Label: "主仓库"},
		{Type: "local_directory", LocalPath: "D:/work/app", Label: "本地工作区", ExecutionMode: "worktree"},
	})
	if !ok {
		t.Fatal("writeProjectResources returned false with resources")
	}
	out := b.String()
	for _, want := range []string{
		"【项目资源】",
		"https://github.com/acme/app.git",
		"起点：main",
		"名称：主仓库",
		"本地工作区",
		"D:/work/app",
		"执行方式：worktree",
		"只读",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("rendered resources missing %q:\n%s", want, out)
		}
	}
}

func TestResearchStageUsesProjectResources(t *testing.T) {
	cases := map[string]bool{
		"":                   true,
		"research.knowledge": true,
		"research.report":    true,
		"research.meeting":   true,
		"docs.prd":           false,
		"docs.analysis":      false,
		"docs.workshop":      false,
		"DOCS.architecture":  false,
	}
	for stage, want := range cases {
		if got := researchStageUsesProjectResources(stage); got != want {
			t.Fatalf("researchStageUsesProjectResources(%q) = %t, want %t", stage, got, want)
		}
	}
}

func TestNormalizeCitedFilePath(t *testing.T) {
	valid := map[string]string{
		"docs/rules.md":     "docs/rules.md",
		"./docs//rules.md":  "docs/rules.md",
		`docs\sub\guide.md`: "docs/sub/guide.md",
		" README.md ":       "README.md",
	}
	for raw, want := range valid {
		got, ok := normalizeCitedFilePath(raw)
		if !ok || got != want {
			t.Fatalf("normalizeCitedFilePath(%q) = (%q, %t), want (%q, true)", raw, got, ok, want)
		}
	}
	invalid := []string{
		"",
		"/etc/passwd",
		`C:\repo\a.md`,
		"docs/../secret.md",
		"docs/../../a.md",
		"docs/a:b.md",
		strings.Repeat("a/", 151) + "a.md",
	}
	for _, raw := range invalid {
		if got, ok := normalizeCitedFilePath(raw); ok {
			t.Fatalf("normalizeCitedFilePath(%q) = (%q, true), want rejected", raw, got)
		}
	}
}

func TestParseCitationsAllowsFileCitationsOnlyWithProjectResources(t *testing.T) {
	rawItems := []json.RawMessage{
		json.RawMessage(`{"type":"file","path":"./docs\\rules.md","quote":"第一条规则"}`),
		json.RawMessage(`{"type":"file","path":"docs/rules.md","quote":"重复"}`),
		json.RawMessage(`{"type":"file","path":"../secret.md"}`),
		json.RawMessage(`{"type":"file","path":"/etc/passwd"}`),
	}
	closed := newCitationCatalog()
	if got := parseCitations(rawItems, closed); len(got) != 0 {
		t.Fatalf("citations without allowFiles = %+v, want none", got)
	}

	open := newCitationCatalog()
	open.allowFiles = true
	got := parseCitations(rawItems, open)
	if len(got) != 1 {
		t.Fatalf("citations = %+v, want one deduped file citation", got)
	}
	want := projectCitation{Type: "file", ID: "docs/rules.md", Title: "docs/rules.md", Quote: "第一条规则"}
	if got[0] != want {
		t.Fatalf("citation = %+v, want %+v", got[0], want)
	}

	long := strings.Repeat("字", maxFileCitationQuoteRunes+20)
	items := []json.RawMessage{json.RawMessage(`{"type":"file","path":"docs/a.md","quote":"` + long + `"}`)}
	truncated := parseCitations(items, open)
	if len(truncated) != 1 || utf8.RuneCountInString(truncated[0].Quote) != maxFileCitationQuoteRunes+1 {
		t.Fatalf("long quote citation = %+v, want quote truncated to %d runes plus ellipsis", truncated, maxFileCitationQuoteRunes)
	}
}

func TestProjectQuestionPromptIncludesResourcesAndFileCitations(t *testing.T) {
	store := projectWorkbenchStore(t)
	store.fakeStore.resources = []db.ProjectResource{
		projectResourceRow("github_repo", "主仓库", []byte(`{"url":"https://github.com/acme/app.git","ref":"main"}`)),
	}
	model := &fakeModel{
		enabled: true,
		raw:     `{"reply":"规则见 docs/rules.md。","grounded":true,"citations":[{"type":"file","path":"./docs/rules.md","quote":"第一条规则"}],"suggestedQuestions":[]}`,
	}

	var out projectAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, projectQuestion()).Want(http.StatusOK).JSON(&out)
	if !out.Available || !out.Grounded {
		t.Fatalf("response = %+v, want a grounded available reply", out)
	}
	if len(out.Citations) != 1 || out.Citations[0].Type != "file" || out.Citations[0].ID != "docs/rules.md" {
		t.Fatalf("citations = %+v, want the normalized file citation", out.Citations)
	}
	for _, want := range []string{"【项目资源】", "https://github.com/acme/app.git", "起点：main"} {
		if !strings.Contains(model.userPrompt, want) {
			t.Fatalf("project prompt missing %q:\n%s", want, model.userPrompt)
		}
	}
	if !strings.Contains(model.systemPrompt, `"type":"file"`) {
		t.Fatalf("project system prompt does not mention file citations:\n%s", model.systemPrompt)
	}
}

func TestProjectQuestionRejectsFileCitationsWithoutResources(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{
		enabled: true,
		raw:     `{"reply":"规则见 docs/rules.md。","grounded":true,"citations":[{"type":"file","path":"docs/rules.md"}],"suggestedQuestions":[]}`,
	}

	var out projectAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, projectQuestion()).Want(http.StatusOK).JSON(&out)
	if out.Grounded || len(out.Citations) != 0 {
		t.Fatalf("response = %+v, want ungrounded without project resources", out)
	}
}

func TestProjectQuestionAttachesProjectResourcesForResearchStagesOnly(t *testing.T) {
	store := projectWorkbenchStore(t)
	store.fakeStore.resources = []db.ProjectResource{
		projectResourceRow("github_repo", "主仓库", []byte(`{"url":"https://github.com/acme/app.git"}`)),
	}
	cases := []struct {
		stage string
		want  bool
	}{
		{"research.knowledge", true},
		{"research.report", true},
		{"docs.prd", false},
		{"docs.analysis", false},
	}
	for _, tc := range cases {
		runner := &pendingRunner{}
		endpoint := Endpoint{Store: store, Runner: runner}
		callAssistant(t, endpoint, map[string]string{
			"projectId": testProjectID,
			"stageId":   tc.stage,
			"message":   "退款时限是多久？",
		}).Want(http.StatusOK)
		if len(runner.enqueued) != 1 {
			t.Fatalf("stage %q enqueued %d tasks, want 1", tc.stage, len(runner.enqueued))
		}
		ctx, ok := ParseTaskContext(runner.enqueued[0].Context)
		if !ok {
			t.Fatalf("stage %q task context is not a workbench task context", tc.stage)
		}
		if ctx.AttachProjectResources != tc.want {
			t.Fatalf("stage %q attach = %t, want %t", tc.stage, ctx.AttachProjectResources, tc.want)
		}
	}
}
