package workbench

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func analysisProjectStore(t *testing.T) *projectFakeStore {
	t.Helper()
	base := workbenchStore(t)
	store := projectWorkbenchStore(t)
	store.fakeStore = base
	store.fakeStore.project = &db.Project{
		ID:          base.project.ID,
		WorkspaceID: base.project.WorkspaceID,
		Title:       "智能客服项目",
		WorkflowID:  base.project.WorkflowID,
	}
	return store
}

func TestLoadAnalysisFactsMatchesMentionWrappedMaterial(t *testing.T) {
	store := analysisProjectStore(t)
	store.docs = append(store.docs, db.Doc{
		ID:           mustUUID(t, "bbbbbbbb-0000-0000-0000-000000000003"),
		WorkspaceID:  store.folders[0].WorkspaceID,
		FolderID:     store.folders[2].ID,
		Title:        "MAT-003 互联网调研",
		Revision:     1,
		VersionCount: 1,
		Content:      "- 素材类型：调研报告\n- 来源：公开资料\n- 采集时间：2026-12-27\n- 关联需求：无\n- 处理状态：已处理\n\n## 可检索文本\n\nAI 原生研发全链路与 FDE 控制台对标调研。\n",
	})
	description := "支持需求拆分。\n\n## 来源追溯\n\n- 来源：内部\n" +
		"- 素材：MAT-003（[MAT-003 互联网调研：AI 原生研发全链路与 FDE 控制台对标](mention://doc/86aa9464-7527-42bc-8c3a-5f183f7eea89)）\n"
	facts := facts{
		projectID:        mustUUID(t, testProjectID),
		projectTitle:     "智能客服项目",
		issueDescription: description,
	}
	pkg, err := loadAnalysisFacts(
		context.Background(),
		store,
		mustUUID(t, testWorkspaceID),
		facts,
		nil,
		nil,
	)
	if err != nil {
		t.Fatalf("loadAnalysisFacts: %v", err)
	}
	if len(pkg.materials) != 1 {
		t.Fatalf("materials = %+v, want 1", pkg.materials)
	}
	if pkg.materials[0].ID != "MAT-003" || !pkg.materials[0].Found {
		t.Fatalf("material fact = %+v, want found MAT-003", pkg.materials[0])
	}
	for _, gap := range pkg.gaps {
		if strings.Contains(gap, "不存在的素材") {
			t.Fatalf("gaps still report missing material: %v", pkg.gaps)
		}
	}

	nfrs := []string{
		requirementmgmt.NFRFunctionalSuitability,
		requirementmgmt.NFRPerformanceEfficiency,
		requirementmgmt.NFRCompatibility,
		requirementmgmt.NFRUsability,
		requirementmgmt.NFRReliability,
		requirementmgmt.NFRSecurity,
	}
	proposals := make([]requirementmgmt.SplitChildProposal, 0, len(nfrs))
	for _, nfr := range nfrs {
		proposals = append(proposals, requirementmgmt.SplitChildProposal{
			Title:                     "切片 " + nfr,
			Level:                     requirementmgmt.LevelFeatureStory,
			Scope:                     "独立交付切片 " + nfr,
			IndependentAcceptance:     true,
			IndependentDelivery:       true,
			AffectedQualityAttributes: []string{nfr},
			Sources:                   []string{"MAT-003"},
			InvestNote:                "可独立验收、可独立交付",
		})
	}
	valid, problems := validateSplitSuggestions(pkg, proposals)
	if len(valid) != 6 || len(problems) != 0 {
		t.Fatalf("valid = %d problems = %v, want 6 valid and no problems", len(valid), problems)
	}
	rejected := append(append([]requirementmgmt.SplitChildProposal{}, proposals...), requirementmgmt.SplitChildProposal{
		Title:                     "可维护性切片",
		Level:                     requirementmgmt.LevelFeatureStory,
		Scope:                     "独立交付切片",
		IndependentAcceptance:     true,
		IndependentDelivery:       true,
		AffectedQualityAttributes: []string{"可维护性"},
		Sources:                   []string{"MAT-003"},
	})
	valid, problems = validateSplitSuggestions(pkg, rejected)
	if len(valid) != 6 || len(problems) == 0 || !strings.Contains(strings.Join(problems, "|"), "不在 L0 NFR 六项内") {
		t.Fatalf("valid = %d problems = %v, want rejected attribute visible", len(valid), problems)
	}
}

func TestAnalysisReplyPersistsSplitSuggestionsMarker(t *testing.T) {
	store := analysisProjectStore(t)
	store.issue.Description = pgtype.Text{
		String: "支持列表导出。\n\n## 来源追溯\n\n- 来源：内部\n- 素材：MAT-001\n",
		Valid:  true,
	}
	model := &fakeModel{
		enabled: true,
		raw: `{"reply":"建议拆分为一个 L1。","splitSuggestions":[{"title":"阶段进度入口","level":"L1",` +
			`"scope":"任务阶段进度入口","independentAcceptance":true,"independentDelivery":true,` +
			`"affectedQualityAttributes":["功能性"],"sources":["MAT-001"],"investNote":"可独立验收、可独立交付"}]}`,
	}
	body := map[string]string{
		"issueId":       testIssueID,
		"projectId":     testProjectID,
		"stageId":       analysisStageID,
		"message":       "拆分需求",
		"requirementId": "REQ-0241",
	}
	var out availableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, body).
		Want(http.StatusOK).
		JSON(&out)
	if !out.Available || len(out.SplitSuggestions) != 1 || len(out.SplitProblems) != 0 {
		t.Fatalf("response = %+v, want one valid split suggestion", out)
	}
	found := false
	for _, comment := range store.comments {
		if !strings.Contains(comment.Content, "analysis:split-suggestions requirement=REQ-0241 version=1 sourceTask=") {
			continue
		}
		found = true
		if !strings.Contains(comment.Content, `"title":"阶段进度入口"`) ||
			!strings.Contains(comment.Content, `"splitProblems":[]`) {
			t.Fatalf("split suggestions marker payload = %q", comment.Content)
		}
		if !strings.HasPrefix(comment.Content, "/note\n<!-- analysis:split-suggestions") {
			t.Fatalf("marker comment shape = %q", comment.Content)
		}
		if comment.AuthorType != "member" || !comment.SourceTaskID.Valid {
			t.Fatalf("marker comment author/source = %+v", comment)
		}
	}
	if !found {
		t.Fatalf("split suggestions marker comment was not persisted")
	}
}
