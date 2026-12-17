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
const projectSystemPrompt = `你是项目调研工作台的「追问助手」。用户在调研工作台的素材或知识区域提问，你根据下面给出的项目知识库事实回答。

规则：
- 只使用给出的事实。事实里没有的，直接说不知道，不要编造素材内容、知识条目、需求、来源或状态。
- 用与用户提问相同的语言回答。
- 只输出一个 JSON 对象，不要输出任何其他文字，也不要包在代码块里。
- JSON 的形状是：{"reply": "给用户看的回答"}
- 回答要简洁、具体、可执行；需要人确认或操作的事项，说明由人在页面上操作。
- 状态为「已确认」的知识条目由人确认。你只能引用或建议修订，不能声称已经确认、覆盖或废弃了条目。
- 不要输出任何 HTML 注释或流程标记（例如 <!-- ... -->）。
- 你可以引用素材 ID（MAT-NNN）和知识条目 ID（BP/BR/TM/RL/PN/OQ-NNN）。`

// maxProjectMaterialRunes and maxProjectKnowledgeRunes bound how much parsed
// material and knowledge text reaches the model. The context is a workbench
// brief, not a document dump.
const (
	maxProjectMaterialRunes  = 6000
	maxProjectKnowledgeRunes = 8000
)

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
		facts.Materials = append(facts.Materials, projectFact{
			ID:      material.MaterialID,
			Title:   material.Name,
			Meta:    fmt.Sprintf("%s；来源：%s；采集时间：%s；处理状态：%s", material.MaterialType, material.Source, material.CollectedAt, material.Status),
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
				Body:     entry.Content,
				Status:   entry.Status,
				Source:   entry.Source,
				Related:  entry.RelatedRequirements,
				Category: category.Title,
			})
		}
	}
	return facts, nil
}

func (f projectFacts) prompt(message string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "【项目】%s\n", f.ProjectTitle)
	if f.Zone != "" {
		fmt.Fprintf(&b, "【当前区域】%s\n", f.Zone)
	}

	b.WriteString("\n【原始素材】\n")
	if len(f.Materials) == 0 {
		b.WriteString("暂无素材。\n")
	}
	remaining := maxProjectMaterialRunes
	for _, material := range f.Materials {
		fmt.Fprintf(&b, "- %s %s（%s）", material.ID, material.Title, material.Meta)
		if len(material.Related) > 0 {
			fmt.Fprintf(&b, "；关联需求：%s", strings.Join(material.Related, "、"))
		}
		b.WriteString("\n")
		body := strings.TrimSpace(material.Body)
		if body != "" && remaining > 0 {
			body = truncateRunes(body, remaining)
			remaining -= utf8.RuneCountInString(body)
			fmt.Fprintf(&b, "  可检索文本：%s\n", strings.ReplaceAll(body, "\n", "\n  "))
		}
	}

	b.WriteString("\n【业务知识条目】\n")
	if len(f.Knowledge) == 0 {
		b.WriteString("暂无知识条目。\n")
	}
	remaining = maxProjectKnowledgeRunes
	for _, entry := range f.Knowledge {
		fmt.Fprintf(&b, "- [%s] %s（状态：%s；类型：%s", entry.ID, entry.Title, entry.Status, entry.Category)
		if entry.Source != "" {
			fmt.Fprintf(&b, "；来源：%s", entry.Source)
		}
		if len(entry.Related) > 0 {
			fmt.Fprintf(&b, "；关联需求：%s", strings.Join(entry.Related, "、"))
		}
		b.WriteString("）\n")
		body := strings.TrimSpace(entry.Body)
		if body != "" && remaining > 0 {
			body = truncateRunes(body, remaining)
			remaining -= utf8.RuneCountInString(body)
			fmt.Fprintf(&b, "  内容：%s\n", body)
		}
	}

	fmt.Fprintf(&b, "\n【本次提问】\n%s\n", message)
	return b.String()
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
