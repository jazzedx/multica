package workbench

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/util"
)

// projectSystemPrompt is fixed server-side, like systemPrompt: a caller cannot
// replace or extend it. It answers research workbench questions from the
// project knowledge base only.
const projectSystemPrompt = `你是项目调研工作台的「追问助手」。用户在调研工作台的素材或知识区域提问，你根据下面给出的项目知识库索引和按问题检索出的相关片段回答。

规则：
- 只使用给出的项目事实，以及任务环境里项目资源（本地目录或已拉取的 Git 仓库）中实际读到的文件内容。事实和项目资源里都没有的，直接说不知道，不要编造素材内容、知识条目、需求、来源、状态或文件内容。
- 检索片段只覆盖与问题最相关的部分；没有检索到依据时，要说明知识库里没有找到依据，不要猜测或补全。
- 【项目资源】里列出了项目绑定的 Git 仓库或本地目录时，可以只读查看其中与问题相关的文件作为补充依据；引用文件内容时在 citations 中使用 {"type":"file","path":"文件相对路径","quote":"原文片段"}，并在 reply 中写明文件路径。不得引用没有实际读到的文件，也不要修改、删除或提交任何文件。
- 用与用户提问相同的语言回答。
- 只输出一个 JSON 对象，不要输出任何其他文字，也不要包在代码块里。
- JSON 的形状是：{"reply": "给用户看的回答", "grounded": true, "citations": [{"type": "material", "id": "MAT-001", "quote": "素材中的原文片段"}], "suggestedQuestions": [{"question": "可直接追问客户或业务方的问句", "reason": "为什么需要追问"}]}
- grounded 表示回答是否有给出的项目素材、知识条目、未决 OQ 或实际读到的项目资源文件作为依据：有依据时为 true，并在 citations 中列出支撑回答的真实来源（type 只能是 material、knowledge、open_question、file，id 填素材 MAT-NNN、知识条目 BP/BR/TM/RL/PN/OQ-NNN 或文件相对路径）；只能引用索引、片段或实际读到的文件里出现过的来源，不要编造 ID 或路径。
- 引用素材时，如果回答基于素材正文中的具体句子，请在 citation 的 quote 中填写该句在素材可检索文本中的原文片段（逐字摘录，不要改写）；不确定时可以省略 quote。
- 引用项目资源文件时，quote 填写该文件中实际读到的原文片段（逐字摘录）；不确定时可以省略 quote。
- 没有检索到依据或知识库无法回答时，grounded 必须为 false，不得编造；reply 必须明确说明知识库中没有找到依据，citations 为空数组，并在 suggestedQuestions 中给出 1-3 条可直接用于追问客户或业务方的问句。
- 有依据但存在明显缺口时，也可以在 suggestedQuestions 中给出 0-3 条建议追问问句；建议问句要简洁、具体、可直接提问。
- 回答要简洁、具体、可执行；需要人确认或操作的事项，说明由人在页面上操作。
- 当素材只有附件、没有可检索正文（可检索文本为空或仅有占位说明）时：给用户可执行的界面路径——在左栏点击该素材，在「素材详情」点「补录正文」，粘贴或录入正文后点「保存正文」，再点「生成知识草稿」（或勾选素材后点「整理所选素材为知识草稿」）。不要只说「请人工在页面上操作」，也不要把附件当成已经读取的内容。
- 引用依据时必须标明来源 ID（素材 MAT-NNN，知识条目 BP/BR/TM/RL/PN/OQ-NNN）或项目资源文件相对路径，不要引用索引、片段或文件里没有出现过的来源。
- 状态为「已确认」的知识条目由人确认。引用「待确认」或「已废弃」条目时必须写明其状态，不得把待确认内容说成已确认结论。
- 你只能引用或建议修订，不能声称已经确认、覆盖或废弃了条目。
- 不要输出任何 HTML 注释或流程标记（例如 <!-- ... -->）。`

type projectFact struct {
	ID       string
	Title    string
	Meta     string
	Body     string
	Status   string
	Source   string
	Related  []string
	Category string
}

// projectFacts is the project knowledge-base context for one question.
type projectFacts struct {
	ProjectTitle string
	Zone         string
	Materials    []projectFact
	Knowledge    []projectFact
	Resources    []projectResourceFact
}

// loadProjectFacts reads the project's knowledge base through the same
// conventions package the knowledge-base API uses. It only reads; nothing is
// persisted.
func loadProjectFacts(
	ctx context.Context,
	store Store,
	workspaceID pgtype.UUID,
	projectID pgtype.UUID,
	projectTitle string,
	zone string,
	materialScope []string,
) (projectFacts, error) {
	knowledgeStore, ok := store.(knowledgebase.Store)
	if !ok {
		return projectFacts{}, fmt.Errorf("workbench store cannot read project knowledge base")
	}
	catalog, err := knowledgebase.LoadCatalog(ctx, knowledgeStore, workspaceID, util.UUIDToString(projectID), projectTitle)
	if err != nil {
		return projectFacts{}, err
	}
	facts := projectFacts{
		ProjectTitle: projectTitle,
		Zone:         strings.TrimSpace(zone),
		Materials:    []projectFact{},
		Knowledge:    []projectFact{},
	}
	resources, err := loadProjectResourceFacts(ctx, store, workspaceID, projectID)
	if err != nil {
		return projectFacts{}, err
	}
	facts.Resources = resources
	if catalog == nil {
		return facts, nil
	}
	scopeSet := map[string]bool{}
	for _, rawID := range materialScope {
		id := strings.ToUpper(strings.TrimSpace(rawID))
		if id != "" {
			scopeSet[id] = true
		}
	}
	if len(scopeSet) > 0 {
		found := map[string]bool{}
		for _, material := range catalog.Materials {
			key := strings.ToUpper(strings.TrimSpace(material.MaterialID))
			if scopeSet[key] {
				found[key] = true
			}
		}
		for id := range scopeSet {
			if !found[id] {
				return projectFacts{}, errMaterialNotFound
			}
		}
	}
	for _, material := range catalog.Materials {
		if len(scopeSet) > 0 && !scopeSet[strings.ToUpper(strings.TrimSpace(material.MaterialID))] {
			continue
		}
		meta := fmt.Sprintf("%s；来源：%s；采集时间：%s；处理状态：%s", material.MaterialType, material.Source, material.CollectedAt, material.Status)
		if len(material.Attachments) > 0 {
			names := make([]string, 0, len(material.Attachments))
			for _, attachment := range material.Attachments {
				names = append(names, attachment.Name)
			}
			meta += "；附件：" + strings.Join(names, "、")
		}
		facts.Materials = append(facts.Materials, projectFact{
			ID:      material.MaterialID,
			Title:   material.Name,
			Meta:    meta,
			Body:    material.SearchableText,
			Status:  material.Status,
			Source:  material.Source,
			Related: material.RelatedRequirements,
		})
	}
	for _, category := range catalog.Knowledge {
		for _, entry := range category.Entries {
			facts.Knowledge = append(facts.Knowledge, projectFact{
				ID:       entry.ID,
				Title:    entry.Title,
				Body:     knowledgeEntryFactBody(entry),
				Status:   entry.Status,
				Source:   entry.Source,
				Related:  entry.RelatedRequirements,
				Category: category.Title,
			})
		}
	}
	return facts, nil
}

// knowledgeEntryFactBody adds persisted structured fields to the retrieved
// entry text so the assistant answers from agreed fields instead of guessing.
func knowledgeEntryFactBody(entry knowledgebase.KnowledgeEntry) string {
	parts := []string{strings.TrimSpace(entry.Content)}
	add := func(label, value string) {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			parts = append(parts, label+"："+trimmed)
		}
	}
	add("条件", entry.Condition)
	add("动作", entry.Action)
	add("例外", entry.Exception)
	add("流程步骤", entry.FlowSteps)
	add("流程异常分支", entry.FlowException)
	add("约束类别", entry.ConstraintCategory)
	add("影响", entry.ConstraintImpact)
	add("裁决", entry.Arbitration)
	result := make([]string, 0, len(parts))
	for _, part := range parts {
		if part != "" {
			result = append(result, part)
		}
	}
	return strings.Join(result, "\n")
}

type promptTruncation struct {
	truncated bool
	notes     []string
}

func (t *promptTruncation) add(note string) {
	trimmed := strings.TrimSpace(note)
	if trimmed == "" {
		return
	}
	for _, existing := range t.notes {
		if existing == trimmed {
			t.truncated = true
			return
		}
	}
	t.notes = append(t.notes, trimmed)
	t.truncated = true
}

func (f projectFacts) prompt(message string) string {
	text, _ := f.promptWithInfo(message)
	return text
}

func (f projectFacts) promptWithInfo(message string) (string, promptTruncation) {
	retrieval := retrieveProjectContext(f, message)
	var info promptTruncation
	if retrieval.Truncated {
		info.add("仅检索与本次问题最相关的素材/知识片段，其余片段未放入上下文。")
	}
	var b strings.Builder
	fmt.Fprintf(&b, "【项目】%s\n", f.ProjectTitle)
	if f.Zone != "" {
		fmt.Fprintf(&b, "【当前区域】%s\n", f.Zone)
	}
	writeProjectResources(&b, f.Resources)

	b.WriteString("\n【项目知识库索引】\n")
	if writeKnowledgeIndex(&b, f.Knowledge) {
		info.add("项目知识条目较多，索引仅列出前部条目（提问时按关键词检索片段）。")
	}
	if writeMaterialIndex(&b, f.Materials) {
		info.add("项目素材较多，索引仅列出前部素材（提问时按关键词检索片段）。")
	}

	b.WriteString("\n【相关业务知识】\n")
	switch {
	case len(f.Knowledge) == 0:
		b.WriteString("暂无知识条目。\n")
	case len(retrieval.Knowledge) == 0:
		b.WriteString("未检索到与本次提问相关的知识条目。\n")
	default:
		for _, chunk := range retrieval.Knowledge {
			writeRetrievedChunk(&b, chunk, "内容")
		}
	}

	b.WriteString("\n【相关原始素材】\n")
	switch {
	case len(f.Materials) == 0:
		b.WriteString("暂无素材。\n")
	case len(retrieval.Materials) == 0:
		b.WriteString("未检索到与本次提问相关的素材片段。\n")
	default:
		for _, chunk := range retrieval.Materials {
			writeRetrievedChunk(&b, chunk, "可检索文本")
		}
	}

	fmt.Fprintf(&b, "\n【本次提问】\n%s\n", message)
	return b.String(), info
}

// writeKnowledgeIndex lists entry ids, titles and statuses without bodies, so
// the model can tell what exists, cite an id and spot unconfirmed entries even
// when a question only retrieves a few chunks. The rune budget keeps a large
// knowledge base from flooding the prompt. It reports true when any entry was
// left out.
func writeKnowledgeIndex(b *strings.Builder, entries []projectFact) bool {
	if len(entries) == 0 {
		b.WriteString("知识条目：暂无。\n")
		return false
	}
	fmt.Fprintf(b, "知识条目（共 %d 条）：\n", len(entries))
	remaining := indexMaxRunes
	written := 0
	for _, entry := range entries {
		if written >= indexMaxKnowledge {
			break
		}
		parts := []string{"状态：" + projectStatusLabel(entry.Status, "待确认")}
		if category := strings.TrimSpace(entry.Category); category != "" {
			parts = append(parts, "类型："+category)
		}
		if source := strings.TrimSpace(entry.Source); source != "" {
			parts = append(parts, "来源："+source)
		}
		if len(entry.Related) > 0 {
			parts = append(parts, "关联需求："+strings.Join(entry.Related, "、"))
		}
		line := fmt.Sprintf("- %s %s（%s）\n", entry.ID, entry.Title, strings.Join(parts, "；"))
		cost := utf8.RuneCountInString(line)
		if written > 0 && cost > remaining {
			break
		}
		b.WriteString(line)
		remaining -= cost
		if remaining < 0 {
			remaining = 0
		}
		written++
	}
	if written < len(entries) {
		fmt.Fprintf(b, "…另有 %d 条未列出（提问时按关键词检索片段）。\n", len(entries)-written)
		return true
	}
	return false
}

func writeMaterialIndex(b *strings.Builder, materials []projectFact) bool {
	if len(materials) == 0 {
		b.WriteString("素材：暂无。\n")
		return false
	}
	fmt.Fprintf(b, "素材（共 %d 条）：\n", len(materials))
	remaining := indexMaxRunes
	written := 0
	for _, material := range materials {
		if written >= indexMaxMaterials {
			break
		}
		parts := []string{}
		if meta := strings.TrimSpace(material.Meta); meta != "" {
			parts = append(parts, meta)
		} else {
			parts = append(parts, "处理状态："+projectStatusLabel(material.Status, "待处理"))
		}
		if len(material.Related) > 0 {
			parts = append(parts, "关联需求："+strings.Join(material.Related, "、"))
		}
		line := fmt.Sprintf("- %s %s（%s）\n", material.ID, material.Title, strings.Join(parts, "；"))
		cost := utf8.RuneCountInString(line)
		if written > 0 && cost > remaining {
			break
		}
		b.WriteString(line)
		remaining -= cost
		if remaining < 0 {
			remaining = 0
		}
		written++
	}
	if written < len(materials) {
		fmt.Fprintf(b, "…另有 %d 条未列出（提问时按关键词检索片段）。\n", len(materials)-written)
		return true
	}
	return false
}

func writeRetrievedChunk(b *strings.Builder, chunk retrievedChunk, bodyLabel string) {
	details := []string{"状态：" + chunk.Status}
	if meta := strings.TrimSpace(chunk.Meta); meta != "" {
		details = append(details, meta)
	}
	if chunk.ChunkTotal > 1 {
		details = append(details, fmt.Sprintf("片段 %d/%d", chunk.ChunkIndex, chunk.ChunkTotal))
	}
	fmt.Fprintf(b, "- %s %s（%s）\n", chunk.ID, chunk.Title, strings.Join(details, "；"))
	text := strings.TrimSpace(chunk.Text)
	if text == "" {
		text = "（暂无内容）"
	}
	fmt.Fprintf(b, "  %s：%s\n", bodyLabel, strings.ReplaceAll(text, "\n", "\n  "))
}

func projectStatusLabel(status, fallback string) string {
	status = strings.TrimSpace(status)
	if status == "" {
		return fallback
	}
	return status
}

func truncateRunes(text string, limit int) string {
	if limit <= 0 {
		return ""
	}
	if utf8.RuneCountInString(text) <= limit {
		return text
	}
	runes := []rune(text)
	return string(runes[:limit]) + "…"
}

const (
	maxProjectCitations          = 8
	maxProjectSuggestedQuestions = 3
	maxProjectQuestionRunes      = 200
	maxProjectReasonRunes        = 300
)

// projectCitation is one validated source reference returned with a project
// assistant answer. Type is material, knowledge, open_question or file; ID and
// Title always come from the server's own project projection, never the model,
// except for file citations whose repository-relative path comes from the
// agent's read-only view of a project resource.
type projectCitation struct {
	Type  string `json:"type"`
	ID    string `json:"id"`
	Title string `json:"title"`
	// Quote is an optional server-validated excerpt from the cited material's
	// searchable text; Start/End are rune offsets into that text. Missing when
	// the model supplied no exact substring, so the page can degrade to the
	// material-level preview.
	Quote string `json:"quote,omitempty"`
	Start int    `json:"start,omitempty"`
	End   int    `json:"end,omitempty"`
}

type projectSuggestedQuestion struct {
	Question string `json:"question"`
	Reason   string `json:"reason,omitempty"`
}

// projectAvailableReply is the structured project-scoped response shape. Old
// clients that only read available/reply stay compatible.
type projectAvailableReply struct {
	Available          bool                       `json:"available"`
	Reply              string                     `json:"reply"`
	Grounded           bool                       `json:"grounded"`
	Citations          []projectCitation          `json:"citations"`
	SuggestedQuestions []projectSuggestedQuestion `json:"suggestedQuestions"`
	MaterialUsage      *materialUsage             `json:"materialUsage,omitempty"`
}

type parsedProjectReply struct {
	Reply              string
	Grounded           bool
	Citations          []projectCitation
	SuggestedQuestions []projectSuggestedQuestion
}

// citationCatalog maps every real material and knowledge entry ID in the
// project projection to its canonical citation and keeps material bodies for
// exact-quote validation. OQ entries are typed as open_question so the
// browser can present them consistently with the gap radar.
func (f projectFacts) citationCatalog() citationCatalog {
	catalog := newCitationCatalog()
	catalog.allowFiles = len(f.Resources) > 0
	for _, material := range f.Materials {
		catalog.addMaterial(material.ID, material.Title, material.Body)
	}
	for _, entry := range f.Knowledge {
		kind := "knowledge"
		if strings.HasPrefix(strings.ToUpper(strings.TrimSpace(entry.ID)), "OQ-") {
			kind = "open_question"
		}
		catalog.add(projectCitation{Type: kind, ID: entry.ID, Title: entry.Title})
	}
	return catalog
}

func (f projectFacts) materialContextItems(question string) []materialContextItem {
	tokens := tokenizeQuery(question)
	items := make([]materialContextItem, 0, len(f.Materials))
	for _, material := range f.Materials {
		status := materialStatusLabel(material.Status)
		items = append(items, materialContextItem{
			ID:        material.ID,
			Title:     material.Title,
			Status:    status,
			Confirmed: materialConfirmed(status),
			Source:    "project",
			Excerpt:   bestMaterialExcerpt(material.Body, tokens, materialExcerptRunes),
		})
	}
	return items
}

// parseProjectReply validates and cleans one structured project assistant
// reply. Citations are filtered against the server projection; a grounded
// answer without at least one valid citation is downgraded to ungrounded so
// fabricated references cannot present an unsupported answer as grounded.
// Suggested questions are trimmed, deduped and capped.
func parseProjectReply(raw string, facts projectFacts) (parsedProjectReply, bool) {
	var payload struct {
		Reply              string          `json:"reply"`
		Grounded           *bool           `json:"grounded"`
		Citations          json.RawMessage `json:"citations"`
		SuggestedQuestions json.RawMessage `json:"suggestedQuestions"`
	}
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		return parsedProjectReply{}, false
	}
	reply := strings.TrimSpace(payload.Reply)
	if reply == "" {
		return parsedProjectReply{}, false
	}

	index := facts.citationCatalog()
	citations := make([]projectCitation, 0)
	var citationItems []json.RawMessage
	if len(payload.Citations) > 0 {
		_ = json.Unmarshal(payload.Citations, &citationItems)
	}
	citations = append(citations, parseCitations(citationItems, index)...)
	grounded := payload.Grounded != nil && *payload.Grounded && len(citations) > 0
	if !grounded {
		citations = make([]projectCitation, 0)
	}

	suggestions := make([]projectSuggestedQuestion, 0)
	seenSuggestions := map[string]bool{}
	var suggestionItems []json.RawMessage
	if len(payload.SuggestedQuestions) > 0 {
		_ = json.Unmarshal(payload.SuggestedQuestions, &suggestionItems)
	}
	for _, itemRaw := range suggestionItems {
		if len(suggestions) >= maxProjectSuggestedQuestions {
			break
		}
		var item struct {
			Question string `json:"question"`
			Reason   string `json:"reason"`
		}
		if err := json.Unmarshal(itemRaw, &item); err != nil {
			continue
		}
		question := truncateRunes(strings.TrimSpace(item.Question), maxProjectQuestionRunes)
		key := normalizeGapTitle(question)
		if question == "" || key == "" || seenSuggestions[key] {
			continue
		}
		seenSuggestions[key] = true
		suggestions = append(suggestions, projectSuggestedQuestion{
			Question: question,
			Reason:   truncateRunes(strings.TrimSpace(item.Reason), maxProjectReasonRunes),
		})
	}

	return parsedProjectReply{
		Reply:              reply,
		Grounded:           grounded,
		Citations:          citations,
		SuggestedQuestions: suggestions,
	}, true
}
