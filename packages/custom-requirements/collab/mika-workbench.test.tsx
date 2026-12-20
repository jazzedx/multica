// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { RunFacts, RunTaskFact } from "./contract";
import { flowFromWorkflow } from "./workflow";
import { projectCollabGraph } from "./projection";
import { fixedHandoffTarget } from "./handoff";
import { analysisFingerprint, type AnalysisFinding, type AnalysisPackage } from "./mika-analysis";
import { MikaWorkbench, type MikaChatModelView, type MikaHandoffModel, type MikaWorkbenchProps } from "./mika-workbench";
import { initialWorkbenchState } from "./workbench-state";
import type { WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";

vi.mock("@multica/views/navigation", () => ({
  AppLink: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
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
  name: "统一研发流水线",
  description: "",
  is_default: false,
  owner_id: "user-1",
  steps: [1, 2, 3, 4, 5, 6, 7, 8].map((number) => ({
    status_key: `stage_${number}`,
    handler:
      number === 6
        ? { type: "member", id: "user-1" }
        : { type: "agent", id: `agent-${number}` },
    instructions: `${NAMES[`stage_${number}` as keyof typeof NAMES]}说明`,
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
    target: fixedHandoffTarget(CONFIG, DIRECTORY).target,
    problem: null,
    handedOff: false,
    busy: false,
    error: null,
    onHandoff: vi.fn(),
    ...patch,
  };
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
    requirement: { title: "协同工作台改造", identifier: "MULT-144" },
    ...overrides,
  };
  const view = render(<MikaWorkbench {...props} />);
  return { ...view, props };
}

afterEach(() => {
  cleanup();
});

describe("MikaWorkbench stage strip", () => {
  it("顶部按真实工作流顺序列出八个阶段，当前阶段高亮并标出真实状态", () => {
    const { props } = setup();
    const strip = screen.getByRole("region", { name: "流程阶段" });
    const buttons = within(strip).getAllByRole("button");
    expect(buttons).toHaveLength(8);
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "第 1 阶段，需求澄清/拆分(UED按需)",
      "第 2 阶段，开发方案设计",
      "第 3 阶段，开发/单元测试",
      "第 4 阶段，业务测试",
      "第 5 阶段，产物汇总（测试截图/修改文件清单/遗留问题）",
      "第 6 阶段，人工审核",
      "第 7 阶段，合并/上线",
      "第 8 阶段，复盘(知识沉淀)",
    ]);
    const current = buttons.filter((button) => button.getAttribute("aria-current") === "step");
    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute("aria-label")).toBe("第 3 阶段，开发/单元测试");
    expect(within(current[0]!).getByText("当前阶段")).toBeTruthy();
    expect(within(current[0]!).getByText("运行中")).toBeTruthy();
    // Real handlers from the same workflow config are visible on each stage.
    expect(within(strip).getByText("处理者：Clarifier（智能体）")).toBeTruthy();
    expect(within(strip).getByText("处理者：张三（人员）")).toBeTruthy();
    // The human gate is recognisable on its own stage.
    const gateStation = buttons[5]!;
    expect(within(gateStation).getByText("人工门禁：人工审核")).toBeTruthy();
    // The chat is present below the strip, not the old graph-first layout.
    expect(screen.getByRole("region", { name: "Mika 对话" })).toBeTruthy();
    expect(props.dispatch).not.toHaveBeenCalled();
  });

  it("流程未启动时不伪造当前阶段，提示交给小队后从第一阶段开始推进", () => {
    setup({}, { currentStep: null, tasks: [], approvedGates: [] });
    const strip = screen.getByRole("region", { name: "流程阶段" });
    const current = within(strip)
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-current") === "step");
    expect(current).toHaveLength(0);
    expect(screen.getByText("流程尚未启动；交给小队后从「需求澄清/拆分(UED按需)」开始推进。")).toBeTruthy();
  });

  it("阶段推进后高亮与门禁卡片跟随真实事实刷新", () => {
    const { rerender, ...rest } = setup({}, { currentStep: "stage_3" });
    const next = world({ currentStep: "stage_6", approvedGates: [] });
    rerender(
      <MikaWorkbench
        {...rest.props}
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
    expect(current[0]?.getAttribute("aria-label")).toBe("第 6 阶段，人工审核");
    expect(within(current[0]!).getAllByText("等待人工确认").length).toBeGreaterThan(0);
    const card = screen.getByRole("region", { name: "当前阶段" });
    expect(within(card).getByText("6. 人工审核")).toBeTruthy();
    expect(within(card).getByText("阶段「人工审核」正在等待人工确认。")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "打开门禁表单" })).toBeTruthy();
  });
});

describe("MikaWorkbench compact top area", () => {
  it("当前阶段卡片压成一行：阶段、指引与主操作按钮，不重复状态和处理者", () => {
    setup({}, { currentStep: "stage_3" });
    const card = screen.getByRole("region", { name: "当前阶段" });
    expect(card.className).not.toContain("flex-col");
    expect(within(card).getByText("3. 开发/单元测试")).toBeTruthy();
    expect(within(card).getByText("选择阶段条中的阶段可查看详情与产物。")).toBeTruthy();
    expect(within(card).queryByText("运行中")).toBeNull();
    expect(within(card).queryByText(/处理者/)).toBeNull();
  });

  it("页头只保留需求标题、编号与协同图按钮，流程来源收进协同图抽屉", () => {
    const source = "流程来源：产品调研与方案交付流程 · f6936d22-…c865";
    setup({ source });
    const header = screen.getByRole("heading", { level: 1, name: "协同工作台改造" }).closest("header");
    expect(header).toBeTruthy();
    expect(header!.className).not.toContain("flex-wrap");
    expect(within(header!).getByText("MULT-144")).toBeTruthy();
    expect(within(header!).getByRole("button", { name: "查看协同图" })).toBeTruthy();
    expect(screen.queryByText("人机协同工作台")).toBeNull();
    expect(document.body.textContent).not.toContain("流程来源");
    expect(document.body.textContent).not.toContain("f6936d22");

    fireEvent.click(within(header!).getByRole("button", { name: "查看协同图" }));
    const drawer = screen.getByRole("complementary", { name: "协同图" });
    expect(within(drawer).getByText(source)).toBeTruthy();
    expect(document.body.textContent).toContain("f6936d22-…c865");
  });

  it("未提供需求时页头保留工作台标题作为回退", () => {
    setup({ requirement: null });
    expect(screen.getByRole("heading", { level: 2, name: "人机协同工作台" })).toBeTruthy();
  });
});

describe("MikaWorkbench chat and analysis", () => {
  it("空对话时显示真实空态与发起分析入口，不显示假回复", () => {
    const chat = chatModel({ items: [], analysis: null });
    setup({ chat });
    expect(screen.getByText("把需求交给 Mika 先分析")).toBeTruthy();
    expect(screen.getByRole("region", { name: "需求分析包" }).textContent).toContain(
      "Mika 还没有产出结构化的需求分析包",
    );
    const analyze = screen.getByRole("button", { name: "让 Mika 分析当前需求" });
    fireEvent.click(analyze);
    expect(chat.onAnalyze).toHaveBeenCalledTimes(1);
    // No handoff before an analysis package exists.
    expect(screen.getByRole("button", { name: "交给小队" })).toHaveProperty("disabled", true);
  });

  it("展示 Mika 对话历史、结构化分析包与固定处理者，确认前不派发", () => {
    const chat = chatModel({
      items: [
        { id: "m1", role: "user", text: "希望支持供应商资质线上审核", at: "10:01" },
        { id: "m2", role: "assistant", text: "我理解的目标是缩短审核周期，请确认。", at: "10:02" },
      ],
      analysis: FINDING,
    });
    const handoff = handoffModel();
    const { props } = setup({ chat, handoff });

    // Conversation history from the session.
    const region = screen.getByRole("region", { name: "Mika 对话" });
    expect(within(region).getByText("希望支持供应商资质线上审核")).toBeTruthy();
    expect(within(region).getByText("我理解的目标是缩短审核周期，请确认。")).toBeTruthy();
    expect(within(region).getAllByText("Mika").length).toBeGreaterThan(0);

    // Structured analysis package fields.
    const analysis = screen.getByRole("region", { name: "需求分析包" });
    expect(within(analysis).getByText("支持供应商资质线上审核")).toBeTruthy();
    expect(within(analysis).getByText("供应商自助上传资质")).toBeTruthy();
    expect(within(analysis).getByText("审核员在线复核")).toBeTruthy();
    expect(within(analysis).getByText("不对接工商外部 API")).toBeTruthy();
    expect(within(analysis).getByText("上传后 1 个工作日内可复核")).toBeTruthy();
    expect(within(analysis).getByText("黑名单是否一期接入")).toBeTruthy();
    expect(within(analysis).getByText("目标")).toBeTruthy();
    expect(within(analysis).getByText("排除项")).toBeTruthy();
    expect(within(analysis).getByText("待确认项")).toBeTruthy();

    // Fixed handler shown from the workflow, with no temporary squad picker.
    const handoffRegion = screen.getByRole("region", { name: "交给固定小队" });
    expect(within(handoffRegion).getByText("Clarifier（智能体）")).toBeTruthy();
    expect(within(handoffRegion).getByText("1. 需求澄清/拆分(UED按需)")).toBeTruthy();
    expect(within(handoffRegion).getByText("承接人来自工作流阶段配置，不提供临时选择；需要变更请到既有流程配置入口。")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(document.querySelector("select")).toBeNull();

    // Unconfirmed: confirm button works, handoff button is blocked and disabled.
    const confirm = screen.getByRole("button", { name: "确认分析结果" });
    fireEvent.click(confirm);
    expect(props.onConfirmAnalysis).toHaveBeenCalledTimes(1);
    const disabledHandoff = within(handoffRegion).getByRole("button", { name: "交给小队" }) as HTMLButtonElement;
    expect(disabledHandoff.disabled).toBe(true);
    fireEvent.click(disabledHandoff);
    expect(handoff.onHandoff).not.toHaveBeenCalled();
    expect(within(handoffRegion).getByText("请先确认分析结果，再交给小队。")).toBeTruthy();
  });

  it("确认后按钮可用并可交给固定小队，但分析包修订后需要重新确认", () => {
    const chat = chatModel({
      items: [
        { id: "m1", role: "assistant", text: "请确认。", at: "10:02" },
      ],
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

    // A revised package has a new fingerprint → the old confirmation no longer counts.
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
    expect(within(region).getByText("已交给「Clarifier（智能体）」，后续由其按阶段推进；你可以继续与 Mika 对话协调。")).toBeTruthy();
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
    expect(within(region).getByText("无可用小队：工作流第一阶段还没有配置可用的处理者。")).toBeTruthy();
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
    setup({
      chat: chatModel({ historyError: "Mika 对话加载失败：网络不可用" }),
    });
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
  it("右侧抽屉默认收起；点击阶段打开阶段详情，关闭后收起", () => {
    const { props } = setup();
    expect(screen.queryByRole("complementary")).toBeNull();
    const strip = screen.getByRole("region", { name: "流程阶段" });
    fireEvent.click(within(strip).getAllByRole("button")[3]!);
    expect(props.dispatch).toHaveBeenCalledWith({ type: "select", selection: { kind: "step", id: "stage_4" } });
    const drawer = screen.getByRole("complementary", { name: "阶段详情" });
    expect(within(drawer).getByText("阶段详情")).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: "关闭抽屉" }));
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("查看协同图是次级只读入口，展示同一份阶段与固定处理者映射", () => {
    const { props } = setup();
    const toggle = screen.getByRole("button", { name: "查看协同图" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    const drawer = screen.getByRole("complementary", { name: "协同图" });
    expect(within(drawer).getByText("只读视图：与顶部阶段、Mika 交接使用同一份 Workflow 与固定小队配置。")).toBeTruthy();
    expect(within(drawer).getByText("1. 需求澄清/拆分(UED按需)")).toBeTruthy();
    expect(within(drawer).getByText("8. 复盘(知识沉淀)")).toBeTruthy();
    expect(within(drawer).getAllByText("处理者：Clarifier（智能体）").length).toBeGreaterThan(0);
    expect(within(drawer).getAllByText(/人工门禁：人工审核/).length).toBeGreaterThan(0);
    expect(props.dispatch).not.toHaveBeenCalled();

    const hide = screen.getByRole("button", { name: "收起协同图" });
    expect(hide.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(hide);
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("等待人工的门禁卡片可直接打开门禁表单抽屉", () => {
    setup({}, { currentStep: "stage_6", tasks: [] });
    const gateButton = screen.getByRole("button", { name: "打开门禁表单" });
    fireEvent.click(gateButton);
    const drawer = screen.getByRole("complementary", { name: "阶段详情" });
    expect(within(drawer).getByText("门禁表单")).toBeTruthy();
    expect(within(drawer).getByText("通过并进入下一步")).toBeTruthy();
    expect(within(drawer).getByText("退回修改")).toBeTruthy();
  });
});
