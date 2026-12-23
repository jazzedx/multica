// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { RunFacts, RunTaskFact } from "./contract";
import { flowFromWorkflow } from "./workflow";
import { projectCollabGraph } from "./projection";
import { fixedHandoffTarget } from "./handoff";
import { analysisFingerprint, buildAnalysisRequest, type AnalysisFinding, type AnalysisPackage } from "./mika-analysis";
import { summarizeAutoPrompt } from "./mika-chat";
import {
  MikaWorkbench,
  type MikaChatModelView,
  type MikaHandoffModel,
  type MikaReviewModel,
  type MikaStageProductModel,
  type MikaWorkbenchProps,
} from "./mika-workbench";
import { initialWorkbenchState } from "./workbench-state";
import type { StageProduct } from "./stage-products";
import type { WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";

vi.mock("@multica/views/navigation", () => ({
  AppLink: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));

vi.mock("@multica/core/docs", () => ({
  docDetailOptions: (wsId: string, id: string) => ({
    queryKey: ["doc-preview", wsId, id],
    queryFn: () => Promise.resolve({ id, title: "架构设计文档", content: "## 架构设计\n真实文档内容" }),
  }),
}));

const NAMES = {
  stage_1: "需求澄清/拆分(UED按需)",
  stage_2: "开发方案设计",
  stage_3: "开发/单元测试",
  stage_4: "业务测试",
  stage_5: "产物汇总（测试截图/修改文件清单/遗留问题）",
  stage_6: "人工审核",
  stage_7: "合并/上线",
  stage_8: "复盘(知识沉淀)",
};

const workflow = {
  id: "wf-unified",
  workspace_id: "ws-1",
  name: "线性研发流水线",
  description: "",
  is_default: false,
  owner_id: "user-1",
  steps: [1, 2, 3, 4, 5, 6, 7, 8].map((number) => ({
    status_key: `stage_${number}`,
    handler: number === 6 ? { type: "member", id: "user-1" } : { type: "agent", id: `agent-${number}` },
    instructions: "",
  })),
  project_ids: ["p1"],
  created_at: "2026-12-19T00:00:00Z",
  updated_at: "2026-12-19T00:00:00Z",
};

const CONFIG = flowFromWorkflow(workflow as never, NAMES).config;

const DIRECTORY: WorkbenchDirectory = {
  agents: [
    { id: "agent-1", name: "Clarifier" },
    { id: "agent-2", name: "Architect" },
    { id: "agent-3", name: "Engineer" },
    { id: "agent-4", name: "Tester" },
    { id: "agent-5", name: "Archivist" },
    { id: "agent-7", name: "Releaser" },
    { id: "agent-8", name: "Archivist" },
  ],
  members: [{ id: "member-1", name: "张三", userId: "user-1" }],
  squads: [{ id: "squad-1", name: "需求小队", leaderId: "agent-1", members: [] }],
};

const RUNNING_TASK: RunTaskFact = {
  record: {
    dispatch_key: "stage_3.agent-agent-3.handoff",
    parent_issue_id: "root-uuid",
    child_issue_id: "child-1",
    source_step: "stage_3",
    target: { kind: "agent", id: "agent-3" },
    stage: 1,
    start_mode: "now",
    status: "created",
  },
  title: "实现需求",
  issueStatus: "in_progress",
  issueCategory: "started",
  run: { task_id: "task-1", status: "running" },
  dispatchedBy: null,
};

function world(factsPatch: Partial<RunFacts> = {}): {
  snapshot: WorkbenchSnapshot;
  graph: ReturnType<typeof projectCollabGraph>;
  state: ReturnType<typeof initialWorkbenchState>;
} {
  const facts: RunFacts = {
    currentStep: "stage_3",
    approvedGates: [],
    acceptedSteps: [],
    tasks: [RUNNING_TASK],
    returns: [],
    artifacts: [],
    ...factsPatch,
  };
  const snapshot: WorkbenchSnapshot = {
    config: CONFIG,
    squad: { roles: {}, squad: null, humanInSquad: false, unbound: [] },
    squadLeaders: {},
    facts,
    handoffs: [],
    taskLinks: {},
    docHref: () => null,
  };
  const state = initialWorkbenchState({
    config: CONFIG,
    position: { currentStep: facts.currentStep, approvedGates: [...facts.approvedGates] },
    rootIssueId: "root-uuid",
    rootIssueKey: "MULT-144",
  });
  return { snapshot, graph: projectCollabGraph(snapshot), state };
}

const PKG: AnalysisPackage = {
  goal: "支持供应商资质线上审核",
  scope: ["供应商自助上传资质", "审核员在线复核"],
  exclusions: ["不对接工商外部 API"],
  deliverables: ["资质审核页面"],
  acceptance: ["上传后 1 个工作日内可复核"],
  openQuestions: ["黑名单是否一期接入"],
};

const FINDING: AnalysisFinding = {
  pkg: PKG,
  fingerprint: analysisFingerprint(PKG),
  messageId: "m2",
};

function chatModel(patch: Partial<MikaChatModelView> = {}): MikaChatModelView {
  return {
    availability: "ready",
    unavailableReason: null,
    items: [],
    analysis: null,
    historyLoading: false,
    historyError: null,
    pending: false,
    sending: false,
    sendError: null,
    onSend: vi.fn(),
    onAnalyze: vi.fn(),
    ...patch,
  };
}

function handoffModel(patch: Partial<MikaHandoffModel> = {}): MikaHandoffModel {
  return {
    target: fixedHandoffTarget(CONFIG, DIRECTORY, "Mika").target,
    problem: null,
    handedOff: false,
    busy: false,
    error: null,
    onHandoff: vi.fn(),
    ...patch,
  };
}

function productsModel(patch: Partial<MikaStageProductModel> = {}): MikaStageProductModel {
  return {
    tasks: [],
    products: [],
    loading: false,
    error: null,
    retry: vi.fn(),
    ...patch,
  };
}

function reviewModel(patch: Partial<MikaReviewModel> = {}): MikaReviewModel {
  return {
    busy: false,
    error: null,
    notice: null,
    onApprove: vi.fn(),
    onReturn: vi.fn(),
    onCompleteRelease: vi.fn(),
    ...patch,
  };
}

function product(patch: Partial<StageProduct> & Pick<StageProduct, "id" | "stageId" | "kind" | "title">): StageProduct {
  return {
    taskId: null,
    taskLabel: null,
    versionOrTime: null,
    href: null,
    source: "doc",
    ...patch,
  };
}

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return { ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>), client };
}

/** 左侧「阶段产物」默认收起；需要查看明细时显式展开。 */
function expandProducts() {
  const collapsed = screen.getByRole("region", { name: "阶段产物" });
  fireEvent.click(within(collapsed).getByRole("button", { name: "展开阶段产物" }));
  return screen.getByRole("region", { name: "阶段产物" });
}

function setup(overrides: Partial<MikaWorkbenchProps> = {}, factsPatch: Partial<RunFacts> = {}) {
  const { snapshot, graph, state } = world(factsPatch);
  const props: MikaWorkbenchProps = {
    state,
    graph,
    snapshot,
    directory: DIRECTORY,
    dispatch: vi.fn(),
    chat: chatModel(),
    analysisConfirmed: false,
    onConfirmAnalysis: vi.fn(),
    handoff: handoffModel(),
    products: productsModel(),
    review: reviewModel(),
    mikaName: "Mika",
    wsId: "ws-1",
    requirement: { title: "协同工作台改造", identifier: "MULT-144" },
    ...overrides,
  };
  const view = renderWithClient(<MikaWorkbench {...props} />);
  return { ...view, props };
}

afterEach(() => {
  cleanup();
});

describe("MikaWorkbench fixed seven-stage strip", () => {
  it("顶部严格呈现固定 7 阶段与真实处理者、状态小角标和当前阶段，无旧阶段名称残留", () => {
    setup();
    const strip = screen.getByRole("region", { name: "流程阶段" });
    const buttons = within(strip).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "第 1 阶段，需求分析/拆分",
      "第 2 阶段，开发方案设计",
      "第 3 阶段，开发",
      "第 4 阶段，业务测试",
      "第 5 阶段，人工审核",
      "第 6 阶段，打回或者合并上线",
      "第 7 阶段，复盘",
    ]);
    const current = buttons.filter((button) => button.getAttribute("aria-current") === "step");
    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute("aria-label")).toBe("第 3 阶段，开发");
    expect(within(current[0]!).getByText("当前阶段")).toBeTruthy();
    expect(within(current[0]!).getByText("进行中")).toBeTruthy();
    expect(within(current[0]!).getByText("处理者：Engineer（智能体）")).toBeTruthy();
    expect(within(buttons[0]!).getByText("处理者：Mika")).toBeTruthy();
    expect(within(buttons[1]!).getByText("处理者：Architect（智能体）")).toBeTruthy();
    expect(within(buttons[4]!).getByText("处理者：张三（人员）")).toBeTruthy();
    expect(within(buttons[4]!).getByText("需人工确认")).toBeTruthy();
    expect(within(buttons[5]!).getByText("处理者：Releaser（智能体）")).toBeTruthy();
    expect(within(buttons[6]!).getByText("处理者：Archivist（智能体）")).toBeTruthy();

    expect(screen.getByRole("region", { name: "阶段产物" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Mika 对话" })).toBeTruthy();
    for (const old of [
      "需求澄清/拆分(UED按需)",
      "开发/单元测试",
      "产物汇总（测试截图/修改文件清单/遗留问题）",
      "复盘(知识沉淀)",
    ]) {
      expect(document.body.textContent).not.toContain(old);
    }
  });

  it("流程未启动时不伪造当前阶段，提示交给小队后从需求分析/拆分开始推进", () => {
    setup({}, { currentStep: null, tasks: [], approvedGates: [] });
    const strip = screen.getByRole("region", { name: "流程阶段" });
    expect(
      within(strip)
        .getAllByRole("button")
        .filter((button) => button.getAttribute("aria-current") === "step"),
    ).toHaveLength(0);
    expect(screen.getByText("流程尚未启动；交给小队后从「需求分析/拆分」开始推进。")).toBeTruthy();
    const products = screen.getByRole("region", { name: "阶段产物" });
    expect(within(products).getAllByText(/待产出/).length).toBeGreaterThan(0);
    expect(within(products).getAllByText("处理者：Mika").length).toBeGreaterThan(0);
  });

  it("阶段推进后当前阶段、状态小角标与门禁卡片跟随真实事实刷新", () => {
    const { props, unmount } = setup({}, { currentStep: "stage_3" });
    unmount();
    const next = world({ currentStep: "stage_6", approvedGates: [], tasks: [] });
    renderWithClient(
      <MikaWorkbench
        {...props}
        state={next.state}
        graph={next.graph}
        snapshot={next.snapshot}
        chat={chatModel({ items: [{ id: "m1", role: "assistant", text: "已到人工审核阶段", at: "10:02" }] })}
      />,
    );
    const strip = screen.getByRole("region", { name: "流程阶段" });
    const current = within(strip)
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-current") === "step");
    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute("aria-label")).toBe("第 5 阶段，人工审核");
    expect(within(current[0]!).getByText("待审核")).toBeTruthy();
    expect(within(current[0]!).getByText("需人工确认")).toBeTruthy();
    const flowCard = screen.getByRole("region", { name: "当前阶段" });
    expect(within(flowCard).getByText("阶段「人工审核」正在等待人工确认。")).toBeTruthy();
    expect(within(flowCard).getByRole("button", { name: "查看人工审核" })).toBeTruthy();
    expect(within(flowCard).queryByText(/处理者：/)).toBeNull();
    expect(within(flowCard).queryByText("待审核")).toBeNull();
  });
});

describe("MikaWorkbench 顶部收敛", () => {
  it("当前阶段卡片压成一行，指引后保留主操作按钮且不重复状态与处理者", () => {
    setup();
    const flowCard = screen.getByRole("region", { name: "当前阶段" });
    expect(within(flowCard).getByText("当前阶段")).toBeTruthy();
    expect(within(flowCard).getByText("3. 开发")).toBeTruthy();
    expect(within(flowCard).getByText("选择阶段条中的阶段可查看详情与产物。")).toBeTruthy();
    expect(within(flowCard).getByRole("button", { name: "阶段详情" })).toBeTruthy();
    expect(within(flowCard).queryByText("进行中")).toBeNull();
    expect(within(flowCard).queryByText(/处理者：/)).toBeNull();
  });

  it("流程未启动与全部完成时保留清晰的一句提示", () => {
    setup({}, { currentStep: null, approvedGates: [], tasks: [] });
    const flowCard = screen.getByRole("region", { name: "当前阶段" });
    expect(within(flowCard).getByText("流程尚未启动；交给小队后从「需求分析/拆分」开始推进。")).toBeTruthy();
    cleanup();
    setup(
      {},
      {
        currentStep: null,
        approvedGates: CONFIG.gates.map((gate) => gate.id),
        acceptedSteps: CONFIG.steps.map((step) => step.id),
        tasks: [],
      },
    );
    expect(screen.getByRole("region", { name: "当前阶段" }).textContent).toContain("全部阶段已完成。");
  });

  it("页头只保留需求标题、编号与协同图按钮，流程来源收进协同图抽屉", () => {
    const source = "流程来源：线性研发流水线 · wf-unified";
    setup({ source });
    const title = screen.getByRole("heading", { level: 1, name: "协同工作台改造" });
    const header = title.closest("header");
    expect(header).not.toBeNull();
    expect(within(header!).queryByText("人机协同工作台")).toBeNull();
    expect(within(header!).queryByText(/流程来源/)).toBeNull();
    expect(within(header!).queryByText(/wf-unified/)).toBeNull();
    expect(within(header!).getByText("MULT-144")).toBeTruthy();
    expect(within(header!).getByRole("button", { name: "查看协同图" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "查看协同图" }));
    const drawer = screen.getByRole("complementary", { name: "协同图" });
    expect(within(drawer).getByText(source)).toBeTruthy();
    expect(within(header!).queryByText(/wf-unified/)).toBeNull();
  });
});

describe("MikaWorkbench stage product areas", () => {
  const TASKS = [
    { id: "child-1", identifier: "MULT-101", title: "登录", status: "in_progress", href: "/issues/child-1" },
    { id: "child-2", identifier: "MULT-102", title: "导出", status: "done", href: "/issues/child-2" },
  ];
  const PRODUCTS: StageProduct[] = [
    product({
      id: "doc:stage_2:doc-1",
      stageId: "design",
      kind: "document",
      title: "架构设计文档",
      docId: "doc-1",
      href: "/docs/doc-1",
      source: "doc",
      author: { type: "agent", id: "agent-architect", name: "Architect" },
    }),
    product({
      id: "attachment:child-1:a2",
      stageId: "develop",
      kind: "attachment",
      title: "自测记录.md",
      taskId: "child-1",
      taskLabel: "MULT-101 登录",
      href: "/att/a2",
      source: "attachment",
    }),
    product({
      id: "attachment:child-2:a3",
      stageId: "develop",
      kind: "test_report",
      title: "登录测试报告.xlsx",
      taskId: "child-2",
      taskLabel: "MULT-102 导出",
      href: "/att/a3",
      source: "attachment",
    }),
    product({
      id: "mr:child-1:pr1:release",
      stageId: "release",
      kind: "mr",
      title: "!12 登录实现",
      taskId: "child-1",
      taskLabel: "MULT-101 登录",
      href: "https://gl/mr/12",
      source: "mr",
      meta: "已合并",
    }),
    product({
      id: "return:0",
      stageId: "release",
      kind: "record",
      title: "打回记录：人工审核 → 开发",
      source: "return",
      meta: "修改中",
    }),
  ];

  it("点击阶段切换产物区，按拆分任务分组展示并可切换全部任务/单任务", () => {
    setup({
      products: productsModel({ tasks: TASKS, products: PRODUCTS }),
      chat: chatModel({ items: [{ id: "m1", role: "assistant", text: "请查看产物", at: "10:02" }] }),
    });
    const strip = screen.getByRole("region", { name: "流程阶段" });
    fireEvent.click(within(strip).getByRole("button", { name: "第 3 阶段，开发" }));
    const area = expandProducts();
    expect(within(area).getByRole("heading", { name: "3. 开发" })).toBeTruthy();
    expect(within(area).getByText("按拆分任务查看")).toBeTruthy();
    expect(within(area).getByText("MULT-101 登录")).toBeTruthy();
    expect(within(area).getByText("MULT-102 导出")).toBeTruthy();
    expect(within(area).getByRole("button", { name: "预览：自测记录.md" })).toBeTruthy();
    expect(within(area).getByRole("button", { name: "预览：登录测试报告.xlsx" })).toBeTruthy();

    fireEvent.click(within(area).getByRole("button", { name: "MULT-101" }));
    expect(within(area).getByRole("button", { name: "预览：自测记录.md" })).toBeTruthy();
    expect(within(area).queryByRole("button", { name: "预览：登录测试报告.xlsx" })).toBeNull();
    fireEvent.click(within(area).getByRole("button", { name: "全部任务" }));
    expect(within(area).getByRole("button", { name: "预览：登录测试报告.xlsx" })).toBeTruthy();
  });

  it("点击产物卡片在右侧预览面板打开原链接与真实文档内容", async () => {
    setup({ products: productsModel({ tasks: TASKS, products: PRODUCTS }) });
    fireEvent.click(screen.getByRole("button", { name: "第 2 阶段，开发方案设计" }));
    expandProducts();
    fireEvent.click(screen.getByRole("button", { name: "预览：架构设计文档" }));
    const preview = screen.getByRole("complementary", { name: "产物预览" });
    expect(within(preview).getByText("架构设计文档")).toBeTruthy();
    expect(within(preview).getByText("文档")).toBeTruthy();
    expect(within(preview).getByText("Architect")).toBeTruthy();
    expect(within(preview).getByRole("link", { name: "打开原链接" }).getAttribute("href")).toBe("/docs/doc-1");
    await waitFor(() => expect(within(preview).getByText(/真实文档内容/)).toBeTruthy());
    fireEvent.click(within(preview).getByRole("button", { name: "关闭预览" }));
    expect(screen.queryByRole("complementary", { name: "产物预览" })).toBeNull();
  });

  it("阶段产物加载中、加载失败可重试，未产出时显示待产出与处理者", () => {
    const retry = vi.fn();
    const { rerender, props } = setup({ products: productsModel({ loading: true, retry }) });
    expect(screen.getByText("正在加载阶段产物…")).toBeTruthy();

    const client = new QueryClient();
    rerender(
      <QueryClientProvider client={client}>
        <MikaWorkbench {...props} products={productsModel({ error: "阶段产物加载失败：网络不可用", retry })} />
      </QueryClientProvider>,
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("阶段产物加载失败：网络不可用");
    fireEvent.click(within(alert).getByRole("button", { name: "重试" }));
    expect(retry).toHaveBeenCalledTimes(1);

    cleanup();
    setup({}, { currentStep: "stage_4", tasks: [] });
    const area = expandProducts();
    expect(within(area).getAllByText(/待产出/).length).toBeGreaterThan(0);
    expect(within(area).getAllByText("处理者：Tester（智能体）").length).toBeGreaterThan(0);
    expect(within(area).getByText("该阶段还没有产出；处理者可继续推进，产出后会自动显示在这里。")).toBeTruthy();
  });

  it("阶段 5 人工审核可查看全量产物并通过；打回必须带原因与回退阶段", () => {
    const review = reviewModel();
    setup({ review }, { currentStep: "stage_6", tasks: [] });
    const area = expandProducts();
    expect(within(area).getByRole("heading", { name: "5. 人工审核" })).toBeTruthy();
    const actions = within(area).getByRole("region", { name: "人工审核操作" });

    fireEvent.click(within(actions).getByRole("button", { name: "通过" }));
    expect(review.onApprove).toHaveBeenCalledTimes(1);

    fireEvent.click(within(actions).getByRole("button", { name: "打回" }));
    expect(within(actions).getByText("请填写打回原因。")).toBeTruthy();
    expect(review.onReturn).not.toHaveBeenCalled();

    fireEvent.change(within(actions).getByLabelText("回退阶段"), { target: { value: "develop" } });
    fireEvent.change(within(actions).getByLabelText("打回原因"), { target: { value: "  接口契约缺失  " } });
    fireEvent.click(within(actions).getByRole("button", { name: "打回" }));
    expect(review.onReturn).toHaveBeenCalledWith({ targetViewId: "develop", reason: "  接口契约缺失  " });
  });

  it("阶段 6 打回或者合并上线同时提供打回（可退回到人工审核）与完成合并上线两条路径", () => {
    const review = reviewModel();
    const products = productsModel({ tasks: TASKS, products: PRODUCTS });
    setup({ review, products }, { currentStep: "stage_7", tasks: [] });
    const area = expandProducts();
    expect(within(area).getByRole("heading", { name: "6. 打回或者合并上线" })).toBeTruthy();
    expect(within(area).getByText("!12 登录实现")).toBeTruthy();
    expect(within(area).getByText("已合并")).toBeTruthy();
    expect(within(area).getByText("打回记录：人工审核 → 开发")).toBeTruthy();

    const actions = within(area).getByRole("region", { name: "合并上线操作" });
    fireEvent.click(within(actions).getByRole("button", { name: "完成合并上线" }));
    expect(review.onCompleteRelease).toHaveBeenCalledTimes(1);

    const target = within(actions).getByLabelText("回退阶段") as HTMLSelectElement;
    expect(Array.from(target.options).map((option) => option.value)).toEqual([
      "analysis",
      "design",
      "develop",
      "test",
      "review",
    ]);
    fireEvent.change(target, { target: { value: "review" } });
    fireEvent.change(within(actions).getByLabelText("打回原因"), { target: { value: "测试未通过" } });
    fireEvent.click(within(actions).getByRole("button", { name: "打回" }));
    expect(review.onReturn).toHaveBeenCalledWith({ targetViewId: "review", reason: "测试未通过" });
  });

  it("人工审核/合并操作失败与成功提示原样展示", () => {
    setup(
      {
        review: reviewModel({
          busy: false,
          error: "平台拒绝",
          notice: "人工审核已通过，流程进入「打回或者合并上线」。",
        }),
      },
      { currentStep: "stage_6", tasks: [] },
    );
    expandProducts();
    expect(screen.getByText("人工审核操作失败：平台拒绝")).toBeTruthy();
    expect(screen.getByText("人工审核已通过，流程进入「打回或者合并上线」。")).toBeTruthy();
  });
});

describe("MikaWorkbench chat and analysis", () => {
  it("空对话时显示真实空态与发起分析入口，不显示假回复", () => {
    const chat = chatModel({ items: [], analysis: null });
    setup({ chat });
    expect(screen.getByText("把需求交给 Mika 先分析")).toBeTruthy();
    expect(screen.getByRole("region", { name: "需求分析结果" }).textContent).toContain("Mika 还没有产出结构化的需求分析结果");
    const analyze = screen.getByRole("button", { name: "让 Mika 分析当前需求" });
    fireEvent.click(analyze);
    expect(chat.onAnalyze).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "交给小队" })).toHaveProperty("disabled", true);
  });

  it("展示 Mika 对话历史、结构化分析包与固定小队处理者，确认前不派发", () => {
    const chat = chatModel({
      items: [
        { id: "m1", role: "user", text: "希望支持供应商资质线上审核", at: "10:01" },
        { id: "m2", role: "assistant", text: "我理解的目标是缩短审核周期，请确认。", at: "10:02" },
      ],
      analysis: FINDING,
    });
    const handoff = handoffModel();
    const { props } = setup({ chat, handoff });

    const region = screen.getByRole("region", { name: "Mika 对话" });
    expect(within(region).getByText("希望支持供应商资质线上审核")).toBeTruthy();
    expect(within(region).getByText("我理解的目标是缩短审核周期，请确认。")).toBeTruthy();
    expect(within(region).getAllByText("Mika").length).toBeGreaterThan(0);

    const analysis = screen.getByRole("region", { name: "需求分析结果" });
    for (const text of [
      "支持供应商资质线上审核",
      "供应商自助上传资质",
      "审核员在线复核",
      "不对接工商外部 API",
      "上传后 1 个工作日内可复核",
      "黑名单是否一期接入",
      "目标",
      "排除项",
      "待确认项",
    ]) {
      expect(within(analysis).getByText(text)).toBeTruthy();
    }

    const handoffRegion = screen.getByRole("region", { name: "交给固定小队" });
    expect(within(handoffRegion).getByText("Architect（智能体）")).toBeTruthy();
    expect(within(handoffRegion).getByText("2. 开发方案设计")).toBeTruthy();
    expect(
      within(handoffRegion).getByText("承接人来自工作流阶段配置，不提供临时选择；需要变更请到既有流程配置入口。"),
    ).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(document.querySelector("select")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "确认分析结果" }));
    expect(props.onConfirmAnalysis).toHaveBeenCalledTimes(1);
    const disabledHandoff = within(handoffRegion).getByRole("button", { name: "交给小队" }) as HTMLButtonElement;
    expect(disabledHandoff.disabled).toBe(true);
    fireEvent.click(disabledHandoff);
    expect(handoff.onHandoff).not.toHaveBeenCalled();
    expect(within(handoffRegion).getByText("请先确认分析结果，再交给小队。")).toBeTruthy();
  });

  it("确认后按钮可用并可交给固定小队，但分析包修订后需要重新确认", () => {
    const chat = chatModel({
      items: [{ id: "m1", role: "assistant", text: "请确认。", at: "10:02" }],
      analysis: FINDING,
    });
    const handoff = handoffModel();
    const { props, rerender } = setup({ chat, handoff, analysisConfirmed: true });

    const handoffRegion = screen.getByRole("region", { name: "交给固定小队" });
    expect(screen.getAllByText("已确认分析结果").length).toBeGreaterThan(0);
    expect(screen.getByText(/已确认。点击「交给小队」之前不会创建派发/)).toBeTruthy();
    const button = within(handoffRegion).getByRole("button", { name: "交给小队" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(handoff.onHandoff).toHaveBeenCalledTimes(1);
    expect(props.dispatch).not.toHaveBeenCalled();

    const revised: AnalysisPackage = { ...PKG, scope: [...PKG.scope, "审核结果回写"] };
    const revisedFinding: AnalysisFinding = {
      pkg: revised,
      fingerprint: analysisFingerprint(revised),
      messageId: "m4",
    };
    rerender(
      <MikaWorkbench
        {...props}
        chat={{ ...chat, analysis: revisedFinding }}
        analysisConfirmed={revisedFinding.fingerprint === FINDING.fingerprint}
      />,
    );
    const again = within(screen.getByRole("region", { name: "交给固定小队" })).getByRole("button", {
      name: "交给小队",
    }) as HTMLButtonElement;
    expect(again.disabled).toBe(true);
    expect(screen.getByText("审核结果回写")).toBeTruthy();
  });

  it("已交给小队后不再提供可点击的派发按钮，显示已交接与后续说明", () => {
    const handoff = handoffModel({ handedOff: true, onHandoff: vi.fn() });
    setup({
      chat: chatModel({ analysis: FINDING, items: [{ id: "m1", role: "assistant", text: "请确认。", at: "10:02" }] }),
      analysisConfirmed: true,
      handoff,
    });
    const region = screen.getByRole("region", { name: "交给固定小队" });
    expect(within(region).getByText("已交给小队")).toBeTruthy();
    expect(
      within(region).getByText("已交给「Architect（智能体）」，后续由其按阶段推进；你可以继续与 Mika 对话协调。"),
    ).toBeTruthy();
    expect(within(region).queryByRole("button", { name: "交给小队" })).toBeNull();
    expect(handoff.onHandoff).not.toHaveBeenCalled();
  });

  it("交接失败时显示真实失败原因，不显示已交给小队", () => {
    const handoff = handoffModel({ error: "平台拒绝了该请求" });
    setup({
      chat: chatModel({ analysis: FINDING, items: [{ id: "m1", role: "assistant", text: "请确认。", at: "10:02" }] }),
      analysisConfirmed: true,
      handoff,
    });
    const region = screen.getByRole("region", { name: "交给固定小队" });
    expect(within(region).getByRole("alert").textContent).toContain("交给小队失败：平台拒绝了该请求");
    expect(within(region).queryByText("已交给小队")).toBeNull();
    expect(within(region).getByRole("button", { name: "交给小队" })).toBeTruthy();
  });

  it("无可用固定处理者时按钮禁用并显示真实原因", () => {
    const lookup = fixedHandoffTarget({ steps: [], gates: [] }, DIRECTORY);
    setup({
      chat: chatModel({ analysis: FINDING, items: [{ id: "m1", role: "assistant", text: "请确认。", at: "10:02" }] }),
      analysisConfirmed: true,
      handoff: handoffModel({ target: null, problem: lookup.problem }),
    });
    const region = screen.getByRole("region", { name: "交给固定小队" });
    expect(within(region).getByText(lookup.problem ?? "")).toBeTruthy();
    expect(lookup.problem).toContain("无可用小队");
    expect((within(region).getByRole("button", { name: "交给小队" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Mika 不可用或对话加载失败时明确提示，不显示输入框和假回复", () => {
    setup({
      chat: chatModel({
        availability: "unavailable",
        unavailableReason: "当前工作区还没有可用的 Mika 智能体，请先在智能体页启用 Mika，再回到本页对话。",
      }),
    });
    expect(screen.getByRole("alert").textContent).toContain("当前工作区还没有可用的 Mika 智能体");
    expect(screen.queryByLabelText("Mika 对话输入")).toBeNull();
    expect(screen.queryByText("Mika 正在思考…")).toBeNull();
    expect(screen.queryByText("我")).toBeNull();

    cleanup();
    setup({ chat: chatModel({ historyError: "Mika 对话加载失败：网络不可用" }) });
    expect(screen.getByText("Mika 对话加载失败：网络不可用")).toBeTruthy();
  });

  it("输入框发送、Shift+Enter 换行与空消息禁用", () => {
    const chat = chatModel({ items: [{ id: "m1", role: "assistant", text: "你好", at: "10:02" }] });
    setup({ chat });
    const sendButton = screen.getByRole("button", { name: "发送" }) as HTMLButtonElement;
    expect(sendButton.disabled).toBe(true);
    const input = screen.getByLabelText("Mika 对话输入") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "第一行" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(chat.onSend).not.toHaveBeenCalled();
    expect(sendButton.disabled).toBe(false);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(chat.onSend).toHaveBeenCalledWith("第一行");
    expect(input.value).toBe("");
  });

  it("等待回复时显示 Mika 正在思考，发送失败时显示原因", () => {
    setup({
      chat: chatModel({
        items: [{ id: "m1", role: "user", text: "分析一下", at: "10:01" }],
        pending: true,
        sendError: "消息发送失败：网络不可用",
      }),
    });
    expect(screen.getByText("Mika 正在思考…")).toBeTruthy();
    expect(screen.getByText("消息发送失败：网络不可用")).toBeTruthy();
  });
});

describe("MikaWorkbench drawer and graph", () => {
  it("右侧抽屉默认收起；聊天中的阶段详情打开详情抽屉，关闭后收起", () => {
    const { props } = setup();
    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "阶段详情" }));
    expect(props.dispatch).toHaveBeenCalledWith({ type: "select", selection: { kind: "step", id: "stage_3" } });
    const drawer = screen.getByRole("complementary", { name: "阶段详情" });
    expect(within(drawer).getByText("阶段详情")).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: "关闭抽屉" }));
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("查看协同图是次级只读入口，展示同一份七阶段与固定处理者映射", () => {
    const { props } = setup();
    const toggle = screen.getByRole("button", { name: "查看协同图" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    const drawer = screen.getByRole("complementary", { name: "协同图" });
    expect(
      within(drawer).getByText("只读视图：与顶部阶段、Mika 交接使用同一份 Workflow 与固定小队配置。"),
    ).toBeTruthy();
    expect(within(drawer).getByText("需求分析/拆分")).toBeTruthy();
    expect(within(drawer).getByText("复盘")).toBeTruthy();
    expect(within(drawer).getAllByText(/处理者：Architect（智能体）/).length).toBeGreaterThan(0);
    expect(within(drawer).getAllByText(/处理者：张三（人员）/).length).toBeGreaterThan(0);
    expect(within(drawer).getAllByText(/需人工确认/).length).toBeGreaterThan(0);
    for (const old of ["需求澄清/拆分(UED按需)", "开发/单元测试", "产物汇总（测试截图/修改文件清单/遗留问题）"]) {
      expect(drawer.textContent).not.toContain(old);
    }
    expect(props.dispatch).not.toHaveBeenCalled();

    const hide = screen.getByRole("button", { name: "收起协同图" });
    expect(hide.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(hide);
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("需求分析/拆分阶段的阶段详情展示分析内容，不落入调研工位", () => {
    const researchConfig = flowFromWorkflow(workflow as never, {
      ...NAMES,
      stage_1: "需求调研",
    }).config;
    const facts: RunFacts = {
      currentStep: "stage_1",
      approvedGates: [],
      acceptedSteps: [],
      tasks: [],
      returns: [],
      artifacts: [],
    };
    const snapshot: WorkbenchSnapshot = {
      config: researchConfig,
      squad: { roles: {}, squad: null, humanInSquad: false, unbound: [] },
      squadLeaders: {},
      facts,
      handoffs: [],
      taskLinks: {},
      docHref: () => null,
    };
    const state = initialWorkbenchState({
      config: researchConfig,
      position: { currentStep: "stage_1", approvedGates: [] },
      rootIssueId: "root-uuid",
      rootIssueKey: "MULT-144",
    });
    state.selection = { kind: "step", id: "stage_1" };
    renderWithClient(
      <MikaWorkbench
        state={state}
        graph={projectCollabGraph(snapshot)}
        snapshot={snapshot}
        directory={DIRECTORY}
        dispatch={vi.fn()}
        chat={chatModel()}
        analysisConfirmed={false}
        onConfirmAnalysis={vi.fn()}
        handoff={handoffModel()}
        products={productsModel()}
        review={reviewModel()}
        mikaName="Mika"
        wsId="ws-1"
        requirement={{ title: "协同工作台改造", identifier: "MULT-144" }}
        research={{ painPoints: [], flowNodes: [], questions: [] }}
        analysisBrief={{ items: [] }}
        assistantPicker={<button data-testid="mw-picker">Mika</button>}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "阶段详情" }));
    const drawer = screen.getByRole("complementary", { name: "阶段详情" });
    expect(within(drawer).getByText("还没有结构化的需求规格")).toBeTruthy();
    expect(within(drawer).queryByText("调研追问助手")).toBeNull();
    expect(within(drawer).queryByTestId("mw-picker")).toBeNull();
  });

  it("聊天中的门禁确认卡与人工审核阶段操作联动：点击查看人工审核切到阶段 5", () => {
    const review = reviewModel();
    setup({ review }, { currentStep: "stage_6", tasks: [] });
    fireEvent.click(screen.getByRole("button", { name: "查看人工审核" }));
    const strip = screen.getByRole("region", { name: "流程阶段" });
    expect(
      within(strip).getByRole("button", { name: "第 5 阶段，人工审核" }).getAttribute("aria-pressed"),
    ).toBe("true");
    const area = expandProducts();
    expect(within(area).getByRole("region", { name: "人工审核操作" })).toBeTruthy();
  });
});

describe("MikaWorkbench 下一步指引", () => {
  it("首屏显示当前阶段的下一步指引和主操作按钮，且与阶段条一致", () => {
    const chat = chatModel({ items: [], analysis: null });
    setup({ chat }, { currentStep: "stage_1", tasks: [] });
    const strip = screen.getByRole("region", { name: "流程阶段" });
    const current = within(strip)
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-current") === "step");
    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute("aria-label")).toBe("第 1 阶段，需求分析/拆分");

    const guide = screen.getByRole("region", { name: "下一步指引" });
    expect(within(guide).getByText("当前阶段：1. 需求分析/拆分")).toBeTruthy();
    expect(within(guide).queryByText(/负责人：/)).toBeNull();
    expect(within(guide).queryByText("未开始")).toBeNull();
    const action = within(guide).getByRole("button", { name: "让 Mika 分析需求" });
    fireEvent.click(action);
    expect(chat.onAnalyze).toHaveBeenCalledTimes(1);
  });

  it("已有分析结果时指引切换为查看分析结果，点击打开分析结果预览", () => {
    const chat = chatModel({
      analysis: FINDING,
      items: [{ id: "m1", role: "assistant", text: "请确认。", at: "10:02" }],
    });
    const analysisProduct = product({
      id: "analysis:package",
      stageId: "analysis",
      kind: "analysis",
      title: "需求分析结果",
      meta: "待确认",
      analysis: PKG,
      description: PKG.goal,
    });
    setup({ chat, products: productsModel({ products: [analysisProduct] }) }, { currentStep: "stage_1", tasks: [] });
    const guide = screen.getByRole("region", { name: "下一步指引" });
    expect(within(guide).getByRole("button", { name: "查看分析结果" })).toBeTruthy();
    fireEvent.click(within(guide).getByRole("button", { name: "查看分析结果" }));
    const preview = screen.getByRole("complementary", { name: "产物预览" });
    expect(within(preview).getAllByText("支持供应商资质线上审核").length).toBeGreaterThan(0);
  });

  it("分析结果已确认后指引主按钮为交给小队并调用交接", () => {
    const handoff = handoffModel();
    setup(
      { chat: chatModel({ analysis: FINDING, items: [] }), analysisConfirmed: true, handoff },
      { currentStep: "stage_1", tasks: [] },
    );
    const guide = screen.getByRole("region", { name: "下一步指引" });
    fireEvent.click(within(guide).getByRole("button", { name: "交给小队" }));
    expect(handoff.onHandoff).toHaveBeenCalledTimes(1);
  });

  it("人工审核阶段指引给出开始人工审核入口并切换到审核阶段操作", () => {
    const review = reviewModel();
    setup({ review }, { currentStep: "stage_6", tasks: [] });
    const guide = screen.getByRole("region", { name: "下一步指引" });
    expect(within(guide).getByText(/由 张三（人员） 审核/)).toBeTruthy();
    expect(within(guide).queryByText(/负责人：/)).toBeNull();
    expect(within(guide).getByText(/MULT-144「协同工作台改造」/)).toBeTruthy();
    const start = within(guide).getByRole("button", { name: "开始人工审核" });
    fireEvent.click(start);
    const strip = screen.getByRole("region", { name: "流程阶段" });
    expect(
      within(strip).getByRole("button", { name: "第 5 阶段，人工审核" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expandProducts();
    expect(screen.getByRole("region", { name: "人工审核操作" })).toBeTruthy();
  });
});

describe("MikaWorkbench 阶段产物与完成状态一致性", () => {
  it("阶段已完成但无产物时不再显示待产出，改为说明并给出明确动作", () => {
    const chat = chatModel({ items: [], analysis: null });
    const { props } = setup({ chat }, { currentStep: "stage_6", tasks: [] });
    fireEvent.click(screen.getByRole("button", { name: "第 1 阶段，需求分析/拆分" }));
    const area = expandProducts();
    expect(within(area).getByRole("heading", { name: "1. 需求分析/拆分" })).toBeTruthy();
    expect(within(area).queryByText(/待产出/)).toBeNull();
    expect(within(area).getByText("本阶段已标记完成，但暂未找到可展示的产物")).toBeTruthy();

    const analyze = within(area).getByRole("button", { name: "让 Mika 开始分析" });
    fireEvent.click(analyze);
    expect(chat.onAnalyze).toHaveBeenCalledTimes(1);

    fireEvent.click(within(area).getByRole("button", { name: "查看阶段详情" }));
    expect(props.dispatch).toHaveBeenCalledWith({ type: "select", selection: { kind: "step", id: "stage_1" } });
  });

  it("阶段已完成且有产物时展示产物摘要与卡片入口", () => {
    const record = product({
      id: "comment:root:c1",
      stageId: "analysis",
      kind: "record",
      title: "需求分析结果已生成",
      source: "comment",
      description: "目标与范围已确认",
    });
    setup({ products: productsModel({ products: [record] }) }, { currentStep: "stage_6", tasks: [] });
    fireEvent.click(screen.getByRole("button", { name: "第 1 阶段，需求分析/拆分" }));
    const area = expandProducts();
    expect(within(area).getByText("本阶段已记录 1 项产物，点击卡片查看详情。")).toBeTruthy();
    expect(within(area).getByRole("button", { name: "预览：需求分析结果已生成" })).toBeTruthy();
  });
});

describe("MikaWorkbench 人工审核待审对象", () => {
  it("人工审核阶段展示待审需求、提交人、审核内容与通过/打回入口", () => {
    const review = reviewModel();
    const products = productsModel({
      tasks: [
        { id: "child-1", identifier: "MULT-101", title: "登录", status: "in_progress", href: "/issues/child-1" },
      ],
      products: [
        product({
          id: "attachment:child-1:a2",
          stageId: "develop",
          kind: "attachment",
          title: "自测记录.md",
          taskId: "child-1",
          taskLabel: "MULT-101 登录",
          href: "/att/a2",
          source: "attachment",
          author: { type: "agent", id: "agent-tester", name: "Tester" },
        }),
      ],
    });
    setup({ review, products }, { currentStep: "stage_6", tasks: [] });
    const area = expandProducts();
    expect(within(area).getByRole("heading", { name: "5. 人工审核" })).toBeTruthy();
    const actions = within(area).getByRole("region", { name: "人工审核操作" });
    expect(within(actions).getByText("待审需求")).toBeTruthy();
    expect(within(actions).getByText("MULT-144 协同工作台改造")).toBeTruthy();
    expect(within(actions).getByText("提交人")).toBeTruthy();
    expect(within(actions).getByText("Tester")).toBeTruthy();
    expect(within(actions).getByText("审核内容")).toBeTruthy();
    expect(within(actions).getByText("前 4 个阶段共 1 项产物")).toBeTruthy();
    expect(within(area).getByRole("button", { name: "预览：自测记录.md" })).toBeTruthy();
    expect(within(actions).getByRole("button", { name: "通过" })).toBeTruthy();
    expect(within(actions).getByRole("button", { name: "打回" })).toBeTruthy();
  });
});

describe("MikaWorkbench 自动生成提示词折叠", () => {
  it("聊天区自动生成的长提示词默认折叠为摘要卡片，可展开和收起全文", () => {
    const prompt = buildAnalysisRequest({
      identifier: "MULT-144",
      title: "协同工作台改造",
      description: "文档工作台不易用，太抽象\n## 来源追溯\n- 来源：内部",
      stages: [{ title: "需求分析/拆分" }, { title: "人工审核" }],
    });
    const autoPrompt = summarizeAutoPrompt(prompt);
    expect(autoPrompt).not.toBeNull();
    const chat = chatModel({
      items: [
        { id: "u1", role: "user", text: prompt, at: "10:00", autoPrompt: autoPrompt! },
        { id: "u2", role: "user", text: "补充：价格策略待确认", at: "10:01" },
      ],
    });
    setup({ chat });
    const region = screen.getByRole("region", { name: "Mika 对话" });
    expect(within(region).getByText(autoPrompt!.title)).toBeTruthy();
    expect(within(region).getByText(autoPrompt!.summary)).toBeTruthy();
    expect(within(region).queryByText(/## 需求正文/)).toBeNull();
    expect(within(region).getByText("补充：价格策略待确认")).toBeTruthy();

    fireEvent.click(within(region).getByRole("button", { name: "展开全文" }));
    expect(within(region).getByText(/## 需求正文/)).toBeTruthy();
    expect(within(region).getByText(/## 来源追溯/)).toBeTruthy();
    const collapse = within(region).getByRole("button", { name: "收起全文" });
    fireEvent.click(collapse);
    expect(within(region).queryByText(/## 需求正文/)).toBeNull();
  });
});

describe("MikaWorkbench 阶段产物折叠与聊天产物卡片", () => {
  it("左侧阶段产物默认收起，保留当前阶段、处理者与已产出状态，可一键展开与收起", () => {
    const products = [
      product({
        id: "doc:stage_3:doc-1",
        stageId: "develop",
        kind: "document",
        title: "接口契约.md",
        docId: "doc-1",
        href: "/docs/doc-1",
        source: "doc",
        description: "接口契约全文",
      }),
    ];
    setup({ products: productsModel({ products }) }, { currentStep: "stage_3", tasks: [] });

    const collapsed = screen.getByRole("region", { name: "阶段产物" });
    expect(within(collapsed).getByText("3. 开发")).toBeTruthy();
    expect(within(collapsed).getByText("处理者：Engineer（智能体）")).toBeTruthy();
    expect(within(collapsed).getByText("已产出 1 项")).toBeTruthy();
    expect(within(collapsed).getByRole("button", { name: "展开阶段产物" })).toBeTruthy();
    expect(within(collapsed).queryByRole("button", { name: "预览：接口契约.md" })).toBeNull();

    fireEvent.click(within(collapsed).getByRole("button", { name: "展开阶段产物" }));
    const expanded = screen.getByRole("region", { name: "阶段产物" });
    expect(within(expanded).getByRole("heading", { name: "3. 开发" })).toBeTruthy();
    expect(within(expanded).getByRole("button", { name: "预览：接口契约.md" })).toBeTruthy();

    fireEvent.click(within(expanded).getByRole("button", { name: "收起阶段产物" }));
    const recollapsed = screen.getByRole("region", { name: "阶段产物" });
    expect(within(recollapsed).getByRole("button", { name: "展开阶段产物" })).toBeTruthy();
    expect(within(recollapsed).queryByRole("button", { name: "预览：接口契约.md" })).toBeNull();
  });

  it("聊天流内推送产物卡片：标题、摘要、长文默认折叠可展开、附件入口与预览一致", async () => {
    const longText = `需求分析与拆分结果：${"详细说明，覆盖目标、范围、验收标准与待确认项。".repeat(6)}`;
    const products = [
      product({
        id: "doc:stage_1:doc-1",
        stageId: "analysis",
        kind: "document",
        title: "需求分析说明",
        docId: "doc-1",
        href: "/docs/doc-1",
        source: "doc",
        description: longText,
      }),
      product({
        id: "attachment:root:a2",
        stageId: "analysis",
        kind: "attachment",
        title: "访谈纪要.pdf",
        href: "/att/a2",
        source: "attachment",
        meta: "访谈原始记录",
      }),
    ];
    setup(
      { chat: chatModel({ items: [] }), products: productsModel({ products }) },
      { currentStep: "stage_1", tasks: [] },
    );

    const region = screen.getByRole("region", { name: "Mika 对话" });
    expect(within(region).queryByText("把需求交给 Mika 先分析")).toBeNull();

    const docCard = within(region).getByRole("article", { name: "产物卡片：需求分析说明" });
    expect(within(docCard).getByText("需求分析说明")).toBeTruthy();
    expect(within(docCard).getByText("文档")).toBeTruthy();
    expect(within(docCard).getByText(/需求分析与拆分结果：/)).toBeTruthy();
    expect(within(docCard).queryByText(longText)).toBeNull();

    fireEvent.click(within(docCard).getByRole("button", { name: "查看详情" }));
    const preview = screen.getByRole("complementary", { name: "产物预览" });
    expect(within(preview).getByRole("link", { name: "打开原链接" }).getAttribute("href")).toBe("/docs/doc-1");
    fireEvent.click(within(preview).getByRole("button", { name: "关闭预览" }));

    fireEvent.click(within(docCard).getByRole("button", { name: "展开全文" }));
    expect(within(docCard).getByText(longText)).toBeTruthy();
    await waitFor(() => expect(within(docCard).getByText(/真实文档内容/)).toBeTruthy());
    expect(within(docCard).getByRole("button", { name: "收起全文" })).toBeTruthy();
    fireEvent.click(within(docCard).getByRole("button", { name: "收起全文" }));
    expect(within(docCard).queryByText(longText)).toBeNull();

    const attachmentCard = within(region).getByRole("article", { name: "产物卡片：访谈纪要.pdf" });
    expect(within(attachmentCard).getByText("访谈原始记录")).toBeTruthy();
    const link = within(attachmentCard).getByRole("link", { name: "打开附件" });
    expect(link.getAttribute("href")).toBe("/att/a2");
  });

  it("聊天产物卡片与左侧账本使用同一份产物数据，产物更新后两处同步且不出现旧值", () => {
    const initial = product({
      id: "attachment:root:a2",
      stageId: "analysis",
      kind: "attachment",
      title: "访谈纪要-初版.pdf",
      href: "/att/a2",
      source: "attachment",
      description: "初版摘要",
    });
    const { props, rerender, client } = setup(
      { products: productsModel({ products: [initial] }) },
      { currentStep: "stage_1", tasks: [] },
    );
    expect(
      within(screen.getByRole("region", { name: "Mika 对话" })).getByRole("article", {
        name: "产物卡片：访谈纪要-初版.pdf",
      }),
    ).toBeTruthy();
    const area = expandProducts();
    expect(within(area).getByRole("button", { name: "预览：访谈纪要-初版.pdf" })).toBeTruthy();

    const updated: StageProduct = { ...initial, title: "访谈纪要-修订版.pdf", description: "修订摘要" };
    rerender(
      <QueryClientProvider client={client}>
        <MikaWorkbench {...props} products={productsModel({ products: [updated] })} />
      </QueryClientProvider>,
    );
    const chatRegion = screen.getByRole("region", { name: "Mika 对话" });
    expect(within(chatRegion).queryByText("访谈纪要-初版.pdf")).toBeNull();
    const updatedCard = within(chatRegion).getByRole("article", { name: "产物卡片：访谈纪要-修订版.pdf" });
    expect(within(updatedCard).getByText("修订摘要")).toBeTruthy();
    const ledger = screen.getByRole("region", { name: "阶段产物" });
    expect(within(ledger).queryByRole("button", { name: "预览：访谈纪要-初版.pdf" })).toBeNull();
    expect(within(ledger).getByRole("button", { name: "预览：访谈纪要-修订版.pdf" })).toBeTruthy();
  });
});
