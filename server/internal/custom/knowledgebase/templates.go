package knowledgebase

import (
	"fmt"
	"strconv"
	"strings"
)

// MaterialInput is everything needed to render a new `01 原始素材` doc.
type MaterialInput struct {
	MaterialID          string
	Title               string
	MaterialType        string
	Source              string
	CollectedAt         string
	RelatedRequirements []string
	Status              string
	SearchableText      string
}

// BuildMaterialDoc renders one material document following the section 5.2
// convention. It returns the doc title `MAT-NNN <标题>` and body.
func BuildMaterialDoc(input MaterialInput) (string, string, error) {
	materialID := strings.TrimSpace(input.MaterialID)
	if !materialIDOnly.MatchString(materialID) {
		return "", "", fmt.Errorf("material id must be MAT-NNN, got %q", materialID)
	}
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return "", "", fmt.Errorf("material title is required")
	}
	if strings.TrimSpace(input.MaterialType) == "" {
		return "", "", fmt.Errorf("material type is required")
	}
	if strings.TrimSpace(input.Source) == "" {
		return "", "", fmt.Errorf("material source is required")
	}
	if strings.TrimSpace(input.CollectedAt) == "" {
		return "", "", fmt.Errorf("material collected_at is required")
	}
	status := strings.TrimSpace(input.Status)
	if status == "" {
		status = MaterialStatusPending
	}

	docTitle := materialID + " " + title
	var builder strings.Builder
	builder.WriteString("- 素材类型：" + strings.TrimSpace(input.MaterialType) + "\n")
	builder.WriteString("- 来源：" + strings.TrimSpace(input.Source) + "\n")
	builder.WriteString("- 采集时间：" + strings.TrimSpace(input.CollectedAt) + "\n")
	builder.WriteString("- 关联需求：" + joinIDList(input.RelatedRequirements) + "\n")
	builder.WriteString("- 处理状态：" + status + "\n")
	builder.WriteString("\n## 可检索文本\n\n")
	text := strings.TrimSpace(input.SearchableText)
	if text == "" {
		text = "<!-- 补充人或智能体提炼的可检索文本（摘要、转写、表格文本等）；原始文件作为附件上传 -->"
	}
	builder.WriteString(text + "\n")
	content := builder.String()
	if len([]rune(content)) > MaxDocChars {
		return "", "", fmt.Errorf("material doc exceeds %d characters; split it by topic", MaxDocChars)
	}
	return docTitle, content, nil
}

// KnowledgeEntryInput is everything needed to render one knowledge entry.
type KnowledgeEntryInput struct {
	ID                  string
	Title               string
	Content             string
	Source              string
	RelatedRequirements []string
	Status              string
}

// RenderKnowledgeEntry renders one `### <ID> <标题>` entry with the five
// required fields. The source may be a material id, a markdown mention link,
// or plain text; the caller keeps the link when it has a doc id.
func RenderKnowledgeEntry(input KnowledgeEntryInput) (string, error) {
	id := strings.TrimSpace(input.ID)
	match := knowledgeIDPattern.FindStringSubmatch(id)
	if match == nil {
		return "", fmt.Errorf("knowledge entry id must be <prefix>-NNN, got %q", id)
	}
	if _, ok := KnowledgeCategoryByPrefix(match[1]); !ok {
		return "", fmt.Errorf("unknown knowledge entry prefix %q", match[1])
	}
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return "", fmt.Errorf("knowledge entry title is required")
	}
	content := strings.TrimSpace(input.Content)
	if content == "" {
		return "", fmt.Errorf("knowledge entry content is required")
	}
	source := strings.TrimSpace(input.Source)
	if source == "" {
		return "", fmt.Errorf("knowledge entry source is required")
	}
	status := strings.TrimSpace(input.Status)
	if status == "" {
		status = EntryStatusPending
	}
	if !ValidEntryStatus(status) {
		return "", fmt.Errorf("knowledge entry status must be 待确认/已确认/已废弃, got %q", status)
	}

	var builder strings.Builder
	builder.WriteString("### " + id + " " + title + "\n")
	builder.WriteString("- 标题：" + title + "\n")
	builder.WriteString("- 内容：" + content + "\n")
	builder.WriteString("- 来源：" + source + "\n")
	builder.WriteString("- 关联需求：" + joinIDList(input.RelatedRequirements) + "\n")
	builder.WriteString("- 状态：" + status + "\n")
	return builder.String(), nil
}

// KnowledgeDocSkeleton returns the title and initial body of the base
// business-knowledge document for a category.
func KnowledgeDocSkeleton(category KnowledgeCategory) (string, string) {
	title := category.Title
	content := fmt.Sprintf("# %s\n\n> 条目格式：`### %s-001 标题`，每条包含 标题、内容、来源、关联需求、状态 字段。\n",
		category.Title, category.Prefix)
	return title, content
}

// StageInput is everything needed to render a new `03 阶段文档` doc header.
type StageInput struct {
	Title               string
	Project             string
	RelatedRequirements []string
	Category            string
	VersionNote         string
	SourceKnowledgeIDs  []string
	Body                string
}

// BuildStageDoc renders a stage document with its minimal metadata header. The
// doc title is readable on its own (for example `PRD - MULT-91 ...`).
func BuildStageDoc(input StageInput) (string, string, error) {
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return "", "", fmt.Errorf("stage doc title is required")
	}
	if strings.TrimSpace(input.Project) == "" {
		return "", "", fmt.Errorf("stage doc project is required")
	}
	category := strings.TrimSpace(input.Category)
	if !ValidStageCategory(category) {
		return "", "", fmt.Errorf("stage doc category must be one of %s, got %q", strings.Join(StageCategories, "/"), category)
	}
	version := strings.TrimSpace(input.VersionNote)
	if version == "" {
		return "", "", fmt.Errorf("stage doc version note is required")
	}
	sourceIDs := input.SourceKnowledgeIDs
	var builder strings.Builder
	builder.WriteString("- 项目：" + strings.TrimSpace(input.Project) + "\n")
	builder.WriteString("- 关联需求：" + joinIDList(input.RelatedRequirements) + "\n")
	builder.WriteString("- 文档类型：" + category + "\n")
	builder.WriteString("- 状态/版本说明：" + version + "\n")
	builder.WriteString("- 来源知识条目：" + joinIDList(sourceIDs) + "\n")
	builder.WriteString("\n## 正文\n\n")
	body := strings.TrimSpace(input.Body)
	if body == "" {
		body = "<!-- 填写本阶段产物正文 -->"
	}
	builder.WriteString(body + "\n")
	content := builder.String()
	if len([]rune(content)) > MaxDocChars {
		return "", "", fmt.Errorf("stage doc exceeds %d characters; split it by artifact", MaxDocChars)
	}
	return title, content, nil
}

// NextMaterialID returns the next unused MAT-NNN id after the given ids.
func NextMaterialID(existing []string) string {
	max := 0
	for _, raw := range existing {
		raw = strings.TrimSpace(raw)
		if !strings.HasPrefix(raw, "MAT-") {
			continue
		}
		number, err := strconv.Atoi(strings.TrimPrefix(raw, "MAT-"))
		if err == nil && number > max {
			max = number
		}
	}
	return fmt.Sprintf("MAT-%03d", max+1)
}

// NextKnowledgeID returns the next unused <prefix>-NNN id after the given ids.
func NextKnowledgeID(prefix string, existing []string) string {
	max := 0
	want := strings.ToUpper(strings.TrimSpace(prefix)) + "-"
	for _, raw := range existing {
		raw = strings.TrimSpace(raw)
		if !strings.HasPrefix(raw, want) {
			continue
		}
		number, err := strconv.Atoi(strings.TrimPrefix(raw, want))
		if err == nil && number > max {
			max = number
		}
	}
	return fmt.Sprintf("%s%03d", want, max+1)
}

func joinIDList(ids []string) string {
	cleaned := uniqueStrings(ids)
	if len(cleaned) == 0 {
		return "无"
	}
	return strings.Join(cleaned, "、")
}
