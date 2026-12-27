package requirementmgmt

import (
	"strings"
	"testing"
)

func TestReadGateDecisionsLatestWinsAndSkipsNonFlowComments(t *testing.T) {
	contents := []string{
		"/note\n<!-- pipeline:gate-decision gate=gate_3 item=gate_3-q-abc option=opt-a -->",
		"/note\n<!-- pipeline:gate-decision gate=gate_3 item=gate_3-q-abc option=opt-b -->",
		"/note\n<!-- workbench:chat -->\n<!-- pipeline:gate-decision gate=gate_3 item=gate_3-q-abc option=opt-c -->",
		"/note\n<!-- analysis:decision requirement=gate-decision -->\n<!-- pipeline:gate-decision gate=gate_3 item=gate_3-q-abc option=opt-d -->",
		"/note\n<!-- pipeline:gate-decision gate=gate_3 item=gate_3-q-abc -->",
		"/note\n<!-- pipeline:gate-decision gate=gate_2 item=gate_2-oq-OQ-001 option=close -->",
	}
	decisions := ReadGateDecisions(contents)
	if len(decisions) != 2 {
		t.Fatalf("decisions = %#v", decisions)
	}
	latest := decisions["gate_3:gate_3-q-abc"]
	if latest.OptionID != "opt-b" || latest.GateID != "gate_3" || latest.ItemID != "gate_3-q-abc" {
		t.Fatalf("latest decision = %#v", latest)
	}
	if oq := decisions["gate_2:gate_2-oq-OQ-001"]; oq.OptionID != "close" {
		t.Fatalf("oq decision = %#v", oq)
	}
}

func TestGateQuestionsDerivesDeclarationOptions(t *testing.T) {
	input := GatePrecheckInput{
		GateID: GatePRD,
		Description: strings.Join([]string{
			"- 待确认：范围是否包含移动端窄屏？｜选项：包含移动端 / 仅桌面端",
			"- 待确认：处理方式｜选项：仅一个",
			"- 待确认：重复选项｜选项：A / A",
		}, "\n"),
	}
	questions := GateQuestions(input)
	if len(questions) != 1 {
		t.Fatalf("questions = %#v", questions)
	}
	q := questions[0]
	if q.Question != "范围是否包含移动端窄屏？" || q.Source != "declaration" || q.Key != "scope" || q.Category != MissingCategoryScope {
		t.Fatalf("declaration question = %#v", q)
	}
	if len(q.Options) != 2 || q.Options[0].Label != "包含移动端" || q.Options[1].Label != "仅桌面端" {
		t.Fatalf("options = %#v", q.Options)
	}
	if !strings.HasPrefix(q.ItemID, "gate_3-q-") {
		t.Fatalf("item id = %q", q.ItemID)
	}
	if !strings.HasPrefix(q.Options[0].ID, "opt-") {
		t.Fatalf("option id = %#v", q.Options[0])
	}

	design := GatePrecheckInput{
		GateID:      GateDesign,
		PRDContent:  "- 待确认：PRD 里的范围问题？｜选项：A / B",
		UEDContent:  "- 待确认：UED 互动细节？｜选项：展开 / 收起",
		Description: "",
	}
	if got := GateQuestions(design); len(got) != 2 {
		t.Fatalf("design questions = %#v", got)
	}
	prd := GatePrecheckInput{
		GateID:     GatePRD,
		PRDContent: "- 待确认：PRD 里的范围问题？｜选项：A / B",
		UEDContent: "- 待确认：UED 互动细节？｜选项：展开 / 收起",
	}
	if got := GateQuestions(prd); len(got) != 1 || got[0].Question != "PRD 里的范围问题？" {
		t.Fatalf("G3 must scan PRD but not UED: %#v", got)
	}
}

func TestGateQuestionsDerivesOQAndKnowledgeItems(t *testing.T) {
	description := strings.Join([]string{
		"需求正文",
		"",
		"## 来源追溯",
		"",
		"- 来源：客户",
		"- 知识条目：OQ-001、BR-001、OQ-002",
	}, "\n")
	entries := map[string]GateKnowledgeEntry{
		"OQ-001": {ID: "OQ-001", Title: "支付方式？", Status: "待确认"},
		"OQ-002": {ID: "OQ-002", Title: "已关闭问题", Status: "已确认"},
		"BR-001": {ID: "BR-001", Title: "门店补货流程", Status: "待确认"},
	}
	input := GatePrecheckInput{
		GateID:           GateRange,
		Description:      description,
		KnowledgeEntries: entries,
	}
	questions := GateQuestions(input)
	if len(questions) != 2 {
		t.Fatalf("questions = %#v", questions)
	}
	byID := map[string]GateQuestion{}
	for _, q := range questions {
		byID[q.ItemID] = q
	}
	oq, ok := byID["gate_2-oq-OQ-001"]
	if !ok || oq.Question != "未决问题 OQ-001「支付方式？」如何处理？" || len(oq.Options) != 3 ||
		oq.Options[0].ID != "close" || oq.Options[0].Label != "关闭" ||
		oq.Options[1].ID != "defer" || oq.Options[2].ID != "transfer" {
		t.Fatalf("oq question = %#v", oq)
	}
	knowledge, ok := byID["gate_2-knowledge-BR-001"]
	if !ok || knowledge.Question != "待确认知识 BR-001「门店补货流程」是否采用？" || len(knowledge.Options) != 2 ||
		knowledge.Options[0].ID != "confirm" || knowledge.Options[1].ID != "waive" ||
		knowledge.Options[0].Label != "确认采用" || knowledge.Options[1].Label != "显式豁免" {
		t.Fatalf("knowledge question = %#v", knowledge)
	}
	if _, ok := byID["gate_2-oq-OQ-002"]; ok {
		t.Fatalf("confirmed entry must not derive a question: %#v", questions)
	}

	// G5 contract gate uses the same derivation; G3 does not.
	contract := GatePrecheckInput{GateID: GateContract, Description: description, KnowledgeEntries: entries}
	if got := GateQuestions(contract); len(got) != 2 || got[0].ItemID != "gate_5-oq-OQ-001" {
		t.Fatalf("G5 questions = %#v", got)
	}
	prd := GatePrecheckInput{GateID: GatePRD, Description: description, KnowledgeEntries: entries}
	if got := GateQuestions(prd); len(got) != 0 {
		t.Fatalf("G3 must not derive OQ/knowledge questions: %#v", got)
	}

	// A legacy analysis disposition already resolves the entry.
	withDisposition := input
	withDisposition.Comments = []string{
		"/note\n<!-- analysis:decision requirement=REQ-001 -->\n- OQ-001：关闭｜责任人：张三｜说明：已有结论",
	}
	if got := GateQuestions(withDisposition); len(got) != 1 || got[0].ItemID != "gate_2-knowledge-BR-001" {
		t.Fatalf("disposed OQ should be skipped: %#v", got)
	}

	// Missing KnowledgeEntries keeps the legacy behavior (no derived questions).
	legacy := GatePrecheckInput{GateID: GateRange, Description: description}
	if got := GateQuestions(legacy); len(got) != 0 {
		t.Fatalf("nil KnowledgeEntries must derive nothing: %#v", got)
	}
}

func TestBuildGatePrecheckAppliesRecordedDecisions(t *testing.T) {
	description := strings.Join([]string{
		"- 范围：列表导出",
		"- 排除项：不做定时导出",
		"",
		"## 来源追溯",
		"",
		"- 来源：客户",
		"- 知识条目：OQ-001",
		"",
		"## 拆分",
		"",
		"INVEST 检查：通过。NFR：功能性、性能效率、兼容性、易用性、可靠性、信息安全性。受影响质量属性：性能效率。",
	}, "\n")
	entries := map[string]GateKnowledgeEntry{
		"OQ-001": {ID: "OQ-001", Title: "支付方式？", Status: "待确认"},
	}
	input := GatePrecheckInput{
		RequirementType:  RequirementTypeStandard,
		GateID:           GateRange,
		Description:      description,
		Children:         []PrecheckChild{{ID: "c1", Title: "导出筛选", Level: LevelFeatureStory}},
		KnowledgeStatus:  map[string]string{"OQ-001": "待确认"},
		KnowledgeEntries: entries,
	}
	report := BuildGatePrecheck(input, AvailableAIStatus())
	var unresolved *GatePrecheckItem
	for i := range report.Items {
		if report.Items[i].ID == "gate_2-oq-OQ-001" {
			unresolved = &report.Items[i]
		}
	}
	if unresolved == nil {
		t.Fatalf("derived OQ item missing: %#v", report.Items)
	}
	if unresolved.Status != PrecheckMissing || !unresolved.RequiresConfirmation ||
		unresolved.Question != "未决问题 OQ-001「支付方式？」如何处理？" || len(unresolved.Options) != 3 {
		t.Fatalf("unresolved OQ item = %#v", unresolved)
	}
	if report.Missing == 0 || report.Conclusion != PrecheckConclusionBlocked {
		t.Fatalf("unresolved item must block: %#v", report)
	}
	for _, item := range report.Items {
		if strings.Contains(item.Detail, "未决问题 OQ-001") || strings.Contains(item.Detail, "OQ-001 尚未") {
			t.Fatalf("derived OQ question must replace the folded finding: %#v", item)
		}
	}

	resolved := input
	resolved.Comments = []string{
		"/note\n<!-- pipeline:gate-decision gate=gate_2 item=gate_2-oq-OQ-001 option=close -->",
	}
	resolvedReport := BuildGatePrecheck(resolved, AvailableAIStatus())
	var item *GatePrecheckItem
	for i := range resolvedReport.Items {
		if resolvedReport.Items[i].ID == "gate_2-oq-OQ-001" {
			item = &resolvedReport.Items[i]
		}
	}
	if item == nil {
		t.Fatalf("resolved item missing: %#v", resolvedReport.Items)
	}
	if item.Status != PrecheckPass || !item.RequiresConfirmation ||
		item.SelectedOptionID != "close" || item.SelectedOptionLabel != "关闭" {
		t.Fatalf("resolved OQ item = %#v", item)
	}
	for _, signoff := range resolvedReport.SignoffItems {
		if signoff.ID == "gate_2-oq-OQ-001" {
			t.Fatalf("resolved item must not remain a sign-off blocker: %#v", resolvedReport.SignoffItems)
		}
	}
	if resolvedReport.Missing != 0 || resolvedReport.Conclusion == PrecheckConclusionBlocked {
		t.Fatalf("resolved OQ should unblock the report: %#v", resolvedReport)
	}
}

func TestGateDecisionProblemsAndApplyValidation(t *testing.T) {
	description := "## 来源追溯\n\n- 来源：客户\n- 知识条目：OQ-001"
	input := GatePrecheckInput{
		GateID:      GateRange,
		Description: description,
		KnowledgeEntries: map[string]GateKnowledgeEntry{
			"OQ-001": {ID: "OQ-001", Title: "支付方式？", Status: "待确认"},
		},
	}
	problems := GateDecisionProblems(input, map[string]GateDecision{})
	if len(problems) != 1 || !strings.Contains(problems[0], "门禁待确认项未确认：") || !strings.Contains(problems[0], "OQ-001") {
		t.Fatalf("missing decision problems = %#v", problems)
	}

	q, opt, applyProblems := ApplyGateDecisionInput(input, GateRange, "gate_2-oq-OQ-001", "close")
	if len(applyProblems) != 0 || q.ItemID != "gate_2-oq-OQ-001" || opt.ID != "close" || opt.Label != "关闭" {
		t.Fatalf("valid apply = %#v %#v %#v", q, opt, applyProblems)
	}
	if _, _, probs := ApplyGateDecisionInput(input, GateRange, "gate_2-oq-OQ-001", "unknown"); len(probs) == 0 || !strings.Contains(probs[0], "未知选项") {
		t.Fatalf("unknown option should fail: %#v", probs)
	}
	if _, _, probs := ApplyGateDecisionInput(input, GateRange, "gate_2-oq-OQ-001", GateDecisionAckOptionID); len(probs) == 0 {
		t.Fatalf("ack is only valid for no-option items: %#v", probs)
	}
	if _, _, probs := ApplyGateDecisionInput(input, GateRange, "gate_2-missing", "close"); len(probs) == 0 || !strings.Contains(probs[0], "未知待确认项") {
		t.Fatalf("unknown item should fail: %#v", probs)
	}

	ackQ, ackOpt, ackProblems := ApplyGateDecisionInput(input, "gate_3", "gate_3-disputed-4", GateDecisionAckOptionID)
	if len(ackProblems) != 0 || ackQ.ItemID != "gate_3-disputed-4" || ackQ.Question != "待确认项" || ackOpt.ID != GateDecisionAckOptionID || ackOpt.Label != "已核对" {
		t.Fatalf("legacy ack apply = %#v %#v %#v", ackQ, ackOpt, ackProblems)
	}
	if _, _, probs := ApplyGateDecisionInput(input, "gate_3", "gate_3-disputed-4", "close"); len(probs) == 0 {
		t.Fatal("legacy confirm item must only accept ack")
	}

	decided := map[string]GateDecision{
		"gate_2:gate_2-oq-OQ-001": {GateID: GateRange, ItemID: "gate_2-oq-OQ-001", OptionID: "close", Label: "关闭"},
	}
	if got := GateDecisionProblems(input, decided); len(got) != 0 {
		t.Fatalf("decided problems = %#v", got)
	}
	invalid := map[string]GateDecision{
		"gate_2:gate_2-oq-OQ-001": {GateID: GateRange, ItemID: "gate_2-oq-OQ-001", OptionID: "bogus"},
	}
	if got := GateDecisionProblems(input, invalid); len(got) == 0 || !strings.Contains(got[0], "选项无效") {
		t.Fatalf("invalid option problems = %#v", got)
	}
}

func TestDecisionDispositionCommentsFeedLegacyKnowledgeRules(t *testing.T) {
	description := strings.Join([]string{
		"需求正文",
		"",
		"## 来源追溯",
		"",
		"- 来源：客户",
		"- 知识条目：OQ-001、BR-001",
	}, "\n")
	decisions := map[string]GateDecision{
		"gate_2:gate_2-oq-OQ-001": {GateID: GateRange, ItemID: "gate_2-oq-OQ-001", OptionID: "close", Label: "关闭", ActorID: "张三"},
		"gate_2:gate_2-knowledge-BR-001": {GateID: GateRange, ItemID: "gate_2-knowledge-BR-001", OptionID: "waive", ActorID: "李四"},
	}
	comments := DecisionDispositionComments(decisions)
	if len(comments) != 2 {
		t.Fatalf("disposition comments = %#v", comments)
	}
	joined := strings.Join(comments, "\n")
	if !strings.Contains(joined, "OQ-001：关闭") || !strings.Contains(joined, "BR-001：显式豁免") ||
		!strings.Contains(joined, "analysis:decision") {
		t.Fatalf("disposition comments = %v", comments)
	}
	parsed := ParseAnalysisDecision(description, comments)
	if !dispositionRecorded(parsed, "OQ-001") || !dispositionRecorded(parsed, "BR-001") {
		t.Fatalf("parsed dispositions = %#v", parsed.Dispositions)
	}
	if got := parsed.Dispositions["BR-001"].Decision; got != "显式豁免" {
		t.Fatalf("knowledge disposition decision = %q", got)
	}
	knowledge := map[string]string{"OQ-001": "待确认", "BR-001": "待确认"}
	for _, finding := range G2RangeFindings(description, comments, knowledge) {
		if strings.Contains(finding.Message, "OQ-001") || strings.Contains(finding.Message, "BR-001") {
			t.Fatalf("disposed entries still reported: %#v", finding)
		}
	}
	if got := G5KnowledgeProblems(description, comments, knowledge); len(got) != 0 {
		t.Fatalf("G5 knowledge problems = %#v", got)
	}
}

func TestGateDecisionCommentRoundTrip(t *testing.T) {
	question := GateQuestion{
		ItemID:   "gate_3-q-1a2b3c4d",
		Question: "范围是否包含移动端窄屏？",
		Options: []GatePrecheckOption{
			{ID: "opt-a", Label: "包含移动端"},
			{ID: "opt-b", Label: "仅桌面端"},
		},
	}
	comment := GateDecisionComment("gate_3", "PRD 确认", question, question.Options[0])
	if !strings.Contains(comment, "/note") ||
		!strings.Contains(comment, "<!-- pipeline:gate-decision gate=gate_3 item=gate_3-q-1a2b3c4d option=opt-a -->") ||
		!strings.Contains(comment, "门禁「PRD 确认」待确认项决策：范围是否包含移动端窄屏？ → 包含移动端（已核对）") {
		t.Fatalf("comment = %q", comment)
	}
	decisions := ReadGateDecisions([]string{comment})
	got := decisions["gate_3:gate_3-q-1a2b3c4d"]
	if got.OptionID != "opt-a" || got.Label != "包含移动端" || got.Question != "范围是否包含移动端窄屏？" {
		t.Fatalf("round-trip = %#v", decisions)
	}

	ackQuestion := GateQuestion{ItemID: "gate_3-disputed-4", Question: "待确认项"}
	ackComment := GateDecisionComment(
		"gate_3", "PRD 确认", ackQuestion, GatePrecheckOption{ID: GateDecisionAckOptionID, Label: "已核对"},
	)
	ackDecisions := ReadGateDecisions([]string{ackComment})
	if ack := ackDecisions["gate_3:gate_3-disputed-4"]; ack.OptionID != GateDecisionAckOptionID ||
		ack.Label != "已核对" || ack.Question != "待确认项" {
		t.Fatalf("ack round-trip = %#v", ackDecisions)
	}
}

func TestDecisionDispositionCommentsKeepActualChoiceLabels(t *testing.T) {
	decisions := map[string]GateDecision{
		"gate_2:gate_2-oq-OQ-001":        {GateID: GateRange, ItemID: "gate_2-oq-OQ-001", OptionID: "defer"},
		"gate_2:gate_2-knowledge-BR-001": {GateID: GateRange, ItemID: "gate_2-knowledge-BR-001", OptionID: "confirm"},
		"gate_2:gate_2-knowledge-BR-002": {GateID: GateRange, ItemID: "gate_2-knowledge-BR-002", OptionID: "waive", Label: "显式豁免"},
	}
	comments := DecisionDispositionComments(decisions)
	if len(comments) != 3 {
		t.Fatalf("disposition comments = %#v", comments)
	}
	joined := strings.Join(comments, "\n")
	for _, want := range []string{"OQ-001：延后", "BR-001：确认采用", "BR-002：显式豁免"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("missing %q in %s", want, joined)
		}
	}
}

func TestBuildGatePrecheckAckDisputedItemPasses(t *testing.T) {
	description := strings.Join([]string{
		"- 范围：列表导出",
		"- 排除项：不做定时导出",
		"",
		"## 来源追溯",
		"",
		"- 来源：客户",
		"",
		"## 拆分",
		"",
		"INVEST 检查：通过。NFR：功能性、性能效率、兼容性、易用性、可靠性、信息安全性。受影响质量属性：性能效率。",
	}, "\n")
	input := GatePrecheckInput{
		RequirementType: RequirementTypeStandard,
		GateID:          GateRange,
		Description:     description,
		Children:        []PrecheckChild{{ID: "c1", Title: "导出筛选", Level: LevelFeatureStory}},
		Disputed:        []string{"导出上限是否包含超期数据"},
	}
	before := BuildGatePrecheck(input, AvailableAIStatus())
	var disputedItem *GatePrecheckItem
	for i := range before.Items {
		if before.Items[i].Key == "disputed" {
			disputedItem = &before.Items[i]
		}
	}
	if disputedItem == nil || disputedItem.ID == "" {
		t.Fatalf("disputed item ids = %#v", before.Items)
	}
	if disputedItem.Status != PrecheckDisputed || before.Disputed != 1 || !disputedItem.RequiresConfirmation {
		t.Fatalf("disputed before ack = %#v report=%#v", disputedItem, before)
	}

	acked := input
	acked.Comments = []string{
		"/note\n<!-- pipeline:gate-decision gate=gate_2 item=" + disputedItem.ID + " option=ack -->",
	}
	after := BuildGatePrecheck(acked, AvailableAIStatus())
	var afterItem *GatePrecheckItem
	for i := range after.Items {
		if after.Items[i].Key == "disputed" {
			afterItem = &after.Items[i]
		}
	}
	if afterItem == nil {
		t.Fatalf("acked disputed item missing: %#v", after.Items)
	}
	if afterItem.Status != PrecheckPass || afterItem.SelectedOptionID != GateDecisionAckOptionID ||
		afterItem.SelectedOptionLabel != "已核对" || !afterItem.RequiresConfirmation {
		t.Fatalf("acked disputed item = %#v", afterItem)
	}
	if after.Disputed != 0 || after.Conclusion == PrecheckConclusionAttention || after.Conclusion == PrecheckConclusionBlocked {
		t.Fatalf("acked report = conclusion=%s disputed=%d missing=%d", after.Conclusion, after.Disputed, after.Missing)
	}
	for _, signoff := range after.SignoffItems {
		if signoff.ID == disputedItem.ID {
			t.Fatalf("acked disputed item must not stay in signoff items: %#v", after.SignoffItems)
		}
	}
}

func TestGateQuestionsDeclarationAndOQCoexist(t *testing.T) {
	description := strings.Join([]string{
		"需求正文",
		"",
		"## 来源追溯",
		"",
		"- 来源：客户",
		"- 知识条目：OQ-001",
	}, "\n")
	input := GatePrecheckInput{
		RequirementType: RequirementTypeStandard,
		GateID:          GateRange,
		Description:     description,
		PRDContent:      "- 待确认：OQ-001 支付方式是否包含线下？｜选项：包含 / 不包含",
		Children:        []PrecheckChild{{ID: "c1", Title: "支付", Level: LevelFeatureStory}},
		KnowledgeStatus: map[string]string{"OQ-001": "待确认"},
		KnowledgeEntries: map[string]GateKnowledgeEntry{
			"OQ-001": {ID: "OQ-001", Title: "支付方式？", Status: "待确认"},
		},
	}
	questions := GateQuestions(input)
	if len(questions) != 2 {
		t.Fatalf("questions = %#v", questions)
	}
	report := BuildGatePrecheck(input, AvailableAIStatus())
	seenDeclaration := false
	seenOQ := false
	for _, item := range report.Items {
		if strings.HasPrefix(item.ID, "gate_2-q-") && item.Status == PrecheckMissing && len(item.Options) == 2 {
			seenDeclaration = true
		}
		if item.ID == "gate_2-oq-OQ-001" && item.Status == PrecheckMissing && len(item.Options) == 3 {
			seenOQ = true
		}
		if strings.Contains(item.Detail, "OQ-001 尚未") || strings.Contains(item.Detail, "未决问题 OQ-001") {
			t.Fatalf("derived question must replace the folded finding: %#v", item)
		}
	}
	if !seenDeclaration || !seenOQ {
		t.Fatalf("declaration and OQ items must both survive: %#v", report.Items)
	}

	// Deciding only the OQ question must not resolve the declaration question.
	partiallyDecided := input
	partiallyDecided.Comments = []string{
		"/note\n<!-- pipeline:gate-decision gate=gate_2 item=gate_2-oq-OQ-001 option=close -->",
	}
	partial := BuildGatePrecheck(partiallyDecided, AvailableAIStatus())
	declarationStillMissing := false
	for _, item := range partial.Items {
		if strings.HasPrefix(item.ID, "gate_2-q-") {
			if item.Status != PrecheckMissing {
				t.Fatalf("declaration without decision should stay missing: %#v", item)
			}
			declarationStillMissing = true
		}
	}
	if !declarationStillMissing {
		t.Fatalf("declaration item missing after partial decision: %#v", partial.Items)
	}
}

func TestGateDisputedItemIDAndPersistenceRoundTrip(t *testing.T) {
	text := "范围是否含平板设备存在争议"
	first := GateDisputedItemID("gate_2", text)
	second := GateDisputedItemID("gate_2", text)
	if first != second || !strings.HasPrefix(first, "gate_2-disputed-") {
		t.Fatalf("disputed item id = %q / %q", first, second)
	}
	if first == GateDisputedItemID("gate_2", "另一个争议") {
		t.Fatalf("different dispute text must produce different ids: %q", first)
	}
	comment := GateDisputedComment("gate_2", text)
	if !strings.Contains(comment, "<!-- pipeline:gate-disputed gate=gate_2 item="+first+" -->") ||
		!strings.Contains(comment, "门禁「范围确认」待确认项："+text) {
		t.Fatalf("dispute comment = %q", comment)
	}
	disputes := ReadGateDisputes([]string{comment, "/note\n<!-- workbench:chat -->\n" + comment})
	if len(disputes) != 1 || disputes[0].GateID != "gate_2" || disputes[0].ItemID != first || disputes[0].Text != text {
		t.Fatalf("disputes = %#v", disputes)
	}
}

func TestGateDecisionProblemsRequiresAckForDisputedItems(t *testing.T) {
	input := GatePrecheckInput{
		RequirementType: RequirementTypeStandard,
		GateID:          GateRange,
		Disputed:        []string{"范围是否含平板设备存在争议"},
	}
	itemID := GateDisputedItemID(GateRange, "范围是否含平板设备存在争议")
	problems := GateDecisionProblems(input, map[string]GateDecision{})
	foundUnconfirmed := false
	for _, problem := range problems {
		if strings.Contains(problem, "门禁待确认项未确认：待确认项") {
			foundUnconfirmed = true
		}
	}
	if !foundUnconfirmed {
		t.Fatalf("unacked disputed item must block: %#v", problems)
	}
	acked := map[string]GateDecision{
		GateRange + ":" + itemID: {GateID: GateRange, ItemID: itemID, OptionID: GateDecisionAckOptionID, Label: "已核对"},
	}
	for _, problem := range GateDecisionProblems(input, acked) {
		if strings.Contains(problem, "待确认项") {
			t.Fatalf("acked disputed item must not block: %#v", problems)
		}
	}

	persisted := GatePrecheckInput{
		RequirementType: RequirementTypeStandard,
		GateID:          GateRange,
		Comments:        []string{GateDisputedComment(GateRange, "范围是否含平板设备存在争议")},
	}
	persistedProblems := GateDecisionProblems(persisted, map[string]GateDecision{})
	if len(persistedProblems) == 0 || !strings.Contains(persistedProblems[0], "门禁待确认项未确认：待确认项") {
		t.Fatalf("persisted disputed item must block without request Disputed: %#v", persistedProblems)
	}
	if got := GateDecisionProblems(persisted, acked); len(got) != 0 {
		t.Fatalf("persisted acked disputed item must pass: %#v", got)
	}
}

func TestBuildGatePrecheckReadsPersistedDisputedItems(t *testing.T) {
	description := strings.Join([]string{
		"- 范围：列表导出",
		"- 排除项：不做定时导出",
		"",
		"## 来源追溯",
		"",
		"- 来源：客户",
		"",
		"## 拆分",
		"",
		"INVEST 检查：通过。NFR：功能性、性能效率、兼容性、易用性、可靠性、信息安全性。受影响质量属性：性能效率。",
	}, "\n")
	text := "范围是否含平板设备存在争议"
	disputeComment := GateDisputedComment(GateRange, text)
	// Re-precheck without the request-level Disputed list must still report
	// the persisted disputed item, until it is acked.
	input := GatePrecheckInput{
		RequirementType: RequirementTypeStandard,
		GateID:          GateRange,
		Description:     description,
		Children:        []PrecheckChild{{ID: "c1", Title: "导出筛选", Level: LevelFeatureStory}},
		Comments:        []string{disputeComment},
	}
	report := BuildGatePrecheck(input, AvailableAIStatus())
	itemID := GateDisputedItemID(GateRange, text)
	var found *GatePrecheckItem
	for i := range report.Items {
		if report.Items[i].ID == itemID {
			found = &report.Items[i]
		}
	}
	if found == nil || found.Status != PrecheckDisputed || found.Detail != text || report.Disputed != 1 {
		t.Fatalf("persisted disputed item = %#v report=%#v", found, report)
	}
	if report.Conclusion != PrecheckConclusionAttention {
		t.Fatalf("unacked persisted dispute should block conclusion: %q", report.Conclusion)
	}

	ackedInput := input
	ackedInput.Comments = []string{
		disputeComment,
		"/note\n<!-- pipeline:gate-decision gate=gate_2 item=" + itemID + " option=ack -->",
	}
	ackedReport := BuildGatePrecheck(ackedInput, AvailableAIStatus())
	for _, item := range ackedReport.Items {
		if item.ID == itemID && (item.Status != PrecheckPass || item.SelectedOptionID != GateDecisionAckOptionID) {
			t.Fatalf("acked persisted dispute = %#v", item)
		}
	}
	if ackedReport.Disputed != 0 || ackedReport.Conclusion != PrecheckConclusionPass {
		t.Fatalf("acked persisted dispute report = %#v", ackedReport)
	}
}
