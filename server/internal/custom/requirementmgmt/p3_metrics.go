package requirementmgmt

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
)

// MULT-150 P3: structured return reasons and gate metrics (duration, return
// rate, missing-category distribution). Return reasons stay on the issue
// timeline as ordinary comments with a structured `analysis:return` marker;
// no table or migration is added.

const (
	MissingCategoryScope      = "scope"
	MissingCategoryAcceptance = "acceptance"
	MissingCategoryDesign     = "design"
	MissingCategoryArtifact   = "artifact"
	MissingCategorySplit      = "split"
	MissingCategoryTrace      = "trace"
	MissingCategoryKnowledge  = "knowledge"
	MissingCategoryTesting    = "testing"
	MissingCategoryRelease    = "release"
	MissingCategoryMaterial   = "material"
	MissingCategoryOther      = "other"
)

var allMissingCategories = []string{
	MissingCategoryScope,
	MissingCategoryAcceptance,
	MissingCategoryDesign,
	MissingCategoryArtifact,
	MissingCategorySplit,
	MissingCategoryTrace,
	MissingCategoryKnowledge,
	MissingCategoryTesting,
	MissingCategoryRelease,
	MissingCategoryMaterial,
	MissingCategoryOther,
}

type categoryRule struct {
	category string
	keywords []string
}

var missingCategoryRules = []categoryRule{
	{MissingCategoryTrace, []string{"来源追溯", "溯源", "来源", "素材", "材料"}},
	{MissingCategoryMaterial, []string{"调研材料", "材料齐全", "访谈"}},
	{MissingCategoryScope, []string{"范围", "排除项", "排除"}},
	{MissingCategorySplit, []string{"拆分", "L0", "L1", "INVEST", "NFR", "质量属性", "子 Issue", "子Issue"}},
	{MissingCategoryAcceptance, []string{"验收", "GWT", "Given", "When", "Then", "可验证", "成功标准"}},
	{MissingCategoryDesign, []string{"UED", "交互", "设计", "关键状态", "正常/空/加载", "边界"}},
	{MissingCategoryKnowledge, []string{"知识", "OQ-", "结论", "豁免", "契约版本", "待确认"}},
	{MissingCategoryArtifact, []string{"PRD", "契约", "4A", "架构", "阶段文档", "文档"}},
	{MissingCategoryTesting, []string{"测试", "缺陷", "遗留问题", "自测", "单元测试", "提测"}},
	{MissingCategoryRelease, []string{"上线", "发布", "合并", "MR", "回滚"}},
}

// ClassifyMissingCategories maps free-form return text to stable missing
// categories. Multiple categories are returned in deterministic order; text
// that matches nothing falls back to `other`.
func ClassifyMissingCategories(text string) []string {
	normalized := strings.ReplaceAll(strings.TrimSpace(text), "\r\n", "\n")
	if normalized == "" {
		return []string{MissingCategoryOther}
	}
	found := map[string]bool{}
	for _, rule := range missingCategoryRules {
		for _, keyword := range rule.keywords {
			if strings.Contains(normalized, keyword) {
				found[rule.category] = true
				break
			}
		}
	}
	categories := make([]string, 0, len(found))
	for _, category := range allMissingCategories {
		if found[category] {
			categories = append(categories, category)
		}
	}
	if len(categories) == 0 {
		return []string{MissingCategoryOther}
	}
	return categories
}

// ReturnReasonRecord is one structured return reason parsed from the timeline.
type ReturnReasonRecord struct {
	RequirementID string   `json:"requirementId,omitempty"`
	GateID        string   `json:"gateId"`
	Categories    []string `json:"categories"`
	Note          string   `json:"note"`
}

var returnMarker = regexp.MustCompile(`<!--\s*(?:analysis|pipeline):return\s+([^>]*?)-->`)
var markerAttr = regexp.MustCompile(`([A-Za-z][A-Za-z0-9_-]*)=([^\s]+)`)

func markerAttributes(raw string) map[string]string {
	attrs := map[string]string{}
	for _, match := range markerAttr.FindAllStringSubmatch(raw, -1) {
		attrs[strings.ToLower(match[1])] = match[2]
	}
	return attrs
}

func returnNoteBody(content string) string {
	withoutMarkers := regexp.MustCompile(`<!--[\s\S]*?-->`).ReplaceAllString(content, "")
	lines := []string{}
	for _, raw := range strings.Split(strings.ReplaceAll(withoutMarkers, "\r\n", "\n"), "\n") {
		line := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(raw), "/note"))
		if line == "" {
			continue
		}
		lines = append(lines, line)
	}
	body := strings.Join(lines, " ")
	// Strip the fixed Chinese prefix produced by StructuredReturnComment.
	if idx := strings.Index(body, "退回修改："); idx >= 0 {
		body = strings.TrimSpace(body[idx+len("退回修改："):])
	}
	return body
}

// StructuredReturnComment renders the persisted return comment with structured
// missing categories. It keeps the `analysis:return` marker the existing
// review UI already reads, adding `categories=` for metrics/querying.
func StructuredReturnComment(requirementID, gateID, note string) string {
	requirementID = strings.TrimSpace(requirementID)
	gateID = strings.TrimSpace(gateID)
	note = strings.TrimSpace(note)
	if note == "" {
		note = "请按评审意见修改后重新提交确认。"
	}
	categories := ClassifyMissingCategories(note)
	title := gatePrecheckTitle(gateID)
	if title == "" {
		title = gateID
	}
	attrs := []string{}
	if requirementID != "" {
		attrs = append(attrs, "requirement="+requirementID)
	}
	if gateID != "" {
		attrs = append(attrs, "gate="+gateID)
	}
	attrs = append(attrs, "categories="+strings.Join(categories, ","))
	return strings.Join([]string{
		"/note",
		"<!-- analysis:return " + strings.Join(attrs, " ") + " -->",
		"",
		title + " 退回修改：" + note,
	}, "\n")
}

// ParseReturnReasonRecords reads structured return reasons from comment
// contents in timeline order. Legacy return comments without `categories=`
// are classified from their note text so historical records stay queryable.
func ParseReturnReasonRecords(contents []string) []ReturnReasonRecord {
	records := []ReturnReasonRecord{}
	for _, content := range contents {
		for _, match := range returnMarker.FindAllStringSubmatch(content, -1) {
			attrs := markerAttributes(match[1])
			note := returnNoteBody(content)
			categories := []string{}
			if raw := strings.TrimSpace(attrs["categories"]); raw != "" {
				seen := map[string]bool{}
				for _, part := range strings.Split(raw, ",") {
					category := strings.TrimSpace(part)
					if category != "" && !seen[category] {
						seen[category] = true
						categories = append(categories, category)
					}
				}
			}
			if len(categories) == 0 {
				categories = ClassifyMissingCategories(note)
			}
			gateID := strings.TrimSpace(attrs["gate"])
			if gateID == "" {
				continue
			}
			records = append(records, ReturnReasonRecord{
				RequirementID: strings.TrimSpace(attrs["requirement"]),
				GateID:        gateID,
				Categories:    categories,
				Note:          note,
			})
		}
	}
	return records
}

// TimelineEvent is one comment/timeline entry with its timestamp.
type TimelineEvent struct {
	Content   string    `json:"content"`
	CreatedAt time.Time `json:"createdAt"`
}

// GateMetric is one gate's measured delivery health.
type GateMetric struct {
	GateID                 string         `json:"gateId"`
	Title                  string         `json:"title"`
	Approvals              int            `json:"approvals"`
	Returns                int            `json:"returns"`
	ReturnRate             float64        `json:"returnRate"`
	HasDuration            bool           `json:"hasDuration"`
	AverageDurationSeconds float64        `json:"averageDurationSeconds"`
	CategoryCounts         map[string]int `json:"categoryCounts"`
}

// GateMetricsReport is the minimal usable gate measurement surfaced on the
// requirement page. Durations are averages in seconds across approvals.
type GateMetricsReport struct {
	RequirementID     string               `json:"requirementId,omitempty"`
	ApprovedGates     []string             `json:"approvedGates"`
	TotalApprovals    int                  `json:"totalApprovals"`
	TotalReturns      int                  `json:"totalReturns"`
	OverallReturnRate float64              `json:"overallReturnRate"`
	CategoryCounts    map[string]int       `json:"categoryCounts"`
	Gates             []GateMetric         `json:"gates"`
	ReturnReasons     []ReturnReasonRecord `json:"returnReasons"`
}

var gateApprovalMarker = regexp.MustCompile(`<!--\s*pipeline:gate\s+gate=([^\s]+)\s*-->`)

// BuildGateMetrics derives gate duration, return rate and missing-category
// distribution from timeline events. A return is counted against its gate; a
// gate's duration is measured from the previous gate approval (or the first
// timeline event) to its first approval. Events without timestamps report
// HasDuration=false instead of fabricating zero durations.
func BuildGateMetrics(requirementID string, events []TimelineEvent) GateMetricsReport {
	report := GateMetricsReport{
		RequirementID:  strings.TrimSpace(requirementID),
		ApprovedGates:  []string{},
		CategoryCounts: map[string]int{},
		Gates:          []GateMetric{},
		ReturnReasons:  []ReturnReasonRecord{},
	}
	contents := make([]string, 0, len(events))
	for _, event := range events {
		contents = append(contents, event.Content)
	}
	report.ReturnReasons = ParseReturnReasonRecords(contents)

	type gateAccumulator struct {
		approvals   int
		returns     int
		categories  map[string]int
		durationSum float64
		durationN   int
		approved    bool
	}
	acc := map[string]*gateAccumulator{}
	get := func(gateID string) *gateAccumulator {
		if existing, ok := acc[gateID]; ok {
			return existing
		}
		created := &gateAccumulator{categories: map[string]int{}}
		acc[gateID] = created
		return created
	}
	firstTime := time.Time{}
	lastMilestone := time.Time{}
	for _, event := range events {
		createdAt := event.CreatedAt
		if !createdAt.IsZero() {
			if firstTime.IsZero() || createdAt.Before(firstTime) {
				firstTime = createdAt
			}
		}
		for _, match := range gateApprovalMarker.FindAllStringSubmatch(event.Content, -1) {
			gateID := strings.TrimSpace(match[1])
			if gateID == "" {
				continue
			}
			item := get(gateID)
			if !item.approved {
				item.approved = true
				item.approvals++
				report.ApprovedGates = append(report.ApprovedGates, gateID)
			}
			if !createdAt.IsZero() {
				start := lastMilestone
				if start.IsZero() {
					start = firstTime
				}
				if !start.IsZero() && !createdAt.Before(start) {
					item.durationSum += createdAt.Sub(start).Seconds()
					item.durationN++
				}
				lastMilestone = createdAt
			}
		}
		for _, match := range returnMarker.FindAllStringSubmatchIndex(event.Content, -1) {
			rawAttrs := event.Content[match[2]:match[3]]
			attrs := markerAttributes(rawAttrs)
			gateID := strings.TrimSpace(attrs["gate"])
			if gateID == "" {
				continue
			}
			item := get(gateID)
			item.returns++
			categories := []string{}
			if raw := strings.TrimSpace(attrs["categories"]); raw != "" {
				for _, part := range strings.Split(raw, ",") {
					if category := strings.TrimSpace(part); category != "" {
						categories = append(categories, category)
					}
				}
			}
			if len(categories) == 0 {
				categories = ClassifyMissingCategories(returnNoteBody(event.Content))
			}
			for _, category := range categories {
				item.categories[category]++
				report.CategoryCounts[category]++
			}
		}
	}
	gateIDs := make([]string, 0, len(acc))
	for gateID := range acc {
		gateIDs = append(gateIDs, gateID)
	}
	sort.SliceStable(gateIDs, func(i, j int) bool {
		return gateOrderIndex(gateIDs[i]) < gateOrderIndex(gateIDs[j])
	})
	for _, gateID := range gateIDs {
		item := acc[gateID]
		total := item.approvals + item.returns
		rate := 0.0
		if total > 0 {
			rate = float64(item.returns) / float64(total)
		}
		metric := GateMetric{
			GateID:         gateID,
			Title:          gatePrecheckTitle(gateID),
			Approvals:      item.approvals,
			Returns:        item.returns,
			ReturnRate:     rate,
			CategoryCounts: item.categories,
		}
		if item.durationN > 0 {
			metric.HasDuration = true
			metric.AverageDurationSeconds = item.durationSum / float64(item.durationN)
		}
		report.Gates = append(report.Gates, metric)
		report.TotalApprovals += item.approvals
		report.TotalReturns += item.returns
	}
	totalEvents := report.TotalApprovals + report.TotalReturns
	if totalEvents > 0 {
		report.OverallReturnRate = float64(report.TotalReturns) / float64(totalEvents)
	}
	return report
}

func gateOrderIndex(gateID string) int {
	for i, gate := range gateOrder() {
		if gate == gateID {
			return i
		}
	}
	return len(gateOrder())
}

func gateOrder() []string {
	return []string{"gate_1", GateRange, GatePRD, GateDesign, GateContract, GateGranularity, GateTestReady, GateAcceptance, GateRelease}
}

func (m GateMetricsReport) FormatSummary() string {
	return fmt.Sprintf("门禁 %d 次通过、%d 次打回，打回率 %.0f%%", m.TotalApprovals, m.TotalReturns, m.OverallReturnRate*100)
}
