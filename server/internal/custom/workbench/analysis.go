package workbench

import (
	"context"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
	"github.com/multica-ai/multica/server/internal/util"
)

// analysisStageID is the stage token the docs workbench sends when it asks
// the requirement-scoped analysis assistant. The endpoint then projects the
// bounded requirement analysis package (source trace, knowledge, OQ, stage
// docs, scope/exclusions and gaps) into the fixed prompt.
const analysisStageID = "docs.analysis"

const analysisSystemPrompt = `你是文档工作台的「需求分析助手」。用户正在对一条标准需求进行范围确认，你根据下面给出的需求分析包回答。

规则：
- 只使用给出的事实。事实里没有的，直接说不知道，不要编造素材、知识条目、OQ、阶段文档、范围或状态。
- 用与用户提问相同的语言回答。
- 只输出一个 JSON 对象，不要输出任何其他文字，也不要包在代码块里。
- JSON 的形状是：{"reply":"给用户看的回答","citations":[{"type":"material","id":"MAT-001","quote":"素材可检索文本中的原文片段"}],"scopeDraft":["范围条目"],"exclusionDraft":["排除项条目"],"oqSuggestions":[{"id":"OQ-001","decision":"关闭|延后|转需求|豁免","owner":"责任人"}],"knowledgeSuggestions":[{"id":"条目ID或拟新增ID","categoryKey":"知识分类 key（可空）","title":"标题","content":"建议内容","source":"来源（素材/需求/PRD 等，可空）","relatedRequirements":["需求编号"],"kind":"new|update|oq","conflict":false,"conflictReason":"若与已确认知识冲突说明冲突"}],"splitSuggestions":[{"title":"L1 Feature/Story 标题","level":"L1","scope":"这一片独立范围","exclusions":["可选排除项"],"independentAcceptance":true,"independentDelivery":true,"affectedQualityAttributes":["性能效率","信息安全性"],"sources":["MAT-001","BR-001"],"investNote":"INVEST 检查说明"}]}
- reply 要简洁、具体、可执行；scopeDraft / exclusionDraft / oqSuggestions / knowledgeSuggestions / splitSuggestions 可选，仅在有助于修订范围与排除项草稿、给出 OQ 处理建议、给出知识回写建议或进行 Epic 拆分时输出。
- 当用户要求把 L0 Epic 拆成 L1（例如「拆分」「Epic 拆分」「生成 L1」）时，基于给定的 L0 需求、来源素材、关键知识与范围/排除项，在 splitSuggestions 中给出 2–6 个 L1 Feature/Story 建议；每条必须是可独立验收、可独立交付的垂直切片（independentAcceptance=true、independentDelivery=true），禁止按前端/后端/数据库等技术层拆分，必须标注继承自 L0 NFR 六项的受影响质量属性（功能性、性能效率、兼容性、易用性、可靠性、信息安全性），并在 investNote 写明 INVEST 检查说明。
- splitSuggestions 每条必须在 sources 中至少引用一个前面事实里真实出现的来源 ID（素材 MAT-NNN 或知识条目 BP/BR/TM/RL/PN/OQ-NNN），不得引用未出现的 ID；没有来源依据的拆分不要给出。
- splitSuggestions 只是待在范围确认卡上由人编辑确认的建议，不能声称已确认、已通过范围确认或已创建子 Issue。
- 引用依据时必须标明来源 ID（素材 MAT-NNN，知识条目 BP/BR/TM/RL/PN/OQ-NNN，阶段文档标题与 revision），不要引用没有出现的 ID。
- 本次回答实际使用了素材内容（包括「素材文档」元数据或「素材片段」原文）时，必须在 citations 中列出实际使用的素材（type=material，id=MAT-NNN），并在 quote 中逐字摘录所依据的素材原文片段；未使用的素材不要列入 citations。
- 处理状态不是「已处理」的素材为待确认素材，引用时必须明确标注「待确认」，不得写成已确认依据。
- 状态为「已确认」的知识条目由人确认。引用「待确认」或「已废弃」条目时必须写明其状态，不得把待确认内容说成已确认结论。
- 缺失来源追溯、未知引用、待确认知识、未决 OQ、缺失范围或排除项时，必须显式标注为缺口/待确认，不得写成已确认。
- 如果在分析中发现新的业务规则、术语、流程、约束，或发现与既有知识/已确认知识矛盾，可在 knowledgeSuggestions 中给出对 02 业务知识条目（BP/BR/TM/RL/PN）或 OQ- 条目的更新建议。
- knowledgeSuggestions 只是建议，不能把状态写成已确认；与已确认知识矛盾时必须 conflict=true 并在 conflictReason 说明，最终由人确认后才写回。
- 你只能建议范围、排除项与 OQ 处理，不能声称已经通过范围确认、确认或废弃了条目；范围确认由人在确认卡上点击通过。
- 不要输出任何 HTML 注释或流程标记（例如 <!-- ... -->）。`

const analysisMaterialLimit = 20
const analysisKnowledgeLimit = 40
const analysisStageDocLimit = 20
const analysisMaterialExcerptRunes = 600
const analysisMaterialContextRunes = 6000

type analysisMaterialFact struct {
	ID        string
	Name      string
	DocID     string
	DocTitle  string
	Status    string
	Confirmed bool
	Selected  bool
	Found     bool
	Body      string
}

type analysisKnowledgeFact struct {
	ID     string
	Title  string
	Status string
	Found  bool
}

type analysisStageDocFact struct {
	DocID     string
	Title     string
	Revision  int64
	Category  string
	MatchedBy string
}

type analysisFacts struct {
	projectTitle  string
	issueTitle    string
	description   string
	trace         requirementmgmt.SourceTrace
	decision      requirementmgmt.AnalysisDecision
	materials     []analysisMaterialFact
	knowledge     []analysisKnowledgeFact
	openQuestions []analysisKnowledgeFact
	stageDocs     []analysisStageDocFact
	gaps          []string
	conversation  []chatTurn
}

var stageDocMention = regexp.MustCompile(`\[([^\]]*)\]\(mention://doc/([^)\s]+)\)`)

func findAnalysisMaterial(catalog *knowledgebase.Catalog, ref requirementmgmt.TraceRef) (knowledgebase.MaterialDoc, bool) {
	if catalog == nil {
		return knowledgebase.MaterialDoc{}, false
	}
	id := strings.TrimSpace(ref.ID)
	docID := strings.TrimSpace(ref.DocID)
	if id == "" && docID == "" {
		return knowledgebase.MaterialDoc{}, false
	}
	upper := strings.ToUpper(id)
	if upper != "" {
		for _, material := range catalog.Materials {
			if strings.ToUpper(strings.TrimSpace(material.MaterialID)) == upper {
				return material, true
			}
		}
	}
	if docID != "" {
		for _, material := range catalog.Materials {
			if strings.TrimSpace(material.DocID) == docID {
				return material, true
			}
		}
	}
	// Legacy free-text references (no canonical MAT-NNN id) keep the doc-title
	// contains fallback so historical requirements still resolve.
	if upper != "" && !requirementmgmt.CanonicalTraceMaterialID(id) {
		for _, material := range catalog.Materials {
			if strings.Contains(strings.ToUpper(material.DocTitle), upper) {
				return material, true
			}
		}
	}
	return knowledgebase.MaterialDoc{}, false
}

func materialFactFromCatalog(id string, material knowledgebase.MaterialDoc, selected bool) analysisMaterialFact {
	name := material.Name
	if strings.TrimSpace(name) == "" {
		name = material.DocTitle
	}
	status := materialStatusLabel(material.Status)
	return analysisMaterialFact{
		ID:        id,
		Name:      name,
		DocID:     material.DocID,
		DocTitle:  material.DocTitle,
		Status:    status,
		Confirmed: materialConfirmed(status),
		Selected:  selected,
		Found:     true,
		Body:      material.SearchableText,
	}
}

func loadAnalysisFacts(
	ctx context.Context,
	store Store,
	workspaceID pgtype.UUID,
	facts facts,
	contents []string,
	selectedMaterialIDs []string,
) (analysisFacts, error) {
	pkg := analysisFacts{
		projectTitle: facts.projectTitle,
		issueTitle:   facts.issueTitle,
		description:  facts.issueDescription,
		trace:        requirementmgmt.ParseSourceTrace(facts.issueDescription),
		conversation: facts.conversation,
	}
	pkg.decision = requirementmgmt.ParseAnalysisDecision(facts.issueDescription, contents)

	var catalog *knowledgebase.Catalog
	if knowledgeStore, ok := store.(knowledgebase.Store); ok && facts.projectID.Valid {
		loaded, err := knowledgebase.LoadCatalog(ctx, knowledgeStore, workspaceID, util.UUIDToString(facts.projectID), facts.projectTitle)
		if err != nil {
			return analysisFacts{}, err
		}
		catalog = loaded
	}
	entries := map[string]knowledgebase.KnowledgeEntry{}
	if catalog != nil {
		for _, category := range catalog.Knowledge {
			for _, entry := range category.Entries {
				if id := strings.ToUpper(strings.TrimSpace(entry.ID)); id != "" {
					entries[id] = entry
				}
			}
		}
	}
	dispositionRecorded := func(id string) bool {
		disposition, ok := pkg.decision.Dispositions[strings.ToUpper(strings.TrimSpace(id))]
		return ok && strings.TrimSpace(disposition.Decision) != ""
	}

	if !pkg.trace.Present {
		pkg.gaps = append(pkg.gaps, "需求正文缺少「## 来源追溯」小节，无法确认素材与知识依据。")
	}

	traceMaterialRefs := pkg.trace.MaterialRefs
	if len(traceMaterialRefs) == 0 {
		for _, rawID := range pkg.trace.Materials {
			id := strings.TrimSpace(rawID)
			if id == "" {
				continue
			}
			traceMaterialRefs = append(traceMaterialRefs, requirementmgmt.TraceRef{ID: id, Label: id})
		}
	}
	seenMaterials := map[string]bool{}
	for _, ref := range traceMaterialRefs {
		id := strings.TrimSpace(ref.ID)
		if id == "" {
			id = strings.TrimSpace(ref.Label)
		}
		if id == "" {
			continue
		}
		upper := strings.ToUpper(id)
		if seenMaterials[upper] {
			continue
		}
		seenMaterials[upper] = true
		material, found := findAnalysisMaterial(catalog, ref)
		if !found {
			label := strings.TrimSpace(ref.Label)
			if label == "" {
				label = id
			}
			pkg.gaps = append(pkg.gaps, "来源追溯引用了不存在的素材 "+label)
			pkg.materials = append(pkg.materials, analysisMaterialFact{ID: id})
			continue
		}
		canonicalID := id
		if materialID := strings.TrimSpace(material.MaterialID); materialID != "" {
			canonicalID = materialID
			seenMaterials[strings.ToUpper(materialID)] = true
		}
		pkg.materials = append(pkg.materials, materialFactFromCatalog(canonicalID, material, false))
	}

	for _, rawID := range selectedMaterialIDs {
		raw := strings.TrimSpace(rawID)
		if raw == "" {
			continue
		}
		ref := requirementmgmt.TraceRef{ID: raw, Label: raw}
		if refs := requirementmgmt.ParseTraceRefs(raw); len(refs) > 0 {
			ref = refs[0]
		}
		id := strings.TrimSpace(ref.ID)
		upper := strings.ToUpper(id)
		if seenMaterials[upper] {
			continue
		}
		material, found := findAnalysisMaterial(catalog, ref)
		if !found {
			seenMaterials[upper] = true
			pkg.gaps = append(pkg.gaps, "本次选择的素材不存在 "+ref.Label)
			pkg.materials = append(pkg.materials, analysisMaterialFact{ID: id, Selected: true})
			continue
		}
		canonicalID := id
		if trimmed := strings.TrimSpace(material.MaterialID); trimmed != "" {
			canonicalID = trimmed
		}
		if seenMaterials[strings.ToUpper(canonicalID)] {
			continue
		}
		seenMaterials[upper] = true
		seenMaterials[strings.ToUpper(canonicalID)] = true
		pkg.materials = append(pkg.materials, materialFactFromCatalog(canonicalID, material, true))
	}

	seenKnowledge := map[string]bool{}
	addKnowledge := func(rawID string) {
		id := strings.TrimSpace(rawID)
		upper := strings.ToUpper(id)
		if id == "" || seenKnowledge[upper] {
			return
		}
		seenKnowledge[upper] = true
		entry, found := entries[upper]
		if found {
			fact := analysisKnowledgeFact{ID: entry.ID, Title: entry.Title, Status: entry.Status, Found: true}
			if strings.HasPrefix(upper, "OQ-") {
				if entry.Status != "已废弃" && entry.Status != "已确认" {
					pkg.openQuestions = append(pkg.openQuestions, fact)
				}
			} else {
				pkg.knowledge = append(pkg.knowledge, fact)
			}
			return
		}
		pkg.gaps = append(pkg.gaps, "来源追溯引用了不存在的知识条目 "+id)
		if !strings.HasPrefix(upper, "OQ-") {
			pkg.knowledge = append(pkg.knowledge, analysisKnowledgeFact{ID: id})
		}
	}
	if len(pkg.trace.KnowledgeRefs) > 0 {
		for _, ref := range pkg.trace.KnowledgeRefs {
			addKnowledge(ref.ID)
		}
	} else {
		for _, id := range pkg.trace.Knowledge {
			addKnowledge(id)
		}
	}
	if catalog != nil {
		// Include knowledge entries explicitly linked to this requirement.
		for _, category := range catalog.Knowledge {
			for _, entry := range category.Entries {
				linked := false
				for _, related := range entry.RelatedRequirements {
					if strings.EqualFold(strings.TrimSpace(related), strings.TrimSpace(facts.issueTitle)) {
						linked = true
						break
					}
				}
				if linked {
					addKnowledge(entry.ID)
				}
			}
		}
	}
	for _, fact := range pkg.knowledge {
		if !fact.Found || fact.Status == "已确认" || fact.Status == "已废弃" || dispositionRecorded(fact.ID) {
			continue
		}
		pkg.gaps = append(pkg.gaps, fmt.Sprintf("关键知识 %s 为「%s」，尚未有结论或显式豁免", fact.ID, fact.Status))
	}
	for _, fact := range pkg.openQuestions {
		if dispositionRecorded(fact.ID) {
			continue
		}
		pkg.gaps = append(pkg.gaps, fmt.Sprintf("未决问题 %s「%s」尚未有处理结论或显式豁免", fact.ID, fact.Title))
	}

	seenDocs := map[string]bool{}
	addStageDoc := func(doc knowledgebase.StageDoc, matchedBy string) {
		if doc.DocID == "" || seenDocs[doc.DocID] {
			return
		}
		seenDocs[doc.DocID] = true
		pkg.stageDocs = append(pkg.stageDocs, analysisStageDocFact{
			DocID: doc.DocID, Title: doc.DocTitle, Revision: doc.Revision,
			Category: doc.Category, MatchedBy: matchedBy,
		})
	}
	for _, raw := range pkg.trace.StageDocs {
		value := strings.TrimSpace(raw)
		mention := stageDocMention.FindStringSubmatch(value)
		wantedDocID := ""
		wantedTitle := value
		if mention != nil {
			wantedDocID = strings.TrimSpace(mention[2])
			wantedTitle = strings.TrimSpace(mention[1])
		}
		found := false
		if catalog != nil {
			for _, doc := range catalog.StageDocs {
				if (wantedDocID != "" && doc.DocID == wantedDocID) ||
					strings.EqualFold(strings.TrimSpace(doc.DocID), value) ||
					(wantedTitle != "" && strings.Contains(strings.ToLower(doc.DocTitle), strings.ToLower(wantedTitle))) {
					addStageDoc(doc, "trace")
					found = true
					break
				}
			}
		}
		if !found {
			pkg.gaps = append(pkg.gaps, "来源追溯引用了无法解析的阶段文档 "+(wantedTitle))
		}
	}
	if catalog != nil {
		for _, doc := range catalog.StageDocs {
			matched := false
			for _, related := range doc.RelatedRequirements {
				if strings.EqualFold(strings.TrimSpace(related), strings.TrimSpace(facts.issueTitle)) {
					matched = true
					break
				}
			}
			for _, sourceID := range doc.SourceKnowledgeIDs {
				if seenKnowledge[strings.ToUpper(strings.TrimSpace(sourceID))] {
					matched = true
					break
				}
			}
			if matched {
				addStageDoc(doc, "requirement")
			}
		}
	}

	if len(pkg.decision.Scope) == 0 {
		pkg.gaps = append(pkg.gaps, "范围与排除项缺少范围说明。")
	}
	if !pkg.decision.ExclusionsRecorded {
		pkg.gaps = append(pkg.gaps, "缺少排除项说明；如确无排除项，请显式填写「无」。")
	}
	return pkg, nil
}

func (a analysisFacts) prompt(message string) string {
	text, _ := a.promptWithInfo(message)
	return text
}

// bestMaterialExcerpt returns the chunk of a material's searchable body that
// best matches the question tokens (falling back to the first chunk).
func bestMaterialExcerpt(body string, tokens []queryToken, maxRunes int) string {
	text := strings.TrimSpace(body)
	if text == "" {
		return ""
	}
	chunks := chunkText(text, retrievalChunkRunes, retrievalChunkOverlap)
	best := chunks[0]
	bestScore := 0.0
	for _, chunk := range chunks {
		if score := scoreChunkText(strings.ToLower(chunk), tokens); score > bestScore {
			best = chunk
			bestScore = score
		}
	}
	return truncateRunes(best, maxRunes)
}

func writeAnalysisMaterialExcerpts(
	b *strings.Builder,
	materials []analysisMaterialFact,
	tokens []queryToken,
	info *promptTruncation,
) {
	written := 0
	totalRunes := 0
	for _, material := range materials {
		if !material.Found {
			continue
		}
		excerpt := strings.TrimSpace(bestMaterialExcerpt(material.Body, tokens, analysisMaterialExcerptRunes))
		if excerpt == "" {
			continue
		}
		cost := utf8.RuneCountInString(excerpt)
		if written > 0 && totalRunes+cost > analysisMaterialContextRunes {
			info.add("素材片段总长超过上下文预算，其余素材片段未放入上下文。")
			break
		}
		statusNote := ""
		if !material.Confirmed {
			statusNote = "（待确认素材，引用时须标注待确认）"
		}
		fmt.Fprintf(b, "- %s %s%s：%s\n", material.ID, material.Name, statusNote, strings.ReplaceAll(excerpt, "\n", "\n  "))
		written++
		totalRunes += cost
	}
	if written == 0 {
		b.WriteString("暂无可用素材正文片段（素材未补录可检索文本）。\n")
	}
}

func (a analysisFacts) citationCatalog() citationCatalog {
	catalog := newCitationCatalog()
	for _, material := range a.materials {
		if material.Found {
			catalog.addMaterial(material.ID, material.Name, material.Body)
		}
	}
	for _, entry := range a.knowledge {
		if entry.Found {
			catalog.add(projectCitation{Type: "knowledge", ID: entry.ID, Title: entry.Title})
		}
	}
	for _, entry := range a.openQuestions {
		if entry.Found {
			catalog.add(projectCitation{Type: "open_question", ID: entry.ID, Title: entry.Title})
		}
	}
	return catalog
}

func (a analysisFacts) materialContextItems(question string) []materialContextItem {
	tokens := tokenizeQuery(question)
	items := make([]materialContextItem, 0, len(a.materials))
	for _, material := range a.materials {
		if !material.Found {
			continue
		}
		source := "trace"
		if material.Selected {
			source = "selected"
		}
		items = append(items, materialContextItem{
			ID:        material.ID,
			Title:     material.Name,
			Status:    materialStatusLabel(material.Status),
			Confirmed: material.Confirmed,
			Source:    source,
			Excerpt:   bestMaterialExcerpt(material.Body, tokens, materialExcerptRunes),
		})
	}
	return items
}

func (a analysisFacts) promptWithInfo(message string) (string, promptTruncation) {
	var info promptTruncation
	tokens := tokenizeQuery(message)
	var b strings.Builder
	fmt.Fprintf(&b, "【项目】%s\n", a.projectTitle)
	fmt.Fprintf(&b, "【需求项】%s\n", a.issueTitle)
	b.WriteString("\n【需求项正文】\n")
	if strings.TrimSpace(a.description) == "" {
		b.WriteString("暂无正文。\n")
	} else {
		b.WriteString(a.description)
		b.WriteString("\n")
	}

	b.WriteString("\n【来源追溯】\n")
	if !a.trace.Present {
		b.WriteString("缺少「## 来源追溯」。\n")
	} else {
		fmt.Fprintf(&b, "- 来源：%s\n", fallbackText(a.trace.Source, "未填写"))
		if len(a.trace.Materials) > 0 {
			fmt.Fprintf(&b, "- 素材：%s\n", strings.Join(a.trace.Materials, "、"))
		}
		if len(a.trace.Knowledge) > 0 {
			fmt.Fprintf(&b, "- 知识条目：%s\n", strings.Join(a.trace.Knowledge, "、"))
		}
		if len(a.trace.StageDocs) > 0 {
			fmt.Fprintf(&b, "- 阶段文档：%s\n", strings.Join(a.trace.StageDocs, "、"))
		}
		if a.trace.Feedback != "" {
			fmt.Fprintf(&b, "- 外部反馈：%s\n", a.trace.Feedback)
		}
		if a.trace.DirectInputBy != "" {
			fmt.Fprintf(&b, "- 工程师直接输入：%s\n", a.trace.DirectInputBy)
		}
		if a.trace.Note != "" {
			fmt.Fprintf(&b, "- 备注：%s\n", a.trace.Note)
		}
	}

	b.WriteString("\n【素材文档】\n")
	if len(a.materials) == 0 {
		b.WriteString("未引用素材文档。\n")
	} else {
		for index, material := range a.materials {
			if index >= analysisMaterialLimit {
				fmt.Fprintf(&b, "…另有 %d 条未列出。\n", len(a.materials)-index)
				info.add(fmt.Sprintf("可用素材超过 %d 条，其余素材未列入分析包上下文。", analysisMaterialLimit))
				break
			}
			if material.Found {
				sourceLabel := "来源追溯"
				if material.Selected {
					sourceLabel = "本次选择"
				}
				status := materialStatusLabel(material.Status)
				statusNote := status
				if !material.Confirmed {
					statusNote += "（待确认素材，不得写成已确认依据）"
				}
				fmt.Fprintf(&b, "- %s %s（文档：%s，docId=%s，来源：%s，处理状态：%s）\n", material.ID, material.Name, material.DocTitle, material.DocID, sourceLabel, statusNote)
			} else {
				fmt.Fprintf(&b, "- %s（不存在）\n", material.ID)
			}
		}
	}

	b.WriteString("\n【素材片段】\n")
	writeAnalysisMaterialExcerpts(&b, a.materials, tokens, &info)

	b.WriteString("\n【关键知识】\n")
	if len(a.knowledge) == 0 {
		b.WriteString("暂无关键知识条目。\n")
	} else {
		for index, entry := range a.knowledge {
			if index >= analysisKnowledgeLimit {
				fmt.Fprintf(&b, "…另有 %d 条未列出。\n", len(a.knowledge)-index)
				break
			}
			if entry.Found {
				fmt.Fprintf(&b, "- %s %s（状态：%s）\n", entry.ID, entry.Title, fallbackText(entry.Status, "待确认"))
			} else {
				fmt.Fprintf(&b, "- %s（不存在）\n", entry.ID)
			}
		}
	}

	b.WriteString("\n【未决 OQ】\n")
	if len(a.openQuestions) == 0 {
		b.WriteString("暂无未决 OQ。\n")
	} else {
		for _, entry := range a.openQuestions {
			disposition, ok := a.decision.Dispositions[strings.ToUpper(entry.ID)]
			status := ""
			if ok && strings.TrimSpace(disposition.Decision) != "" {
				status = fmt.Sprintf("；已记录处理：%s", disposition.Decision)
				if disposition.Owner != "" {
					status += "（责任人：" + disposition.Owner + "）"
				}
			}
			fmt.Fprintf(&b, "- %s %s（状态：%s%s）\n", entry.ID, entry.Title, fallbackText(entry.Status, "待确认"), status)
		}
	}

	b.WriteString("\n【相关阶段文档】\n")
	if len(a.stageDocs) == 0 {
		b.WriteString("暂无相关阶段文档。\n")
	} else {
		for index, doc := range a.stageDocs {
			if index >= analysisStageDocLimit {
				fmt.Fprintf(&b, "…另有 %d 条未列出。\n", len(a.stageDocs)-index)
				break
			}
			fmt.Fprintf(&b, "- %s（%s，revision=%d，docId=%s，匹配方式：%s）\n", doc.Title, doc.Category, doc.Revision, doc.DocID, doc.MatchedBy)
		}
	}

	b.WriteString("\n【L0 NFR 六项】\n功能性、性能效率、兼容性、易用性、可靠性、信息安全性\n")

	b.WriteString("\n【范围与排除项】\n")
	if len(a.decision.Scope) == 0 {
		b.WriteString("- 范围：缺失\n")
	} else {
		fmt.Fprintf(&b, "- 范围：%s\n", strings.Join(a.decision.Scope, "、"))
	}
	if !a.decision.ExclusionsRecorded {
		b.WriteString("- 排除项：缺失\n")
	} else if len(a.decision.Exclusions) == 0 {
		b.WriteString("- 排除项：无\n")
	} else {
		fmt.Fprintf(&b, "- 排除项：%s\n", strings.Join(a.decision.Exclusions, "、"))
	}

	b.WriteString("\n【已记录的处理结论】\n")
	if len(a.decision.Dispositions) == 0 {
		b.WriteString("暂无处理记录。\n")
	} else {
		ids := make([]string, 0, len(a.decision.Dispositions))
		for id := range a.decision.Dispositions {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		for _, id := range ids {
			disposition := a.decision.Dispositions[id]
			line := fmt.Sprintf("- %s：%s", disposition.ID, disposition.Decision)
			if disposition.Owner != "" {
				line += "（责任人：" + disposition.Owner + "）"
			}
			if disposition.Note != "" {
				line += " 说明：" + disposition.Note
			}
			b.WriteString(line + "\n")
		}
	}

	b.WriteString("\n【缺口清单】\n")
	if len(a.gaps) == 0 {
		b.WriteString("未发现缺口。\n")
	} else {
		for _, gap := range a.gaps {
			fmt.Fprintf(&b, "- %s\n", gap)
		}
	}

	b.WriteString("\n【对话历史】（最近 20 条）\n")
	if len(a.conversation) == 0 {
		b.WriteString("暂无对话历史。\n")
	}
	for _, turn := range a.conversation {
		if turn.role == chatRoleAssistant {
			fmt.Fprintf(&b, "[助手] %s\n", turn.text)
			continue
		}
		author := turn.author
		if author == "" {
			author = "成员"
		}
		fmt.Fprintf(&b, "[用户 %s] %s\n", author, turn.text)
	}

	fmt.Fprintf(&b, "\n【本次提问】\n%s\n", message)
	return b.String(), info
}

func fallbackText(value, fallback string) string {
	if trimmed := strings.TrimSpace(value); trimmed != "" {
		return trimmed
	}
	return fallback
}
