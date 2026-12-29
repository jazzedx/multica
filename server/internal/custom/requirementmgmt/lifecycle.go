package requirementmgmt

import (
	"regexp"
	"strings"
)

// MULT-92: the derived requirement lifecycle, workbench slices and G2–G5
// release rules. Nothing here persists a lifecycle state: every view is
// recomputed from the issue's workflow column, its property values and the
// root timeline's gate/artifact markers.

const (
	LifecycleCandidate   = "candidate"
	LifecycleAnalyzing   = "analyzing"
	LifecycleReadyForDev = "ready_for_dev"
	LifecycleInDev       = "in_dev"
	LifecycleReleased    = "released"
	LifecycleRetroDone   = "retro_done"
	LifecycleTerminated  = "terminated"

	StageResearch    = "research"
	StageAnalysis    = "analysis"
	StageDevelopment = "development"
	StageRelease     = "release"
	StageRetro       = "retro"

	SliceResearch = "research"
	SliceDocs     = "docs"
	SliceDev      = "dev"

	OriginPool           = "pool"
	OriginAnalysisPassed = "analysis_passed"
	OriginDirectInput    = "direct_input"

	GateRange       = "gate_2"
	GatePRD         = "gate_3"
	GateDesign      = "gate_4"
	GateContract    = "gate_5"
	GateGranularity = "gate_6"
	GateTestReady   = "gate_7"
	GateAcceptance  = "gate_8"
	GateRelease     = "gate_9"
	SourceTraceHdr  = "## 来源追溯"
)

var lifecycleLabels = map[string]string{
	LifecycleCandidate:   "候选",
	LifecycleAnalyzing:   "分析中",
	LifecycleReadyForDev: "可研发",
	LifecycleInDev:       "研发中",
	LifecycleReleased:    "已发布",
	LifecycleRetroDone:   "复盘完成",
	LifecycleTerminated:  "已终止或已取消",
}

var lifecycleStages = []struct {
	Key   string
	Label string
}{
	{StageResearch, "调研"},
	{StageAnalysis, "分析"},
	{StageDevelopment, "研发"},
	{StageRelease, "发布"},
	{StageRetro, "复盘"},
}

var stageOrder = map[string]int{
	StageResearch:    0,
	StageAnalysis:    1,
	StageDevelopment: 2,
	StageRelease:     3,
	StageRetro:       4,
}

var startPhaseStage = map[string]string{
	StartPhaseResearch:    StageResearch,
	StartPhaseAnalysis:    StageAnalysis,
	StartPhaseDevelopment: StageDevelopment,
}

var analysisGateSequence = []string{GateRange, GatePRD, GateDesign, GateContract}

var analysisGateTitles = map[string]string{
	GateRange:    "范围确认",
	GatePRD:      "PRD 确认",
	GateDesign:   "设计确认",
	GateContract: "契约确认",
}

var devGateSequence = []string{GateGranularity, GateTestReady, GateAcceptance, GateRelease}

var devGateTitles = map[string]string{
	GateGranularity: "粒度确认",
	GateTestReady:   "提测确认",
	GateAcceptance:  "验收确认",
	GateRelease:     "发布确认",
}

// IsDevGate reports whether gateID is a G6–G9 delivery gate.
func IsDevGate(gateID string) bool {
	_, ok := devGateTitles[gateID]
	return ok
}

// DevGateTitle returns the display title of a G6–G9 delivery gate.
func DevGateTitle(gateID string) (string, bool) {
	title, ok := devGateTitles[gateID]
	return title, ok
}

var analysisStatusKeys = map[string]bool{
	"station_2": true, "gate_2": true,
	"station_3": true, "gate_3": true,
	"station_4": true, "gate_4": true,
	"station_5": true, "gate_5": true,
}

var devStatusKeys = map[string]bool{
	"station_6": true, "gate_6": true,
	"station_7": true, "gate_7": true,
	"station_8": true, "gate_8": true,
	"station_9": true, "gate_9": true,
}

var releasedStatusKeys = map[string]bool{
	"released": true,
}

// StageAvailability is one five-stage slot; a lightweight requirement's
// skipped front stages show 不适用 and do not count in the denominator.
type StageAvailability struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Applicable  bool   `json:"applicable"`
	DisplayNote string `json:"displayNote,omitempty"`
}

func RequirementStages(requirementType, startPhase string) []StageAvailability {
	start := 0
	if stage, ok := startPhaseStage[startPhase]; ok {
		start = stageOrder[stage]
	}
	stages := make([]StageAvailability, 0, len(lifecycleStages))
	for _, stage := range lifecycleStages {
		applicable := requirementType == RequirementTypeStandard || stageOrder[stage.Key] >= start
		entry := StageAvailability{Key: stage.Key, Label: stage.Label, Applicable: applicable}
		if !applicable {
			entry.DisplayNote = "不适用"
		}
		stages = append(stages, entry)
	}
	return stages
}

func ProgressDenominator(requirementType, startPhase string) int {
	count := 0
	for _, stage := range RequirementStages(requirementType, startPhase) {
		if stage.Applicable {
			count++
		}
	}
	return count
}

type RequirementArtifact struct {
	Kind  string `json:"kind,omitempty"`
	Title string `json:"title,omitempty"`
	Step  string `json:"step,omitempty"`
	DocID string `json:"docId,omitempty"`
}

type LifecycleInput struct {
	StatusKey       string
	Status          string
	Group           string
	RequirementType string
	StartPhase      string
	ApprovedGates   []string
	HasGateEvidence bool
	Artifacts       []RequirementArtifact
	Blocked         bool
	Cancelled       bool
}

type LifecycleView struct {
	State               string              `json:"state"`
	Label               string              `json:"label"`
	Stage               string              `json:"stage,omitempty"`
	Blocked             bool                `json:"blocked"`
	Stages              []StageAvailability `json:"stages"`
	ApplicableStages    []string            `json:"applicableStages"`
	SkippedStages       []string            `json:"skippedStages"`
	ProgressDenominator int                 `json:"progressDenominator"`
}

var (
	terminatedName = regexp.MustCompile(`终止|取消`)
	releasedName   = regexp.MustCompile(`已发布`)
	blockedName    = regexp.MustCompile(`阻塞`)
)

func containsString(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func artifactKindOf(artifact RequirementArtifact) string {
	kind := strings.ToLower(strings.TrimSpace(artifact.Kind))
	switch kind {
	case "prd", "ued":
		return kind
	case "contract", "adr", "data_model", "data-model":
		return "contract"
	case "architecture", "4a", "arch":
		return "architecture"
	}
	title := artifact.Title
	prd := strings.Contains(strings.ToUpper(title), "PRD")
	ued := strings.Contains(title, "UED") || strings.Contains(title, "交互") || strings.Contains(title, "设计")
	if prd && !ued {
		return "prd"
	}
	if ued && !prd {
		return "ued"
	}
	if strings.Contains(title, "契约") || strings.Contains(title, "合同") || strings.Contains(strings.ToUpper(title), "ADR") || strings.Contains(title, "数据模型") || strings.Contains(title, "API") {
		return "contract"
	}
	if strings.Contains(title, "4A") || strings.Contains(title, "架构") {
		return "architecture"
	}
	return ""
}

type ArtifactReport struct {
	PRD             []RequirementArtifact
	UED             []RequirementArtifact
	Contract        []RequirementArtifact
	Architecture    []RequirementArtifact
	CurrentPRD      *RequirementArtifact
	CurrentUED      *RequirementArtifact
	CurrentContract *RequirementArtifact
	CurrentArch     *RequirementArtifact
}

func AnalysisArtifacts(artifacts []RequirementArtifact) ArtifactReport {
	report := ArtifactReport{}
	for _, artifact := range artifacts {
		switch artifactKindOf(artifact) {
		case "prd":
			report.PRD = append(report.PRD, artifact)
			copy := artifact
			report.CurrentPRD = &copy
		case "ued":
			report.UED = append(report.UED, artifact)
			copy := artifact
			report.CurrentUED = &copy
		case "contract":
			report.Contract = append(report.Contract, artifact)
			copy := artifact
			report.CurrentContract = &copy
		case "architecture":
			report.Architecture = append(report.Architecture, artifact)
			copy := artifact
			report.CurrentArch = &copy
		}
	}
	return report
}

func AnalysisArtifactsComplete(artifacts []RequirementArtifact) bool {
	report := AnalysisArtifacts(artifacts)
	return report.CurrentPRD != nil && report.CurrentUED != nil && report.CurrentContract != nil
}

func isTerminated(input LifecycleInput) bool {
	if input.Cancelled {
		return true
	}
	if input.StatusKey == "cancelled" || input.Group == "terminal" {
		return true
	}
	return terminatedName.MatchString(input.Status)
}

func stageOfLifecycle(state string) string {
	switch state {
	case LifecycleCandidate:
		return StageResearch
	case LifecycleAnalyzing, LifecycleReadyForDev:
		return StageAnalysis
	case LifecycleInDev:
		return StageDevelopment
	case LifecycleReleased:
		return StageRelease
	case LifecycleRetroDone:
		return StageRetro
	default:
		return ""
	}
}

// RequirementLifecycle derives the seven-state view. When gate evidence is
// supplied, a status dragged into a dev column without gate_5 stays 分析中;
// blocking is reported alongside the state, never as a state of its own.
func RequirementLifecycle(input LifecycleInput) LifecycleView {
	statusKey := strings.TrimSpace(input.StatusKey)
	status := strings.TrimSpace(input.Status)
	stages := RequirementStages(input.RequirementType, input.StartPhase)
	applicable := make([]string, 0, len(stages))
	skipped := make([]string, 0)
	for _, stage := range stages {
		if stage.Applicable {
			applicable = append(applicable, stage.Key)
		} else {
			skipped = append(skipped, stage.Key)
		}
	}
	blocked := input.Blocked || statusKey == "blocked" || blockedName.MatchString(status)

	state := LifecycleAnalyzing
	switch {
	case isTerminated(input):
		state = LifecycleTerminated
	case statusKey == "archived":
		state = LifecycleRetroDone
	case releasedStatusKeys[statusKey] || releasedName.MatchString(status):
		state = LifecycleReleased
	case input.RequirementType == RequirementTypeLightweight:
		state = LifecycleInDev
	default:
		gate5Approved := containsString(input.ApprovedGates, GateContract)
		artifactsComplete := AnalysisArtifactsComplete(input.Artifacts)
		inDevColumn := devStatusKeys[statusKey]
		switch {
		case input.HasGateEvidence && !gate5Approved:
			state = LifecycleAnalyzing
		case inDevColumn:
			state = LifecycleInDev
		case gate5Approved && artifactsComplete:
			state = LifecycleReadyForDev
		case analysisStatusKeys[statusKey]:
			state = LifecycleAnalyzing
		case statusKey == "backlog" || statusKey == "todo" || statusKey == "blocked" || statusKey == "station_1" || statusKey == "gate_1":
			state = LifecycleCandidate
		case statusKey == "" || input.Group == "human":
			state = LifecycleCandidate
		default:
			state = LifecycleAnalyzing
		}
	}

	return LifecycleView{
		State:               state,
		Label:               lifecycleLabels[state],
		Stage:               stageOfLifecycle(state),
		Blocked:             blocked,
		Stages:              stages,
		ApplicableStages:    applicable,
		SkippedStages:       skipped,
		ProgressDenominator: len(applicable),
	}
}

func OriginOf(requirementType string, lifecycle LifecycleView, directInput bool) string {
	if directInput {
		return OriginDirectInput
	}
	switch lifecycle.State {
	case LifecycleReadyForDev, LifecycleInDev, LifecycleReleased, LifecycleRetroDone:
		return OriginAnalysisPassed
	default:
		return OriginPool
	}
}

func SlicesOf(requirementType string, lifecycle LifecycleView) []string {
	slices := make([]string, 0, 2)
	if lifecycle.State == LifecycleTerminated {
		return slices
	}
	if lifecycle.State == LifecycleCandidate {
		slices = append(slices, SliceResearch)
	}
	if requirementType == RequirementTypeStandard && (lifecycle.State == LifecycleCandidate || lifecycle.State == LifecycleAnalyzing) {
		slices = append(slices, SliceDocs)
	}
	switch lifecycle.State {
	case LifecycleReadyForDev, LifecycleInDev, LifecycleReleased, LifecycleRetroDone:
		slices = append(slices, SliceDev)
	}
	return slices
}

func mustPassGate(title string) string {
	if title != "" && title[0] < 128 {
		return "必须先通过 " + title
	}
	return "必须先通过" + title
}

// AnalysisGateProblems enforces G2→G5 ordering for a standard requirement.
func AnalysisGateProblems(gateID string, approvedGates []string) []string {
	index := -1
	for i, gate := range analysisGateSequence {
		if gate == gateID {
			index = i
			break
		}
	}
	if index < 0 {
		return []string{"未知分析门禁：" + gateID}
	}
	problems := []string{}
	for _, earlier := range analysisGateSequence[:index] {
		if !containsString(approvedGates, earlier) {
			problems = append(problems, mustPassGate(analysisGateTitles[earlier]))
		}
	}
	return problems
}

// DevGateProblems enforces G6→G9 ordering for a requirement. Standard
// requirements must have passed G5 before G6; lightweight requirements start
// directly at G6 and walk the same delivery gates.
func DevGateProblems(gateID, requirementType string, approvedGates []string) []string {
	index := -1
	for i, gate := range devGateSequence {
		if gate == gateID {
			index = i
			break
		}
	}
	if index < 0 {
		return []string{"未知研发门禁：" + gateID}
	}
	problems := []string{}
	if requirementType == RequirementTypeStandard && !containsString(approvedGates, GateContract) {
		problems = append(problems, mustPassGate(analysisGateTitles[GateContract]))
	}
	for _, earlier := range devGateSequence[:index] {
		if !containsString(approvedGates, earlier) {
			problems = append(problems, mustPassGate(devGateTitles[earlier]))
		}
	}
	return problems
}

func GateArtifactProblems(gateID string, artifacts []RequirementArtifact, architectureChanged bool) []string {
	report := AnalysisArtifacts(artifacts)
	switch gateID {
	case GatePRD:
		if report.CurrentPRD == nil {
			return []string{"PRD 确认需要先登记 PRD 阶段文档"}
		}
	case GateDesign:
		if report.CurrentUED == nil {
			return []string{"设计确认需要先登记 UED 阶段文档"}
		}
	case GateContract:
		problems := []string{}
		if report.CurrentPRD == nil {
			problems = append(problems, "契约确认需要已登记的 PRD 阶段文档")
		}
		if report.CurrentUED == nil {
			problems = append(problems, "契约确认需要已登记的 UED 阶段文档")
		}
		if report.CurrentContract == nil {
			problems = append(problems, "契约确认需要已登记的契约/数据模型/ADR 文档")
		}
		if architectureChanged && report.CurrentArch == nil {
			problems = append(problems, "涉架构变更的契约确认需要引用或更新 4A 架构章节")
		}
		return problems
	}
	return nil
}

var (
	reqHeading      = regexp.MustCompile(`(?i)^(#{2,6})\s+(REQ-\d+)[\s:：\-—–.、|｜]*(.*)$`)
	anyHeading      = regexp.MustCompile(`^(#{1,6})\s+(.*)$`)
	acceptLabel     = regexp.MustCompile(`(?i)^\s*(?:[-*+]\s+)?(?:\*\*)?(?:业务验收标准|验收标准|AC)(?:\*\*)?\s*[:：]\s*(.*)$`)
	acceptOnly      = regexp.MustCompile(`^\s*(?:\*\*)?(业务规则与前置条件|业务规则|前置条件|验收标准|业务验收标准)(?:\*\*)?\s*$`)
	bulletLine      = regexp.MustCompile(`^\s*(?:[-*+]|\d+[.)、])\s+(.+)$`)
	formattingStrip = regexp.MustCompile(`\*\*|__`)
)

func cleanText(text string) string {
	return strings.TrimSpace(strings.Join(strings.Fields(formattingStrip.ReplaceAllString(text, "")), " "))
}

// PRDApprovalProblems validates the G3 PRD gate: a PRD must carry at least one
// `### REQ-xxx` rule and every rule must have at least one non-empty
// acceptance criterion (可验证验收标准).
func PRDApprovalProblems(content string) []string {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	type block struct {
		id    string
		level int
		lines []string
	}
	var blocks []block
	var current *block
	flush := func() {
		if current != nil {
			blocks = append(blocks, *current)
			current = nil
		}
	}
	for _, raw := range lines {
		line := strings.TrimSpace(raw)
		if match := reqHeading.FindStringSubmatch(line); match != nil {
			flush()
			current = &block{id: strings.ToUpper(match[2]), level: len(match[1])}
			continue
		}
		if current == nil {
			continue
		}
		if match := anyHeading.FindStringSubmatch(line); match != nil && len(match[1]) <= current.level {
			flush()
			continue
		}
		current.lines = append(current.lines, raw)
	}
	flush()

	if len(blocks) == 0 {
		return []string{"PRD 还没有 REQ 规则条目"}
	}
	problems := []string{}
	for _, item := range blocks {
		if !blockHasAcceptance(item.lines) {
			problems = append(problems, item.id+" 缺少可验证验收标准")
		}
	}
	return problems
}

func blockHasAcceptance(lines []string) bool {
	section := ""
	found := false
	for _, raw := range lines {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if label := acceptLabel.FindStringSubmatch(line); label != nil {
			if cleanText(label[1]) != "" {
				found = true
			}
			section = "acceptance"
			continue
		}
		if match := acceptOnly.FindStringSubmatch(line); match != nil {
			if strings.Contains(match[1], "验收") {
				section = "acceptance"
			} else {
				section = "rules"
			}
			continue
		}
		if heading := anyHeading.FindStringSubmatch(line); heading != nil {
			text := cleanText(heading[2])
			if strings.Contains(text, "验收") || strings.Contains(text, "AC") {
				section = "acceptance"
			} else {
				section = ""
			}
			continue
		}
		if section != "acceptance" {
			continue
		}
		if bullet := bulletLine.FindStringSubmatch(line); bullet != nil {
			if cleanText(bullet[1]) != "" {
				found = true
			}
			continue
		}
		// A plain non-empty paragraph line under an acceptance heading also counts.
		if cleanText(line) != "" {
			found = true
		}
	}
	return found
}

var (
	markerGate     = regexp.MustCompile(`<!--\s*pipeline:gate\s+gate=([^\s]+)\s*-->`)
	markerArtifact = regexp.MustCompile(`<!--\s*pipeline:artifact\s+stage=([^\s]+)(?:\s+kind=([A-Za-z0-9_-]+))?\s*-->`)
	markerDocLink  = regexp.MustCompile(`\[([^\]]*)\]\(mention://doc/([^)\s]+)\)`)
)

// ReadFlowMarkers reads approved gates and registered artifacts from the root
// timeline. Workbench chat comments never count as flow state, and an
// instruction comment quoting the artifact format registers nothing.
func ReadFlowMarkers(contents []string) ([]string, []RequirementArtifact) {
	var gates []string
	var artifacts []RequirementArtifact
	for _, content := range contents {
		if !strings.Contains(content, "<!--") ||
			strings.Contains(content, "workbench:chat") ||
			strings.Contains(content, "analysis:session") ||
			strings.Contains(content, "analysis:decision") ||
			strings.Contains(content, "analysis:split-suggestions") {
			continue
		}
		for _, match := range markerGate.FindAllStringSubmatch(content, -1) {
			gate := match[1]
			if gate != "" && !containsString(gates, gate) {
				gates = append(gates, gate)
			}
		}
		if strings.Contains(content, "pipeline:instruction") {
			continue
		}
		for _, match := range markerArtifact.FindAllStringSubmatchIndex(content, -1) {
			step := content[match[2]:match[3]]
			artifact := RequirementArtifact{Step: step, Title: step}
			rest := content[match[0]:]
			if doc := markerDocLink.FindStringSubmatch(rest); doc != nil {
				artifact.Title = strings.TrimSpace(doc[1])
				if artifact.Title == "" {
					artifact.Title = step
				}
				artifact.DocID = doc[2]
			}
			if match[4] >= 0 {
				artifact.Kind = content[match[4]:match[5]]
			}
			artifacts = append(artifacts, artifact)
		}
	}
	return gates, artifacts
}

// SourceTrace is the parsed `## 来源追溯` section.
type SourceTrace struct {
	Present       bool
	Source        string
	Materials     []string
	Knowledge     []string
	MaterialRefs  []TraceRef
	KnowledgeRefs []TraceRef
	StageDocs     []string
	Feedback      string
	DirectInputBy string
	Note          string
}

// ParseSourceTrace reads the fixed provenance section off a requirement body.
func ParseSourceTrace(description string) SourceTrace {
	trace := SourceTrace{Present: false}
	normalized := strings.ReplaceAll(description, "\r\n", "\n")
	inSection := false
	for _, raw := range strings.Split(normalized, "\n") {
		line := strings.TrimSpace(raw)
		if !inSection {
			if line == SourceTraceHdr {
				inSection = true
				trace.Present = true
			}
			continue
		}
		if strings.HasPrefix(line, "## ") && line != SourceTraceHdr {
			break
		}
		if !strings.HasPrefix(line, "- ") && !strings.HasPrefix(line, "* ") {
			continue
		}
		body := strings.TrimSpace(line[2:])
		idx := strings.IndexAny(body, "：:")
		if idx < 0 {
			continue
		}
		key := strings.TrimSpace(body[:idx])
		separator := "："
		if body[idx] == ':' {
			separator = ":"
		}
		value := strings.TrimSpace(body[idx+len(separator):])
		if value == "" {
			continue
		}
		switch key {
		case "来源":
			trace.Source = value
		case "素材":
			trace.MaterialRefs = parseTraceRefsFor(value, traceRefKindMaterial)
			trace.Materials = traceRefIDs(trace.MaterialRefs)
		case "知识条目":
			trace.KnowledgeRefs = parseTraceRefsFor(value, traceRefKindKnowledge)
			trace.Knowledge = traceRefIDs(trace.KnowledgeRefs)
		case "阶段文档":
			trace.StageDocs = splitTraceList(value)
		case "外部反馈":
			trace.Feedback = value
		case "工程师直接输入":
			trace.DirectInputBy = value
		case "备注":
			trace.Note = value
		}
	}
	return trace
}

// SourceTraceInput is the structured content of a requirement's provenance section.
type SourceTraceInput struct {
	Source        string
	Materials     []string
	Knowledge     []string
	StageDocs     []string
	Feedback      string
	DirectInputBy string
	Note          string
}

func joinTraceValues(values []string) string {
	cleaned := make([]string, 0, len(values))
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			cleaned = append(cleaned, trimmed)
		}
	}
	return strings.Join(cleaned, "、")
}

// SourceTraceSection renders the fixed `## 来源追溯` Markdown block.
func SourceTraceSection(input SourceTraceInput) string {
	source := strings.TrimSpace(input.Source)
	if source == "" {
		source = "内部"
	}
	lines := []string{SourceTraceHdr, "", "- 来源：" + source}
	if value := joinTraceValues(input.Materials); value != "" {
		lines = append(lines, "- 素材："+value)
	}
	if value := joinTraceValues(input.Knowledge); value != "" {
		lines = append(lines, "- 知识条目："+value)
	}
	if value := joinTraceValues(input.StageDocs); value != "" {
		lines = append(lines, "- 阶段文档："+value)
	}
	if value := strings.TrimSpace(input.Feedback); value != "" {
		lines = append(lines, "- 外部反馈："+value)
	}
	if value := strings.TrimSpace(input.DirectInputBy); value != "" {
		lines = append(lines, "- 工程师直接输入："+value)
	}
	if value := strings.TrimSpace(input.Note); value != "" {
		lines = append(lines, "- 备注："+value)
	}
	return strings.Join(lines, "\n")
}

// WithSourceTrace appends (or replaces) the provenance section on a requirement body.
func WithSourceTrace(description string, input SourceTraceInput) string {
	body := strings.TrimSpace(strings.ReplaceAll(description, "\r\n", "\n"))
	lines := strings.Split(body, "\n")
	start := -1
	for i, line := range lines {
		if strings.TrimSpace(line) == SourceTraceHdr {
			start = i
			break
		}
	}
	if start >= 0 {
		end := len(lines)
		for i := start + 1; i < len(lines); i++ {
			if strings.HasPrefix(strings.TrimSpace(lines[i]), "## ") {
				end = i
				break
			}
		}
		combined := append(append([]string{}, lines[:start]...), lines[end:]...)
		body = strings.TrimSpace(strings.Join(combined, "\n"))
	}
	section := SourceTraceSection(input)
	if body == "" {
		return section
	}
	return body + "\n\n" + section
}

func traceRefIDs(refs []TraceRef) []string {
	ids := make([]string, 0, len(refs))
	seen := map[string]bool{}
	for _, ref := range refs {
		key := strings.ToUpper(ref.ID)
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		ids = append(ids, ref.ID)
	}
	return ids
}

func splitTraceList(value string) []string {
	parts := strings.FieldsFunc(value, func(r rune) bool {
		return r == '、' || r == ',' || r == '，'
	})
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
