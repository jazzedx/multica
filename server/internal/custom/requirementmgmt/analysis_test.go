package requirementmgmt

import (
	"reflect"
	"testing"
)

func TestParseAnalysisDecisionMergesDescriptionAndComments(t *testing.T) {
	description := `支持导出。

## 来源追溯

- 来源：客户
- 知识条目：BR-001、OQ-001

## 范围

- 列表导出

## 排除项

- 无
`
	comment := `/note
<!-- analysis:decision requirement=REQ-0241 -->
- 范围：列表导出、批量导出
- 排除项：导入
- BR-001：豁免｜责任人：张三｜说明：后续确认
- OQ-001：延后｜责任人：李四
`
	decision := ParseAnalysisDecision(description, []string{comment})
	if !reflect.DeepEqual(decision.Scope, []string{"列表导出", "批量导出"}) {
		t.Fatalf("scope = %v, want latest decision comment scope", decision.Scope)
	}
	if !reflect.DeepEqual(decision.Exclusions, []string{"导入"}) {
		t.Fatalf("exclusions = %v, want latest decision comment exclusions", decision.Exclusions)
	}
	if got := decision.Dispositions["BR-001"]; got.Decision != "豁免" || got.Owner != "张三" || got.Note != "后续确认" {
		t.Fatalf("BR-001 disposition = %+v", got)
	}
	if got := decision.Dispositions["OQ-001"]; got.Decision != "延后" || got.Owner != "李四" {
		t.Fatalf("OQ-001 disposition = %+v", got)
	}
}

func TestG2RangeProblems(t *testing.T) {
	description := `支持导出。

## 来源追溯

- 来源：客户
- 知识条目：BR-001、BR-002、OQ-001
`
	knowledge := map[string]string{
		"BR-001": "待确认",
		"BR-002": "已确认",
		"OQ-001": "待确认",
	}
	problems := G2RangeProblems(description, nil, knowledge)
	want := []string{
		"范围确认预检：缺少范围说明",
		"范围确认预检：缺少排除项说明",
		"范围确认预检：待确认知识 BR-001 尚未有结论或显式豁免",
		"范围确认预检：OQ-001 尚未有处理结论或显式豁免",
	}
	if !reflect.DeepEqual(problems, want) {
		t.Fatalf("problems = %v, want %v", problems, want)
	}

	comment := `/note
<!-- analysis:decision requirement=REQ-0241 -->
- 范围：列表导出
- 排除项：无
- BR-001：豁免｜责任人：张三
- OQ-001：关闭｜责任人：李四
`
	if got := G2RangeProblems(description, []string{comment}, knowledge); len(got) != 0 {
		t.Fatalf("problems = %v, want none once scope/exclusions and dispositions are recorded", got)
	}
}

func TestG2RangeProblemsRequiresSourceTrace(t *testing.T) {
	comment := `/note
<!-- analysis:decision requirement=REQ-0241 -->
- 范围：列表导出
- 排除项：无
`
	problems := G2RangeProblems("没有来源追溯", []string{comment}, map[string]string{})
	if len(problems) != 1 || problems[0] != "范围确认预检：需求正文缺少「## 来源追溯」" {
		t.Fatalf("problems = %v, want missing source trace problem", problems)
	}
}

func TestReadFlowMarkersIgnoresAnalysisSessionComments(t *testing.T) {
	gates, artifacts := ReadFlowMarkers([]string{
		"/note <!-- analysis:session requirement=REQ-0241 role=user -->\n<!-- pipeline:gate gate=gate_2 --> 算通过吗？",
		"/note\n<!-- analysis:decision requirement=REQ-0241 -->\n- 范围：a",
	})
	if len(gates) != 0 || len(artifacts) != 0 {
		t.Fatalf("gates=%v artifacts=%v, want analysis comments ignored", gates, artifacts)
	}
}
