package knowledgebase

import (
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

var (
	materialTitlePattern    = regexp.MustCompile(`^(MAT-\d{3,})\s+(.+)$`)
	materialIDOnly          = regexp.MustCompile(`^MAT-\d{3,}$`)
	knowledgeIDPattern      = regexp.MustCompile(`^([A-Z]{2})-\d{3,}$`)
	anyMaterialIDPattern    = regexp.MustCompile(`(?i)\bMAT-\d{3,}\b`)
	anyKnowledgeIDPattern   = regexp.MustCompile(`(?i)\b(?:BP|BR|TM|RL|PN|OQ)-\d{3,}\b`)
	requirementTokenPattern = regexp.MustCompile(`\b[A-Z][A-Z0-9]*-\d+\b`)
	docMentionPattern       = regexp.MustCompile(`mention://doc/([^)\s]+)`)
	issueMentionPattern     = regexp.MustCompile(`mention://issue/([^)\s]+)`)
	docLinkPattern          = regexp.MustCompile(`\[([^\]]*)\]\(mention://doc/([^)\s]+)\)`)
	fieldLinePattern        = regexp.MustCompile(`^(?:[-*+]\s+)?(?:\*\*)?([^:*|]{1,24}?)(?:\*\*)?\s*[：:]\s*(.*)$`)
	entryHeadingPattern     = regexp.MustCompile(`^###\s+(\S+)\s+(.+?)\s*$`)
	sectionHeadingPattern   = regexp.MustCompile(`^##\s+`)
	anyHeadingAfterH1       = regexp.MustCompile(`^#{2,6}\s+`)
	attachmentLinePattern   = regexp.MustCompile(`^[-*]\s+\[([^\]]+)\]\(([^)\s]+)\)\s*$`)
	htmlCommentPattern      = regexp.MustCompile(`(?s)<!--.*?-->`)
	evidenceRefPattern      = regexp.MustCompile(`(?i)^MAT-\d{3,}#p-\d{2,}$`)
)

var (
	paragraphMetaLinePattern = regexp.MustCompile(`^(?:[-*]\s+)?段落元信息\s*[：:]\s*(.+)$`)
	paragraphAnchorPattern   = regexp.MustCompile(`(?i)^p-\d{2,}$`)
)

// Limits for the knowledge-page fields added by the LLM-wiki knowledge layer.
const (
	maxEntryKeyPoints         = 20
	maxKeyPointChars          = 200
	maxEntryDetailsChars      = 4000
	maxEntryOwnerChars        = 60
	maxChangeLogRecords       = 20
	maxChangeRecordSummaryLen = 80
)

var nonRequirementPrefixes = map[string]bool{
	"MAT": true, "BP": true, "BR": true, "TM": true, "RL": true, "PN": true, "OQ": true,
	"API": true, "ADR": true, "PRD": true, "UED": true, "DOC": true,
}

var materialHeaderFields = map[string]bool{
	"素材类型": true, "来源": true, "来源/提供人": true,
	"采集时间": true, "关联需求": true, "处理状态": true,
	"解析状态": true, "解析进度": true, "解析错误": true, "解析方式": true,
	"解析更新于": true, "主题": true, "发言人": true, "原文来源": true,
	"段落元信息": true, "原文只读": true,
}

// DocRef is one workspace doc mentioned by a stable id or mention link.
type DocRef struct {
	Title string `json:"title,omitempty"`
	DocID string `json:"doc_id"`
}

// MaterialAttachment is one original file linked under `## 附件`.
type MaterialAttachment struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}

// MaterialParagraphMeta is optional per-paragraph evidence metadata written in
// the material header (`段落元信息`). Missing fields inherit the material.
type MaterialParagraphMeta struct {
	Anchor      string `json:"anchor"`
	Source      string `json:"source,omitempty"`
	CollectedAt string `json:"collected_at,omitempty"`
	Speaker     string `json:"speaker,omitempty"`
	Role        string `json:"role,omitempty"`
	Position    string `json:"position,omitempty"`
}

// MaterialDoc is a parsed `01 原始素材` document.
type MaterialDoc struct {
	DocID               string                  `json:"doc_id,omitempty"`
	DocTitle            string                  `json:"doc_title"`
	Revision            int64                   `json:"revision,omitempty"`
	MaterialID          string                  `json:"material_id"`
	Name                string                  `json:"name"`
	MaterialType        string                  `json:"material_type"`
	Source              string                  `json:"source"`
	CollectedAt         string                  `json:"collected_at"`
	RelatedRequirements []string                `json:"related_requirements"`
	Status              string                  `json:"status"`
	SourceDocIDs        []string                `json:"source_doc_ids,omitempty"`
	SearchableText      string                  `json:"searchable_text"`
	Attachments         []MaterialAttachment    `json:"attachments,omitempty"`
	Extracted           bool                    `json:"extracted"`
	ExtractedEntryIDs   []string                `json:"extracted_entry_ids,omitempty"`
	Issues              []string                `json:"issues,omitempty"`
	ParseStatus         string                  `json:"parse_status,omitempty"`
	ParseProgress       int                     `json:"parse_progress,omitempty"`
	ParseError          string                  `json:"parse_error,omitempty"`
	ParseMethod         string                  `json:"parse_method,omitempty"`
	ParseUpdatedAt      string                  `json:"parse_updated_at,omitempty"`
	Topics              []string                `json:"topics,omitempty"`
	Speaker             string                  `json:"speaker,omitempty"`
	OriginalSource      string                  `json:"original_source,omitempty"`
	ParagraphMeta       []MaterialParagraphMeta `json:"paragraph_meta,omitempty"`
	OriginalReadonly    bool                    `json:"original_readonly"`
}

// ChangeRecord is one line of a knowledge entry's 变更记录: who changed which
// fields when.
type ChangeRecord struct {
	At      string `json:"at"`
	Actor   string `json:"actor"`
	Action  string `json:"action"`
	Summary string `json:"summary"`
}

// KnowledgeEntry is one `### <ID> <标题>` item inside a `02 业务知识` doc.
// Required fields are 标题/内容/来源/关联需求/状态. Structured fields are
// optional and persisted in the document body, so clients read them instead of
// guessing rule/flow/constraint shapes from prose.
type KnowledgeEntry struct {
	ID                  string         `json:"id"`
	Title               string         `json:"title"`
	Content             string         `json:"content"`
	Condition           string         `json:"condition,omitempty"`
	Action              string         `json:"action,omitempty"`
	Exception           string         `json:"exception,omitempty"`
	FlowSteps           string         `json:"flow_steps,omitempty"`
	FlowException       string         `json:"flow_exception,omitempty"`
	ConstraintCategory  string         `json:"constraint_category,omitempty"`
	ConstraintImpact    string         `json:"constraint_impact,omitempty"`
	Arbitration         string         `json:"arbitration,omitempty"`
	ArbitratedAt        string         `json:"arbitrated_at,omitempty"`
	Conflict            string         `json:"conflict,omitempty"`
	ConfirmedBy         string         `json:"confirmed_by,omitempty"`
	ConfirmedAt         string         `json:"confirmed_at,omitempty"`
	ConfirmedRevision   int64          `json:"confirmed_revision,omitempty"`
	SecondaryType       string         `json:"secondary_type,omitempty"`
	FlowStage           string         `json:"flow_stage,omitempty"`
	KeyPoints           []string       `json:"key_points,omitempty"`
	Details             string         `json:"details,omitempty"`
	EvidenceRefs        []string       `json:"evidence_refs,omitempty"`
	Owner               string         `json:"owner,omitempty"`
	UpdatedAt           string         `json:"updated_at,omitempty"`
	ChangeLog           []ChangeRecord `json:"change_log,omitempty"`
	Source              string         `json:"source"`
	RelatedRequirements []string       `json:"related_requirements"`
	Status              string         `json:"status"`
	SourceDocIDs        []string       `json:"source_doc_ids,omitempty"`
	SourceMaterialIDs   []string       `json:"source_material_ids,omitempty"`
	Line                int            `json:"line"`
	Issues              []string       `json:"issues,omitempty"`
}

// ParsedKnowledgeDoc is one `02 业务知识` document and its parsed entries.
type ParsedKnowledgeDoc struct {
	DocID    string            `json:"doc_id,omitempty"`
	DocTitle string            `json:"doc_title"`
	Revision int64             `json:"revision,omitempty"`
	Category KnowledgeCategory `json:"category"`
	Entries  []KnowledgeEntry  `json:"entries"`
	Issues   []string          `json:"issues,omitempty"`
}

// StageDoc is a parsed `03 阶段文档` document.
type StageDoc struct {
	DocID               string   `json:"doc_id,omitempty"`
	DocTitle            string   `json:"doc_title"`
	Revision            int64    `json:"revision,omitempty"`
	Category            string   `json:"category"`
	Project             string   `json:"project"`
	RelatedRequirements []string `json:"related_requirements"`
	ParentRequirement   string   `json:"parent_requirement,omitempty"`
	SplitItem           string   `json:"split_item,omitempty"`
	VersionNote         string   `json:"version_note"`
	SourceKnowledgeIDs  []string `json:"source_knowledge_ids"`
	Issues              []string `json:"issues,omitempty"`
}

// RequirementTrace is the read-only trace extracted from an issue's
// `## 来源追溯` section. It is parsed on demand and never stored separately.
type RequirementTrace struct {
	Found        bool     `json:"found"`
	MaterialIDs  []string `json:"material_ids"`
	KnowledgeIDs []string `json:"knowledge_ids"`
	DocRefs      []DocRef `json:"doc_refs"`
	IssueRefs    []string `json:"issue_refs"`
}

// GateDocRevision is the revision a gate decision was based on, recorded in
// the gate comment timeline.
type GateDocRevision struct {
	Gate     string `json:"gate"`
	DocID    string `json:"doc_id"`
	Revision int64  `json:"revision"`
}

// ParseMaterialDoc parses a material document title and body. Missing fields
// and the over-limit case are reported in Issues; the parsed values are still
// returned so callers can show partial data.
func ParseMaterialDoc(docTitle, content string) MaterialDoc {
	doc := MaterialDoc{DocTitle: strings.TrimSpace(docTitle)}
	if match := materialTitlePattern.FindStringSubmatch(doc.DocTitle); match != nil {
		doc.MaterialID = match[1]
		doc.Name = strings.TrimSpace(match[2])
	} else {
		doc.Issues = append(doc.Issues, "标题需为 MAT-NNN <素材标题>")
	}

	fields := parseFields(content)
	valueOrAlias := func(names ...string) (string, bool) {
		for _, name := range names {
			if value, ok := fields[name]; ok && strings.TrimSpace(value) != "" {
				return strings.TrimSpace(value), true
			}
		}
		return "", false
	}

	var ok bool
	if doc.MaterialType, ok = valueOrAlias("素材类型"); !ok {
		doc.Issues = append(doc.Issues, "缺少字段：素材类型")
	}
	if doc.Source, ok = valueOrAlias("来源", "来源/提供人"); !ok {
		doc.Issues = append(doc.Issues, "缺少字段：来源")
	}
	if doc.CollectedAt, ok = valueOrAlias("采集时间"); !ok {
		doc.Issues = append(doc.Issues, "缺少字段：采集时间")
	}
	if raw, ok := valueOrAlias("关联需求"); ok {
		doc.RelatedRequirements = extractIssueIdentifiers(raw)
	} else {
		doc.Issues = append(doc.Issues, "缺少字段：关联需求")
	}
	if doc.Status, ok = valueOrAlias("处理状态"); !ok {
		doc.Issues = append(doc.Issues, "缺少字段：处理状态")
	}

	if raw, ok := valueOrAlias("解析状态"); ok {
		doc.ParseStatus = raw
	}
	if raw, ok := valueOrAlias("解析进度"); ok {
		if n, err := strconv.Atoi(strings.TrimSuffix(raw, "%")); err == nil && n >= 0 && n <= 100 {
			doc.ParseProgress = n
		} else {
			doc.Issues = append(doc.Issues, "解析进度需为 0-100 的整数")
		}
	}
	if raw, ok := valueOrAlias("解析错误"); ok {
		doc.ParseError = raw
	}
	if raw, ok := valueOrAlias("解析方式"); ok {
		doc.ParseMethod = raw
	}
	if raw, ok := valueOrAlias("解析更新于"); ok {
		doc.ParseUpdatedAt = raw
	}
	if raw, ok := valueOrAlias("主题"); ok {
		doc.Topics = splitMaterialTopics(raw)
	}
	if raw, ok := valueOrAlias("发言人"); ok {
		doc.Speaker = raw
	}
	if raw, ok := valueOrAlias("原文来源"); ok {
		doc.OriginalSource = raw
	}
	if raw, ok := valueOrAlias("原文只读"); ok {
		doc.OriginalReadonly = markerTrue(raw)
	}
	doc.ParagraphMeta = extractParagraphMeta(content)
	doc.SourceDocIDs = uniqueStrings(extractDocMentionIDs(doc.Source))
	doc.SearchableText = searchableText(content)
	doc.Attachments = extractMaterialAttachments(content)
	if len(doc.Attachments) > 0 && !hasSearchableTextSection(content) {
		doc.Issues = append(doc.Issues, "附件尚未转写：请在 ## 可检索文本 中补充正文后再检索")
	}
	if utf8.RuneCountInString(content) > MaxDocChars {
		doc.Issues = append(doc.Issues, "正文超过 65,536 字符，请按主题拆篇")
	}
	return doc
}

const maxMaterialTopics = 12

func markerTrue(value string) bool {
	trimmed := strings.TrimSpace(value)
	return strings.HasPrefix(trimmed, "是") ||
		strings.EqualFold(trimmed, "true") ||
		strings.EqualFold(trimmed, "只读")
}

// extractParagraphMeta reads optional `段落元信息` lines before the first `## `
// heading. Malformed lines, unknown keys and duplicate anchors are ignored.
func extractParagraphMeta(content string) []MaterialParagraphMeta {
	var result []MaterialParagraphMeta
	seen := map[string]bool{}
	inFence := false
	for _, line := range splitLines(content) {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			inFence = !inFence
			continue
		}
		if !inFence && anyHeadingAfterH1.MatchString(trimmed) {
			break
		}
		if inFence {
			continue
		}
		match := paragraphMetaLinePattern.FindStringSubmatch(trimmed)
		if match == nil {
			continue
		}
		entry, ok := parseParagraphMetaEntry(match[1])
		if !ok || seen[entry.Anchor] {
			continue
		}
		seen[entry.Anchor] = true
		result = append(result, entry)
	}
	return result
}

func parseParagraphMetaEntry(raw string) (MaterialParagraphMeta, bool) {
	line := strings.TrimSpace(raw)
	if line == "" {
		return MaterialParagraphMeta{}, false
	}
	anchor := line
	rest := ""
	if idx := strings.IndexAny(line, " \t"); idx >= 0 {
		anchor = line[:idx]
		rest = strings.TrimSpace(line[idx:])
	}
	anchor = strings.ToLower(strings.TrimSpace(anchor))
	if !paragraphAnchorPattern.MatchString(anchor) {
		return MaterialParagraphMeta{}, false
	}
	entry := MaterialParagraphMeta{Anchor: anchor}
	for _, part := range strings.FieldsFunc(rest, func(r rune) bool { return r == '；' || r == ';' }) {
		token := strings.TrimSpace(part)
		if token == "" {
			continue
		}
		idx := strings.IndexAny(token, "=＝")
		if idx < 0 {
			continue
		}
		delimLen := 1
		if strings.HasPrefix(token[idx:], "＝") {
			delimLen = len("＝")
		}
		key := strings.TrimSpace(token[:idx])
		value := strings.TrimSpace(token[idx+delimLen:])
		if value == "" {
			continue
		}
		switch key {
		case "来源":
			entry.Source = value
		case "时间", "采集时间":
			entry.CollectedAt = value
		case "发言人":
			entry.Speaker = value
		case "角色":
			entry.Role = value
		case "位置":
			entry.Position = value
		}
	}
	return entry, true
}

// splitMaterialTopics splits the `主题` front-matter value on Chinese/ASCII
// commas and ideographic commas, dropping blanks, deduping and capping at 12.
func splitMaterialTopics(raw string) []string {
	topics := []string{}
	seen := map[string]bool{}
	for _, part := range strings.FieldsFunc(raw, func(r rune) bool {
		return r == '、' || r == ',' || r == '，'
	}) {
		value := strings.TrimSpace(part)
		if value == "" || seen[value] {
			continue
		}
		seen[value] = true
		topics = append(topics, value)
		if len(topics) >= maxMaterialTopics {
			break
		}
	}
	return topics
}

// ParseKnowledgeDoc parses one business-knowledge document for its category.
// Entries outside the category prefix and malformed entries are reported in
// Issues without stopping the rest of the document from parsing.
func ParseKnowledgeDoc(category KnowledgeCategory, docTitle, content string) ParsedKnowledgeDoc {
	parsed := ParsedKnowledgeDoc{
		DocTitle: strings.TrimSpace(docTitle),
		Category: category,
		Entries:  []KnowledgeEntry{},
	}
	if utf8.RuneCountInString(content) > MaxDocChars {
		parsed.Issues = append(parsed.Issues, "正文超过 65,536 字符，请按主题拆篇")
	}

	lines := splitLines(content)
	seenIDs := map[string]bool{}
	var current *KnowledgeEntry
	var currentLines []string
	flush := func() {
		if current == nil {
			return
		}
		finishKnowledgeEntry(current, currentLines, category.Prefix)
		if seenIDs[current.ID] && current.ID != "" {
			current.Issues = append(current.Issues, "条目 ID 重复："+current.ID)
		}
		if current.ID != "" {
			seenIDs[current.ID] = true
		}
		parsed.Entries = append(parsed.Entries, *current)
		current = nil
		currentLines = nil
	}

	inFence := false
	for index, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			inFence = !inFence
			if current != nil {
				currentLines = append(currentLines, line)
			}
			continue
		}
		if !inFence {
			if match := entryHeadingPattern.FindStringSubmatch(line); match != nil {
				flush()
				current = &KnowledgeEntry{ID: strings.TrimSpace(match[1]), Title: strings.TrimSpace(match[2]), Line: index + 1}
				continue
			}
		}
		if current != nil {
			currentLines = append(currentLines, line)
		}
	}
	flush()
	return parsed
}

func finishKnowledgeEntry(entry *KnowledgeEntry, lines []string, expectedPrefix string) {
	if !knowledgeIDPattern.MatchString(entry.ID) {
		entry.Issues = append(entry.Issues, "条目 ID 需为 <前缀>-NNN："+entry.ID)
	} else {
		prefix := entry.ID[:strings.LastIndex(entry.ID, "-")]
		if _, ok := KnowledgeCategoryByPrefix(prefix); !ok {
			entry.Issues = append(entry.Issues, "未知知识 ID 前缀："+prefix)
		} else if expectedPrefix != "" && prefix != expectedPrefix {
			entry.Issues = append(entry.Issues, "条目 ID 前缀不属于当前类型")
		}
	}

	fields := parseFields(strings.Join(lines, "\n"))
	valueOrAlias := func(names ...string) (string, bool) {
		for _, name := range names {
			if value, ok := fields[name]; ok && strings.TrimSpace(value) != "" {
				return strings.TrimSpace(value), true
			}
		}
		return "", false
	}

	if title, ok := valueOrAlias("标题"); ok {
		// The heading is the canonical title; a matching field is accepted, a
		// conflicting one is flagged.
		if title != entry.Title {
			entry.Issues = append(entry.Issues, "字段标题与 ### 条目标题不一致")
		}
	} else {
		entry.Issues = append(entry.Issues, "缺少字段：标题")
	}
	if content, ok := valueOrAlias("内容", "规则描述"); ok {
		entry.Content = content
	} else {
		entry.Issues = append(entry.Issues, "缺少字段：内容")
	}
	entry.Condition, _ = valueOrAlias("条件")
	entry.Action, _ = valueOrAlias("动作")
	entry.Exception, _ = valueOrAlias("例外")
	entry.FlowSteps, _ = valueOrAlias("流程步骤")
	entry.FlowException, _ = valueOrAlias("流程异常分支")
	if category, ok := valueOrAlias("约束类别"); ok {
		entry.ConstraintCategory = category
		if !ValidConstraintCategory(category) {
			entry.Issues = append(entry.Issues, "约束类别需为 "+strings.Join(ConstraintCategories, "/")+"："+category)
		}
	}
	if impact, ok := valueOrAlias("影响"); ok {
		entry.ConstraintImpact = impact
		if !ValidConstraintImpact(impact) {
			entry.Issues = append(entry.Issues, "影响需为 "+strings.Join(ConstraintImpacts, "/")+"："+impact)
		}
	}
	entry.Arbitration, _ = valueOrAlias("裁决")
	entry.ArbitratedAt, _ = valueOrAlias("裁决时间")
	if conflict, ok := valueOrAlias("冲突"); ok {
		trimmed := strings.TrimSpace(conflict)
		if utf8.RuneCountInString(trimmed) > MaxConflictRunes {
			trimmed = truncateRunes(trimmed, MaxConflictRunes)
			entry.Issues = append(entry.Issues, "冲突说明超过 200 字，已截断")
		}
		entry.Conflict = trimmed
	}
	entry.ConfirmedBy, _ = valueOrAlias("确认人")
	entry.ConfirmedAt, _ = valueOrAlias("确认时间")
	if raw, ok := valueOrAlias("确认版本"); ok {
		revision, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
		if err != nil || revision <= 0 {
			entry.Issues = append(entry.Issues, "确认版本需为正整数："+raw)
		} else {
			entry.ConfirmedRevision = revision
		}
	}
	if source, ok := valueOrAlias("来源"); ok {
		entry.Source = source
		entry.SourceDocIDs = uniqueStrings(extractDocMentionIDs(source))
		entry.SourceMaterialIDs = uniqueStrings(extractMaterialIDs(source))
	} else {
		entry.Issues = append(entry.Issues, "缺少字段：来源")
	}
	if raw, ok := valueOrAlias("关联需求"); ok {
		entry.RelatedRequirements = extractIssueIdentifiers(raw)
	} else {
		entry.Issues = append(entry.Issues, "缺少字段：关联需求")
	}
	if status, ok := valueOrAlias("状态"); ok {
		entry.Status = status
		if !ValidEntryStatus(status) {
			entry.Issues = append(entry.Issues, "状态需为 待确认/已确认/已废弃："+status)
		}
	} else {
		entry.Issues = append(entry.Issues, "缺少字段：状态")
	}

	categoryKey := expectedPrefixCategoryKey(expectedPrefix, entry.ID)
	if secondary, ok := valueOrAlias("二级类型"); ok {
		entry.SecondaryType = strings.TrimSpace(secondary)
		if !ValidSecondaryType(entry.SecondaryType) {
			entry.Issues = append(entry.Issues, "二级类型需为 "+strings.Join(SecondaryTypes, "/")+"："+entry.SecondaryType)
		} else if !SecondaryTypeAllowedForCategory(categoryKey, entry.SecondaryType) {
			entry.Issues = append(entry.Issues, "二级类型与当前类别不匹配："+entry.SecondaryType)
		}
	}
	if stage, ok := valueOrAlias("流程阶段"); ok {
		entry.FlowStage = NormalizeFlowStage(stage)
		if !ValidFlowStage(categoryKey, entry.FlowStage) {
			entry.Issues = append(entry.Issues, "流程阶段需为 "+strings.Join(FlowStages, "/")+"（仅业务流程）："+stage)
		}
	}
	if raw, ok := valueOrAlias("要点"); ok {
		points, truncated := splitKeyPoints(raw)
		entry.KeyPoints = points
		if truncated {
			entry.Issues = append(entry.Issues, "要点超过 20 项或单项超过 200 字，已截断")
		}
	}
	if details, ok := parseBlockField(lines, "详细说明"); ok {
		if utf8.RuneCountInString(details) > maxEntryDetailsChars {
			details = string([]rune(details)[:maxEntryDetailsChars])
			entry.Issues = append(entry.Issues, "详细说明超过 4000 字，已截断")
		}
		entry.Details = details
	}
	if raw, ok := valueOrAlias("证据引用"); ok {
		refs, invalid := splitEvidenceRefs(raw)
		entry.EvidenceRefs = refs
		if len(invalid) > 0 {
			entry.Issues = append(entry.Issues, "证据引用格式需为 MAT-NNN#p-NN："+strings.Join(invalid, "、"))
		}
	}
	if owner, ok := valueOrAlias("负责人"); ok {
		if utf8.RuneCountInString(owner) > maxEntryOwnerChars {
			owner = string([]rune(owner)[:maxEntryOwnerChars])
			entry.Issues = append(entry.Issues, "负责人超过 60 字，已截断")
		}
		entry.Owner = owner
	}
	if updated, ok := valueOrAlias("更新时间"); ok {
		entry.UpdatedAt = updated
	}
	records, changeIssues := parseChangeLog(lines)
	entry.ChangeLog = records
	entry.Issues = append(entry.Issues, changeIssues...)
}

// expectedPrefixCategoryKey resolves the category key for a knowledge entry
// from the document's expected prefix, falling back to the entry ID prefix.
func expectedPrefixCategoryKey(expectedPrefix, entryID string) string {
	if category, ok := KnowledgeCategoryByPrefix(strings.TrimSpace(expectedPrefix)); ok {
		return category.Key
	}
	dash := strings.LastIndex(entryID, "-")
	if dash > 0 {
		if category, ok := KnowledgeCategoryByPrefix(entryID[:dash]); ok {
			return category.Key
		}
	}
	return ""
}

// parseBlockField reads a multi-line field such as 详细说明: the value on the
// field line plus following continuation lines that are blank or start with two
// spaces (or a tab). Trailing blank lines are dropped. It stops at the next
// field or any non-indented, non-empty line.
func parseBlockField(lines []string, name string) (string, bool) {
	prefixZh := "- " + name + "："
	prefixEn := "- " + name + ":"
	for index, line := range lines {
		trimmed := strings.TrimSpace(line)
		var first string
		switch {
		case strings.HasPrefix(trimmed, prefixZh):
			first = strings.TrimSpace(strings.TrimPrefix(trimmed, prefixZh))
		case strings.HasPrefix(trimmed, prefixEn):
			first = strings.TrimSpace(strings.TrimPrefix(trimmed, prefixEn))
		default:
			continue
		}
		collected := []string{first}
		for next := index + 1; next < len(lines); next++ {
			candidate := lines[next]
			if strings.TrimSpace(candidate) == "" {
				collected = append(collected, "")
				continue
			}
			if strings.HasPrefix(candidate, "  ") {
				collected = append(collected, candidate[2:])
				continue
			}
			if strings.HasPrefix(candidate, "\t") {
				collected = append(collected, strings.TrimPrefix(candidate, "\t"))
				continue
			}
			break
		}
		for len(collected) > 0 && strings.TrimSpace(collected[len(collected)-1]) == "" {
			collected = collected[:len(collected)-1]
		}
		return strings.Join(collected, "\n"), true
	}
	return "", false
}

// parseChangeLog reads the `- 变更记录：` block: following lines shaped
// `  - <at> · <actor> · <action> · <summary>`. Malformed lines are skipped and
// reported. Only the last 20 records are kept.
func parseChangeLog(lines []string) ([]ChangeRecord, []string) {
	records := []ChangeRecord{}
	var issues []string
	for index, line := range lines {
		trimmed := strings.TrimSpace(line)
		if !strings.HasPrefix(trimmed, "- 变更记录：") && !strings.HasPrefix(trimmed, "- 变更记录:") {
			continue
		}
		for next := index + 1; next < len(lines); next++ {
			candidate := lines[next]
			if !strings.HasPrefix(candidate, "  ") {
				break
			}
			if strings.TrimSpace(candidate) == "" {
				break
			}
			item := strings.TrimSpace(candidate)
			if !strings.HasPrefix(item, "- ") {
				issues = append(issues, "变更记录行格式不对："+item)
				continue
			}
			body := strings.TrimSpace(strings.TrimPrefix(item, "- "))
			parts := strings.SplitN(body, " · ", 4)
			if len(parts) < 4 || strings.TrimSpace(parts[0]) == "" || strings.TrimSpace(parts[2]) == "" {
				issues = append(issues, "变更记录行格式不对："+body)
				continue
			}
			records = append(records, ChangeRecord{
				At:      strings.TrimSpace(parts[0]),
				Actor:   strings.TrimSpace(parts[1]),
				Action:  strings.TrimSpace(parts[2]),
				Summary: strings.TrimSpace(parts[3]),
			})
		}
		break
	}
	if len(records) > maxChangeLogRecords {
		records = records[len(records)-maxChangeLogRecords:]
	}
	return records, issues
}

// splitKeyPoints splits a 要点 value on `；` / `;`, trims and drops blanks,
// caps at 20 items and 200 characters per item.
func splitKeyPoints(raw string) ([]string, bool) {
	points := []string{}
	truncated := false
	for _, part := range strings.FieldsFunc(raw, func(r rune) bool {
		return r == '；' || r == ';'
	}) {
		value := strings.TrimSpace(part)
		if value == "" {
			continue
		}
		if utf8.RuneCountInString(value) > maxKeyPointChars {
			value = string([]rune(value)[:maxKeyPointChars])
			truncated = true
		}
		if len(points) >= maxEntryKeyPoints {
			truncated = true
			break
		}
		points = append(points, value)
	}
	return points, truncated
}

// splitEvidenceRefs splits a 证据引用 value on `；` / `;`, normalizes the
// full-width `＃`, validates each ref and drops invalid entries, returning
// them for the caller to report.
func splitEvidenceRefs(raw string) ([]string, []string) {
	refs := []string{}
	invalid := []string{}
	seen := map[string]bool{}
	for _, part := range strings.FieldsFunc(raw, func(r rune) bool {
		return r == '；' || r == ';'
	}) {
		value := strings.TrimSpace(strings.ReplaceAll(part, "＃", "#"))
		if value == "" {
			continue
		}
		if !evidenceRefPattern.MatchString(value) {
			invalid = append(invalid, value)
			continue
		}
		hash := strings.Index(value, "#")
		normalized := strings.ToUpper(value[:hash]) + "#" + strings.ToLower(value[hash+1:])
		if seen[normalized] {
			continue
		}
		seen[normalized] = true
		refs = append(refs, normalized)
	}
	return refs, invalid
}

// NormalizeEvidenceRef canonicalizes an evidence ref or returns "" when it is
// not a `MAT-NNN#p-NN` reference.
func NormalizeEvidenceRef(value string) string {
	trimmed := strings.TrimSpace(strings.ReplaceAll(value, "＃", "#"))
	if !evidenceRefPattern.MatchString(trimmed) {
		return ""
	}
	hash := strings.Index(trimmed, "#")
	return strings.ToUpper(trimmed[:hash]) + "#" + strings.ToLower(trimmed[hash+1:])
}

// ParseStageDoc parses the metadata header of a `03 阶段文档` document.
func ParseStageDoc(docTitle, content string) StageDoc {
	doc := StageDoc{DocTitle: strings.TrimSpace(docTitle)}
	header := headerContent(content)
	fields := parseFields(header)
	valueOrAlias := func(names ...string) (string, bool) {
		for _, name := range names {
			if value, ok := fields[name]; ok && strings.TrimSpace(value) != "" {
				return strings.TrimSpace(value), true
			}
		}
		return "", false
	}

	var ok bool
	if doc.Project, ok = valueOrAlias("项目"); !ok {
		doc.Issues = append(doc.Issues, "缺少字段：项目")
	}
	if raw, ok := valueOrAlias("关联需求"); ok {
		doc.RelatedRequirements = extractIssueIdentifiers(raw)
	} else {
		doc.Issues = append(doc.Issues, "缺少字段：关联需求")
	}
	if raw, ok := valueOrAlias("父需求"); ok {
		doc.ParentRequirement = strings.TrimSpace(raw)
	}
	if raw, ok := valueOrAlias("拆分项"); ok {
		doc.SplitItem = strings.TrimSpace(raw)
	}
	if doc.Category, ok = valueOrAlias("文档类型"); !ok {
		doc.Issues = append(doc.Issues, "缺少字段：文档类型")
	} else if !ValidStageCategory(doc.Category) {
		doc.Issues = append(doc.Issues, "文档类型不在最小分类内："+doc.Category)
	}
	if doc.VersionNote, ok = valueOrAlias("状态/版本说明", "版本", "版本说明"); !ok {
		doc.Issues = append(doc.Issues, "缺少字段：状态/版本说明")
	}
	if raw, ok := valueOrAlias("来源知识条目"); ok {
		doc.SourceKnowledgeIDs = uniqueStrings(extractKnowledgeIDs(raw))
	} else {
		doc.Issues = append(doc.Issues, "缺少字段：来源知识条目")
	}
	if utf8.RuneCountInString(content) > MaxDocChars {
		doc.Issues = append(doc.Issues, "正文超过 65,536 字符，请按篇拆分")
	}
	return doc
}

// ParseRequirementTrace reads the `## 来源追溯` section of a requirement body.
// It is read-only parsing: nothing is persisted.
func ParseRequirementTrace(description string) RequirementTrace {
	trace := RequirementTrace{
		MaterialIDs:  []string{},
		KnowledgeIDs: []string{},
		DocRefs:      []DocRef{},
		IssueRefs:    []string{},
	}
	lines := splitLines(description)
	inSection := false
	var sectionLines []string
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if sectionHeadingPattern.MatchString(trimmed) {
			if inSection {
				break
			}
			if strings.TrimSpace(strings.TrimPrefix(trimmed, "##")) == "来源追溯" {
				inSection = true
				trace.Found = true
				continue
			}
		}
		if inSection {
			sectionLines = append(sectionLines, line)
		}
	}
	if !trace.Found {
		return trace
	}
	text := strings.Join(sectionLines, "\n")
	trace.MaterialIDs = uniqueStrings(extractMaterialIDs(text))
	trace.KnowledgeIDs = uniqueStrings(extractKnowledgeIDs(text))
	trace.DocRefs = extractDocRefs(text)
	trace.IssueRefs = uniqueStrings(extractIssueIdentifiers(text))
	return trace
}

// DocumentRevisionMarker renders the lightweight marker a gate approval comment
// carries to record which doc revision the decision was based on. It sits
// beside the existing pipeline:gate marker and does not change its syntax.
func DocumentRevisionMarker(gate, docID string, revision int64) string {
	if gate == "" || docID == "" || revision <= 0 {
		return ""
	}
	if !markerTokenPattern.MatchString(gate) || !markerTokenPattern.MatchString(docID) {
		return ""
	}
	return "<!-- pipeline:doc-revision gate=" + gate + " doc=" + docID + " revision=" + strconv.FormatInt(revision, 10) + " -->"
}

var (
	docRevisionMarkerPattern = regexp.MustCompile(`<!--\s*pipeline:doc-revision\s+([^>]*?)\s*-->`)
	uuidLikePattern          = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	markerTokenPattern       = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	markerAttrPattern        = regexp.MustCompile(`([a-z]+)=([^\s]+)`)
)

// ParseGateDocumentRevisions reads every valid doc-revision marker from issue
// comments, oldest first. Comments that quote the instruction format are
// ignored.
func ParseGateDocumentRevisions(comments []string) []GateDocRevision {
	result := []GateDocRevision{}
	for _, comment := range comments {
		if strings.Contains(comment, "pipeline:instruction") {
			continue
		}
		for _, match := range docRevisionMarkerPattern.FindAllStringSubmatch(comment, -1) {
			attrs := map[string]string{}
			for _, attr := range markerAttrPattern.FindAllStringSubmatch(match[1], -1) {
				attrs[attr[1]] = attr[2]
			}
			gate, docID := attrs["gate"], attrs["doc"]
			revision, err := strconv.ParseInt(attrs["revision"], 10, 64)
			if err != nil || gate == "" || docID == "" || revision <= 0 {
				continue
			}
			result = append(result, GateDocRevision{Gate: gate, DocID: docID, Revision: revision})
		}
	}
	return result
}

func parseFields(content string) map[string]string {
	fields := map[string]string{}
	lines := splitLines(content)
	inFence := false
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			inFence = !inFence
			continue
		}
		if inFence || trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		key, value, ok := parseFieldLine(trimmed)
		if !ok {
			continue
		}
		if _, exists := fields[key]; !exists {
			fields[key] = value
		}
	}
	return fields
}

func parseFieldLine(line string) (key, value string, ok bool) {
	// Markdown table row: | 字段 | 值 |
	if strings.HasPrefix(line, "|") && strings.HasSuffix(line, "|") {
		cells := strings.Split(strings.Trim(line, "|"), "|")
		if len(cells) >= 2 {
			k := strings.Trim(strings.TrimSpace(cells[0]), "*")
			v := strings.TrimSpace(strings.Join(cells[1:], "|"))
			if k != "" && !strings.HasPrefix(k, "-") && k != "字段" && v != "---" {
				return k, v, true
			}
		}
		return "", "", false
	}
	match := fieldLinePattern.FindStringSubmatch(line)
	if match == nil {
		return "", "", false
	}
	k := strings.TrimSpace(match[1])
	v := strings.TrimSpace(match[2])
	if k == "" || strings.ContainsAny(k, "\n\r") {
		return "", "", false
	}
	return k, v, true
}

// headerContent returns the leading metadata block of a doc: lines before the
// first level-2-or-deeper heading. A leading `# 标题` line is skipped.
func headerContent(content string) string {
	var kept []string
	inFence := false
	for _, line := range splitLines(content) {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			inFence = !inFence
		}
		if !inFence && anyHeadingAfterH1.MatchString(trimmed) {
			break
		}
		if strings.HasPrefix(trimmed, "# ") {
			continue
		}
		kept = append(kept, line)
	}
	return strings.Join(kept, "\n")
}

func normalizeSearchableText(text string) string {
	return strings.TrimSpace(htmlCommentPattern.ReplaceAllString(text, ""))
}

func hasSearchableTextSection(content string) bool {
	text, found := sectionText(content, "可检索文本")
	return found && normalizeSearchableText(text) != ""
}

func searchableText(content string) string {
	text, found := sectionText(content, "可检索文本")
	if found {
		return normalizeSearchableText(text)
	}
	if text, ok := sectionText(content, "正文"); ok {
		return normalizeSearchableText(text)
	}
	// Legacy plain materials without section headings fall back to their
	// non-metadata body lines. Structured materials (for example header plus
	// `## 附件` only) have no searchable body.
	for _, line := range splitLines(content) {
		if sectionHeadingPattern.MatchString(strings.TrimSpace(line)) {
			return ""
		}
	}
	var body []string
	for _, line := range splitLines(content) {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "# ") {
			continue
		}
		if key, _, ok := parseFieldLine(trimmed); ok && materialHeaderFields[key] {
			continue
		}
		body = append(body, line)
	}
	return normalizeSearchableText(strings.Join(body, "\n"))
}

func sectionText(content, title string) (string, bool) {
	lines := splitLines(content)
	var collected []string
	inSection := false
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if sectionHeadingPattern.MatchString(trimmed) {
			current := strings.TrimSpace(strings.TrimPrefix(trimmed, "##"))
			if inSection {
				break
			}
			if current == title {
				inSection = true
				continue
			}
		}
		if inSection {
			collected = append(collected, line)
		}
	}
	if !inSection {
		return "", false
	}
	return strings.TrimSpace(strings.Join(collected, "\n")), true
}

func extractMaterialAttachments(content string) []MaterialAttachment {
	lines := splitLines(content)
	attachments := []MaterialAttachment{}
	inSection := false
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if sectionHeadingPattern.MatchString(trimmed) {
			inSection = strings.TrimSpace(strings.TrimPrefix(trimmed, "##")) == "附件"
			continue
		}
		if !inSection {
			continue
		}
		match := attachmentLinePattern.FindStringSubmatch(trimmed)
		if match == nil {
			continue
		}
		name := strings.TrimSpace(match[1])
		url := strings.TrimSpace(match[2])
		if name == "" || url == "" {
			continue
		}
		attachments = append(attachments, MaterialAttachment{Name: name, URL: url})
	}
	return attachments
}

func extractMaterialIDs(value string) []string {
	ids := []string{}
	for _, match := range anyMaterialIDPattern.FindAllString(value, -1) {
		if trimmed := strings.ToUpper(strings.TrimSpace(match)); trimmed != "" {
			ids = append(ids, trimmed)
		}
	}
	return ids
}

func extractKnowledgeIDs(value string) []string {
	ids := []string{}
	for _, match := range anyKnowledgeIDPattern.FindAllString(value, -1) {
		if trimmed := strings.ToUpper(strings.TrimSpace(match)); trimmed != "" {
			ids = append(ids, trimmed)
		}
	}
	return ids
}

func extractDocMentionIDs(value string) []string {
	matches := docMentionPattern.FindAllStringSubmatch(value, -1)
	ids := make([]string, 0, len(matches))
	for _, match := range matches {
		ids = append(ids, match[1])
	}
	return ids
}

func extractDocRefs(value string) []DocRef {
	refs := []DocRef{}
	seen := map[string]bool{}
	for _, match := range docLinkPattern.FindAllStringSubmatch(value, -1) {
		if seen[match[2]] {
			continue
		}
		seen[match[2]] = true
		refs = append(refs, DocRef{Title: strings.TrimSpace(match[1]), DocID: match[2]})
	}
	for _, id := range extractDocMentionIDs(value) {
		if seen[id] {
			continue
		}
		seen[id] = true
		refs = append(refs, DocRef{DocID: id})
	}
	return refs
}

func extractIssueIdentifiers(value string) []string {
	ids := []string{}
	for _, match := range requirementTokenPattern.FindAllString(value, -1) {
		prefix := match[:strings.Index(match, "-")]
		if nonRequirementPrefixes[prefix] {
			continue
		}
		ids = append(ids, match)
	}
	for _, match := range issueMentionPattern.FindAllStringSubmatch(value, -1) {
		ref := strings.TrimSpace(match[1])
		if ref == "" || uuidLikePattern.MatchString(ref) {
			continue
		}
		dash := strings.Index(ref, "-")
		if dash <= 0 {
			continue
		}
		prefix := ref[:dash]
		if nonRequirementPrefixes[prefix] {
			continue
		}
		ids = append(ids, ref)
	}
	return uniqueStrings(ids)
}

func splitLines(content string) []string {
	content = strings.ReplaceAll(content, "\r\n", "\n")
	content = strings.ReplaceAll(content, "\r", "\n")
	return strings.Split(content, "\n")
}

func uniqueStrings(values []string) []string {
	result := []string{}
	seen := map[string]bool{}
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" || seen[value] {
			continue
		}
		seen[value] = true
		result = append(result, value)
	}
	return result
}
