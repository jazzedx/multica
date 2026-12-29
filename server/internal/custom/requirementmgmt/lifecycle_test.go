package requirementmgmt

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
)

func TestRequirementStagesAndLifecycle(t *testing.T) {
	if got := ProgressDenominator(RequirementTypeLightweight, StartPhaseDevelopment); got != 3 {
		t.Fatalf("lightweight denominator = %d, want 3", got)
	}
	if got := ProgressDenominator(RequirementTypeStandard, StartPhaseResearch); got != 5 {
		t.Fatalf("standard denominator = %d, want 5", got)
	}
	stages := RequirementStages(RequirementTypeLightweight, StartPhaseDevelopment)
	if stages[0].Applicable || stages[0].DisplayNote != "不适用" || stages[1].Applicable {
		t.Fatalf("lightweight front stages = %+v, want not applicable", stages[:2])
	}

	base := LifecycleInput{RequirementType: RequirementTypeStandard, StartPhase: StartPhaseResearch}
	check := func(name string, input LifecycleInput, want string) {
		t.Helper()
		if got := RequirementLifecycle(input).State; got != want {
			t.Errorf("%s lifecycle = %q, want %q", name, got, want)
		}
	}
	candidate := base
	candidate.StatusKey = "backlog"
	check("candidate", candidate, LifecycleCandidate)

	analyzing := base
	analyzing.StatusKey = "station_3"
	check("analyzing", analyzing, LifecycleAnalyzing)

	ready := base
	ready.StatusKey = "gate_5"
	ready.HasGateEvidence = true
	ready.ApprovedGates = []string{GateContract}
	ready.Artifacts = []RequirementArtifact{{Kind: "prd"}, {Kind: "ued"}, {Kind: "contract"}}
	check("ready", ready, LifecycleReadyForDev)

	inDev := base
	inDev.StatusKey = "station_6"
	inDev.HasGateEvidence = true
	inDev.ApprovedGates = []string{GateContract}
	check("in dev", inDev, LifecycleInDev)

	// A dragged dev status without gate_5 evidence stays 分析中.
	dragged := base
	dragged.StatusKey = "station_7"
	dragged.HasGateEvidence = true
	check("dragged", dragged, LifecycleAnalyzing)

	released := base
	released.StatusKey = "released"
	check("released", released, LifecycleReleased)

	archived := base
	archived.StatusKey = "archived"
	check("archived", archived, LifecycleRetroDone)

	cancelled := base
	cancelled.StatusKey = "cancelled"
	check("cancelled", cancelled, LifecycleTerminated)

	blocked := base
	blocked.StatusKey = "blocked"
	blocked.Status = "阻塞"
	if view := RequirementLifecycle(blocked); view.State != LifecycleCandidate || !view.Blocked {
		t.Fatalf("blocked view = %+v, want candidate with blocked marker", view)
	}

	light := LifecycleInput{StatusKey: "station_6", RequirementType: RequirementTypeLightweight, StartPhase: StartPhaseDevelopment}
	view := RequirementLifecycle(light)
	if view.State != LifecycleInDev {
		t.Fatalf("lightweight lifecycle = %q, want in_dev", view.State)
	}
	if slices := SlicesOf(RequirementTypeLightweight, view); !reflect.DeepEqual(slices, []string{SliceDev}) {
		t.Fatalf("lightweight slices = %v, want [dev]", slices)
	}
	if OriginOf(RequirementTypeLightweight, view, true) != OriginDirectInput {
		t.Fatal("lightweight direct input origin should be direct_input")
	}
}

func TestAnalysisGateAndPRDRules(t *testing.T) {
	if problems := AnalysisGateProblems(GatePRD, nil); len(problems) != 1 {
		t.Fatalf("G3 without G2 problems = %v, want one", problems)
	}
	if problems := AnalysisGateProblems(GateDesign, []string{GateRange, GatePRD}); len(problems) != 0 {
		t.Fatalf("G4 after G2/G3 problems = %v, want none", problems)
	}
	if problems := PRDApprovalProblems(""); !reflect.DeepEqual(problems, []string{"PRD 还没有 REQ 规则条目"}) {
		t.Fatalf("empty PRD problems = %v", problems)
	}
	prd := "### REQ-001 导出报表\n\n**验收标准**：\n- 导出结果与筛选条件一致\n\n### REQ-002 权限校验\n"
	if problems := PRDApprovalProblems(prd); !reflect.DeepEqual(problems, []string{"REQ-002 缺少可验证验收标准"}) {
		t.Fatalf("PRD problems = %v", problems)
	}
	artifacts := []RequirementArtifact{{Kind: "prd"}, {Kind: "ued"}}
	if problems := GateArtifactProblems(GateContract, artifacts, false); len(problems) != 1 {
		t.Fatalf("G5 without contract problems = %v, want one", problems)
	}
	if problems := GateArtifactProblems(GateContract, append(artifacts, RequirementArtifact{Kind: "contract"}), true); len(problems) != 1 {
		t.Fatalf("G5 architecture change problems = %v, want one", problems)
	}
}

func TestDevGateRules(t *testing.T) {
	light := RequirementTypeLightweight
	standard := RequirementTypeStandard

	if problems := DevGateProblems(GateGranularity, light, nil); len(problems) != 0 {
		t.Fatalf("lightweight G6 without G5 problems = %v, want none", problems)
	}
	if problems := DevGateProblems(GateGranularity, standard, nil); len(problems) != 1 {
		t.Fatalf("standard G6 without G5 problems = %v, want one", problems)
	}
	if problems := DevGateProblems(GateGranularity, standard, []string{GateContract}); len(problems) != 0 {
		t.Fatalf("standard G6 after G5 problems = %v, want none", problems)
	}
	if problems := DevGateProblems(GateTestReady, light, []string{GateGranularity}); len(problems) != 0 {
		t.Fatalf("lightweight G7 after G6 problems = %v, want none", problems)
	}
	if problems := DevGateProblems(GateAcceptance, light, []string{GateGranularity}); len(problems) != 1 {
		t.Fatalf("lightweight G8 after G6 only problems = %v, want one", problems)
	}
	if problems := DevGateProblems(GateRelease, light, []string{GateGranularity, GateTestReady, GateAcceptance}); len(problems) != 0 {
		t.Fatalf("lightweight G9 after G6-G8 problems = %v, want none", problems)
	}
	if problems := DevGateProblems("gate_unknown", light, nil); len(problems) != 1 {
		t.Fatalf("unknown dev gate problems = %v, want one", problems)
	}
	if !IsDevGate(GateGranularity) || IsDevGate(GateContract) {
		t.Fatal("dev gate classification mismatch")
	}

	lightReleased := LifecycleInput{StatusKey: "released", RequirementType: RequirementTypeLightweight, StartPhase: StartPhaseDevelopment}
	if state := RequirementLifecycle(lightReleased).State; state != LifecycleReleased {
		t.Fatalf("lightweight released lifecycle = %q, want released", state)
	}
	lightArchived := LifecycleInput{StatusKey: "archived", RequirementType: RequirementTypeLightweight, StartPhase: StartPhaseDevelopment}
	if state := RequirementLifecycle(lightArchived).State; state != LifecycleRetroDone {
		t.Fatalf("lightweight archived lifecycle = %q, want retro_done", state)
	}
}

func TestReadFlowMarkers(t *testing.T) {
	contents := []string{
		"<!-- pipeline:gate gate=gate_2 -->",
		"/note\n<!-- pipeline:gate gate=gate_3 -->",
		"<!-- workbench:chat role=user -->\n<!-- pipeline:gate gate=gate_5 -->",
		"<!-- pipeline:instruction -->\n<!-- pipeline:artifact stage=station_3 kind=prd -->\nPRD：[x](mention://doc/doc-x)",
		"<!-- pipeline:artifact stage=station_3 kind=prd -->\nPRD：[导出 PRD](mention://doc/doc-123)",
		"<!-- pipeline:artifact stage=station_4 kind=ued -->\nUED：[交互](mention://doc/doc-456)",
	}
	gates, artifacts := ReadFlowMarkers(contents)
	if !reflect.DeepEqual(gates, []string{"gate_2", "gate_3"}) {
		t.Fatalf("gates = %v, want gate_2 + gate_3", gates)
	}
	if len(artifacts) != 2 {
		t.Fatalf("artifacts = %+v, want 2 (instruction example ignored)", artifacts)
	}
	if artifacts[0].DocID != "doc-123" || artifacts[0].Title != "导出 PRD" || artifacts[0].Kind != "prd" {
		t.Fatalf("first artifact = %+v", artifacts[0])
	}
}

func TestSourceTraceRoundTrip(t *testing.T) {
	description := WithSourceTrace("背景说明", SourceTraceInput{
		Source:        "客户",
		Materials:     []string{"MAT-001", "MAT-002"},
		Knowledge:     []string{"BP-001", "OQ-003"},
		StageDocs:     []string{"PRD - MULT-1"},
		Feedback:      "客户访谈",
		DirectInputBy: "alice",
	})
	trace := ParseSourceTrace(description)
	if !trace.Present || trace.Source != "客户" || len(trace.Materials) != 2 || trace.Knowledge[1] != "OQ-003" {
		t.Fatalf("parsed trace = %+v", trace)
	}
	if trace.DirectInputBy != "alice" || trace.Feedback != "客户访谈" {
		t.Fatalf("parsed trace fields = %+v", trace)
	}
	replaced := WithSourceTrace(description, SourceTraceInput{Source: "内部", DirectInputBy: "bob"})
	if ParseSourceTrace(replaced).DirectInputBy != "bob" || ParseSourceTrace(replaced).Source != "内部" {
		t.Fatalf("replaced trace = %+v", ParseSourceTrace(replaced))
	}
}

func TestRequirementPropertyBackfill(t *testing.T) {
	typeDef := propertyDefinition{ID: "type", Options: []propertyOption{
		{ID: OptionRequirementTypeStandard, Name: RequirementTypeStandard},
		{ID: OptionRequirementTypeLightweight, Name: RequirementTypeLightweight},
	}}
	phaseDef := propertyDefinition{ID: "phase", Options: []propertyOption{
		{ID: OptionStartPhaseResearch, Name: StartPhaseResearch},
		{ID: OptionStartPhaseAnalysis, Name: StartPhaseAnalysis},
		{ID: OptionStartPhaseDevelopment, Name: StartPhaseDevelopment},
	}}
	raw := func(value string) json.RawMessage {
		encoded, _ := json.Marshal(value)
		return encoded
	}

	// Existing standard with a phase stored is untouched.
	existing := map[string]json.RawMessage{"type": raw(OptionRequirementTypeStandard), "phase": raw(OptionStartPhaseDevelopment)}
	if changes := requirementPropertyBackfill(existing, typeDef, phaseDef); len(changes) != 0 {
		t.Fatalf("complete row changes = %v, want none", changes)
	}

	// An unbackfilled row gets 标准 + 调研.
	if changes := requirementPropertyBackfill(map[string]json.RawMessage{}, typeDef, phaseDef); changes["type"] != OptionRequirementTypeStandard || changes["phase"] != OptionStartPhaseResearch {
		t.Fatalf("empty row changes = %v, want standard + research", changes)
	}

	// A lightweight row missing 起始阶段 gets 研发, not 调研.
	light := map[string]json.RawMessage{"type": raw(OptionRequirementTypeLightweight)}
	if changes := requirementPropertyBackfill(light, typeDef, phaseDef); changes["phase"] != OptionStartPhaseDevelopment {
		t.Fatalf("lightweight changes = %v, want development start", changes)
	}
	if _, changed := requirementPropertyBackfill(light, typeDef, phaseDef)["type"]; changed {
		t.Fatal("existing 需求类型 must not be overwritten")
	}
}

func TestParseSourceTraceNormalizesMentionAndAnchoredRefs(t *testing.T) {
	description := "需求正文\n\n## 来源追溯\n\n- 来源：内部\n" +
		"- 素材：MAT-003（[MAT-003 互联网调研：AI 原生研发全链路与 FDE 控制台对标](mention://doc/86aa9464-7527-42bc-8c3a-5f183f7eea89)）、mat-004#p-12、MAT-004\n" +
		"- 知识条目：[BR-001 退货规则](mention://doc/doc-br) 说明、oq-002\n"
	trace := ParseSourceTrace(description)
	if !trace.Present {
		t.Fatal("source trace section was not parsed")
	}
	if len(trace.Materials) != 2 || trace.Materials[0] != "MAT-003" || trace.Materials[1] != "MAT-004" {
		t.Fatalf("materials = %v, want [MAT-003 MAT-004]", trace.Materials)
	}
	if len(trace.MaterialRefs) != 3 {
		t.Fatalf("material refs = %+v, want 3 items", trace.MaterialRefs)
	}
	first := trace.MaterialRefs[0]
	if first.ID != "MAT-003" || first.DocID != "86aa9464-7527-42bc-8c3a-5f183f7eea89" || !strings.Contains(first.Label, "MAT-003 互联网调研") {
		t.Fatalf("first material ref = %+v", first)
	}
	if trace.MaterialRefs[1].ID != "MAT-004" || trace.MaterialRefs[1].Label != "mat-004#p-12" {
		t.Fatalf("second material ref = %+v", trace.MaterialRefs[1])
	}
	if len(trace.Knowledge) != 2 || trace.Knowledge[0] != "BR-001" || trace.Knowledge[1] != "OQ-002" {
		t.Fatalf("knowledge = %v, want [BR-001 OQ-002]", trace.Knowledge)
	}
	if trace.KnowledgeRefs[0].DocID != "doc-br" {
		t.Fatalf("knowledge doc id = %q, want doc-br", trace.KnowledgeRefs[0].DocID)
	}
}

func TestParseTraceRefsMixedFormats(t *testing.T) {
	cases := []struct {
		name  string
		value string
		want  []TraceRef
	}{
		{
			name:  "bare and section anchor",
			value: "MAT-003、mat-004#p-12",
			want: []TraceRef{
				{ID: "MAT-003", Label: "MAT-003"},
				{ID: "MAT-004", Label: "mat-004#p-12"},
			},
		},
		{
			name:  "mention link with id label",
			value: "[MAT-003 互联网调研](mention://doc/doc-3)",
			want: []TraceRef{
				{ID: "MAT-003", Label: "[MAT-003 互联网调研](mention://doc/doc-3)", DocID: "doc-3"},
			},
		},
		{
			name:  "legacy free text keeps mention doc id",
			value: "访谈纪要（[原文](mention://doc/doc-old)）",
			want: []TraceRef{
				{ID: "访谈纪要（[原文](mention://doc/doc-old)）", Label: "访谈纪要（[原文](mention://doc/doc-old)）", DocID: "doc-old"},
			},
		},
		{
			name:  "duplicate item collapsed",
			value: "MAT-005、MAT-005",
			want: []TraceRef{
				{ID: "MAT-005", Label: "MAT-005"},
			},
		},
	}
	for _, tc := range cases {
		got := ParseTraceRefs(tc.value)
		if !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: refs = %+v, want %+v", tc.name, got, tc.want)
		}
	}
}

func TestSourceTraceIDsMatchKnowledgebaseTrace(t *testing.T) {
	description := "## 来源追溯\n\n- 来源：内部\n" +
		"- 素材：MAT-003（[MAT-003 调研](mention://doc/doc-3)）、mat-004#p-12\n" +
		"- 知识条目：[BR-001 规则](mention://doc/doc-br)、oq-002\n"
	mgmt := ParseSourceTrace(description)
	kb := knowledgebase.ParseRequirementTrace(description)
	if !reflect.DeepEqual(mgmt.Materials, kb.MaterialIDs) {
		t.Fatalf("material ids differ: mgmt=%v kb=%v", mgmt.Materials, kb.MaterialIDs)
	}
	if !reflect.DeepEqual(mgmt.Knowledge, kb.KnowledgeIDs) {
		t.Fatalf("knowledge ids differ: mgmt=%v kb=%v", mgmt.Knowledge, kb.KnowledgeIDs)
	}
}

func TestSplitSuggestionsMarkerIsNotFlowState(t *testing.T) {
	marker := "/note\n<!-- analysis:split-suggestions requirement=REQ-0241 version=1 sourceTask=t1 -->\n" +
		`{"splitSuggestions":[],"splitProblems":["- 范围：伪造范围"]}`
	gates, artifacts := ReadFlowMarkers([]string{marker})
	if len(gates) != 0 || len(artifacts) != 0 {
		t.Fatalf("flow markers read split suggestions comment: gates=%v artifacts=%v", gates, artifacts)
	}
	decision := ParseAnalysisDecision("", []string{marker})
	if decision.ScopeRecorded || len(decision.Scope) != 0 {
		t.Fatalf("decision parsed split suggestions comment: %+v", decision)
	}
}
