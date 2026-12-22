package requirementmgmt

import (
	"reflect"
	"testing"
)

const g4PrdContent = `- 项目：项目一
- 关联需求：REQ-0241
- 文档类型：PRD
- 状态/版本说明：AI 草稿
- 来源知识条目：BR-004、BP-001

## 正文

### REQ-001 超期退货特批申请
- 优先级：P0
- 关联规则：BR-004
- 字段：
  - 申请金额 | 数值输入 | 必填，>0 | BR-004
- 交互规则：
  - IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限
- 验收标准：
  - 输入 6000 元时按钮置灰并提示超期金额超限

### REQ-002 补充审批原因
- 优先级：P1
- 关联规则：BP-001
- 字段：
  - 审批原因 | 多行文本 | 必填 | BP-001
- 验收标准：
  - 未填写审批原因时阻止提交并提示必填
`

const g4UedContent = `- 项目：项目一
- 关联需求：REQ-0241
- 文档类型：UED
- 状态/版本说明：AI 草稿
- 来源知识条目：BR-004、BP-001
- 来源 REQ：REQ-001、REQ-002
- 上游 revision：PRD doc-prd@3
- 生成方式：AI 草稿

## 正文

## REQ-001 超期退货特批申请
- 字段：申请金额（数值输入，必填，>0） 关联 BR-004
- 交互：IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限
- 验收：输入 6000 元时按钮置灰并提示超期金额超限
- 状态覆盖：
  - 正常：输入 6000 元时按钮置灰并提示超期金额超限
  - 空状态：必填项为空时阻止提交并提示必填：申请金额
  - 加载中：提交处理中禁用提交按钮并展示加载态，防止重复提交
  - 异常：触发拦截时按交互规则提示：IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限
  - 边界：按字段校验约束拦截：申请金额（必填，>0）

## REQ-002 补充审批原因
- 字段：审批原因（多行文本，必填） 关联 BP-001
- 验收：未填写审批原因时阻止提交并提示必填
- 状态覆盖：
  - 正常：未填写审批原因时阻止提交并提示必填
  - 空状态：必填项为空时阻止提交并提示必填：审批原因
  - 加载中：提交处理中禁用提交按钮并展示加载态，防止重复提交
  - 异常：不适用：PRD 未定义交互拦截规则，异常按字段校验提示
  - 边界：不适用：PRD 未定义数值阈值或长度限制
`

func TestG4UEDProblemsValid(t *testing.T) {
	if got := G4UEDProblems(g4UedContent, g4PrdContent, "doc-prd", 3); len(got) != 0 {
		t.Fatalf("valid G4 problems = %v, want none", got)
	}
}

func TestG4UEDProblemsCoverageAndStates(t *testing.T) {
	broken := `- 项目：项目一
- 关联需求：REQ-0241
- 文档类型：UED
- 状态/版本说明：AI 草稿
- 上游 revision：PRD doc-prd@2

## 正文

## REQ-001 超期退货特批申请
- 字段：其他字段（文本输入，无额外校验）
- 交互：无
- 状态覆盖：
  - 正常：主流程
  - 空状态：不适用
  - 加载中：待补充
`
	got := G4UEDProblems(broken, g4PrdContent, "doc-prd", 3)
	want := []string{
		"设计确认预检：REQ-001 缺少字段规格「申请金额」",
		"设计确认预检：REQ-001 缺少交互规则「IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限」",
		"设计确认预检：REQ-001 状态「空状态」标注不适用但缺少理由",
		"设计确认预检：REQ-001 状态「加载中」待补充",
		"设计确认预检：REQ-001 缺少状态「异常」",
		"设计确认预检：REQ-001 缺少状态「边界」",
		"设计确认预检：UED 缺少 REQ-002 区块",
		"设计确认预检：上游 PRD 已变更（UED 依据 revision 2，PRD 当前 revision 3），请重新生成或对比差异",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("broken G4 problems = %v, want %v", got, want)
	}
}

func TestG4UEDProblemsUpstreamAndExtraReq(t *testing.T) {
	missingHeader := `- 项目：项目一
- 关联需求：REQ-0241
- 文档类型：UED
- 状态/版本说明：AI 草稿

## 正文

## REQ-001 超期退货特批申请
- 字段：申请金额（数值输入，必填，>0） 关联 BR-004
- 交互：IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限
- 状态覆盖：
  - 正常：主流程
  - 空状态：必填项为空时阻止提交并提示必填
  - 加载中：提交处理中禁用提交按钮
  - 异常：按交互规则提示
  - 边界：按约束拦截

## REQ-009 已删除需求
- 状态覆盖：
  - 正常：主流程
  - 空状态：主流程
  - 加载中：主流程
  - 异常：主流程
  - 边界：主流程
`
	got := G4UEDProblems(missingHeader, g4PrdContent, "doc-prd", 3)
	want := []string{
		"设计确认预检：UED 缺少 REQ-002 区块",
		"设计确认预检：UED 包含 PRD 未定义的 REQ-009 区块",
		"设计确认预检：UED 缺少上游 PRD revision 记录",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("missing header problems = %v, want %v", got, want)
	}

	changedDoc := []string{
		"设计确认预检：上游 PRD 文档已变更，请基于当前 PRD 重新生成 UED",
	}
	got = G4UEDProblems(g4UedContent, g4PrdContent, "doc-prd-new", 3)
	found := false
	for _, problem := range got {
		if problem == changedDoc[0] {
			found = true
		}
	}
	if !found {
		t.Fatalf("changed doc problems = %v, want %q", got, changedDoc[0])
	}
}
