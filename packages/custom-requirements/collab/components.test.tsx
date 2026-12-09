// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
// react-dom is resolved through the workspace's React install; this package
// cannot declare it without a lockfile change, which the project rules forbid.
// eslint-disable-next-line import-x/no-extraneous-dependencies
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { defaultFlow } from "./config";
import { buildNetwork } from "./network";
import { buildSnapshot } from "./runtime";
import {
  initialWorkbenchState,
  workbenchReducer,
  type WorkbenchState,
} from "./workbench-state";
import { CollabNetwork } from "./graph";
import { CollabWorkbench } from "./workbench";
import type { CollabDirectory, CollabFlowConfig } from "./types";

// The page's links need the app's navigation context; a plain anchor is enough
// to assert on what the workbench renders.
vi.mock("@multica/views/navigation", () => ({
  AppLink: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));

const directory: CollabDirectory = {
  agents: [
    { id: "a-lead", name: "TechLead" },
    { id: "a-prd", name: "PM-A" },
    { id: "a-design", name: "Designer-A" },
  ],
  members: [
    { id: "u1", name: "张三" },
    { id: "u2", name: "李四" },
  ],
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

function config(): CollabFlowConfig {
  const flow = defaultFlow(directory);
  flow.steps[0]!.handler = { kind: "member", id: "u1", name: "张三" };
  return flow;
}

const link = { doc: (id: string) => `/doc/${id}`, issue: (id: string) => `/issue/${id}` };

function snapshot() {
  return buildSnapshot({
    config: config(),
    comments: [
      { content: "<!-- pipeline:artifact stage=research -->\n调研：[调研纪要](mention://doc/d-1)", actor_name: "张三" },
    ],
    childIssues: [],
    runs: [],
    directory,
    link,
  });
}

const noop = () => {};

function renderWorkbench(state: WorkbenchState, overrides: Partial<Parameters<typeof CollabWorkbench>[0]> = {}) {
  return renderToStaticMarkup(
    <CollabWorkbench
      state={state}
      snapshot={snapshot()}
      directory={directory}
      currentStepId="materials"
      comments={[]}
      dispatch={noop}
      {...overrides}
    />,
  );
}

describe("CollabNetwork", () => {
  const network = () => buildNetwork(config(), snapshot(), directory, { expandedSquads: [] });

  it("每个节点都有带状态的无障碍名称", () => {
    const markup = renderToStaticMarkup(
      <CollabNetwork network={network()} selectedId={null} density="overview" animate={false} onSelect={noop} />,
    );
    expect(markup).toContain('aria-label="人员 张三，等待人工"');
    expect(markup).toContain('aria-label="Leader TechLead，未启动"');
    expect(markup).toContain('aria-label="门禁 材料确认，等待人工"');
    expect(markup).toContain('aria-label="产物 调研纪要，等待人工"');
  });

  it("节点是可聚焦的按钮，并且只有选中的节点是按下状态", () => {
    const plain = renderToStaticMarkup(
      <CollabNetwork network={network()} selectedId={null} density="overview" animate={false} onSelect={noop} />,
    );
    expect(plain).not.toContain('aria-pressed="true"');
    expect(plain).toContain('role="button" tabindex="0"');
    const selected = renderToStaticMarkup(
      <CollabNetwork
        network={network()}
        selectedId="gate:materials"
        density="overview"
        animate={false}
        onSelect={noop}
      />,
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
    const withHandoff = buildNetwork(
      config(),
      { ...snapshot(), handoffs: [{ id: "h1", fromId: "a-lead", toId: "a-prd", label: "写 PRD 草案", at: null }] },
      directory,
      { expandedSquads: [] },
    );
    const markup = renderToStaticMarkup(
      <CollabNetwork network={withHandoff} selectedId={null} density="overview" animate={false} onSelect={noop} />,
    );
    expect(markup).toContain("写 PRD 草案");
  });

  it("关闭动效时不输出流动动画", () => {
    const running = buildSnapshot({
      config: config(),
      comments: [],
      childIssues: [],
      runs: [{ id: "t1", agent_id: "a-prd", squad_id: "sq-a", status: "running", created_at: "1" }],
      directory,
      link,
    });
    const network = buildNetwork(config(), running, directory, { expandedSquads: [] });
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

describe("CollabWorkbench", () => {
  it("主链按顺序列出四个步骤并标出当前步骤", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "materials", rootIssueId: "MULT-40" });
    const markup = renderWorkbench(state);
    ["客户调研", "材料确认", "PRD 草案", "交互草案"].forEach((title, index) => {
      expect(markup).toContain(`第 ${index + 1} 步，${title}`);
    });
    expect(markup.match(/aria-current="step"/g)).toHaveLength(1);
  });

  it("选中门禁步骤时右侧是门禁表单", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "materials", rootIssueId: "MULT-40" });
    const markup = renderWorkbench(state);
    expect(markup).toContain("门禁表单");
    expect(markup).toContain("确认通过");
    expect(markup).toContain("退回修改");
    expect(markup).not.toContain("步骤配置");
  });

  it("选中工作步骤时右侧是步骤配置，并且保存与启动是两个独立动作", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "prd", rootIssueId: "MULT-40" });
    const markup = renderWorkbench(state);
    expect(markup).toContain("步骤配置");
    expect(markup).toContain("保存配置");
    expect(markup).toContain("启动步骤");
  });

  it("聊天区显示选中节点的上下文", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "prd", rootIssueId: "MULT-40" });
    const markup = renderWorkbench(state);
    expect(markup).toContain("正在讨论");
    expect(markup).toContain("③ PRD 草案");
  });

  it("派发被拒绝时页面显示失败原因，不显示已受理", () => {
    const start = initialWorkbenchState({ config: config(), currentStepId: "prd", rootIssueId: "MULT-40" });
    const busy = workbenchReducer(start, { type: "start_step", stepId: "prd" }).state;
    const failed = workbenchReducer(busy, {
      type: "dispatch_settled",
      stepId: "prd",
      result: { accepted: false, dispatch_key: "MULT-40:prd:0", code: "rejected", message: "无权分配该成员" },
    }).state;
    const markup = renderWorkbench(failed);
    expect(markup).toContain("无权分配该成员");
    expect(markup).not.toContain("派发已受理");
  });

  it("只有适配器受理之后才显示已受理", () => {
    const start = initialWorkbenchState({ config: config(), currentStepId: "prd", rootIssueId: "MULT-40" });
    const busy = workbenchReducer(start, { type: "start_step", stepId: "prd" }).state;
    const accepted = workbenchReducer(busy, {
      type: "dispatch_settled",
      stepId: "prd",
      result: { accepted: true, dispatch_key: "MULT-40:prd:0", child_issue_id: null },
    }).state;
    expect(renderWorkbench(accepted)).toContain("派发已受理");
    expect(renderWorkbench(start)).not.toContain("派发已受理");
  });

  it("派发进行中按钮处于忙碌状态", () => {
    const start = initialWorkbenchState({ config: config(), currentStepId: "prd", rootIssueId: "MULT-40" });
    const busy = workbenchReducer(start, { type: "start_step", stepId: "prd" }).state;
    const markup = renderWorkbench(busy);
    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain("派发中…");
  });

  it("产物与统计在未选中节点时显示，并列出已登记的产物", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: null, rootIssueId: "MULT-40" });
    const markup = renderWorkbench(state);
    expect(markup).toContain("产物与统计");
    expect(markup).toContain("调研纪要");
    expect(markup).toContain('href="/doc/d-1"');
  });

  it("选中产物节点时右侧打开产物", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: null, rootIssueId: "MULT-40" });
    const picked = workbenchReducer(state, { type: "select", selection: { kind: "artifact", id: "research:0" } }).state;
    const markup = renderWorkbench(picked);
    expect(markup).toContain("打开产物");
  });
});
