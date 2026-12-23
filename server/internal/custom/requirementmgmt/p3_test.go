package requirementmgmt

import (
	"strings"
	"testing"
	"time"
)

func TestRouteChannelFourSignalsAndFallbacks(t *testing.T) {
	ai := AvailableAIStatus()
	truth, falsy := true, false
	heavyCases := []struct {
		name    string
		signals ChannelSignals
		want    string
	}{
		{"multi-role", ChannelSignals{ImpactScope: "multi_role", AffectsDataModelOrContract: &falsy, NeedsUED: &falsy, RiskLevel: "low"}, "多角色"},
		{"multi-module", ChannelSignals{ImpactScope: "multi_module", AffectsDataModelOrContract: &falsy, NeedsUED: &falsy, RiskLevel: "low"}, "多模块"},
		{"contract", ChannelSignals{ImpactScope: "single_role", AffectsDataModelOrContract: &truth, NeedsUED: &falsy, RiskLevel: "low"}, "契约"},
		{"ued", ChannelSignals{ImpactScope: "single_role", AffectsDataModelOrContract: &falsy, NeedsUED: &truth, RiskLevel: "low"}, "UED"},
		{"high-risk", ChannelSignals{ImpactScope: "single_role", AffectsDataModelOrContract: &falsy, NeedsUED: &falsy, RiskLevel: "high"}, "风险"},
	}
	for _, tc := range heavyCases {
		decision := RouteChannel(tc.signals, ai)
		if decision.Channel != ChannelStandard || !decision.Available || decision.Degraded {
			t.Fatalf("%s: decision = %#v, want standard available", tc.name, decision)
		}
		if !strings.Contains(strings.Join(decision.Reasons, "|"), tc.want) {
			t.Fatalf("%s: reasons = %v, want %q", tc.name, decision.Reasons, tc.want)
		}
	}

	light := RouteChannel(ChannelSignals{
		ImpactScope:                "single_role",
		AffectsDataModelOrContract: &falsy,
		NeedsUED:                   &falsy,
		RiskLevel:                  "low",
	}, ai)
	if light.Channel != ChannelLightweight || light.Confidence != ConfidenceHigh {
		t.Fatalf("all-low decision = %#v, want lightweight high confidence", light)
	}

	uncertain := RouteChannel(ChannelSignals{
		ImpactScope: "unknown",
		RiskLevel:   "unknown",
	}, ai)
	if uncertain.Channel != ChannelStandard || !uncertain.Uncertain || uncertain.SuggestedChannel != ChannelLightweight {
		t.Fatalf("uncertain decision = %#v, want standard with lightweight suggestion", uncertain)
	}

	degraded := RouteChannel(ChannelSignals{}, DegradedAIStatus(AIReasonUnconfigured, false))
	if degraded.Available || !degraded.Degraded || degraded.Channel != "" || len(degraded.Reasons) != 0 {
		t.Fatalf("degraded decision = %#v, want no channel conclusion", degraded)
	}
}

func TestApplyChannelOverrideOnce(t *testing.T) {
	decision := RouteChannel(ChannelSignals{
		ImpactScope:                "single_role",
		AffectsDataModelOrContract: &[]bool{false}[0],
		NeedsUED:                   &[]bool{false}[0],
		RiskLevel:                  "low",
	}, AvailableAIStatus())
	overridden, problems := ApplyChannelOverride(decision, ChannelStandard, "XHB")
	if len(problems) != 0 || overridden.Channel != ChannelStandard || !overridden.Overridden {
		t.Fatalf("override = %#v problems=%v", overridden, problems)
	}
	if overridden.OriginalChannel != ChannelLightweight {
		t.Fatalf("original channel = %q, want lightweight kept for audit", overridden.OriginalChannel)
	}
	if _, again := ApplyChannelOverride(overridden, ChannelLightweight, "XHB"); len(again) == 0 {
		t.Fatal("second override must be rejected")
	}
}

func TestExtractChannelSignalsFromNaturalLanguage(t *testing.T) {
	light := ExtractChannelSignals("轻量小改动：内部工具给运营单个角色增加一个导出按钮")
	decision := RouteChannel(light, AvailableAIStatus())
	if decision.Channel != ChannelLightweight {
		t.Fatalf("lightweight text decision = %#v", decision)
	}
	heavy := ExtractChannelSignals("需要客户和运营多角色使用，涉及数据模型和外部接口，还要 UED 设计稿，属于高风险管理")
	decision = RouteChannel(heavy, AvailableAIStatus())
	if decision.Channel != ChannelStandard {
		t.Fatalf("heavy text decision = %#v", decision)
	}
	if !strings.Contains(strings.Join(decision.Reasons, "|"), "UED") {
		t.Fatalf("heavy reasons = %v", decision.Reasons)
	}
	uncertain := ExtractChannelSignals("可能需要改接口，尚不清楚是否影响其他系统")
	decision = RouteChannel(uncertain, AvailableAIStatus())
	if decision.Channel != ChannelStandard || !decision.Uncertain || decision.SuggestedChannel != ChannelLightweight {
		t.Fatalf("uncertain text decision = %#v", decision)
	}
}

func TestGenerateIntakeDraftMarksMissingAsPending(t *testing.T) {
	text := strings.Join([]string{
		"标题：导出审批订单",
		"目标：让运营快速导出已审批订单",
		"范围：支持按状态筛选并导出",
		"排除项：不做定时导出",
		"成功标准：导出耗时小于 2 秒",
		"来源：客户",
		"性能效率：导出响应 1 秒内",
		"安全性：仅管理员可导出",
		"GWT-001：Given 已选择审批状态 When 点击导出 Then 仅导出已审批订单",
		"正常：展示筛选结果",
		"空状态：提示无可导出数据",
		"加载中：按钮展示加载态",
		"异常：提示接口失败",
		"边界：超过一万条时提示分批",
	}, "\n")
	input := IntakeInput{
		Text:      text,
		Projects:  []IntakeProject{{ID: "proj-1", Title: "订单中心"}, {ID: "proj-2", Title: "客户档案"}},
		Source:    "",
		Materials: []string{"MAT-001"},
	}
	result := GenerateIntakeDraft(input, AvailableAIStatus())
	if !result.Available || result.Degraded {
		t.Fatalf("draft result = %#v, want available", result)
	}
	if result.Channel == "" || result.ChannelDecision.Channel != result.Channel {
		t.Fatalf("channel missing: %#v", result.ChannelDecision)
	}
	if result.L0.Title.Value != "导出审批订单" || result.L0.Scope.Value != "支持按状态筛选并导出" {
		t.Fatalf("l0 = %#v", result.L0)
	}
	if result.L0.Exclusions.Pending || result.L0.SuccessMetrics.Pending {
		t.Fatalf("labelled fields must not be pending: %#v", result.L0)
	}
	missingNFR := 0
	for _, nfr := range result.L0.NFRs {
		if nfr.Name == NFRPerformanceEfficiency && nfr.Pending {
			t.Fatalf("mentioned NFR should be filled: %#v", nfr)
		}
		if nfr.Pending {
			if nfr.Value != PendingMark {
				t.Fatalf("pending NFR must carry %q, got %#v", PendingMark, nfr)
			}
			missingNFR++
		}
	}
	if missingNFR == 0 {
		t.Fatalf("unspecified NFRs must be marked %q: %#v", PendingMark, result.L0.NFRs)
	}
	if len(result.Story.Acceptance) == 0 || result.Story.Acceptance[0].ID != "GWT-001" {
		t.Fatalf("story acceptance = %#v", result.Story.Acceptance)
	}
	if result.Story.Acceptance[0].Then.Pending || result.Story.Acceptance[0].Then.Value != "仅导出已审批订单" {
		t.Fatalf("GWT then = %#v", result.Story.Acceptance[0])
	}
	if result.Source != "客户" || len(result.Labels) != 2 || result.Labels[0] != "需求" || result.Labels[1] != "来源:客户" {
		t.Fatalf("source/labels = %q %v", result.Source, result.Labels)
	}
	if result.L0.Provenance.Pending || !strings.Contains(result.L0.Provenance.Value, "MAT-001") {
		t.Fatalf("provenance = %#v", result.L0.Provenance)
	}

	unmatched := GenerateIntakeDraft(IntakeInput{Text: "标题：孤立页面\n范围：仅页面入口"}, AvailableAIStatus())
	if !unmatched.ProjectPending || unmatched.ProjectID != PendingMark {
		t.Fatalf("missing project must be pending: %#v", unmatched)
	}
	for _, pending := range []string{"项目", "L0 目标", "L0 排除项"} {
		if !containsString(unmatched.Pending, pending) {
			t.Fatalf("pending list %v missing %q", unmatched.Pending, pending)
		}
	}
	if unmatched.Source != PendingMark {
		t.Fatalf("source = %q, want 待确认", unmatched.Source)
	}

	degraded := GenerateIntakeDraft(input, DegradedAIStatus(AIReasonUnconfigured, false))
	if degraded.Available || !degraded.Degraded || degraded.L0.Title.Value != "" || degraded.Channel != "" || len(degraded.Pending) != 0 {
		t.Fatalf("degraded draft must carry no fabricated content: %#v", degraded)
	}
	if degraded.ChannelDecision.Channel != "" {
		t.Fatalf("degraded channel decision = %#v", degraded.ChannelDecision)
	}
}

func TestApplyIntakeClarificationFillsOnlyTargetedField(t *testing.T) {
	result := GenerateIntakeDraft(IntakeInput{
		Text:     "标题：孤立页面\n范围：仅页面入口",
		Projects: []IntakeProject{{ID: "proj-1", Title: "订单中心"}},
	}, AvailableAIStatus())
	if !result.ProjectPending {
		t.Fatal("fixture must start with a pending project")
	}
	updated, problems := ApplyIntakeClarification(result, IntakeClarification{Field: "project", Value: "proj-1"})
	if len(problems) != 0 || updated.ProjectPending || updated.ProjectID != "proj-1" {
		t.Fatalf("project clarification = %#v problems=%v", updated, problems)
	}
	if containsString(updated.Pending, "项目") {
		t.Fatalf("pending list still has project: %v", updated.Pending)
	}
	if !updated.L0.Goal.Pending {
		t.Fatal("unrelated pending field must stay pending")
	}
	updated, problems = ApplyIntakeClarification(updated, IntakeClarification{Field: "nfr:易用性", Value: "三步内完成"})
	if len(problems) != 0 {
		t.Fatalf("nfr clarification problems=%v", problems)
	}
	for _, nfr := range updated.L0.NFRs {
		if nfr.Name == NFRUsability && (nfr.Pending || nfr.Value != "三步内完成") {
			t.Fatalf("nfr not updated: %#v", nfr)
		}
	}
	if _, problems := ApplyIntakeClarification(result, IntakeClarification{Field: "unknown", Value: "x"}); len(problems) == 0 {
		t.Fatal("unknown field must be rejected")
	}
	if _, problems := ApplyIntakeClarification(result, IntakeClarification{Field: "title", Value: "   "}); len(problems) == 0 {
		t.Fatal("blank value must be rejected")
	}
	if _, problems := ApplyIntakeClarification(GenerateIntakeDraft(IntakeInput{}, DegradedAIStatus(AIReasonUnavailable, true)), IntakeClarification{Field: "title", Value: "x"}); len(problems) == 0 {
		t.Fatal("degraded draft must reject clarification")
	}
	questions := IntakeClarificationQuestions(result)
	if len(questions) == 0 {
		t.Fatal("pending draft must produce clarification questions")
	}
}

const g2Description = `## 来源追溯
- 来源：客户
- 素材：MAT-001

- 范围：支持按状态筛选并导出
- 排除项：不做定时导出

## 拆分
- INVEST 检查：结果满足
- NFR 六项：功能性、性能效率、兼容性、易用性、可靠性、信息安全性
- 受影响质量属性：性能效率
`

func TestGatePrecheckG2ReportsPassAndClarificationRefresh(t *testing.T) {
	input := GatePrecheckInput{
		RequirementType: RequirementTypeStandard,
		GateID:          GateRange,
		Description:     g2Description,
		Children:        []PrecheckChild{{ID: "c1", Title: "导出筛选", Level: LevelFeatureStory}},
		MaterialIDs:     []string{"MAT-001"},
	}
	report := BuildGatePrecheck(input, AvailableAIStatus())
	if !report.Available || report.Conclusion != PrecheckConclusionPass {
		t.Fatalf("valid G2 report = %#v", report)
	}
	if report.Missing != 0 || len(report.SignoffItems) != 0 {
		t.Fatalf("pass report should have no signoff items: %#v", report)
	}
	if report.Passed == 0 || len(report.Items) == 0 {
		t.Fatalf("pass report should expose checklist items: %#v", report)
	}

	broken := input
	broken.Description = strings.Replace(g2Description, "- 范围：支持按状态筛选并导出", "", 1)
	brokenReport := BuildGatePrecheck(broken, AvailableAIStatus())
	if brokenReport.Conclusion != PrecheckConclusionBlocked || brokenReport.Missing == 0 {
		t.Fatalf("missing scope report = %#v", brokenReport)
	}
	for _, item := range brokenReport.SignoffItems {
		if item.Status == PrecheckPass || !item.RequiresConfirmation {
			t.Fatalf("signoff item must be an exception: %#v", item)
		}
	}
	if prompts := GateClarificationPrompts(brokenReport); len(prompts) == 0 {
		t.Fatal("blocked report must produce clarification prompts")
	}
	refreshed, problems := ApplyGateClarification(broken, GateClarificationRequest{Field: "scope", Value: "支持按状态筛选并导出"})
	if len(problems) != 0 {
		t.Fatalf("clarification problems = %v", problems)
	}
	refreshedReport := BuildGatePrecheck(refreshed, AvailableAIStatus())
	if refreshedReport.Conclusion != PrecheckConclusionPass {
		t.Fatalf("clarification should refresh precheck to pass: %#v", refreshedReport)
	}
}

func TestGatePrecheckG3EvidenceAndDegradedState(t *testing.T) {
	prd := "### REQ-001 登录\n- 验收标准：输入正确验证码可登录\n"
	input := GatePrecheckInput{
		RequirementType: RequirementTypeStandard,
		GateID:          GatePRD,
		ApprovedGates:   []string{GateRange},
		PRDContent:      prd,
		PRDDocID:        "doc-prd-1",
		Artifacts:       []RequirementArtifact{{Kind: "prd", DocID: "doc-prd-1", Title: "PRD"}},
	}
	report := BuildGatePrecheck(input, AvailableAIStatus())
	if report.Conclusion != PrecheckConclusionPass {
		t.Fatalf("valid G3 report = %#v", report)
	}
	if len(report.Evidence) == 0 || report.Evidence[0].Link != "mention://doc/doc-prd-1" {
		t.Fatalf("evidence links = %#v", report.Evidence)
	}
	for _, item := range report.Items {
		if len(item.Evidence) == 0 {
			t.Fatalf("item %s missing evidence links", item.ID)
		}
	}

	missing := BuildGatePrecheck(GatePrecheckInput{RequirementType: RequirementTypeStandard, GateID: GatePRD}, AvailableAIStatus())
	if missing.Conclusion != PrecheckConclusionBlocked || missing.Missing == 0 {
		t.Fatalf("missing G3 report = %#v", missing)
	}
	for _, item := range missing.SignoffItems {
		if item.Status != PrecheckMissing && item.Status != PrecheckRisk && item.Status != PrecheckDisputed {
			t.Fatalf("unexpected signoff item: %#v", item)
		}
	}

	withRisk := BuildGatePrecheck(GatePrecheckInput{
		RequirementType: RequirementTypeStandard,
		GateID:          GatePRD,
		ApprovedGates:   []string{GateRange},
		PRDContent:      prd,
		Artifacts:       []RequirementArtifact{{Kind: "prd", DocID: "doc-prd-1", Title: "PRD"}},
		Disputed:        []string{"验收标准口径有争议"},
		Risks:           []string{"上游文档已修订需复核"},
	}, AvailableAIStatus())
	if withRisk.Conclusion != PrecheckConclusionAttention || withRisk.Risks == 0 || withRisk.Disputed == 0 {
		t.Fatalf("risk report = %#v", withRisk)
	}
	for _, item := range withRisk.SignoffItems {
		if item.Status == PrecheckPass {
			t.Fatalf("passing item must not appear in signoff list: %#v", item)
		}
	}

	degraded := BuildGatePrecheck(input, DegradedAIStatus(AIReasonTimeout, true))
	if degraded.Available || !degraded.Degraded || degraded.Conclusion != "" || len(degraded.Items) != 0 || len(degraded.SignoffItems) != 0 {
		t.Fatalf("degraded precheck must not fabricate a conclusion: %#v", degraded)
	}
	if !degraded.Retryable {
		t.Fatal("timeout degraded state should be retryable")
	}
}

func TestGatePrecheckLightweightMergedDesignAndG8GWT(t *testing.T) {
	merged := `## REQ-001 列表导出
- 验收标准：
  - GWT-001：Given 已选择审批状态 When 点击导出 Then 仅导出已审批订单
- 关键状态：
  - 正常：按筛选条件导出
  - 空状态：无匹配数据时提示空列表
  - 加载中：导出按钮禁用并展示加载态
  - 异常：接口失败展示错误提示
  - 边界：分页超过上限时提示
- 契约字段：
  - 导出范围 | 下拉选择 | 必填
`
	g4 := BuildGatePrecheck(GatePrecheckInput{
		RequirementType: RequirementTypeLightweight,
		GateID:          GateDesign,
		PRDContent:      merged,
		Artifacts:       []RequirementArtifact{{Kind: "prd", DocID: "doc-merged", Title: "轻量设计稿"}},
	}, AvailableAIStatus())
	if g4.Conclusion != PrecheckConclusionPass {
		t.Fatalf("lightweight merged design report = %#v", g4)
	}

	g8 := BuildGatePrecheck(GatePrecheckInput{
		RequirementType: RequirementTypeLightweight,
		GateID:          GateAcceptance,
		ApprovedGates:   []string{GateDesign, GateGranularity, GateTestReady},
		PRDContent:      merged,
		Tasks: []TaskCardTrace{
			{IssueID: "t1", Title: "导出筛选任务", Level: LevelTask, GWTRefs: []string{"GWT-001"}, ContractVersion: "contract@1"},
		},
		Description: "- 契约版本：contract@1\n- 测试用例：导出 3 条\n- 测试执行：通过\n- 缺陷：无遗留问题",
		Artifacts:   []RequirementArtifact{{Kind: "prd", DocID: "doc-merged", Title: "轻量设计稿"}},
	}, AvailableAIStatus())
	if g8.Conclusion != PrecheckConclusionPass {
		t.Fatalf("G8 report = %#v", g8)
	}

	uncoveredPRD := merged + "\n- GWT-002：Given 筛选结果为空 When 点击导出 Then 提示无可导出数据\n"
	missingGWT := BuildGatePrecheck(GatePrecheckInput{
		RequirementType: RequirementTypeLightweight,
		GateID:          GateAcceptance,
		ApprovedGates:   []string{GateDesign, GateGranularity, GateTestReady},
		PRDContent:      uncoveredPRD,
		Tasks:           []TaskCardTrace{{IssueID: "t1", Title: "导出筛选任务", Level: LevelTask, GWTRefs: []string{"GWT-001"}, ContractVersion: "contract@1"}},
		Description:     "- 契约版本：contract@1\n- 测试用例：通过\n- 测试结论：通过",
	}, AvailableAIStatus())
	if missingGWT.Conclusion != PrecheckConclusionBlocked || !strings.Contains(textOfProblems(missingGWT), "GWT-002") {
		t.Fatalf("uncovered GWT should block G8: %#v", missingGWT)
	}
}

func textOfProblems(report GatePrecheckReport) string {
	parts := []string{}
	for _, item := range report.Items {
		parts = append(parts, item.Detail)
	}
	return strings.Join(parts, "|")
}

func TestStructuredReturnReasonsAndMetrics(t *testing.T) {
	comment := StructuredReturnComment("REQ-001", GatePRD, "PRD 验收标准缺失，且契约字段口径不清")
	if !strings.Contains(comment, "analysis:return") || !strings.Contains(comment, "categories=acceptance,artifact") {
		t.Fatalf("structured return comment = %s", comment)
	}
	records := ParseReturnReasonRecords([]string{comment})
	if len(records) != 1 || records[0].GateID != GatePRD || len(records[0].Categories) == 0 {
		t.Fatalf("records = %#v", records)
	}
	if !containsString(records[0].Categories, MissingCategoryAcceptance) {
		t.Fatalf("categories = %v, want acceptance", records[0].Categories)
	}
	legacy := "/note\n<!-- analysis:return requirement=REQ-001 gate=gate_4 -->\n\n设计确认 退回修改：UED 交互规则缺失"
	legacyRecords := ParseReturnReasonRecords([]string{legacy})
	if len(legacyRecords) != 1 || !containsString(legacyRecords[0].Categories, MissingCategoryDesign) {
		t.Fatalf("legacy records = %#v", legacyRecords)
	}

	base := time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)
	events := []TimelineEvent{
		{Content: "start", CreatedAt: base},
		{Content: StructuredReturnComment("REQ-001", GatePRD, "PRD 缺少验收标准"), CreatedAt: base.Add(10 * time.Minute)},
		{Content: "/note\n<!-- pipeline:gate gate=gate_3 -->", CreatedAt: base.Add(30 * time.Minute)},
		{Content: "/note\n<!-- pipeline:gate gate=gate_4 -->", CreatedAt: base.Add(50 * time.Minute)},
	}
	report := BuildGateMetrics("REQ-001", events)
	if report.TotalApprovals != 2 || report.TotalReturns != 1 {
		t.Fatalf("metrics = %#v", report)
	}
	if report.OverallReturnRate <= 0 || report.CategoryCounts[MissingCategoryAcceptance] != 1 {
		t.Fatalf("category distribution = %#v rate=%v", report.CategoryCounts, report.OverallReturnRate)
	}
	var g3, g4 *GateMetric
	for i := range report.Gates {
		switch report.Gates[i].GateID {
		case GatePRD:
			g3 = &report.Gates[i]
		case GateDesign:
			g4 = &report.Gates[i]
		}
	}
	if g3 == nil || g4 == nil {
		t.Fatalf("gate metrics missing: %#v", report.Gates)
	}
	if !g3.HasDuration || g3.AverageDurationSeconds != 30*60 {
		t.Fatalf("G3 duration = %#v", g3)
	}
	if !g4.HasDuration || g4.AverageDurationSeconds != 20*60 {
		t.Fatalf("G4 duration = %#v", g4)
	}
	if g3.ReturnRate <= 0 {
		t.Fatalf("G3 return rate = %v", g3.ReturnRate)
	}
	empty := BuildGateMetrics("REQ-001", nil)
	if empty.TotalApprovals != 0 || empty.OverallReturnRate != 0 || len(empty.Gates) != 0 {
		t.Fatalf("empty metrics = %#v", empty)
	}
}

func TestLightweightEndToEndPlanUsesSpineAndHumanBudget(t *testing.T) {
	plan := LightweightEndToEndPlan()
	if problems := ValidateLightweightPlan(plan); len(problems) != 0 {
		t.Fatalf("lightweight plan problems = %v", problems)
	}
	if !containsString(plan.StatusKeys, "station_1") || !containsString(plan.StatusKeys, "gate_4") || !containsString(plan.StatusKeys, "station_7") || !containsString(plan.StatusKeys, "station_9") {
		t.Fatalf("status keys = %v", plan.StatusKeys)
	}
	if plan.ManualOperationsToLive != 2 || len(plan.SignoffGateIDs) != 2 {
		t.Fatalf("human operations = %#v", plan)
	}
	if plan.ManualOperationsToLive+plan.ClarificationBudget > MaxLightweightManualOperations {
		t.Fatalf("human operations exceed budget: %#v", plan)
	}
	for _, key := range plan.StatusKeys {
		if !existingSpineStatusKeys[key] {
			t.Fatalf("status key %q is not on the existing spine", key)
		}
	}
	over := plan
	over.ClarificationBudget = 2
	if problems := ValidateLightweightPlan(over); len(problems) == 0 {
		t.Fatal("plan exceeding 3 human operations must be rejected")
	}
	unknown := plan
	unknown.Steps = append([]LightweightFlowStep{{Key: "brand_new_status", Label: "新状态"}}, plan.Steps...)
	if problems := ValidateLightweightPlan(unknown); len(problems) == 0 {
		t.Fatal("unknown status key must be rejected")
	}
}

func TestGatePrecheckG2SeparatesMissingItemsByKey(t *testing.T) {
	report := BuildGatePrecheck(GatePrecheckInput{
		RequirementType: RequirementTypeStandard,
		GateID:          GateRange,
	}, AvailableAIStatus())
	if report.Conclusion != PrecheckConclusionBlocked {
		t.Fatalf("empty G2 report = %#v", report)
	}
	byKey := map[string]GatePrecheckItem{}
	for _, item := range report.Items {
		byKey[item.Key] = item
	}
	for _, key := range []string{"trace", "scope", "exclusions", "split", "invest", "nfr"} {
		item, ok := byKey[key]
		if !ok {
			t.Fatalf("missing checklist key %q in %#v", key, report.Items)
		}
		if item.Status != PrecheckMissing || item.Detail == "" {
			t.Fatalf("key %q should carry its own missing detail: %#v", key, item)
		}
	}
	if byKey["scope"].Detail == byKey["exclusions"].Detail || byKey["nfr"].Detail == byKey["invest"].Detail {
		t.Fatalf("missing details should not be folded together: %#v", report.Items)
	}
	if len(report.SignoffItems) != report.Missing {
		t.Fatalf("signoff items should match per-item missing count: missing=%d signoff=%d", report.Missing, len(report.SignoffItems))
	}
}

func TestGatePrecheckG2SplitsKnowledgeAndOQItems(t *testing.T) {
	description := strings.Replace(g2Description, "\n## 拆分", "\n- 知识条目：BR-001、OQ-001\n\n## 拆分", 1)
	input := GatePrecheckInput{
		RequirementType: RequirementTypeStandard,
		GateID:          GateRange,
		Description:     description,
		Children:        []PrecheckChild{{ID: "c1", Title: "导出筛选", Level: LevelFeatureStory}},
		KnowledgeStatus: map[string]string{"BR-001": "待确认", "OQ-001": "待确认"},
	}
	report := BuildGatePrecheck(input, AvailableAIStatus())
	byKey := map[string]GatePrecheckItem{}
	for _, item := range report.Items {
		byKey[item.Key] = item
	}
	if byKey["knowledge"].Status != PrecheckMissing || !strings.Contains(byKey["knowledge"].Detail, "BR-001") {
		t.Fatalf("knowledge item = %#v", byKey["knowledge"])
	}
	if byKey["oq"].Status != PrecheckMissing || !strings.Contains(byKey["oq"].Detail, "OQ-001") {
		t.Fatalf("oq item = %#v", byKey["oq"])
	}
	if strings.Contains(byKey["knowledge"].Detail, "OQ-001") || strings.Contains(byKey["oq"].Detail, "BR-001") {
		t.Fatalf("knowledge and OQ findings must not be folded: %#v", report.Items)
	}
	if report.Missing != 2 || len(report.SignoffItems) != 2 {
		t.Fatalf("expected two independent missing items: %#v", report)
	}
}

func TestG2FindingWrappersKeepLegacyProblemOutput(t *testing.T) {
	input := GatePrecheckInput{
		RequirementType: RequirementTypeStandard,
		GateID:          GateRange,
		Description:     g2Description,
		Comments:        []string{"- 范围：支持按状态筛选并导出\n- 排除项：不做定时导出"},
		Children:        []PrecheckChild{{ID: "c1", Title: "导出筛选", Level: LevelFeatureStory}},
		KnowledgeStatus: map[string]string{"BR-001": "待确认"},
	}
	if got, want := G2RangeProblems(input.Description, input.Comments, input.KnowledgeStatus), findingMessages(G2RangeFindings(input.Description, input.Comments, input.KnowledgeStatus)); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("G2RangeProblems = %v, want %v", got, want)
	}
	if got, want := G2SplitPackageProblems(input.Description, input.Comments, len(input.Children)), findingMessages(G2SplitPackageFindings(input.Description, input.Comments, len(input.Children))); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("G2SplitPackageProblems = %v, want %v", got, want)
	}
}
