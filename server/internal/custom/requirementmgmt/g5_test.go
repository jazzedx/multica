package requirementmgmt

import (
	"reflect"
	"strings"
	"testing"
)

const g5PrdContent = `- 项目：项目一
- 关联需求：REQ-0241
- 文档类型：PRD
- 状态/版本说明：AI 草稿
- 来源知识条目：BR-001

## 正文

### REQ-001 列表导出
- 优先级：P1
- 关联规则：BR-001
- 说明：导出审批流
- 字段：
  - 导出范围 | 下拉选择 | 必填；选项：全部、已审批 | BR-001
- 交互规则：
  - IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围
- 验收标准：
  - 导出列表仅包含已审批订单
`

const g5UedContent = `- 项目：项目一
- 关联需求：REQ-0241
- 文档类型：UED
- 状态/版本说明：AI 草稿
- 来源知识条目：BR-001
- 来源 REQ：REQ-001
- 上游 revision：PRD doc-prd@2
- 生成方式：AI 草稿

## 正文

## REQ-001 列表导出
- 字段：导出范围（下拉选择，必填；选项：全部、已审批） 关联 BR-001
- 交互：IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围
- 验收：导出列表仅包含已审批订单
- 状态覆盖：
  - 正常：导出列表仅包含已审批订单
  - 空状态：必填项为空时阻止提交并提示必填：导出范围
  - 加载中：提交处理中禁用提交按钮并展示加载态，防止重复提交
  - 异常：触发拦截时按交互规则提示：IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围
  - 边界：按字段校验约束拦截：导出范围（必填；选项：全部、已审批）
`

const g5ContractContent = `- 项目：项目一
- 关联需求：REQ-0241
- 文档类型：契约与决策
- 状态/版本说明：AI 草稿
- 来源知识条目：BR-001
- 来源 REQ：REQ-001
- 上游 revision：PRD doc-prd@2；UED doc-ued@1
- 生成方式：AI 草稿

## 正文

## REQ-001 列表导出
- 覆盖 PRD REQ：REQ-001
- 覆盖 UED 字段：导出范围
- 覆盖 UED 交互：
  - IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围
- 接口/能力契约：
  - 输入：导出范围（依据 BR-001）
  - 输出：导出列表仅包含已审批订单
  - 错误：IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围
  - 边界：必填；选项：全部、已审批
- 数据模型：
  - 字段：导出范围 | 下拉选择 | 必填；选项：全部、已审批 | 关联 BR-001
- 关键决策与替代方案（ADR）：
  - 决策：按规则 BR-001「导出审批约束」约束「列表导出」的字段、交互与验收
  - 替代方案：不适用（当前需求未涉及跨方案取舍）
- 待确认项：无
`

const g5ArchContent = `- 项目：项目一
- 关联需求：REQ-0241
- 文档类型：4A 架构
- 状态/版本说明：AI 草稿
- 来源知识条目：BR-001
- 来源 REQ：REQ-001
- 上游 revision：PRD doc-prd@2；UED doc-ued@1；需求 REQ-0241
- 生成方式：AI 草稿

## 正文

## 业务架构
### 需求 REQ-0241 架构影响（AI 草稿）
<!-- 4a:req REQ-0241 dimension=business -->
- 插入位置：业务架构 > 需求 REQ-0241 架构影响
`

func validG5Input() G5ContractInput {
	return G5ContractInput{
		PRDContent:          g5PrdContent,
		UEDContent:          g5UedContent,
		ContractContent:     g5ContractContent,
		ArchitectureContent: g5ArchContent,
		PRDDocID:            "doc-prd",
		PRDRevision:         2,
		UEDDocID:            "doc-ued",
		UEDRevision:         1,
		ArchitectureChanged: true,
	}
}

func TestG5ContractProblemsValid(t *testing.T) {
	if got := G5ContractProblems(validG5Input()); len(got) != 0 {
		t.Fatalf("valid G5 problems = %v, want none", got)
	}
}

func TestG5ContractProblemsCoverageDataAndPending(t *testing.T) {
	input := validG5Input()
	input.ContractContent = strings.Replace(input.ContractContent, "- 覆盖 UED 字段：导出范围", "- 覆盖 UED 字段：无", 1)
	input.ContractContent = strings.Replace(
		input.ContractContent,
		"- 覆盖 UED 交互：\n  - IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围",
		"- 覆盖 UED 交互：无",
		1,
	)
	input.ContractContent = strings.Replace(
		input.ContractContent,
		"  - 字段：导出范围 | 下拉选择 | 必填；选项：全部、已审批 | 关联 BR-001",
		"  - 字段：其他字段 | 文本输入 | 必填 | 无",
		1,
	)
	input.ContractContent = strings.Replace(
		input.ContractContent,
		"- 待确认项：无",
		"- 待确认项：\n  - 错误提示文案待确认",
		1,
	)
	got := G5ContractProblems(input)
	problems := strings.Join(got, "\n")
	for _, want := range []string{
		"契约确认预检：契约 REQ-001 缺少 UED 字段覆盖「导出范围」",
		"契约确认预检：契约 REQ-001 缺少 UED 交互覆盖「IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围」",
		"契约确认预检：契约 REQ-001 数据模型缺少字段「导出范围」",
		"契约确认预检：契约 REQ-001 数据模型字段「其他字段」未对应 PRD/UED 字段",
		"契约确认预检：契约 REQ-001 存在待确认项「错误提示文案待确认」",
	} {
		if !strings.Contains(problems, want) {
			t.Errorf("G5 problems missing %q in:\n%s", want, problems)
		}
	}
}

func TestG5ContractProblemsStaleRevisionsAndArchitecture(t *testing.T) {
	input := validG5Input()
	input.PRDRevision = 3
	input.ArchitectureContent = strings.Replace(input.ArchitectureContent, "PRD doc-prd@2", "PRD doc-prd@1", 1)
	got := G5ContractProblems(input)
	problems := strings.Join(got, "\n")
	for _, want := range []string{
		"契约确认预检：上游 PRD 已变更（UED 依据 revision 2，PRD 当前 revision 3），请重新生成或复核 UED",
		"契约确认预检：上游 PRD/UED 已变更（契约依据 PRD revision 2、UED revision 1，当前 PRD revision 3、UED revision 1），请重新生成或复核契约",
		"契约确认预检：4A 架构依据的上游 revision 已变更，请更新或重新生成 4A 架构",
	} {
		if !strings.Contains(problems, want) {
			t.Errorf("G5 problems missing %q in:\n%s", want, problems)
		}
	}

	noArch := validG5Input()
	noArch.ArchitectureContent = ""
	noArchProblems := strings.Join(G5ContractProblems(noArch), "\n")
	if !strings.Contains(noArchProblems, "契约确认预检：涉架构变更的契约确认需要引用或更新 4A 架构章节") {
		t.Fatalf("missing architecture problem: %s", noArchProblems)
	}
}

func TestG5ContractProblemsDoesNotRequireArchitectureWhenUnchanged(t *testing.T) {
	input := validG5Input()
	input.ArchitectureChanged = false
	input.ArchitectureContent = ""
	if got := G5ContractProblems(input); len(got) != 0 {
		t.Fatalf("unchanged architecture problems = %v, want none", got)
	}
}

const g5RequirementDescription = `列表导出。

## 来源追溯

- 来源：客户
- 素材：M-001
- 知识条目：BR-001、OQ-001、BR-002
`

func TestG5KnowledgeProblems(t *testing.T) {
	knowledge := map[string]string{
		"BR-001": "已确认",
		"BR-002": "待确认",
		"OQ-001": "待确认",
	}
	got := G5KnowledgeProblems(g5RequirementDescription, nil, knowledge)
	want := []string{
		"契约确认预检：待确认知识 BR-002 尚未确认或显式豁免",
		"契约确认预检：未决问题 OQ-001 尚无处理结论或显式豁免",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("G5 knowledge problems = %v, want %v", got, want)
	}

	decisionComment := "/note\n<!-- analysis:decision requirement=REQ-0241 -->\n- OQ-001：转需求｜责任人：李四\n- BR-002：延后｜责任人：张三"
	if got := G5KnowledgeProblems(g5RequirementDescription, []string{decisionComment}, knowledge); len(got) != 0 {
		t.Fatalf("dispositioned knowledge problems = %v, want none", got)
	}
}
