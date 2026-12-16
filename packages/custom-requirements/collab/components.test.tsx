// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import type { RunFacts } from "./contract";
import { projectCollabGraph } from "./projection";
import { buildNetwork } from "./network";
import { createDefaultFlow } from "./template";
import { initialWorkbenchState, workbenchReducer, type WorkbenchState } from "./workbench-state";
import { CollabNetwork, StepChain } from "./graph";
import { CollabWorkbench } from "./workbench";
import type { WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";
import type { Gatekeeper } from "./materials";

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
) {
  return renderToStaticMarkup(
    <CollabWorkbench
      state={state}
      graph={projectCollabGraph(source)}
      snapshot={source}
      directory={dir}
      comments={[]}
      dispatch={noop}
      gatekeeper={gatekeeper}
    />,
  );
}

const REJECTED = {
  status: "rejected" as const,
  error: { code: "permission_denied" as const, message: "无权分配该成员" },
};

describe("CollabNetwork", () => {
  const network = () => networkOf(snapshot());

  it("每个节点都有带状态的无障碍名称", () => {
    const markup = renderToStaticMarkup(
      <CollabNetwork network={network()} selectedId={null} density="overview" animate={false} onSelect={noop} />,
    );
    expect(markup).toContain('aria-label="人员 张三，等待人工"');
    expect(markup).toContain('aria-label="Leader TechLead，未启动"');
    expect(markup).toContain('aria-label="门禁 材料确认，等待人工"');
    expect(markup).toContain('aria-label="产物 调研纪要，已完成"');
  });

  it("Leader 默认出现在协同网络中央", () => {
    const nodes = network().nodes;
    const leader = nodes.find((node) => node.kind === "leader");
    const gate = nodes.find((node) => node.kind === "gate");
    expect(leader?.label).toBe("TechLead");
    expect(leader && gate && leader.x > gate.x).toBe(true);
  });

  it("节点是可聚焦的按钮，并且只有选中的节点是按下状态", () => {
    const plain = renderToStaticMarkup(
      <CollabNetwork network={network()} selectedId={null} density="overview" animate={false} onSelect={noop} />,
    );
    expect(plain).not.toContain('aria-pressed="true"');
    expect(plain).toContain('role="button" tabindex="0"');
    const selected = renderToStaticMarkup(
      <CollabNetwork network={network()} selectedId="gate:materials" density="overview" animate={false} onSelect={noop} />,
    );
    expect(selected.match(/aria-pressed="true"/g)).toHaveLength(1);
  });

  it("概览只标真实 Handoff，详情才标出待派发的连线", () => {
    const overview = renderToStaticMarkup(
      <CollabNetwork network={network()} selectedId={null} density="overview" animate={false} onSelect={noop} />,
    );
    const detail = renderToStaticMarkup(
      <CollabNetwork network={network()} selectedId={null} density="detail" animate={false} onSelect={noop} />,
    );
    expect(overview).not.toContain("待派发");
    expect(detail).toContain("待派发");
  });

  it("真实 Handoff 始终带标签显示", () => {
    const source = snapshot();
    source.handoffs = [{ issue_id: "child-1", squad_id: "sq-a", from_agent_id: "a-lead", to_agent_id: "a-prd", task_id: "t1", status: "completed" }];
    const markup = renderToStaticMarkup(
      <CollabNetwork network={networkOf(source)} selectedId={null} density="overview" animate={false} onSelect={noop} />,
    );
    expect(markup).toContain(">Handoff</text>");
  });

  it("关闭动效时不输出流动动画，运行中的路径才流动", () => {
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
    const network = networkOf(running);
    const still = renderToStaticMarkup(
      <CollabNetwork network={network} selectedId={null} density="overview" animate={false} onSelect={noop} />,
    );
    expect(still).not.toContain("<animate");
    const moving = renderToStaticMarkup(
      <CollabNetwork network={network} selectedId={null} density="overview" animate onSelect={noop} />,
    );
    expect(moving).toContain("<animate");
  });
});

describe("StepChain", () => {
  it("主链按顺序列出四个条目并标出当前步骤", () => {
    const source = snapshot();
    const graph = projectCollabGraph(source);
    const statuses = Object.fromEntries(graph.nodes.map((node) => [node.id, node.status]));
    const markup = renderToStaticMarkup(
      <StepChain chain={graph.chain} statuses={statuses} currentId="research" selectedId={null} onSelect={noop} />,
    );
    ["客户调研", "材料确认", "PRD 草案", "交互草案"].forEach((title, index) => {
      expect(markup).toContain(`第 ${index + 1} 步，${title}`);
    });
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

  it("选中门禁时右侧是门禁表单", () => {
    const markup = renderWorkbench(stateOf({ selection: { kind: "step", id: "materials" } }));
    expect(markup).toContain("门禁表单");
    expect(markup).toContain("确认通过");
    expect(markup).toContain("退回修改");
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
    const markup = renderWorkbench(stateOf({ selection: { kind: "step", id: "prd" } }));
    expect(markup).toContain("步骤配置");
    expect(markup).toContain("启动步骤");
    expect(markup).toContain("验收本步骤");
    expect(markup).not.toContain("保存配置");
  });

  it("聊天区显示选中节点的上下文", () => {
    const markup = renderWorkbench(stateOf({ selection: { kind: "step", id: "prd" } }));
    expect(markup).toContain("正在讨论");
    expect(markup).toContain("③ PRD 草案");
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
    const markup = renderToStaticMarkup(
      <CollabNetwork network={networkOf(failed)} selectedId={null} density="overview" animate={false} onSelect={noop} />,
    );
    expect(markup).toContain('aria-label="人员 张三，失败"');
  });

  it("默认聚焦当前步骤的操作条，并收起协同网络图", () => {
    const markup = renderWorkbench(stateOf({ selection: { kind: "step", id: "prd" } }));
    expect(markup).toContain("当前待办");
    expect(markup).toContain("第 3 步 · PRD 草案");
    expect(markup).toContain("启动步骤");
    expect(markup).toContain("展开网络图");
    expect(markup).not.toContain('role="group" aria-label="Squad 协同网络"');
  });

  it("当前步骤有等待人工的门禁时，顶部给出通过并进入下一步和退回修改", () => {
    const markup = renderWorkbench(
      stateOf({
        position: { currentStep: "research", approvedGates: [] },
        selection: { kind: "step", id: "materials" },
      }),
    );
    expect(markup).toContain("现在需要你处理");
    expect(markup).toContain("通过并进入下一步");
    expect(markup).toContain("退回修改");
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
    expect(markup).toContain("第 3 步 · PRD 草案");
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
});
