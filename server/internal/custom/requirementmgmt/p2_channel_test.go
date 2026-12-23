package requirementmgmt

import "testing"

func TestDirectInputStartStatusFallsBackToWorkflowStartColumn(t *testing.T) {
	stationKeys := map[string]bool{StationAnalysis: true, StationDevelopment: true}
	hasStation := func(key string) bool { return stationKeys[key] }
	if got := DirectInputStartStatus(RequirementTypeStandard, hasStation, "todo"); got != StationAnalysis {
		t.Fatalf("standard start status = %q, want %q", got, StationAnalysis)
	}
	if got := DirectInputStartStatus(RequirementTypeLightweight, hasStation, "todo"); got != StationDevelopment {
		t.Fatalf("lightweight start status = %q, want %q", got, StationDevelopment)
	}

	defaultKeys := map[string]bool{"backlog": true, "todo": true, "in_progress": true}
	hasDefault := func(key string) bool { return defaultKeys[key] }
	if got := DirectInputStartStatus(RequirementTypeLightweight, hasDefault, "todo"); got != "todo" {
		t.Fatalf("lightweight start status on Default = %q, want todo", got)
	}
	if got := DirectInputStartStatus(RequirementTypeStandard, hasDefault, "todo"); got != "todo" {
		t.Fatalf("standard start status on Default = %q, want todo", got)
	}
	if got := DirectInputStartStatus(RequirementTypeLightweight, nil, "todo"); got != StationDevelopment {
		t.Fatalf("unlimited workflow start status = %q, want %q", got, StationDevelopment)
	}
}

func TestSelectChannelByTypeAndLabel(t *testing.T) {
	if got := SelectChannel(RequirementTypeLightweight, nil); got != ChannelLightweight {
		t.Fatalf("lightweight type channel = %q", got)
	}
	if got := SelectChannel(RequirementTypeStandard, []string{"轻量"}); got != ChannelLightweight {
		t.Fatalf("lightweight label channel = %q", got)
	}
	if got := SelectChannel(RequirementTypeStandard, []string{"需求"}); got != ChannelStandard {
		t.Fatalf("standard channel = %q", got)
	}
	if got := ChannelWorkflowName(ChannelLightweight); got != LightweightChannelWorkflowName {
		t.Fatalf("lightweight workflow name = %q", got)
	}
	if got := ChannelWorkflowName(ChannelStandard); got != StandardChannelWorkflowName {
		t.Fatalf("standard workflow name = %q", got)
	}
}

func TestLightweightSkipsG2G5AndMergesG3G4(t *testing.T) {
	if AnalysisGateAllowed(RequirementTypeLightweight, GateRange) {
		t.Fatal("lightweight must skip G2")
	}
	if AnalysisGateAllowed(RequirementTypeLightweight, GatePRD) || AnalysisGateAllowed(RequirementTypeLightweight, GateContract) {
		t.Fatal("lightweight must skip standalone G3/G5")
	}
	if !AnalysisGateAllowed(RequirementTypeLightweight, GateDesign) {
		t.Fatal("lightweight allows merged G3/G4 on gate_4")
	}
	if got := ChannelGateProblems(RequirementTypeLightweight, GateDesign, nil); len(got) != 0 {
		t.Fatalf("merged lightweight gate problems = %v", got)
	}
	if got := ChannelGateProblems(RequirementTypeLightweight, GateContract, nil); len(got) == 0 {
		t.Fatal("lightweight must reject G5")
	}
	if got := ChannelGateProblems(RequirementTypeStandard, GateDesign, nil); len(got) == 0 {
		t.Fatal("standard G4 still requires earlier gates")
	}
}

func TestLightweightArtifactProblemsUseMergedDesignDoc(t *testing.T) {
	artifacts := []RequirementArtifact{{Kind: "prd", DocID: "doc-design", Title: "轻量设计稿"}}
	if got := GateArtifactProblemsForType(RequirementTypeLightweight, GateDesign, artifacts, false); len(got) != 0 {
		t.Fatalf("merged design artifact problems = %v", got)
	}
	if got := GateArtifactProblemsForType(RequirementTypeLightweight, GateDesign, nil, false); len(got) == 0 {
		t.Fatal("merged design artifact missing must fail")
	}
}

func TestLightweightDesignProblemsCheckMergedSections(t *testing.T) {
	content := `## REQ-001 列表导出
- 验收标准：
  - GWT-001：Given 已选择审批状态 When 点击导出 Then 仅导出已审批订单
- 关键状态：
  - 正常：按筛选条件导出
  - 空状态：无匹配数据时提示空列表
  - 加载中：导出按钮禁用并展示加载态
  - 异常：接口失败展示错误提示
  - 边界：分页超过上限时提示
- 契约字段：
  - 导出范围 | 下拉选择 | 必填；选项：全部、已审批
`
	if got := LightweightDesignProblems(content); len(got) != 0 {
		t.Fatalf("valid lightweight design problems = %v", got)
	}
	if got := LightweightDesignProblems("## REQ-001 列表导出\n- 验收标准：无"); len(got) == 0 {
		t.Fatal("incomplete lightweight design must fail")
	}
	if template := LightweightDesignTemplate(); len(template) == 0 {
		t.Fatal("lightweight design template must not be empty")
	}
}

func TestPlanGateSyncStandardAndLightweight(t *testing.T) {
	root := GateSyncNode{ID: "root", Level: LevelEpic}
	children := []GateSyncNode{
		{ID: "l1", Level: LevelFeatureStory},
		{ID: "l2", Level: LevelTask},
	}
	plan := PlanGateSync(RequirementTypeStandard, GatePRD, root, children)
	if len(plan) != 2 || plan[0].ID != "root" || plan[0].Status != GatePRD || plan[1].ID != "l1" || plan[1].Status != GatePRD {
		t.Fatalf("standard G3 plan = %#v", plan)
	}
	plan = PlanGateSync(RequirementTypeStandard, GateContract, root, children)
	if len(plan) != 2 || plan[0].Status != GateContract || plan[1].Status != "station_6" {
		t.Fatalf("standard G5 plan = %#v, want root gate_5 and L1 station_6", plan)
	}
	if got := PlanGateSync(RequirementTypeStandard, GateGranularity, root, children); len(got) != 0 {
		t.Fatalf("dev gate plan = %#v, want none", got)
	}
	if got := PlanGateSync(RequirementTypeLightweight, GateContract, root, children); len(got) != 0 {
		t.Fatalf("lightweight G5 plan = %#v, want none", got)
	}
	plan = PlanGateSync(RequirementTypeLightweight, GateDesign, root, children)
	if len(plan) != 2 || plan[0].Status != "station_7" || plan[1].Status != "station_7" {
		t.Fatalf("lightweight merged confirmation plan = %#v", plan)
	}
}
