package knowledgebase

import (
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"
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
	ID                  string         `json:"id"`
	Title               string         `json:"title"`
	Content             string         `json:"content"`
	Condition           string         `json:"condition,omitempty"`
	Action              string         `json:"action,omitempty"`
	Exception           string         `json:"exception,omitempty"`
	FlowSteps           string         `json:"flowSteps,omitempty"`
	FlowException       string         `json:"flowException,omitempty"`
	ConstraintCategory  string         `json:"constraintCategory,omitempty"`
	ConstraintImpact    string         `json:"constraintImpact,omitempty"`
	Arbitration         string         `json:"arbitration,omitempty"`
	ArbitratedAt        string         `json:"arbitratedAt,omitempty"`
	Conflict            string         `json:"conflict,omitempty"`
	ConfirmedBy         string         `json:"confirmedBy,omitempty"`
	ConfirmedAt         string         `json:"confirmedAt,omitempty"`
	ConfirmedRevision   int64          `json:"confirmedRevision,omitempty"`
	SecondaryType       string         `json:"secondaryType,omitempty"`
	FlowStage           string         `json:"flowStage,omitempty"`
	KeyPoints           []string       `json:"keyPoints,omitempty"`
	Details             string         `json:"details,omitempty"`
	EvidenceRefs        []string       `json:"evidenceRefs,omitempty"`
	Owner               string         `json:"owner,omitempty"`
	UpdatedAt           string         `json:"updatedAt,omitempty"`
	ChangeLog           []ChangeRecord `json:"changeLog,omitempty"`
	Source              string         `json:"source"`
	RelatedRequirements []string       `json:"relatedRequirements"`
	Status              string         `json:"status"`
}

// RenderKnowledgeEntry renders one `### <ID> <标题>` entry with its required
// fields and the optional structured/confirmation fields when present. The
// source may be a material id, a markdown mention link, or plain text; the
// caller keeps the link when it has a doc id.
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
	constraintCategory := strings.TrimSpace(input.ConstraintCategory)
	if constraintCategory != "" && !ValidConstraintCategory(constraintCategory) {
		return "", fmt.Errorf("knowledge entry constraint category must be one of %s, got %q", strings.Join(ConstraintCategories, "/"), constraintCategory)
	}
	constraintImpact := strings.TrimSpace(input.ConstraintImpact)
	if constraintImpact != "" && !ValidConstraintImpact(constraintImpact) {
		return "", fmt.Errorf("knowledge entry constraint impact must be one of %s, got %q", strings.Join(ConstraintImpacts, "/"), constraintImpact)
	}
	secondaryType := strings.TrimSpace(input.SecondaryType)
	if !ValidSecondaryType(secondaryType) {
		return "", fmt.Errorf("knowledge entry secondary type must be one of %s, got %q", strings.Join(SecondaryTypes, "/"), secondaryType)
	}
	flowStage := NormalizeFlowStage(input.FlowStage)
	if !ValidFlowStageValue(flowStage) {
		return "", fmt.Errorf("knowledge entry flow stage must be one of %s, got %q", strings.Join(FlowStages, "/"), flowStage)
	}
	keyPoints := cleanKeyPoints(input.KeyPoints)
	details := strings.TrimSpace(input.Details)
	if utf8.RuneCountInString(details) > maxEntryDetailsChars {
		details = string([]rune(details)[:maxEntryDetailsChars])
	}
	evidenceRefs := cleanEvidenceRefs(input.EvidenceRefs)
	owner := strings.TrimSpace(input.Owner)
	if utf8.RuneCountInString(owner) > maxEntryOwnerChars {
		owner = string([]rune(owner)[:maxEntryOwnerChars])
	}
	updatedAt := strings.TrimSpace(input.UpdatedAt)
	changeLog := make([]ChangeRecord, 0, len(input.ChangeLog))
	for _, record := range input.ChangeLog {
		if strings.TrimSpace(record.At) == "" && strings.TrimSpace(record.Action) == "" && strings.TrimSpace(record.Summary) == "" {
			continue
		}
		record.Summary = truncateRunes(strings.TrimSpace(record.Summary), maxChangeRecordSummaryLen)
		changeLog = append(changeLog, record)
	}
	if len(changeLog) > maxChangeLogRecords {
		changeLog = changeLog[len(changeLog)-maxChangeLogRecords:]
	}

	var builder strings.Builder
	builder.WriteString("### " + id + " " + title + "\n")
	builder.WriteString("- 标题：" + title + "\n")
	builder.WriteString("- 内容：" + content + "\n")
	if secondaryType != "" {
		builder.WriteString("- 二级类型：" + secondaryType + "\n")
	}
	if flowStage != "" {
		builder.WriteString("- 流程阶段：" + flowStage + "\n")
	}
	if len(keyPoints) > 0 {
		builder.WriteString("- 要点：" + strings.Join(keyPoints, "；") + "\n")
	}
	if details != "" {
		writeBlockField(&builder, "详细说明", details)
	}
	if len(evidenceRefs) > 0 {
		builder.WriteString("- 证据引用：" + strings.Join(evidenceRefs, "；") + "\n")
	}
	if owner != "" {
		builder.WriteString("- 负责人：" + owner + "\n")
	}
	if updatedAt != "" {
		builder.WriteString("- 更新时间：" + updatedAt + "\n")
	}
	writeOptionalField := func(label, value string) {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			builder.WriteString("- " + label + "：" + trimmed + "\n")
		}
	}
	writeOptionalField("条件", input.Condition)
	writeOptionalField("动作", input.Action)
	writeOptionalField("例外", input.Exception)
	writeOptionalField("流程步骤", input.FlowSteps)
	writeOptionalField("流程异常分支", input.FlowException)
	writeOptionalField("约束类别", constraintCategory)
	writeOptionalField("影响", constraintImpact)
	writeOptionalField("裁决", input.Arbitration)
	writeOptionalField("裁决时间", input.ArbitratedAt)
	writeOptionalField("冲突", truncateRunes(strings.TrimSpace(input.Conflict), MaxConflictRunes))
	writeOptionalField("确认人", input.ConfirmedBy)
	writeOptionalField("确认时间", input.ConfirmedAt)
	if input.ConfirmedRevision > 0 {
		builder.WriteString("- 确认版本：" + strconv.FormatInt(input.ConfirmedRevision, 10) + "\n")
	}
	builder.WriteString("- 来源：" + source + "\n")
	builder.WriteString("- 关联需求：" + joinIDList(input.RelatedRequirements) + "\n")
	builder.WriteString("- 状态：" + status + "\n")
	if len(changeLog) > 0 {
		builder.WriteString("- 变更记录：\n")
		for _, record := range changeLog {
			builder.WriteString("  - " + strings.TrimSpace(record.At) + " · " + strings.TrimSpace(record.Actor) + " · " + strings.TrimSpace(record.Action) + " · " + strings.TrimSpace(record.Summary) + "\n")
		}
	}
	return builder.String(), nil
}

// writeBlockField renders a multi-line field whose continuation lines are
// indented by two spaces; blank lines inside the value stay as indented blanks.
func writeBlockField(builder *strings.Builder, label, value string) {
	lines := splitLines(value)
	for index, line := range lines {
		if index == 0 {
			builder.WriteString("- " + label + "：" + line + "\n")
			continue
		}
		if line == "" {
			builder.WriteString("  \n")
			continue
		}
		builder.WriteString("  " + line + "\n")
	}
}

// cleanKeyPoints trims, drops blanks, caps at 20 items and 200 characters each.
func cleanKeyPoints(values []string) []string {
	points := []string{}
	for _, raw := range values {
		value := strings.TrimSpace(raw)
		if value == "" {
			continue
		}
		value = truncateRunes(value, maxKeyPointChars)
		if len(points) >= maxEntryKeyPoints {
			break
		}
		points = append(points, value)
	}
	return points
}

// cleanEvidenceRefs normalizes and dedupes evidence references, dropping
// entries that are not `MAT-NNN#p-NN`.
func cleanEvidenceRefs(values []string) []string {
	refs := []string{}
	seen := map[string]bool{}
	for _, raw := range values {
		normalized := NormalizeEvidenceRef(raw)
		if normalized == "" || seen[normalized] {
			continue
		}
		seen[normalized] = true
		refs = append(refs, normalized)
	}
	return refs
}

func truncateRunes(value string, limit int) string {
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return string(runes[:limit])
}

// KnowledgeEntryInputFromEntry converts a parsed entry back into render input.
func KnowledgeEntryInputFromEntry(entry KnowledgeEntry) KnowledgeEntryInput {
	return KnowledgeEntryInput{
		ID:                  entry.ID,
		Title:               entry.Title,
		Content:             entry.Content,
		Condition:           entry.Condition,
		Action:              entry.Action,
		Exception:           entry.Exception,
		FlowSteps:           entry.FlowSteps,
		FlowException:       entry.FlowException,
		ConstraintCategory:  entry.ConstraintCategory,
		ConstraintImpact:    entry.ConstraintImpact,
		Arbitration:         entry.Arbitration,
		ArbitratedAt:        entry.ArbitratedAt,
		Conflict:            entry.Conflict,
		ConfirmedBy:         entry.ConfirmedBy,
		ConfirmedAt:         entry.ConfirmedAt,
		ConfirmedRevision:   entry.ConfirmedRevision,
		SecondaryType:       entry.SecondaryType,
		FlowStage:           entry.FlowStage,
		KeyPoints:           append([]string(nil), entry.KeyPoints...),
		Details:             entry.Details,
		EvidenceRefs:        append([]string(nil), entry.EvidenceRefs...),
		Owner:               entry.Owner,
		UpdatedAt:           entry.UpdatedAt,
		ChangeLog:           append([]ChangeRecord(nil), entry.ChangeLog...),
		Source:              entry.Source,
		RelatedRequirements: entry.RelatedRequirements,
		Status:              entry.Status,
	}
}

// UpsertEntryBlock replaces the `### <id> ...` block in a knowledge doc, or
// appends rendered at the end when the id is new. Prose outside entry blocks is
// preserved, matching the client-side `upsertKnowledgeEntry` behavior.
func UpsertEntryBlock(content, entryID, rendered string) string {
	normalized := strings.ReplaceAll(content, "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")
	lines := strings.Split(normalized, "\n")
	wanted := strings.TrimSpace(entryID)
	renderedLines := splitLines(strings.TrimRight(rendered, "\n"))
	start := -1
	for index, line := range lines {
		match := entryHeadingPattern.FindStringSubmatch(line)
		if match != nil && match[1] == wanted {
			start = index
			break
		}
	}
	if start >= 0 {
		end := len(lines)
		for index := start + 1; index < len(lines); index++ {
			trimmed := strings.TrimSpace(lines[index])
			if anyHeadingAfterH1.MatchString(trimmed) {
				end = index
				break
			}
		}
		merged := make([]string, 0, len(lines)+len(renderedLines))
		merged = append(merged, lines[:start]...)
		merged = append(merged, renderedLines...)
		if end < len(lines) {
			merged = append(merged, "")
			merged = append(merged, lines[end:]...)
		}
		return strings.TrimRight(strings.Join(merged, "\n"), "\n") + "\n"
	}
	base := strings.TrimRight(normalized, "\n")
	if base == "" {
		return strings.Join(renderedLines, "\n") + "\n"
	}
	return base + "\n\n" + strings.Join(renderedLines, "\n") + "\n"
}

// KnowledgeDocSkeleton returns the title and initial body of the base
// business-knowledge document for a category.
func KnowledgeDocSkeleton(category KnowledgeCategory) (string, string) {
	title := category.Title
	content := fmt.Sprintf("# %s\n\n> 条目格式：`### %s-001 标题`，每条包含 标题、内容、来源、关联需求、状态 字段；可选 条件/动作/例外、流程步骤/流程异常分支、约束类别/影响 等结构化字段。\n",
		category.Title, category.Prefix)
	return title, content
}

// StageInput is everything needed to render a new `03 阶段文档` doc header.
type StageInput struct {
	Title               string
	Project             string
	RelatedRequirements []string
	// ParentRequirement / SplitItem record the L0→L1 backlink on an L1 doc's
	// metadata header; both stay optional for L0 and non-split docs.
	ParentRequirement  string
	SplitItem          string
	Category           string
	VersionNote        string
	SourceKnowledgeIDs []string
	Body               string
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
	if parent := strings.TrimSpace(input.ParentRequirement); parent != "" {
		builder.WriteString("- 父需求：" + parent + "\n")
	}
	if split := strings.TrimSpace(input.SplitItem); split != "" {
		builder.WriteString("- 拆分项：" + split + "\n")
	}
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
