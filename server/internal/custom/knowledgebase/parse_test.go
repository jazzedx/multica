package knowledgebase

import (
	"strings"
	"testing"
)

const sampleProjectID = "11111111-1111-4111-8111-111111111111"

func TestProjectFolderTitleCarriesProjectIDAndParses(t *testing.T) {
	title := ProjectFolderTitle("支付中台", sampleProjectID)
	if title != "支付中台 ("+sampleProjectID+")" {
		t.Fatalf("unexpected title: %q", title)
	}
	name, id, ok := ParseProjectFolderTitle(title)
	if !ok || name != "支付中台" || id != sampleProjectID {
		t.Fatalf("parse failed: name=%q id=%q ok=%v", name, id, ok)
	}
	if !ProjectFolderMatches(ProjectFolderTitle("支付中台（旧名）", sampleProjectID), sampleProjectID) {
		t.Fatal("renamed project folder must still match by embedded project id")
	}
	if ProjectFolderMatches("项目知识库", sampleProjectID) {
		t.Fatal("plain folder title must not match a project id")
	}
	if _, _, ok := ParseProjectFolderTitle("支付中台 (not-a-uuid)"); ok {
		t.Fatal("folder without a UUID suffix must not parse")
	}
}

func TestParseMaterialDocAndTemplateRoundTrip(t *testing.T) {
	title, content, err := BuildMaterialDoc(MaterialInput{
		MaterialID:          "MAT-001",
		Title:               "客户访谈记录",
		MaterialType:        "访谈记录",
		Source:              "客户张三",
		CollectedAt:         "2026-12-17",
		RelatedRequirements: []string{"MULT-91", "MULT-92"},
		SearchableText:      "客户希望按项目沉淀素材。",
	})
	if err != nil {
		t.Fatalf("build material: %v", err)
	}
	if title != "MAT-001 客户访谈记录" {
		t.Fatalf("unexpected title: %q", title)
	}
	parsed := ParseMaterialDoc(title, content)
	if len(parsed.Issues) != 0 {
		t.Fatalf("template must parse cleanly: %v", parsed.Issues)
	}
	if parsed.MaterialID != "MAT-001" || parsed.Name != "客户访谈记录" {
		t.Fatalf("material id/name not parsed: %+v", parsed)
	}
	if parsed.MaterialType != "访谈记录" || parsed.Status != MaterialStatusPending {
		t.Fatalf("metadata not parsed: %+v", parsed)
	}
	if len(parsed.RelatedRequirements) != 2 || parsed.RelatedRequirements[0] != "MULT-91" {
		t.Fatalf("related requirements not parsed: %v", parsed.RelatedRequirements)
	}
	if parsed.SearchableText != "客户希望按项目沉淀素材。" {
		t.Fatalf("searchable text not parsed: %q", parsed.SearchableText)
	}
}

func TestParseMaterialDocReportsMissingFieldsAndLimit(t *testing.T) {
	parsed := ParseMaterialDoc("访谈记录", "- 素材类型：访谈\n")
	if parsed.MaterialID != "" {
		t.Fatal("invalid title must not produce a material id")
	}
	joined := strings.Join(parsed.Issues, "|")
	for _, want := range []string{"标题需为 MAT-NNN", "来源", "采集时间", "关联需求", "处理状态"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("missing issue %q in %v", want, parsed.Issues)
		}
	}
	over := "- 素材类型：x\n- 来源：y\n- 采集时间：z\n- 关联需求：MULT-1\n- 处理状态：待处理\n" + strings.Repeat("字", MaxDocChars)
	if issues := ParseMaterialDoc("MAT-002 大素材", over).Issues; len(issues) == 0 || !strings.Contains(strings.Join(issues, "|"), "65,536") {
		t.Fatalf("over-limit material must be flagged: %v", issues)
	}
	if got := NextMaterialID([]string{"MAT-001", "MAT-007", "bad"}); got != "MAT-008" {
		t.Fatalf("unexpected next material id: %q", got)
	}
}

func TestParseKnowledgeDocEntriesAndOpenQuestionUniqueness(t *testing.T) {
	category, ok := KnowledgeCategoryForDocTitle("业务规则（2）")
	if !ok || category.Prefix != "BR" {
		t.Fatalf("split knowledge doc title must map to category: %+v ok=%v", category, ok)
	}
	if _, ok := KnowledgeCategoryForDocTitle("随手记"); ok {
		t.Fatal("unrelated doc title must not map to a knowledge category")
	}

	entry, err := RenderKnowledgeEntry(KnowledgeEntryInput{
		ID:                  "BR-001",
		Title:               "退款需审批",
		Content:             "退款金额大于 1000 需主管审批。",
		Source:              "[MAT-001 客户访谈记录](mention://doc/doc-material-1)",
		RelatedRequirements: []string{"MULT-91"},
		Status:              EntryStatusPending,
	})
	if err != nil {
		t.Fatalf("render entry: %v", err)
	}
	doc := "# 业务规则\n\n" + entry + "\n### BR-002 标题冲突\n- 标题：另一个标题\n- 规则描述：使用规则描述别名\n- 来源：口头\n- 关联需求：无\n- 状态：已确认\n"
	parsed := ParseKnowledgeDoc(category, "业务规则", doc)
	if len(parsed.Entries) != 2 {
		t.Fatalf("expected two entries, got %d", len(parsed.Entries))
	}
	first := parsed.Entries[0]
	if first.ID != "BR-001" || first.Status != EntryStatusPending {
		t.Fatalf("entry not parsed: %+v", first)
	}
	if len(first.SourceMaterialIDs) != 1 || first.SourceMaterialIDs[0] != "MAT-001" {
		t.Fatalf("source material id not extracted: %v", first.SourceMaterialIDs)
	}
	if len(first.SourceDocIDs) != 1 || first.SourceDocIDs[0] != "doc-material-1" {
		t.Fatalf("source doc id not extracted: %v", first.SourceDocIDs)
	}
	if len(first.RelatedRequirements) != 1 || first.RelatedRequirements[0] != "MULT-91" {
		t.Fatalf("related requirement not extracted: %v", first.RelatedRequirements)
	}
	if len(parsed.Entries[1].Issues) == 0 || !strings.Contains(strings.Join(parsed.Entries[1].Issues, "|"), "标题不一致") {
		t.Fatalf("conflicting title must be flagged: %v", parsed.Entries[1].Issues)
	}

	// OQ entries live only in 待确认问题: the same heading in 业务规则 is invalid.
	oqInWrongDoc := "# 业务规则\n\n### OQ-001 待确认\n- 标题：待确认\n- 内容：待定\n- 来源：无\n- 关联需求：无\n- 状态：待确认\n"
	wrongParsed := ParseKnowledgeDoc(category, "业务规则", oqInWrongDoc)
	if len(wrongParsed.Entries) != 1 || !containsString(wrongParsed.Entries[0].Issues, "条目 ID 前缀不属于当前类型") {
		t.Fatalf("OQ outside OQ doc must be flagged: %+v", wrongParsed.Entries)
	}
	oqCategory, _ := KnowledgeCategoryForDocTitle("待确认问题")
	oqParsed := ParseKnowledgeDoc(oqCategory, "待确认问题", strings.Replace(oqInWrongDoc, "# 业务规则", "# 待确认问题", 1))
	if len(oqParsed.Entries) != 1 || len(oqParsed.Entries[0].Issues) != 0 {
		t.Fatalf("OQ in OQ doc must parse cleanly: %+v", oqParsed.Entries)
	}
	if got := NextKnowledgeID("BR", []string{"BR-001", "BR-012"}); got != "BR-013" {
		t.Fatalf("unexpected next knowledge id: %q", got)
	}
	if _, err := RenderKnowledgeEntry(KnowledgeEntryInput{ID: "BR-001", Title: "x", Content: "y", Source: "z", Status: "草稿"}); err == nil {
		t.Fatal("invalid status must be rejected")
	}
}

func TestParseStageDocAndTemplateRoundTrip(t *testing.T) {
	title, content, err := BuildStageDoc(StageInput{
		Title:               "PRD - MULT-91 项目知识库目录与文档约定",
		Project:             "流水线定制",
		RelatedRequirements: []string{"MULT-91"},
		Category:            StageCategoryPRD,
		VersionNote:         "v1 草稿",
		SourceKnowledgeIDs:  []string{"BR-001", "TM-001"},
		Body:                "## 背景\n内容",
	})
	if err != nil {
		t.Fatalf("build stage: %v", err)
	}
	parsed := ParseStageDoc(title, content)
	if len(parsed.Issues) != 0 {
		t.Fatalf("stage template must parse cleanly: %v", parsed.Issues)
	}
	if parsed.Category != StageCategoryPRD || parsed.Project != "流水线定制" || parsed.VersionNote != "v1 草稿" {
		t.Fatalf("stage header not parsed: %+v", parsed)
	}
	if len(parsed.SourceKnowledgeIDs) != 2 || parsed.SourceKnowledgeIDs[0] != "BR-001" {
		t.Fatalf("source knowledge ids not parsed: %v", parsed.SourceKnowledgeIDs)
	}
	if len(parsed.RelatedRequirements) != 1 || parsed.RelatedRequirements[0] != "MULT-91" {
		t.Fatalf("related requirements not parsed: %v", parsed.RelatedRequirements)
	}
	if _, _, err := BuildStageDoc(StageInput{Title: "x", Project: "p", Category: "随手文档", VersionNote: "v1"}); err == nil {
		t.Fatal("unknown stage category must be rejected")
	}
	bad := ParseStageDoc("PRD - 无类型", "- 项目：p\n- 关联需求：MULT-1\n- 文档类型：不存在的类别\n")
	if len(bad.Issues) == 0 || !strings.Contains(strings.Join(bad.Issues, "|"), "最小分类") {
		t.Fatalf("invalid category must be flagged: %v", bad.Issues)
	}
}

func TestStageDocParentAndSplitBacklinksRoundTrip(t *testing.T) {
	title, content, err := BuildStageDoc(StageInput{
		Title:               "PRD - REQ-0242 子需求",
		Project:             "流水线定制",
		RelatedRequirements: []string{"REQ-0242"},
		ParentRequirement:   "REQ-0241",
		SplitItem:           "REQ-0242",
		Category:            StageCategoryPRD,
		VersionNote:         "v1",
		SourceKnowledgeIDs:  []string{"BR-001"},
		Body:                "正文",
	})
	if err != nil {
		t.Fatalf("build stage: %v", err)
	}
	if !strings.Contains(content, "- 父需求：REQ-0241") || !strings.Contains(content, "- 拆分项：REQ-0242") {
		t.Fatalf("backlink header lines missing: %q", content)
	}
	parsed := ParseStageDoc(title, content)
	if len(parsed.Issues) != 0 {
		t.Fatalf("stage with backlinks must parse cleanly: %v", parsed.Issues)
	}
	if parsed.ParentRequirement != "REQ-0241" || parsed.SplitItem != "REQ-0242" {
		t.Fatalf("backlinks not parsed: parent=%q split=%q", parsed.ParentRequirement, parsed.SplitItem)
	}
	if len(parsed.RelatedRequirements) != 1 || parsed.RelatedRequirements[0] != "REQ-0242" {
		t.Fatalf("related requirements changed: %v", parsed.RelatedRequirements)
	}
}

func TestParseRequirementTraceAndGateRevisionMarkers(t *testing.T) {
	description := "# 需求\n\n## 来源追溯\n\n- 素材：[MAT-001 访谈记录](mention://doc/doc-m1)\n- 知识：BR-001、OQ-002\n- 文档：[PRD](mention://doc/doc-p1)\n\n## 范围\n\n无关内容 MAT-999\n"
	trace := ParseRequirementTrace(description)
	if !trace.Found {
		t.Fatal("source trace section not found")
	}
	if len(trace.MaterialIDs) != 1 || trace.MaterialIDs[0] != "MAT-001" {
		t.Fatalf("material ids: %v", trace.MaterialIDs)
	}
	if len(trace.KnowledgeIDs) != 2 {
		t.Fatalf("knowledge ids: %v", trace.KnowledgeIDs)
	}
	if len(trace.DocRefs) != 2 || trace.DocRefs[0].Title != "MAT-001 访谈记录" || trace.DocRefs[1].DocID != "doc-p1" {
		t.Fatalf("doc refs: %+v", trace.DocRefs)
	}

	marker := DocumentRevisionMarker("gate_3", "doc-p1", 4)
	if marker != "<!-- pipeline:doc-revision gate=gate_3 doc=doc-p1 revision=4 -->" {
		t.Fatalf("unexpected marker: %q", marker)
	}
	comments := []string{
		"<!-- pipeline:gate gate=gate_3 -->\n依据 [PRD](mention://doc/doc-p1)\n" + marker,
		"示例：`" + marker + "` <!-- pipeline:instruction -->",
		"<!-- pipeline:doc-revision gate=gate_4 doc=doc-p2 revision=0 -->",
	}
	revisions := ParseGateDocumentRevisions(comments)
	if len(revisions) != 1 || revisions[0].Gate != "gate_3" || revisions[0].DocID != "doc-p1" || revisions[0].Revision != 4 {
		t.Fatalf("unexpected gate revisions: %+v", revisions)
	}
	if DocumentRevisionMarker("gate 3", "doc-p1", 2) != "" {
		t.Fatal("invalid marker tokens must be rejected")
	}
}

func TestParseMaterialDocAttachmentsAndStructuredKnowledgeFields(t *testing.T) {
	material := "- 素材类型：访谈纪要\n- 来源：客户现场\n- 采集时间：2026-12-01\n- 关联需求：MULT-1\n- 处理状态：已处理\n\n## 可检索文本\n\n正文\n\n## 附件\n\n- [访谈.pdf](https://files/1)\n- [截图.png](https://files/2)\n"
	parsedMaterial := ParseMaterialDoc("MAT-001 客户访谈", material)
	if len(parsedMaterial.Issues) != 0 {
		t.Fatalf("material with transcription must parse cleanly: %v", parsedMaterial.Issues)
	}
	if len(parsedMaterial.Attachments) != 2 || parsedMaterial.Attachments[0].Name != "访谈.pdf" {
		t.Fatalf("attachments not parsed: %+v", parsedMaterial.Attachments)
	}
	untranscribed := strings.Replace(material, "## 可检索文本\n\n正文\n", "", 1)
	parsedUntranscribed := ParseMaterialDoc("MAT-001 客户访谈", untranscribed)
	if issues := parsedUntranscribed.Issues; len(issues) == 0 || !strings.Contains(strings.Join(issues, "|"), "附件尚未转写") {
		t.Fatalf("attachments without transcription must be flagged: %v", issues)
	}
	if parsedUntranscribed.SearchableText != "" {
		t.Fatalf("structured material without searchable section must not expose body text: %q", parsedUntranscribed.SearchableText)
	}
	headerOnly := ParseMaterialDoc("MAT-001 客户访谈", "- 素材类型：访谈纪要\n- 来源：客户现场\n- 采集时间：2026-12-01\n- 关联需求：无\n- 处理状态：待处理\n")
	if headerOnly.SearchableText != "" {
		t.Fatalf("header-only material must have no searchable text: %q", headerOnly.SearchableText)
	}
	placeholderOnly := "- 素材类型：PDF\n- 来源：随手记\n- 采集时间：2026-12-18\n- 关联需求：无\n- 处理状态：待处理\n\n## 可检索文本\n\n<!-- 补充人或智能体提炼的可检索文本（摘要、转写、表格文本等）；原始文件作为附件上传 -->\n\n## 附件\n\n- [final_v2.pdf](https://files/final_v2.pdf)\n"
	parsedPlaceholder := ParseMaterialDoc("MAT-001 final_v2", placeholderOnly)
	if parsedPlaceholder.SearchableText != "" {
		t.Fatalf("placeholder comment must not count as searchable text: %q", parsedPlaceholder.SearchableText)
	}
	if issues := parsedPlaceholder.Issues; len(issues) == 0 || !strings.Contains(strings.Join(issues, "|"), "附件尚未转写") {
		t.Fatalf("attachment with only the placeholder comment must be flagged untranscribed: %v", issues)
	}

	category, _ := KnowledgeCategoryForDocTitle("业务规则")
	entry, err := RenderKnowledgeEntry(KnowledgeEntryInput{
		ID: "BR-001", Title: "退款规则", Content: "7 天内可退款",
		Condition: "已支付且未发货", Action: "自动退款", Exception: "超期人工审核",
		ConstraintCategory: "合规", ConstraintImpact: "高",
		ConfirmedBy: "张三", ConfirmedAt: "2026-12-17T10:00:00Z", ConfirmedRevision: 4,
		Arbitration: "保留旧版", ArbitratedAt: "2026-12-17T10:00:00Z",
		Source: "MAT-001", RelatedRequirements: []string{"MULT-1"}, Status: EntryStatusConfirmed,
	})
	if err != nil {
		t.Fatalf("render structured entry: %v", err)
	}
	parsed := ParseKnowledgeDoc(category, "业务规则", "# 业务规则\n\n"+entry)
	if len(parsed.Entries) != 1 || len(parsed.Entries[0].Issues) != 0 {
		t.Fatalf("structured entry must parse cleanly: %+v", parsed.Entries)
	}
	got := parsed.Entries[0]
	if got.Condition != "已支付且未发货" || got.Action != "自动退款" || got.Exception != "超期人工审核" ||
		got.ConstraintCategory != "合规" || got.ConstraintImpact != "高" ||
		got.ConfirmedBy != "张三" || got.ConfirmedRevision != 4 || got.Arbitration != "保留旧版" {
		t.Fatalf("structured fields lost: %+v", got)
	}
}

func containsString(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func TestParseMaterialDocEvidenceFields(t *testing.T) {
	content := strings.Join([]string{
		"- 素材类型：访谈纪要",
		"- 来源：客户现场",
		"- 采集时间：2026-12-20",
		"- 关联需求：无",
		"- 处理状态：待处理",
		"- 解析状态：已解析",
		"- 解析进度：100",
		"- 解析方式：自动",
		"- 解析更新于：2026-12-20T10:00:00Z",
		"- 主题：库存、盘点，库存",
		"- 发言人：张明",
		"- 原文来源：导入",
		"",
		"## 可检索文本",
		"",
		"张明：库存盘点每月一次。",
	}, "\n")
	parsed := ParseMaterialDoc("MAT-001 客户访谈", content)
	if len(parsed.Issues) != 0 {
		t.Fatalf("evidence fields must parse cleanly: %v", parsed.Issues)
	}
	if parsed.ParseStatus != "已解析" || parsed.ParseProgress != 100 || parsed.ParseMethod != "自动" {
		t.Fatalf("parse fields not read: %+v", parsed)
	}
	if parsed.ParseUpdatedAt != "2026-12-20T10:00:00Z" || parsed.Speaker != "张明" || parsed.OriginalSource != "导入" {
		t.Fatalf("parse metadata not read: %+v", parsed)
	}
	if len(parsed.Topics) != 2 || parsed.Topics[0] != "库存" || parsed.Topics[1] != "盘点" {
		t.Fatalf("topics not split/deduped: %v", parsed.Topics)
	}

	failed := content + "\n- 解析错误：无法读取文本层\n"
	parsedFailed := ParseMaterialDoc("MAT-002 扫描件", strings.Replace(failed, "MAT-001", "MAT-002", 1))
	if parsedFailed.ParseError != "无法读取文本层" {
		t.Fatalf("parse error not read: %q", parsedFailed.ParseError)
	}

	// Legacy documents without the new keys stay clean.
	legacy := "- 素材类型：访谈纪要\n- 来源：客户现场\n- 采集时间：2026-12-20\n- 关联需求：无\n- 处理状态：待处理\n\n## 可检索文本\n\n正文\n"
	parsedLegacy := ParseMaterialDoc("MAT-003 旧材料", legacy)
	if len(parsedLegacy.Issues) != 0 || parsedLegacy.ParseStatus != "" || parsedLegacy.ParseProgress != 0 {
		t.Fatalf("legacy doc must default cleanly: %+v", parsedLegacy)
	}

	badProgress := strings.Replace(content, "解析进度：100", "解析进度：abc", 1)
	parsedBad := ParseMaterialDoc("MAT-001 客户访谈", badProgress)
	if parsedBad.ParseProgress != 0 || len(parsedBad.Issues) != 1 || !strings.Contains(parsedBad.Issues[0], "解析进度") {
		t.Fatalf("bad progress must be reported without failing doc: %+v", parsedBad)
	}
}

func TestParseMaterialDocParagraphMetaAndReadonly(t *testing.T) {
	legacy := ParseMaterialDoc("MAT-001 旧材料", "- 素材类型：访谈纪要\n- 来源：客户现场\n- 采集时间：2026-12-20\n- 关联需求：无\n- 处理状态：待处理\n\n## 可检索文本\n\n正文\n")
	if legacy.OriginalReadonly || legacy.ParagraphMeta != nil {
		t.Fatalf("legacy doc must default to writable-parsed without paragraph meta: %+v", legacy)
	}
	if legacy.SearchableText != "正文" {
		t.Fatalf("legacy searchable text changed: %q", legacy.SearchableText)
	}

	content := strings.Join([]string{
		"- 素材类型：访谈纪要",
		"- 来源：客户现场",
		"- 采集时间：2026-12-20",
		"- 关联需求：无",
		"- 处理状态：待处理",
		"- 原文只读：是",
		"- 段落元信息：P-08 来源=客户现场访谈；时间=2026-12-19 14:00；发言人=王磊；角色=仓库主管；位置=第 8 段 · §2.1",
		"- 段落元信息：p-09 采集时间=2026-12-19 15:00；未知=忽略；坏行",
		"- 段落元信息：p-08 来源=重复锚点",
		"- 段落元信息：bad 来源=非法锚点",
		"",
		"## 可检索文本",
		"",
		"张明：库存盘点每月一次。",
	}, "\n")
	parsed := ParseMaterialDoc("MAT-002 访谈", content)
	if len(parsed.Issues) != 0 {
		t.Fatalf("paragraph meta must parse cleanly: %v", parsed.Issues)
	}
	if !parsed.OriginalReadonly {
		t.Fatalf("原文只读 must parse to readonly: %+v", parsed)
	}
	if len(parsed.ParagraphMeta) != 2 {
		t.Fatalf("expected two paragraph meta entries, got %+v", parsed.ParagraphMeta)
	}
	first := parsed.ParagraphMeta[0]
	if first.Anchor != "p-08" || first.Source != "客户现场访谈" || first.CollectedAt != "2026-12-19 14:00" ||
		first.Speaker != "王磊" || first.Role != "仓库主管" || first.Position != "第 8 段 · §2.1" {
		t.Fatalf("first paragraph meta not parsed: %+v", first)
	}
	second := parsed.ParagraphMeta[1]
	if second.Anchor != "p-09" || second.CollectedAt != "2026-12-19 15:00" || second.Source != "" {
		t.Fatalf("second paragraph meta not parsed: %+v", second)
	}
	if parsed.SearchableText != "张明：库存盘点每月一次。" {
		t.Fatalf("paragraph meta lines must not leak into body: %q", parsed.SearchableText)
	}

	afterBody := strings.Replace(content, "张明：库存盘点每月一次。", "张明：库存盘点每月一次。\n- 段落元信息：p-10 来源=正文内", 1)
	if got := ParseMaterialDoc("MAT-002 访谈", afterBody).ParagraphMeta; len(got) != 2 {
		t.Fatalf("paragraph meta after 可检索文本 heading must be ignored: %+v", got)
	}

	legacyPlain := ParseMaterialDoc("MAT-003 纯文本", "- 素材类型：访谈纪要\n- 来源：客户现场\n- 采集时间：2026-12-20\n- 关联需求：无\n- 处理状态：待处理\n- 原文只读：true\n- 段落元信息：p-01 来源=访谈\n\n正文段落")
	if !legacyPlain.OriginalReadonly {
		t.Fatalf("原文只读 true must parse to readonly: %+v", legacyPlain)
	}
	if strings.Contains(legacyPlain.SearchableText, "段落元信息") || strings.Contains(legacyPlain.SearchableText, "原文只读") {
		t.Fatalf("header meta lines must not leak into legacy searchable text: %q", legacyPlain.SearchableText)
	}
	if !strings.Contains(legacyPlain.SearchableText, "正文段落") {
		t.Fatalf("legacy body must stay intact: %q", legacyPlain.SearchableText)
	}
}
