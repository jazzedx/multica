package unifiedpipeline

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// Gate columns of the unified workflow, in reading order. Mirrors the seed and
// packages/custom-requirements/pipeline/archive-model.ts.
var archiveGateColumns = []struct{ Key, Name string }{
	{"gate_1", "G1 材料确认"},
	{"gate_2", "G2 范围确认"},
	{"gate_3", "G3 PRD 确认"},
	{"gate_4", "G4 设计确认"},
	{"gate_5", "G5 契约确认"},
	{"gate_6", "G6 粒度确认"},
	{"gate_7", "G7 提测确认"},
	{"gate_8", "G8 验收确认"},
	{"gate_9", "G9 发布确认"},
	{ArchiveConfirmKey, "归档确认"},
}

// Display names of the unified workflow's stage columns.
var archiveStageLabels = map[string]string{
	"station_1":       "需求调研",
	"station_2":       "产品分析",
	"station_3":       "PRD 定稿",
	"station_4":       "UED 设计",
	"station_5":       "架构与契约",
	"station_6":       "需求拆分",
	"station_7":       "开发",
	"station_8":       "测试联调",
	"station_9":       "发布复盘",
	ArchiveSummaryKey: "产物汇总",
}

// ArchiveIssue is the smallest projection of an issue the archive doc needs.
// StatusCategory mirrors the API's status_category; when empty the pure model
// falls back to the status key, the same way the TypeScript model does.
type ArchiveIssue struct {
	ID             string
	Identifier     string
	Title          string
	ParentID       string
	Status         string
	StatusCategory string
}

// ArchiveRequirementTree is the four-layer issue tree under one root.
type ArchiveRequirementTree struct {
	Root         ArchiveIssue
	Features     []ArchiveIssue
	Requirements []ArchiveIssue
	Tasks        []ArchiveIssue
}

// StepArtifact is one stage artifact recorded on the root issue's comments.
type StepArtifact struct {
	Step  string
	Title string
	DocID string
	Kind  string
}

// ArchiveDocInput is everything the archive doc is built from.
type ArchiveDocInput struct {
	Tree          ArchiveRequirementTree
	Artifacts     []StepArtifact
	ApprovedGates []string
	PRDContent    string
}

// ArchiveFolderDestination is a logical folder landing spot; the writer
// resolves the titles to a real workspace folder id.
type ArchiveFolderDestination struct {
	ParentTitle string
	Title       string
}

// ArchiveDoc is the pure result: a doc and where to file it.
type ArchiveDoc struct {
	Title   string
	Content string
	Folder  ArchiveFolderDestination
}

func issueMention(identifier string) string {
	return "[" + identifier + "](mention://issue/" + identifier + ")"
}

func artifactCell(artifact StepArtifact) string {
	if artifact.DocID != "" {
		return "[" + artifact.Title + "](mention://doc/" + artifact.DocID + ")"
	}
	return artifact.Title
}

func artifactSection(artifacts []StepArtifact) []string {
	if len(artifacts) == 0 {
		return []string{"暂无阶段产物。"}
	}
	lines := []string{"| 阶段 | 产物 |", "| --- | --- |"}
	for _, artifact := range artifacts {
		stage := archiveStageLabels[artifact.Step]
		if stage == "" {
			stage = artifact.Step
		}
		lines = append(lines, "| "+stage+" | "+artifactCell(artifact)+" |")
	}
	return lines
}

func gateSection(approvedGates []string) []string {
	approved := make(map[string]bool, len(approvedGates))
	for _, gate := range approvedGates {
		approved[gate] = true
	}
	lines := []string{"| 门禁 | 签字 |", "| --- | --- |"}
	for _, gate := range archiveGateColumns {
		sign := "未签"
		if approved[gate.Key] {
			sign = "已签"
		}
		lines = append(lines, "| "+gate.Name+" | "+sign+" |")
	}
	return lines
}

var (
	acceptanceHeadingPattern = regexp.MustCompile(`^#{1,6}\s*验收标准\s*$`)
	headingPattern           = regexp.MustCompile(`^#{1,6}\s`)
	checklistPattern         = regexp.MustCompile(`^\s*[-*]\s*\[( |x|X)\]\s*(.*)$`)
	issueMentionPattern      = regexp.MustCompile(`mention://issue/([^)\s]+)`)
	emptyLinkPattern         = regexp.MustCompile(`\[[^\]]*\]\(\s*\)`)
)

type acceptanceCriterion struct {
	Text    string
	Checked bool
	Refs    []string
}

func parseAcceptanceCriteria(content string) []acceptanceCriterion {
	var criteria []acceptanceCriterion
	inSection := false
	for _, raw := range strings.Split(content, "\n") {
		line := strings.TrimSuffix(raw, "\r")
		if acceptanceHeadingPattern.MatchString(line) {
			inSection = true
			continue
		}
		if inSection && headingPattern.MatchString(line) {
			break
		}
		if !inSection {
			continue
		}
		match := checklistPattern.FindStringSubmatch(line)
		if match == nil {
			continue
		}
		body := match[2]
		refs := []string{}
		for _, ref := range issueMentionPattern.FindAllStringSubmatch(body, -1) {
			refs = append(refs, ref[1])
		}
		text := issueMentionPattern.ReplaceAllString(body, "")
		text = strings.TrimSpace(emptyLinkPattern.ReplaceAllString(text, ""))
		criteria = append(criteria, acceptanceCriterion{
			Text:    text,
			Checked: strings.EqualFold(match[1], "x"),
			Refs:    refs,
		})
	}
	return criteria
}

func matchesRef(issue ArchiveIssue, ref string) bool {
	return issue.ID == ref || strings.EqualFold(issue.Identifier, ref)
}

func archiveIssueDone(issue ArchiveIssue) bool {
	if issue.StatusCategory != "" {
		return issue.StatusCategory == "done"
	}
	return issue.Status == "done"
}

func featureListProblems(features []ArchiveIssue, rootID string) []string {
	if len(features) == 0 {
		return []string{"特性清单为空：请先创建一级特性子 Issue"}
	}
	ids := make(map[string]bool, len(features))
	for _, feature := range features {
		ids[feature.ID] = true
	}
	var problems []string
	for _, feature := range features {
		parent := feature.ParentID
		switch {
		case parent != "" && ids[parent]:
			problems = append(problems, feature.Identifier+" 挂在另一特性下：特性清单只能有一级")
		case parent != "" && parent != rootID:
			problems = append(problems, feature.Identifier+" 未挂在根需求项下")
		}
	}
	return problems
}

func requirementListProblems(features, requirements []ArchiveIssue) []string {
	if len(features) == 0 {
		return []string{"特性清单为空：请先确认一级特性"}
	}
	if len(requirements) == 0 {
		return []string{"需求清单为空：请先把特性拆成二级需求"}
	}
	featureIDs := make(map[string]bool, len(features))
	for _, feature := range features {
		featureIDs[feature.ID] = true
	}
	requirementIDs := make(map[string]bool, len(requirements))
	for _, requirement := range requirements {
		requirementIDs[requirement.ID] = true
	}
	withRequirements := make(map[string]bool)
	var problems []string
	for _, requirement := range requirements {
		parent := requirement.ParentID
		switch {
		case parent == "":
			problems = append(problems, requirement.Identifier+" 没有父特性：二级需求必须挂在一级特性下")
		case requirementIDs[parent]:
			problems = append(problems, requirement.Identifier+" 挂在另一需求下：二级需求只能挂在一级特性下")
		case !featureIDs[parent]:
			problems = append(problems, requirement.Identifier+" 未挂在一级特性下")
		default:
			withRequirements[parent] = true
		}
	}
	for _, feature := range features {
		if !withRequirements[feature.ID] {
			problems = append(problems, feature.Identifier+" 还没有二级需求")
		}
	}
	return problems
}

func coverageSection(input ArchiveDocInput) []string {
	criteria := parseAcceptanceCriteria(input.PRDContent)
	tree := input.Tree
	covered := 0
	var uncovered []string
	for _, criterion := range criteria {
		matched := false
		for _, ref := range criterion.Refs {
			for _, requirement := range tree.Requirements {
				if matchesRef(requirement, ref) {
					matched = true
					break
				}
			}
			if matched {
				break
			}
		}
		if matched {
			covered++
		} else {
			uncovered = append(uncovered, criterion.Text)
		}
	}
	tasksDone := 0
	for _, task := range tree.Tasks {
		if archiveIssueDone(task) {
			tasksDone++
		}
	}
	problems := featureListProblems(tree.Features, tree.Root.ID)
	if len(tree.Features) > 0 {
		problems = append(problems, requirementListProblems(tree.Features, tree.Requirements)...)
	}
	lines := []string{
		"- 一级特性：" + strconv.Itoa(len(tree.Features)) + " 个",
		"- 二级需求：" + strconv.Itoa(len(tree.Requirements)) + " 个",
		"- 实现任务：" + strconv.Itoa(len(tree.Tasks)) + " 个，已完成 " + strconv.Itoa(tasksDone) + " 个",
		"- 验收标准：共 " + strconv.Itoa(len(criteria)) + " 条，已覆盖 " + strconv.Itoa(covered) + " 条，未覆盖 " + strconv.Itoa(len(uncovered)) + " 条",
	}
	if len(problems) > 0 {
		lines = append(lines, "- 需求树结构：存在问题")
		for _, problem := range problems {
			lines = append(lines, "  - "+problem)
		}
	} else {
		lines = append(lines, "- 需求树结构：完整")
	}
	lines = append(lines, "")
	if len(uncovered) == 0 {
		lines = append(lines, "未覆盖的验收标准：无")
	} else {
		lines = append(lines, "未覆盖的验收标准：")
		for _, text := range uncovered {
			lines = append(lines, "- "+text)
		}
	}
	return lines
}

// BuildArchiveDoc mirrors packages/custom-requirements/pipeline/archive-model.ts.
// Keep the two implementations in lockstep, including the Chinese copy.
func BuildArchiveDoc(input ArchiveDocInput, folder ArchiveFolderDestination) ArchiveDoc {
	title := fmt.Sprintf("%s 知识沉淀归档", input.Tree.Root.Title)
	lines := []string{
		"# " + title,
		"",
		"- 需求项：" + issueMention(input.Tree.Root.Identifier),
		"",
		"## 一、阶段产物",
		"",
	}
	lines = append(lines, artifactSection(input.Artifacts)...)
	lines = append(lines, "", "## 二、门禁签字记录", "")
	lines = append(lines, gateSection(input.ApprovedGates)...)
	lines = append(lines, "", "## 三、需求覆盖情况", "")
	lines = append(lines, coverageSection(input)...)
	lines = append(lines, "")
	return ArchiveDoc{Title: title, Content: strings.Join(lines, "\n"), Folder: folder}
}
