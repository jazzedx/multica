package workbench

import (
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const specIssueDescription = `支持列表导出，导出格式尚待确认。

## 来源追溯

- 来源：客户
- 素材：MAT-001
- 知识条目：BR-001

## 范围

- 列表导出
- 超期特批申请

## 排除项

- 导入`

func specStore(t *testing.T) *projectFakeStore {
	t.Helper()
	store := projectWorkbenchStore(t)
	store.issue = &db.Issue{
		ID:          mustUUID(t, testIssueID),
		WorkspaceID: store.folders[0].WorkspaceID,
		Title:       "导出功能需求",
		Description: pgtype.Text{String: specIssueDescription, Valid: true},
		ProjectID:   mustUUID(t, testProjectID),
	}
	return store
}

func specDraftRequest(kind string) map[string]string {
	return map[string]string{
		"projectId":     testProjectID,
		"issueId":       testIssueID,
		"requirementId": "REQ-0241",
		"intent":        IntentSpecDraft,
		"draftKind":     kind,
		"stageId":       SpecStageID,
	}
}

func TestSpecDraftPRDUsesDedicatedPromptAndValidatesOutput(t *testing.T) {
	store := specStore(t)
	model := &fakeModel{
		enabled: true,
		raw: `{
			"requirements":[{
				"id":"REQ-001",
				"title":"列表导出",
				"priority":"P1",
				"ruleRefs":["BR-001","XX-999"],
				"description":"支持按条件导出列表（来源：MAT-001）",
				"coreFlow":["选择条件后导出（来源：MAT-001）"],
				"exceptions":["超期超过 30 天禁止申请（待确认）"],
				"fields":[{"name":"导出范围","control":"下拉选择","validation":"必填","ruleRefs":["BR-001"]}],
				"interactions":["IF 未选择范围 -> 禁用导出按钮"],
				"acceptance":["Given 已选择范围，When 点击导出，Then 生成导出文件（来源：BR-001）"],
				"nonFunctional":{"performance":"导出 1 万行不超过 5 秒（待确认）","security":"仅本人可见","usability":"一键导出","compatibility":"主流浏览器","observability":"记录操作日志","maintainability":"复用导出服务"},
				"sources":["MAT-001","BR-001"],
				"pending":["待确认：导出格式"]
			}],
			"citations":[{"type":"material","id":"MAT-001","quote":"客户希望微信渠道也能查询订单。"},{"type":"knowledge","id":"FAKE-999"}],
			"pending":["待确认：导出上限"]
		}`,
	}

	var out specDraftAvailableReply
	callAssistant(t, Endpoint{
		Store:  store,
		Runner: model,
		ProjectGuard: func(_ http.ResponseWriter, _ *http.Request, workspaceID string, _ pgtype.UUID) bool {
			return workspaceID == testWorkspaceID
		},
	}, specDraftRequest("prd")).Want(http.StatusOK).JSON(&out)

	if !out.Available || out.Kind != DraftKindPRD {
		t.Fatalf("response = %+v, want an available PRD draft", out)
	}
	for _, want := range []string{
		"### REQ-001 列表导出",
		"- 关联规则：BR-001",
		"- 核心流程：",
		"- 异常流：",
		"- 非功能：",
		"- 验收标准：",
		"Given 已选择范围，When 点击导出，Then 生成导出文件（来源：BR-001）",
		"## 来源引用",
		"MAT-001《客户访谈纪要》",
		"## 待确认",
		"待确认：导出格式",
	} {
		if !strings.Contains(out.Body, want) {
			t.Fatalf("body missing %q:\n%s", want, out.Body)
		}
	}
	if strings.Contains(out.Body, "XX-999") || strings.Contains(out.Body, "FAKE-999") {
		t.Fatalf("body kept an unknown citation:\n%s", out.Body)
	}
	if len(out.Citations) != 1 || out.Citations[0].ID != "MAT-001" || out.Citations[0].Quote == "" {
		t.Fatalf("citations = %+v, want only the validated MAT-001 quote", out.Citations)
	}
	if len(out.Pending) != 2 {
		t.Fatalf("pending = %v, want per-requirement and top-level pending items", out.Pending)
	}

	if model.systemPrompt != specPrdSystemPrompt {
		t.Fatal("the model was not given the dedicated PRD spec prompt")
	}
	if model.systemPrompt == projectSystemPrompt || model.systemPrompt == workshopSystemPrompt {
		t.Fatal("docs.spec must not fall back to the generic project Q&A prompt")
	}
	for _, want := range []string{"核心流程", "异常流", "Given-When-Then", "非功能六项", "待确认", "不得编造"} {
		if !strings.Contains(model.systemPrompt, want) {
			t.Fatalf("PRD spec prompt missing %q", want)
		}
	}
	for _, want := range []string{
		"智能客服项目",
		"REQ-0241",
		"导出功能需求",
		"列表导出",
		"超期特批申请",
		"排除项：导入",
		"客户希望微信渠道也能查询订单。",
		"BR-001",
		"退款时限",
		"签收后 7 天内可退款。",
		"可用来源 ID",
	} {
		if !strings.Contains(model.userPrompt, want) {
			t.Fatalf("prompt missing %q:\n%s", want, model.userPrompt)
		}
	}
}

func TestSpecDraftUEDReadsUpstreamPRDAndRequiresStates(t *testing.T) {
	store := specStore(t)
	stagesID := store.folders[4].ID
	store.docs = append(store.docs, db.Doc{
		ID:          mustUUID(t, "bbbbbbbb-0000-0000-0000-000000000010"),
		WorkspaceID: store.folders[0].WorkspaceID,
		FolderID:    stagesID,
		Title:       "PRD - REQ-0241 导出功能需求",
		Revision:    2,
		Content: "- 项目：智能客服项目\n- 关联需求：REQ-0241\n- 文档类型：PRD\n- 状态/版本说明：AI 草稿\n- 来源知识条目：BR-001\n\n## 正文\n\n" +
			"### REQ-001 列表导出\n- 优先级：P1\n- 关联规则：BR-001\n- 字段：\n  - 导出范围 | 下拉选择 | 必填 | BR-001\n" +
			"- 交互规则：\n  - IF 未选择范围 -> 禁用导出按钮\n- 验收标准：\n  - Given 已选择范围，When 点击导出，Then 生成文件（来源：BR-001）\n",
	})
	model := &fakeModel{
		enabled: true,
		raw: `{
			"blocks":[{
				"id":"REQ-001",
				"title":"列表导出",
				"fields":[{"name":"导出范围","control":"下拉选择","validation":"必填","ruleRefs":["BR-001"]}],
				"interactions":["IF 未选择范围 -> 禁用导出按钮"],
				"acceptance":["Given 已选择范围，When 点击导出，Then 生成文件（来源：BR-001）"],
				"states":{"normal":"正常导出并下载文件（来源：MAT-001）","empty":"无数据时提示暂无导出内容","loading":"导出中展示进度并禁用按钮","error":"导出失败时提示重试并保留筛选条件","boundary":"单次最多导出 1 万行（待确认）"},
				"sources":["MAT-001","BR-001"]
			}],
			"citations":[{"type":"material","id":"MAT-001"}],
			"pending":["待确认：单次导出上限"]
		}`,
	}

	var out specDraftAvailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, specDraftRequest("ued")).
		Want(http.StatusOK).JSON(&out)

	if !out.Available || out.Kind != DraftKindUED {
		t.Fatalf("response = %+v, want an available UED draft", out)
	}
	for _, want := range []string{
		"## REQ-001 列表导出",
		"- 字段：导出范围（下拉选择，必填） 关联 BR-001",
		"- 交互：IF 未选择范围 -> 禁用导出按钮",
		"- 验收：Given 已选择范围，When 点击导出，Then 生成文件（来源：BR-001）",
		"- 状态覆盖：",
		"  - 正常：正常导出并下载文件（来源：MAT-001）",
		"  - 空状态：无数据时提示暂无导出内容",
		"  - 加载中：导出中展示进度并禁用按钮",
		"  - 异常：导出失败时提示重试并保留筛选条件",
		"  - 边界：单次最多导出 1 万行（待确认）",
	} {
		if !strings.Contains(out.Body, want) {
			t.Fatalf("body missing %q:\n%s", want, out.Body)
		}
	}
	if model.systemPrompt != specUedSystemPrompt {
		t.Fatal("the model was not given the dedicated UED spec prompt")
	}
	for _, want := range []string{"正常", "空状态", "加载中", "异常", "边界", "不适用：理由", "Given-When-Then", "不得编造"} {
		if !strings.Contains(model.systemPrompt, want) {
			t.Fatalf("UED spec prompt missing %q", want)
		}
	}
	for _, want := range []string{"【上游 PRD】", "PRD - REQ-0241 导出功能需求", "导出范围 | 下拉选择", "BR-001", "可用来源 ID"} {
		if !strings.Contains(model.userPrompt, want) {
			t.Fatalf("UED prompt missing %q:\n%s", want, model.userPrompt)
		}
	}
}

func TestSpecDraftUEDUnavailableWithoutRegisteredPRD(t *testing.T) {
	store := specStore(t)
	model := &fakeModel{enabled: true, raw: `{"blocks":[]}`}

	var out unavailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, specDraftRequest("ued")).
		Want(http.StatusOK).JSON(&out)
	if out.Available || out.Reason != reasonSpecUpstreamMissing {
		t.Fatalf("response = %+v, want unavailable with the missing PRD reason", out)
	}
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none without an upstream PRD", model.calls)
	}
}

func TestSpecDraftShortCircuitsWhenModelUnconfigured(t *testing.T) {
	store := specStore(t)
	model := &fakeModel{enabled: false, raw: `{}`}

	var out unavailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, specDraftRequest("prd")).
		Want(http.StatusOK).JSON(&out)
	if out.Available || strings.TrimSpace(out.Reason) == "" {
		t.Fatalf("response = %+v, want unavailable with a reason", out)
	}
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none while the model is unconfigured", model.calls)
	}
	if len(store.reads) != 1 || store.reads[0] != "GetMemberByUserAndWorkspace" {
		t.Fatalf("reads = %v, want only the membership check", store.reads)
	}
}

func TestSpecDraftRejectsMalformedRequestsAndOutput(t *testing.T) {
	store := specStore(t)
	model := &fakeModel{enabled: true, raw: `not json`}

	bad := specDraftRequest("prd")
	bad["draftKind"] = "doc"
	callAssistant(t, Endpoint{Store: store, Runner: model}, bad).Want(http.StatusBadRequest)

	missing := specDraftRequest("prd")
	missing["requirementId"] = ""
	callAssistant(t, Endpoint{Store: store, Runner: model}, missing).Want(http.StatusBadRequest)
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none for rejected requests", model.calls)
	}

	var out unavailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, specDraftRequest("prd")).
		Want(http.StatusOK).JSON(&out)
	if out.Available || out.Reason != reasonBadModelOutput {
		t.Fatalf("response = %+v, want an unusable-output reason", out)
	}
}
