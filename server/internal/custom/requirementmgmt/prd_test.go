package requirementmgmt

import (
	"reflect"
	"testing"
)

func TestG3PRDProblems(t *testing.T) {
	if got := G3PRDProblems("", map[string]string{}, nil); !reflect.DeepEqual(got, []string{"PRD 还没有 REQ 规则条目"}) {
		t.Fatalf("empty prd problems = %v", got)
	}

	missingAC := "### REQ-001 登录\n- 优先级：P0\n- 验收标准：输入正确验证码可登录\n\n### REQ-002 导出\n- 优先级：P1\n"
	if got := G3PRDProblems(missingAC, map[string]string{}, nil); !reflect.DeepEqual(got, []string{"REQ-002 缺少可验证验收标准"}) {
		t.Fatalf("missing AC problems = %v", got)
	}

	content := "### REQ-001 登录\n- 关联规则：BR-001、XX-999、MAT-001\n- 验收标准：输入正确验证码可登录\n"
	knowledge := map[string]string{
		"BR-001": "已确认",
		"BR-002": "已确认",
		"BR-003": "待确认",
		"OQ-001": "待确认",
	}
	materials := map[string]bool{"MAT-001": true}
	got := G3PRDProblems(content, knowledge, materials)
	want := []string{
		"PRD 确认预检：PRD 引用了不存在的资产 XX-999",
		"PRD 确认预检：已确认规则 BR-002 未被 PRD 覆盖",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("problems = %v, want %v", got, want)
	}

	covered := "### REQ-001 登录\n- 关联规则：BR-001、BR-002、MAT-001\n- 验收标准：输入正确验证码可登录\n"
	if got := G3PRDProblems(covered, knowledge, materials); len(got) != 0 {
		t.Fatalf("problems = %v, want none when confirmed rules are covered and refs resolve", got)
	}
}
