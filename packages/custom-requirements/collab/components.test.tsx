// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import type { RunFacts } from "./contract";
import { projectCollabGraph, stationCards } from "./projection";
import { buildNetwork } from "./network";
import { createDefaultFlow } from "./template";
import { initialWorkbenchState, workbenchReducer, type WorkbenchState } from "./workbench-state";
import { CollabNetwork, StepChain } from "./graph";
import { CollabWorkbench } from "./workbench";
import { ChatPanel } from "./side-panel";
import type { WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";
import type { Gatekeeper } from "./materials";
import type { ResearchBrief } from "./research-brief";

// The page's links need the app's navigation context; a plain anchor is enough
// to assert on what the workbench renders.
vi.mock("@multica/views/navigation", () => ({
  AppLink: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));

const directory: WorkbenchDirectory = {
  agents: [
    { id: "a-lead", name: "TechLead" },
    { id: "a-prd", name: "PM-A" },
    { id: "a-design", name: "Designer-A" },
  ],
  members: [{ id: "u1", name: "张三" }],
  squads: [
    {
      id: "sq-a",
      name: "需求小队",
      leaderId: "a-lead",
      members: [
        { kind: "agent", id: "a-prd", role: "PRD" },
        { kind: "agent", id: "a-design", role: "交互设计" },
      ],
    },
  ],
};

const FACTS: RunFacts = {
  currentStep: "research",
  approvedGates: [],
  acceptedSteps: [],
  tasks: [],
  returns: [],
  artifacts: [{ step: "research", title: "调研纪要", docId: "d-1" }],
};

function snapshot(facts: RunFacts = FACTS): WorkbenchSnapshot {
  const config = createDefaultFlow({
    member: { kind: "member", id: "u1" },
    prd: { kind: "agent", id: "a-prd" },
    designer: { kind: "agent", id: "a-design" },
  });
  return {
    config,
    squad: {
      roles: {
        leader: { kind: "agent", id: "a-lead" },
        prd: { kind: "agent", id: "a-prd" },
        designer: { kind: "agent", id: "a-design" },
        member: { kind: "member", id: "u1" },
      },
      squad: { kind: "squad", id: "sq-a" },
      humanInSquad: true,
      unbound: [],
    },
    squadLeaders: { "sq-a": "a-lead" },
    facts,
    handoffs: [],
    taskLinks: {},
    docHref: (docId) => (docId ? `/doc/${docId}` : null),
  };
}

const noop = () => {};

function networkOf(source: WorkbenchSnapshot) {
  return buildNetwork(
    { config: source.config, graph: projectCollabGraph(source), snapshot: source, directory },
    { expandedSquads: [] },
  );
}

function stateOf(patch: Partial<WorkbenchState> = {}): WorkbenchState {
  return {
    ...initialWorkbenchState({
      config: snapshot().config,
      position: { currentStep: "prd", approvedGates: ["materials"] },
      rootIssueId: "root-uuid",
      rootIssueKey: "MULT-40",
    }),
    ...patch,
  };
}

function renderWorkbench(
  state: WorkbenchState,
  source: WorkbenchSnapshot = snapshot(),
  dir = directory,
  gatekeeper: Gatekeeper | null = null,
  extra: {
    materials?: { id: string; title: string; href: string }[];
    comments?: { id: string; author: string; at: string | null; text: string }[];
    research?: ResearchBrief;
    assistantPicker?: ReactNode;
  } = {},
) {
  return renderToStaticMarkup(
    <CollabWorkbench
      state={state}
      graph={projectCollabGraph(source)}
      snapshot={source}
      directory={dir}
      comments={extra.comments ?? []}
      dispatch={noop}
      gatekeeper={gatekeeper}
      {...extra}
    />,
  );
}

const REJECTED = {
  status: "rejected" as const,
  error: { code: "permission_denied" as const, message: "无权分配该成员" },
};

describe("CollabNetwork", () => {
  function renderNetwork(
    source: WorkbenchSnapshot = snapshot(),
    options: {
      selectedId?: string | null;
      density?: "overview" | "detail";
      animate?: boolean;
      stepIndex?: number;
    } = {},
  ) {
    const graph = projectCollabGraph(source);
    const stations = stationCards(source.config, graph);
    return renderToStaticMarkup(
      <CollabNetwork
        network={networkOf(source)}
        station={stations[options.stepIndex ?? 0] ?? null}
        graph={graph}
        directory={directory}
        selectedId={options.selectedId ?? null}
        density={options.density ?? "overview"}
        animate={options.animate ?? false}
        onSelect={noop}
      />,
    );
  }

  it("只详述当前聚焦步骤的负责人、门禁和已登记产物，不重复整条主链", () => {
    const markup = renderNetwork();
    expect(markup).toContain('role="group" aria-label="协作关系"');
    expect(markup).toContain("第 1 步 · 客户调研");
    expect(markup).not.toContain("第 2 步 · PRD 草案");
    expect(markup).not.toContain("第 3 步 · 交互草案");
    expect(markup).toContain("张三");
    expect(markup).toContain("调研纪要");
    expect(markup).toContain("材料确认");
    expect(markup).not.toContain("Leader · 人工");
  });

  it("聚焦步骤切换时显示该步骤的负责人和产物", () => {
    const markup = renderNetwork(snapshot(), { stepIndex: 1 });
    expect(markup).toContain("第 2 步 · PRD 草案");
    expect(markup).not.toContain("第 1 步 · 客户调研");
    expect(markup).toContain("PM-A");
    expect(markup).not.toContain("调研纪要");
  });

  it("负责人、门禁和产物都是按钮，选中项是按下状态", () => {
    const plain = renderNetwork();
    expect(plain).not.toContain('aria-pressed="true"');
    const artifact = renderNetwork(snapshot(), { selectedId: "artifact:research:d-1" });
    expect(artifact.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(artifact).toContain("调研纪要");
    const gate = renderNetwork(snapshot(), { selectedId: "gate:materials" });
    expect(gate).toContain('aria-pressed="true"');
    expect(gate).toContain("材料确认");
  });

  it("Squad 交接列出 Leader 和成员，并区分待派发与实际交接", () => {
    const plain = renderNetwork();
    expect(plain).toContain("Squad 交接");
    expect(plain).toContain("需求小队");
    expect(plain).toContain("TechLead");
    expect(plain).toContain("待派发");
    const source = snapshot();
    source.handoffs = [{ issue_id: "child-1", squad_id: "sq-a", from_agent_id: "a-lead", to_agent_id: "a-prd", task_id: "t1", status: "completed" }];
    const markup = renderNetwork(source);
    expect(markup).toContain("已实际交接");
  });

  it("概览不展开角色，详情才附带成员角色", () => {
    expect(renderNetwork(snapshot(), { stepIndex: 1 })).not.toContain("智能体 · PRD");
    expect(renderNetwork(snapshot(), { stepIndex: 1, density: "detail" })).toContain("智能体 · PRD");
  });

  it("关闭动效时运行中的标记不闪动，开启时才闪动", () => {
    const running = snapshot({
      ...FACTS,
      currentStep: "prd",
      tasks: [
        {
          record: {
            dispatch_key: "prd.agent-a-prd.enter",
            parent_issue_id: "root-uuid",
            child_issue_id: "child-1",
            source_step: "prd",
            target: { kind: "agent", id: "a-prd" },
            stage: 1,
            start_mode: "now",
            status: "created",
          },
          title: "PRD 草案 · MULT-40",
          issueStatus: "in_progress",
          issueCategory: null,
          run: { task_id: "t1", status: "running" },
          dispatchedBy: null,
        },
      ],
    });
    expect(renderNetwork(running, { stepIndex: 1, animate: false })).not.toContain("animate-pulse");
    expect(renderNetwork(running, { stepIndex: 1, animate: true })).toContain("animate-pulse");
  });
});

describe("StepChain", () => {
  it("主链按顺序列出四个条目并标出当前步骤", () => {
    const source = snapshot();
    const graph = projectCollabGraph(source);
    const markup = renderToStaticMarkup(
      <StepChain
        stations={stationCards(source.config, graph)}
        currentId="research"
        selectedId={null}
        onSelect={noop}
      />,
    );
    ["客户调研", "PRD 草案", "交互草案"].forEach((title, index) => {
      expect(markup).toContain(`第 ${index + 1} 步，${title}`);
    });
    expect(markup).not.toContain("材料确认");
    expect(markup.match(/aria-current="step"/g)).toHaveLength(1);
  });
});

describe("CollabWorkbench", () => {
  it("未选中节点时显示产物与统计，并列出已登记的产物", () => {
    const markup = renderWorkbench(stateOf({ selection: null }));
    expect(markup).toContain("产物与统计");
    expect(markup).toContain("调研纪要");
    expect(markup).toContain('href="/doc/d-1"');
  });

  it("选中门禁时右侧是门禁表单，表单不重复提供通过和退回按钮", () => {
    const markup = renderWorkbench(stateOf({ selection: { kind: "step", id: "materials" } }));
    expect(markup).toContain("门禁表单");
    expect(markup).toContain("备注（退回时必填，说明要修改什么）");
    expect(markup).toContain("退回会把工作交还给被确认步骤的执行者重新修改");
    expect(markup).not.toContain("确认通过");
    expect(markup).not.toContain("步骤配置");
  });

  it("门禁卡显示按项目推导出的把关人及其来源", () => {
    const gatekeeper: Gatekeeper = { memberId: "u1", name: "张三", origin: "lead" };
    const markup = renderWorkbench(stateOf({ selection: { kind: "step", id: "materials" } }), snapshot(), directory, gatekeeper);
    expect(markup).toContain("把关人");
    expect(markup).toContain("张三");
    expect(markup).toContain("项目负责人");
  });

  it("没有可指派把关人时门禁卡如实说明", () => {
    const markup = renderWorkbench(stateOf({ selection: { kind: "step", id: "materials" } }));
    expect(markup).toContain("项目还没有可指派的把关人");
  });

  it("选中工作步骤时右侧是步骤配置：有启动与验收，没有会触发执行的保存", () => {
    const markup = renderWorkbench(stateOf({ selection: { kind: "step", id: "ui_draft" } }));
    expect(markup).toContain("步骤配置");
    expect(markup).toContain("启动步骤");
    expect(markup).toContain("验收本步骤");
    expect(markup).not.toContain("保存配置");
  });

  it("调研工位把智能体选择器渲染到追问助手输入区，普通聊天不渲染", () => {
    const picker = <button data-testid="research-assistant-picker">Mika</button>;
    const research = renderWorkbench(
      stateOf({ selection: { kind: "step", id: "research" } }),
      snapshot(),
      directory,
      null,
      { assistantPicker: picker },
    );
    expect(research).toContain("调研追问助手");
    expect(research).toContain("research-assistant-picker");

    const normal = renderWorkbench(
      stateOf({ selection: { kind: "step", id: "prd" } }),
      snapshot(),
      directory,
      null,
      { assistantPicker: picker },
    );
    expect(normal).not.toContain("research-assistant-picker");
  });

  it("聊天区显示选中节点的上下文", () => {
    const markup = renderWorkbench(stateOf({ selection: { kind: "step", id: "prd" } }));
    expect(markup).toContain("正在讨论");
    expect(markup).toContain("② PRD 草案");
  });

  it("执行者详情显示 Squad 记录的真实角色，不把名字当角色", () => {
    const roster: WorkbenchDirectory = {
      ...directory,
      squads: [
        {
          ...directory.squads[0]!,
          members: [...directory.squads[0]!.members, { kind: "agent", id: "a-lead", role: "leader" }],
        },
      ],
    };
    const markup = renderWorkbench(stateOf({ selection: { kind: "leader", id: "a-lead" } }), snapshot(), roster);
    expect(markup).toContain("TechLead");
    expect(markup).toContain("角色");
    expect(markup).toContain(">leader<");
  });

  it("派发被拒绝时页面显示失败原因，不显示已创建", () => {
    const start = stateOf({ selection: { kind: "step", id: "prd" } });
    const busy = workbenchReducer(start, { type: "start_step", stepId: "prd" }).state;
    const failed = workbenchReducer(busy, { type: "dispatch_settled", stepId: "prd", result: REJECTED }).state;
    const markup = renderWorkbench(failed);
    expect(markup).toContain("无权分配该成员");
    expect(markup).not.toContain("子任务已创建");
    expect(markup).not.toContain("派发已受理");
  });

  it("只有适配器确认之后才显示子任务已创建", () => {
    const start = stateOf({ selection: { kind: "step", id: "prd" } });
    const busy = workbenchReducer(start, { type: "start_step", stepId: "prd" }).state;
    const accepted = workbenchReducer(busy, {
      type: "dispatch_settled",
      stepId: "prd",
      result: {
        status: "created",
        record: {
          dispatch_key: "prd.agent-a-prd.enter",
          parent_issue_id: "root-uuid",
          child_issue_id: "child-1",
          source_step: "prd",
          target: { kind: "agent", id: "a-prd" },
          stage: 1,
          start_mode: "now",
          status: "created",
        },
      },
    }).state;
    expect(renderWorkbench(accepted)).toContain("子任务已创建");
    expect(renderWorkbench(start)).not.toContain("子任务已创建");
  });

  it("派发进行中按钮处于忙碌状态", () => {
    const start = stateOf({ selection: { kind: "step", id: "prd" } });
    const busy = workbenchReducer(start, { type: "start_step", stepId: "prd" }).state;
    const markup = renderWorkbench(busy);
    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain("派发中…");
  });

  it("选中产物节点时右侧打开产物", () => {
    const markup = renderWorkbench(stateOf({ selection: { kind: "artifact", id: "artifact:research:d-1" } }));
    expect(markup).toContain("打开产物");
  });

  it("运行状态区分失败与完成：失败的子任务不显示为已完成", () => {
    const failed = snapshot({
      ...FACTS,
      tasks: [
        {
          record: {
            dispatch_key: "research.member-u1.enter",
            parent_issue_id: "root-uuid",
            child_issue_id: "child-1",
            source_step: "research",
            target: { kind: "member", id: "u1" },
            stage: 1,
            start_mode: "now",
            status: "created",
          },
          title: "客户调研 · MULT-40",
          issueStatus: "in_progress",
          issueCategory: null,
          run: { task_id: "t1", status: "failed" },
          dispatchedBy: null,
        },
      ],
    });
    const graph = projectCollabGraph(failed);
    const markup = renderToStaticMarkup(
      <CollabNetwork
        network={networkOf(failed)}
        station={stationCards(failed.config, graph)[0] ?? null}
        graph={graph}
        directory={directory}
        selectedId={null}
        density="overview"
        animate={false}
        onSelect={noop}
      />,
    );
    expect(markup).toContain("失败");
  });

  it("默认聚焦当前步骤的操作条，并收起协作关系", () => {
    const markup = renderWorkbench(stateOf({ selection: { kind: "step", id: "ui_draft" } }));
    expect(markup).toContain("当前待办");
    expect(markup).toContain("第 2 步 · PRD 草案");
    expect(markup).toContain("启动步骤");
    expect(markup).toContain("展开协作关系");
    expect(markup).not.toContain('role="group" aria-label="协作关系"');
  });

  it("当前步骤有等待人工的门禁时，只在顶部给出通过并进入下一步和退回修改", () => {
    const markup = renderWorkbench(
      stateOf({
        position: { currentStep: "research", approvedGates: [] },
        selection: { kind: "step", id: "materials" },
      }),
    );
    expect(markup).toContain("现在需要你处理");
    expect(markup).toContain("通过并进入下一步");
    expect(markup).toContain("退回修改");
    expect(markup).not.toContain("确认通过");
    expect(markup.match(/<button[^>]*>通过并进入下一步<\/button>/g)).toHaveLength(1);
    expect(markup.match(/<button[^>]*>退回修改<\/button>/g)).toHaveLength(1);
  });

  it("当前步骤已完成时，顶部待办直接指向下一步并写明谁和做什么", () => {
    const source = snapshot({ ...FACTS, currentStep: "research", approvedGates: ["materials"] });
    const markup = renderWorkbench(
      stateOf({
        position: { currentStep: "research", approvedGates: ["materials"] },
        selection: { kind: "step", id: "prd" },
      }),
      source,
    );
    expect(markup).toContain("下一步待启动");
    expect(markup).toContain("第 2 步 · PRD 草案");
    expect(markup).toContain("谁");
    expect(markup).toContain("做什么");
    expect(markup).toContain("PM-A（智能体）");
    expect(markup).toContain("上一步已完成，启动本步骤继续流程");
    expect(markup).toContain("未启动 · 当前");
  });

  it("流程尚未开始时，顶部待办直接指向第 1 步", () => {
    const source = snapshot({ ...FACTS, currentStep: null, approvedGates: [] });
    const markup = renderWorkbench(
      stateOf({
        position: { currentStep: null, approvedGates: [] },
        selection: null,
      }),
      source,
    );
    expect(markup).toContain("流程待启动");
    expect(markup).toContain("第 1 步 · 客户调研");
    expect(markup).toContain("张三（人员）");
    expect(markup).toContain("流程尚未开始，启动本步骤开始执行");
  });

  it("选中需求调研工位时，工作区分为素材、洞察、追问三栏", () => {
    const research: ResearchBrief = {
      painPoints: [
        {
          id: "p1",
          title: "供应商资质离线审核滞后",
          priority: "P0",
          impacts: ["高频异常", "合规隐患"],
          source: "《客户现场访谈录音转写.md》",
        },
      ],
      flowNodes: [
        { id: "n1", label: "供应商入驻" },
        { id: "n2", label: "资质校验" },
      ],
      questions: [
        {
          id: "Q1",
          text: "黑名单校验是否需要对接外部工商API？",
          blocking: true,
          priority: "P0",
          suggestion: "先人工校验，再评估工商 API 接入。",
          source: "《供应商准入规则表.xlsx》",
        },
      ],
    };
    const markup = renderWorkbench(
      stateOf({
        position: { currentStep: "research", approvedGates: [] },
        selection: { kind: "step", id: "research" },
      }),
      snapshot(),
      directory,
      null,
      {
        materials: [{ id: "att-1", title: "客户现场访谈录音转写.md", href: "/api/attachments/att-1/download" }],
        comments: [{ id: "c1", author: "李娜", at: "10:21", text: "希望支持 CSV 导入。" }],
        research,
      },
    );
    expect(markup).toContain('aria-label="调研素材"');
    expect(markup).toContain('aria-label="调研洞察"');
    expect(markup).toContain('aria-label="调研追问"');
    expect(markup).toContain("调研素材投喂箱");
    expect(markup).toContain("需求调研与洞察");
    expect(markup).toContain("调研追问助手");
    expect(markup).toContain("核心业务痛点雷达");
    expect(markup).toContain("业务核心流程拓扑节点");
    expect(markup).toContain("待确认悬念与边界清单");
    expect(markup).toContain("痛点 01");
    expect(markup).toContain("供应商资质离线审核滞后");
    expect(markup).toContain("P0");
    expect(markup).toContain("高频异常");
    expect(markup).toContain("供应商入驻");
    expect(markup).toContain("资质校验");
    expect(markup).toContain("黑名单校验是否需要对接外部工商API？");
    expect(markup).toContain("排雷建议");
    expect(markup).toContain("客户现场访谈录音转写.md");
    expect(markup).toContain("希望支持 CSV 导入。");
    expect(markup).toContain("门禁表单");
    expect(markup).not.toContain("步骤配置");
  });

  it("调研洞察没有结构化数据时如实给出空状态", () => {
    const markup = renderWorkbench(
      stateOf({
        position: { currentStep: "research", approvedGates: [] },
        selection: { kind: "step", id: "research" },
      }),
    );
    expect(markup).toContain("还没有提炼出业务痛点");
    expect(markup).toContain("还没有提炼出业务流转节点");
    expect(markup).toContain("还没有待确认问题");
    expect(markup).toContain("还没有上传调研材料");
  });

  it("选中其他工位时不显示调研三栏工作区", () => {
    const markup = renderWorkbench(stateOf({ selection: { kind: "step", id: "ui_draft" } }));
    expect(markup).not.toContain("核心业务痛点雷达");
    expect(markup).toContain("步骤配置");
  });

  it("调研材料与人员提供上传材料入口并列出上传材料清单", () => {
    const markup = renderWorkbench(
      stateOf({ selection: { kind: "step", id: "ui_draft" } }),
      snapshot(),
      directory,
      null,
      {
        materials: [{ id: "att-1", title: "访谈纪要.md", href: "/api/attachments/att-1/download" }],
      },
    );
    expect(markup).toContain("调研材料与人员");
    expect(markup).toContain("调研材料");
    expect(markup).toContain("已上传材料：1");
    expect(markup).toContain("上传材料");
    expect(markup).toContain("访谈纪要.md");
    expect(markup).not.toContain("还没有上传调研材料");
    expect(markup).toContain('href="/api/attachments/att-1/download"');
    const uploading = renderWorkbench(
      stateOf({ selection: { kind: "step", id: "ui_draft" }, busyKey: "materials" }),
      snapshot(),
      directory,
      null,
      {
        materials: [],
      },
    );
    expect(uploading).toContain("上传中…");
    expect(uploading).toContain("还没有上传调研材料");
  });

  it("协同对话列出对话条数与最新消息，并带收起入口", () => {
    const markup = renderWorkbench(
      stateOf({ selection: { kind: "step", id: "prd" } }),
      snapshot(),
      directory,
      null,
      {
        comments: [
          { id: "c1", author: "李娜（业务方）", at: "10:21", text: "希望支持 Excel 与 CSV 两种格式。" },
          { id: "c2", author: "张敏（项目负责人）", at: "10:40", text: "PRD 与 UED 已挂在需求项上。" },
        ],
      },
    );
    expect(markup).toContain("协同对话");
    expect(markup).toContain("2 条");
    expect(markup).toContain("最新：张敏（项目负责人）— PRD 与 UED 已挂在需求项上。");
    expect(markup).toContain("收起对话");
    expect(markup).toContain("希望支持 Excel 与 CSV 两种格式。");
  });

  it("已有子任务等待人工时，步骤面板禁用启动步骤并提示验收", () => {
    const source = snapshot({
      ...FACTS,
      currentStep: "ui_draft",
      approvedGates: ["materials"],
      tasks: [
        {
          record: {
            dispatch_key: "ui_draft.agent-a-design.enter",
            parent_issue_id: "root-uuid",
            child_issue_id: "child-1",
            source_step: "ui_draft",
            target: { kind: "agent", id: "a-design" },
            stage: 1,
            start_mode: "now",
            status: "created",
          },
          title: "交互草案 · SCOPE-1",
          issueStatus: "in_progress",
          issueCategory: null,
          run: { task_id: "t1", status: "completed" },
          dispatchedBy: null,
        },
      ],
    });
    const markup = renderWorkbench(
      stateOf({
        position: { currentStep: "ui_draft", approvedGates: ["materials"] },
        selection: { kind: "step", id: "ui_draft" },
      }),
      source,
    );
    expect(markup).toContain("已有子任务等待人工处理");
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>启动步骤<\/button>/);
  });

  it("选中等待确认的工位时，右侧直接展开折叠的门禁表单", () => {
    const source = snapshot({
      ...FACTS,
      tasks: [
        {
          record: {
            dispatch_key: "research.member-u1.enter",
            parent_issue_id: "root-uuid",
            child_issue_id: "child-1",
            source_step: "research",
            target: { kind: "member", id: "u1" },
            stage: 1,
            start_mode: "now",
            status: "created",
          },
          title: "需求调研 · SCOPE-1",
          issueStatus: "in_progress",
          issueCategory: null,
          run: { task_id: "t1", status: "completed" },
          dispatchedBy: null,
        },
      ],
    });
    const markup = renderWorkbench(
      stateOf({
        position: { currentStep: "research", approvedGates: [] },
        selection: { kind: "step", id: "research" },
      }),
      source,
    );
    expect(markup).toContain("门禁表单");
    expect(markup).toContain("① 客户调研 · 材料确认");
    expect(markup).not.toContain("确认通过");
    expect(markup).toContain("退回修改");
    expect(markup).toContain("退回会把工作交还给被确认步骤的执行者重新修改");
    expect(markup).not.toContain("步骤配置");
  });

  it("主链只给当前项铺琥珀底色，上游等待验收项不再同时发光", () => {
    const source = snapshot({
      ...FACTS,
      tasks: [
        {
          record: {
            dispatch_key: "research.member-u1.enter",
            parent_issue_id: "root-uuid",
            child_issue_id: "child-1",
            source_step: "research",
            target: { kind: "member", id: "u1" },
            stage: 1,
            start_mode: "now",
            status: "created",
          },
          title: "需求调研 · SCOPE-1",
          issueStatus: "in_progress",
          issueCategory: null,
          run: { task_id: "t1", status: "completed" },
          dispatchedBy: null,
        },
      ],
    });
    const graph = projectCollabGraph(source);
    const markup = renderToStaticMarkup(
      <StepChain
        stations={stationCards(source.config, graph)}
        currentId="research"
        selectedId="research"
        onSelect={noop}
      />,
    );
    expect(markup.match(/bg-amber-500\/5/g) ?? []).toHaveLength(1);
    expect(markup).toContain("等待人工确认 · 当前");
  });
});

describe("ChatPanel", () => {
  it("渲染等待中的问题、助手回答与不可用提示", () => {
    const markup = renderToStaticMarkup(
      <ChatPanel
        state={stateOf({
          chatPending: { text: "范围是否包含导出？", context: null },
          chatStatus: { tone: "error", text: "助手暂时不可用：服务端未配置模型，助手不可用。" },
        })}
        comments={[
          { id: "c1", author: "李娜", at: "10:00", text: "希望支持 CSV 导入。" },
          { id: "a1", author: "调研追问助手", at: "10:01", text: "目前只覆盖列表导出。", role: "assistant" },
        ]}
        dispatch={noop}
      />,
    );
    expect(markup).toContain("希望支持 CSV 导入。");
    expect(markup).toContain("调研追问助手");
    expect(markup).toContain("目前只覆盖列表导出。");
    expect(markup).toContain("正在思考…");
    expect(markup).toContain("范围是否包含导出？");
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("助手暂时不可用：服务端未配置模型，助手不可用。");
  });

  it("输入区有 assistantPicker 插槽时渲染选择器，不传时保持原样", () => {
    const withPicker = renderToStaticMarkup(
      <ChatPanel
        state={stateOf()}
        comments={[]}
        dispatch={noop}
        assistantPicker={<button data-testid="collab-assistant-picker">Mika</button>}
      />,
    );
    expect(withPicker).toContain("collab-assistant-picker");

    const withoutPicker = renderToStaticMarkup(
      <ChatPanel state={stateOf()} comments={[]} dispatch={noop} />,
    );
    expect(withoutPicker).not.toContain("collab-assistant-picker");
  });

  it("消息超过上限时提示并禁用发送", () => {
    const markup = renderToStaticMarkup(
      <ChatPanel state={stateOf({ chatText: "长".repeat(4001) })} comments={[]} dispatch={noop} />,
    );
    expect(markup).toContain("消息超过 4000 个字符的上限，请精简后再发送。");
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>.*发送<\/button>/);
  });
});
