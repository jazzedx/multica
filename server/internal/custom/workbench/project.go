package workbench

import (
	"context"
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
- 只使用给出的事实。事实里没有的，直接说不知道，不要编造素材内容、知识条目、需求、来源或状态。
- 检索片段只覆盖与问题最相关的部分；没有检索到依据时，要说明知识库里没有找到依据，不要猜测或补全。
- 用与用户提问相同的语言回答。
- 只输出一个 JSON 对象，不要输出任何其他文字，也不要包在代码块里。
- JSON 的形状是：{"reply": "给用户看的回答"}
- 回答要简洁、具体、可执行；需要人确认或操作的事项，说明由人在页面上操作。
- 引用依据时必须标明来源 ID（素材 MAT-NNN，知识条目 BP/BR/TM/RL/PN/OQ-NNN），不要引用索引或片段里没有出现的 ID。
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
	if catalog == nil {
		return facts, nil
	}
	for _, material := range catalog.Materials {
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

func (f projectFacts) prompt(message string) string {
	retrieval := retrieveProjectContext(f, message)
	var b strings.Builder
	fmt.Fprintf(&b, "【项目】%s\n", f.ProjectTitle)
	if f.Zone != "" {
		fmt.Fprintf(&b, "【当前区域】%s\n", f.Zone)
	}

	b.WriteString("\n【项目知识库索引】\n")
	writeKnowledgeIndex(&b, f.Knowledge)
	writeMaterialIndex(&b, f.Materials)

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
	return b.String()
}

// writeKnowledgeIndex lists entry ids, titles and statuses without bodies, so
// the model can tell what exists, cite an id and spot unconfirmed entries even
// when a question only retrieves a few chunks. The rune budget keeps a large
// knowledge base from flooding the prompt.
func writeKnowledgeIndex(b *strings.Builder, entries []projectFact) {
	if len(entries) == 0 {
		b.WriteString("知识条目：暂无。\n")
		return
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
	}
}

func writeMaterialIndex(b *strings.Builder, materials []projectFact) {
	if len(materials) == 0 {
		b.WriteString("素材：暂无。\n")
		return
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
	}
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
