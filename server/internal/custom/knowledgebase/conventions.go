// Package knowledgebase owns the project knowledge-base conventions from the
// FDE workbench Level 1 design (section 5): the folder tree under
// `项目知识库/<项目名> (<projectId>)`, the material/knowledge/stage document
// formats, and the stable-ID traceability between them.
//
// Everything here is conventions plus pure parsing and tree helpers over the
// existing doc tables. No table, migration or parallel metadata store is
// introduced: a document's body is its metadata, and the workspace doc API/CLI
// remains the only write path.
package knowledgebase

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// Workspace knowledge-base folder/document titles. The root is a workspace
// root folder; every project gets one child folder and four fixed subfolders.
const (
	RootFolderTitle      = "项目知识库"
	IndexDocTitle        = "00 项目知识索引"
	MaterialsFolderTitle = "01 原始素材"
	KnowledgeFolderTitle = "02 业务知识"
	StagesFolderTitle    = "03 阶段文档"
	ArchiveFolderTitle   = "04 复盘归档"
)

// SubfolderTitles are the four folders every project folder carries, in
// reading order.
var SubfolderTitles = []string{
	MaterialsFolderTitle,
	KnowledgeFolderTitle,
	StagesFolderTitle,
	ArchiveFolderTitle,
}

// MaxDocChars is the doc body limit in Unicode code points. Material and
// knowledge documents must be split by topic before they exceed it.
const MaxDocChars = 65536

// MaxConflictRunes caps the optional 冲突 note stored on a knowledge entry.
const MaxConflictRunes = 200

// SplitThresholdChars is the server-side write threshold for splitting a
// business-knowledge category into `业务规则（2）`-style documents. It leaves
// headroom below MaxDocChars for the next entry and manual edits.
const SplitThresholdChars = 60000

// ConstraintCategories and ConstraintImpacts are the agreed values of the
// structured `约束类别` / `影响` fields on a knowledge entry. Persisting them
// removes the need for the client to guess categories from prose.
var (
	ConstraintCategories = []string{"合规", "接口", "性能", "排期", "业务约束", "其他"}
	ConstraintImpacts    = []string{"高", "中", "低"}
)

// KnowledgeCategoriesByKey returns the category with the given stable key.
func KnowledgeCategoryByKey(key string) (KnowledgeCategory, bool) {
	trimmed := strings.TrimSpace(key)
	for _, category := range KnowledgeCategories {
		if category.Key == trimmed {
			return category, true
		}
	}
	return KnowledgeCategory{}, false
}

// ValidConstraintCategory reports whether category is an accepted 约束类别.
func ValidConstraintCategory(category string) bool {
	trimmed := strings.TrimSpace(category)
	for _, candidate := range ConstraintCategories {
		if trimmed == candidate {
			return true
		}
	}
	return false
}

// ValidConstraintImpact reports whether impact is an accepted 影响 level.
func ValidConstraintImpact(impact string) bool {
	trimmed := strings.TrimSpace(impact)
	for _, candidate := range ConstraintImpacts {
		if trimmed == candidate {
			return true
		}
	}
	return false
}

// KnowledgeDocSplitTitle formats the n-th document of a knowledge category.
// n=1 is the base title (`业务规则`); n>=2 uses `业务规则（n）`.
func KnowledgeDocSplitTitle(category KnowledgeCategory, n int) string {
	if n <= 1 {
		return category.Title
	}
	return fmt.Sprintf("%s（%d）", category.Title, n)
}

// KnowledgeDocSplitIndex returns the 1-based split index of a category doc
// title: the base title is 1 and `业务规则（2）` is 2. Unknown titles return 1.
func KnowledgeDocSplitIndex(category KnowledgeCategory, title string) int {
	trimmed := strings.TrimSpace(title)
	if trimmed == category.Title {
		return 1
	}
	rest := strings.TrimPrefix(trimmed, category.Title)
	rest = strings.TrimSpace(rest)
	if strings.HasPrefix(rest, "（") && strings.HasSuffix(rest, "）") {
		rest = strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(rest, "（"), "）"))
	} else if strings.HasPrefix(rest, "(") && strings.HasSuffix(rest, ")") {
		rest = strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(rest, "("), ")"))
	} else {
		return 1
	}
	number, err := strconv.Atoi(rest)
	if err != nil || number < 2 {
		return 1
	}
	return number
}

// ConfirmationSheetTitle is the stable title of a project's confirmation
// sheet document. It carries no date so repeated exports update one document
// instead of creating a new one each day. Sheets live in `04 复盘归档`.
func ConfirmationSheetTitle(projectName string, lockedOnly bool) string {
	name := strings.TrimSpace(projectName)
	if name == "" {
		name = "未命名项目"
	}
	if lockedOnly {
		return name + " 已锁定调研确认单"
	}
	return name + " 调研确认单"
}

// KnowledgeCategory is one of the six project business-knowledge documents.
type KnowledgeCategory struct {
	Key    string `json:"key"`
	Title  string `json:"title"`
	Prefix string `json:"prefix"`
}

// KnowledgeCategories lists the six business-knowledge categories in reading
// order. Every entry ID starts with the category prefix.
var KnowledgeCategories = []KnowledgeCategory{
	{Key: "business_process", Title: "业务流程", Prefix: "BP"},
	{Key: "business_rule", Title: "业务规则", Prefix: "BR"},
	{Key: "business_term", Title: "业务术语", Prefix: "TM"},
	{Key: "role_responsibility", Title: "角色与职责", Prefix: "RL"},
	{Key: "pain_goal", Title: "业务痛点与目标", Prefix: "PN"},
	{Key: "open_question", Title: "待确认问题", Prefix: "OQ"},
}

// OpenQuestionPrefix is the only category allowed to carry open questions.
const OpenQuestionPrefix = "OQ"

// StageCategories are the minimal categories for docs under `03 阶段文档`.
const (
	StageCategoryPRD              = "PRD"
	StageCategoryUED              = "UED"
	StageCategoryArchitecture     = "4A 架构"
	StageCategoryContract         = "契约与决策"
	StageCategoryStageExchange    = "阶段交流材料"
	StageCategoryBusinessExchange = "业务沟通材料"
	StageCategoryDeliveryTraining = "交付与培训"
	// Research-owned deliverables also live in `03 阶段文档` so the docs
	// workbench can cite them; only the research workbench generates them.
	StageCategoryResearchReport = "调研成稿"
	StageCategoryMeetingNotes   = "会议纪要"
	// StageCategoryFollowUp stores the research workbench's next-round
	// interview follow-up lists alongside the other stage documents.
	StageCategoryFollowUp = "追问清单"
	StageCategoryOther    = "其他"
)

// StageCategories lists every accepted value of a stage doc's `文档类型` field.
var StageCategories = []string{
	StageCategoryPRD,
	StageCategoryUED,
	StageCategoryArchitecture,
	StageCategoryContract,
	StageCategoryStageExchange,
	StageCategoryBusinessExchange,
	StageCategoryDeliveryTraining,
	StageCategoryResearchReport,
	StageCategoryMeetingNotes,
	StageCategoryFollowUp,
	StageCategoryOther,
}

// Entry statuses shared by knowledge entries and open questions.
const (
	EntryStatusPending    = "待确认"
	EntryStatusConfirmed  = "已确认"
	EntryStatusDeprecated = "已废弃"
)

// EntryStatuses lists the accepted knowledge-entry status values. Only a
// person may move an entry to 已确认; agents and the workbench must not.
var EntryStatuses = []string{EntryStatusPending, EntryStatusConfirmed, EntryStatusDeprecated}

// Material processing statuses are free-form in Level 1; these are the
// common values used by the templates, not a closed enum.
const (
	MaterialStatusPending    = "待处理"
	MaterialStatusProcessing = "处理中"
	MaterialStatusProcessed  = "已处理"
)

// Material metadata field names, in template order.
var MaterialFieldNames = []string{"素材类型", "来源", "采集时间", "关联需求", "处理状态"}

// Knowledge entry field names, in template order. `规则描述` is accepted as an
// alias for `内容` when parsing.
var KnowledgeFieldNames = []string{"标题", "内容", "来源", "关联需求", "状态"}

// Stage doc header field names, in template order. `版本` and `版本说明` are
// accepted as aliases for `状态/版本说明` when parsing.
var StageFieldNames = []string{"项目", "关联需求", "文档类型", "状态/版本说明", "来源知识条目"}

var (
	projectFolderPattern = regexp.MustCompile(`^(.*?)\s*\(([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\)$`)
	splitSuffixDigits    = regexp.MustCompile(`^\d+$`)
)

// ProjectFolderTitle formats the per-project folder title `<项目名> (<projectId>)`.
// The id is only for unique location; it grants no permission isolation.
func ProjectFolderTitle(projectTitle, projectID string) string {
	name := strings.TrimSpace(projectTitle)
	if name == "" {
		name = "未命名项目"
	}
	return fmt.Sprintf("%s (%s)", name, strings.TrimSpace(projectID))
}

// ParseProjectFolderTitle extracts the project name and id from a folder title
// shaped `<项目名> (<projectId>)`. It returns ok=false for any other title.
func ParseProjectFolderTitle(title string) (projectName, projectID string, ok bool) {
	match := projectFolderPattern.FindStringSubmatch(strings.TrimSpace(title))
	if match == nil {
		return "", "", false
	}
	name := strings.TrimSpace(match[1])
	if name == "" {
		return "", "", false
	}
	return name, strings.ToLower(match[2]), true
}

// ProjectFolderMatches reports whether a folder title already encodes the
// given project id, regardless of whether the project has since been renamed.
func ProjectFolderMatches(title, projectID string) bool {
	_, parsed, ok := ParseProjectFolderTitle(title)
	return ok && parsed == strings.ToLower(strings.TrimSpace(projectID))
}

// KnowledgeCategoryByPrefix finds the category whose entry prefix matches.
func KnowledgeCategoryByPrefix(prefix string) (KnowledgeCategory, bool) {
	for _, category := range KnowledgeCategories {
		if category.Prefix == prefix {
			return category, true
		}
	}
	return KnowledgeCategory{}, false
}

// KnowledgeCategoryForDocTitle maps a knowledge doc title to its category.
// `业务规则` and split titles such as `业务规则（2）` both match.
func KnowledgeCategoryForDocTitle(title string) (KnowledgeCategory, bool) {
	trimmed := strings.TrimSpace(title)
	for _, category := range KnowledgeCategories {
		if trimmed == category.Title {
			return category, true
		}
		rest := strings.TrimPrefix(trimmed, category.Title)
		if rest != trimmed && rest != "" && isSplitSuffix(rest) {
			return category, true
		}
	}
	return KnowledgeCategory{}, false
}

func isSplitSuffix(suffix string) bool {
	trimmed := strings.TrimSpace(suffix)
	if strings.HasPrefix(trimmed, "（") && strings.HasSuffix(trimmed, "）") {
		inner := strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(trimmed, "（"), "）"))
		return splitSuffixDigits.MatchString(inner)
	}
	if strings.HasPrefix(trimmed, "(") && strings.HasSuffix(trimmed, ")") {
		inner := strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(trimmed, "("), ")"))
		return splitSuffixDigits.MatchString(inner)
	}
	return false
}

// ValidStageCategory reports whether category is one of the stage categories.
func ValidStageCategory(category string) bool {
	trimmed := strings.TrimSpace(category)
	for _, candidate := range StageCategories {
		if trimmed == candidate {
			return true
		}
	}
	return false
}

// Secondary knowledge page types. They hang off two of the six categories
// instead of adding new knowledge-base categories: 系统 / 数据对象 belong to
// 业务流程 and 风险 belongs to 业务痛点与目标.
const (
	SecondaryTypeSystem     = "系统"
	SecondaryTypeDataObject = "数据对象"
	SecondaryTypeRisk       = "风险"
)

// SecondaryTypes lists every accepted 二级类型 value across categories.
var SecondaryTypes = []string{SecondaryTypeSystem, SecondaryTypeDataObject, SecondaryTypeRisk}

// SecondaryTypesByCategory lists the accepted 二级类型 per knowledge category
// key. Categories not listed here carry no secondary type.
var SecondaryTypesByCategory = map[string][]string{
	"business_process": {SecondaryTypeSystem, SecondaryTypeDataObject},
	"pain_goal":        {SecondaryTypeRisk},
}

// Flow stages separate AS-IS and TO-BE on business-process pages.
const (
	FlowStageAsIs = "AS-IS"
	FlowStageToBe = "TO-BE"
)

// FlowStages lists the accepted 流程阶段 values in reading order.
var FlowStages = []string{FlowStageAsIs, FlowStageToBe}

// ValidSecondaryType reports whether value is an accepted 二级类型 whitelist
// value. An empty value is valid (no secondary type).
func ValidSecondaryType(value string) bool {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return true
	}
	for _, candidate := range SecondaryTypes {
		if trimmed == candidate {
			return true
		}
	}
	return false
}

// SecondaryTypeAllowedForCategory reports whether value may be used on a page
// of the given category. An empty value is always allowed.
func SecondaryTypeAllowedForCategory(categoryKey, value string) bool {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return true
	}
	for _, candidate := range SecondaryTypesByCategory[strings.TrimSpace(categoryKey)] {
		if trimmed == candidate {
			return true
		}
	}
	return false
}

// NormalizeFlowStage upper-cases and trims a 流程阶段 value.
func NormalizeFlowStage(value string) string {
	return strings.ToUpper(strings.TrimSpace(value))
}

// ValidFlowStageValue reports whether value is an accepted 流程阶段 value on
// its own (空 / AS-IS / TO-BE), ignoring the category it sits on.
func ValidFlowStageValue(value string) bool {
	trimmed := NormalizeFlowStage(value)
	if trimmed == "" {
		return true
	}
	for _, candidate := range FlowStages {
		if trimmed == candidate {
			return true
		}
	}
	return false
}

// ValidFlowStage reports whether value is an accepted 流程阶段 on a page of
// the given category: empty is valid, and only business-process pages may
// carry AS-IS / TO-BE.
func ValidFlowStage(categoryKey, value string) bool {
	trimmed := NormalizeFlowStage(value)
	if trimmed == "" {
		return true
	}
	if strings.TrimSpace(categoryKey) != "business_process" {
		return false
	}
	for _, candidate := range FlowStages {
		if trimmed == candidate {
			return true
		}
	}
	return false
}

// ValidEntryStatus reports whether status is an accepted entry status.
func ValidEntryStatus(status string) bool {
	trimmed := strings.TrimSpace(status)
	for _, candidate := range EntryStatuses {
		if trimmed == candidate {
			return true
		}
	}
	return false
}
