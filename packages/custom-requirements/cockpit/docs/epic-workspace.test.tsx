// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { WorkbenchRequirement } from "../workbench-model";
import { chainStageOfRequirement } from "../../stage-chain/model";
import { EpicGateStrip, EpicNextStrip, EpicOutputPanel, epicGateSteps } from "./epic-workspace";
import { buildSplitTrees } from "./split-tree-model";

afterEach(() => cleanup());

function requirementRow(
  overrides: Partial<WorkbenchRequirement> & { id: string },
): WorkbenchRequirement {
  return {
    title: overrides.id,
    group: "human",
    statusKey: "gate_3",
    status: "PRD 确认",
    priority: "必达",
    specStatus: "draft",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    issueId: `issue-${overrides.id}`,
    requirementType: "标准",
    startPhase: "调研",
    projectId: "p1",
    ...overrides,
  };
}

const TREES = buildSplitTrees(
  [
    requirementRow({ id: "EPIC-1", title: "订单导出与批量对账" }),
    requirementRow({
      id: "FEAT-1",
      title: "导出任务异步执行",
      parentIssueId: "issue-EPIC-1",
      statusKey: "gate_4",
    }),
    requirementRow({ id: "EPIC-2", title: "会员积分互通", statusKey: "gate_5" }),
  ],
  null,
);

const GATE_3_STAGE = chainStageOfRequirement({
  statusKey: "gate_3",
  specStatus: "draft",
  approvedGates: ["gate_2"],
});
const GATE_2_STAGE = chainStageOfRequirement({ statusKey: "gate_2", specStatus: "draft", approvedGates: [] });
const ALL_PASSED_STAGE = chainStageOfRequirement({ statusKey: "flow_dev" });
const RESEARCH_STAGE = chainStageOfRequirement({ statusKey: "backlog", specStatus: "missing" });

describe("epicGateSteps", () => {
  it("按当前门禁推导已完成、待确认与未到状态", () => {
    expect(epicGateSteps(GATE_3_STAGE)).toEqual([
      { gateId: "gate_2", state: "done" },
      { gateId: "gate_3", state: "now" },
      { gateId: "gate_4", state: "todo" },
      { gateId: "gate_5", state: "todo" },
    ]);
    expect(epicGateSteps(GATE_2_STAGE).every((step) => step.state !== "done")).toBe(true);
    expect(epicGateSteps(ALL_PASSED_STAGE).every((step) => step.state === "done")).toBe(true);
    expect(epicGateSteps(RESEARCH_STAGE).every((step) => step.state === "unstarted")).toBe(true);
  });
});

describe("EpicGateStrip", () => {
  it("渲染 G2–G5 门禁步骤条并标出当前门禁", () => {
    render(<EpicGateStrip stage={GATE_3_STAGE} />);
    const strip = screen.getByRole("region", { name: "Epic 门禁进度" });
    expect(strip.querySelectorAll("[data-epic-gate-step]")).toHaveLength(4);
    expect(
      strip.querySelector('[data-epic-gate-step="gate_2"]')?.getAttribute("data-epic-gate-state"),
    ).toBe("done");
    const current = strip.querySelector('[data-epic-gate-step="gate_3"]') as HTMLElement;
    expect(current.getAttribute("data-epic-gate-state")).toBe("now");
    expect(current.getAttribute("aria-current")).toBe("step");
    expect(current.textContent).toContain("G3");
    expect(current.textContent).toContain("PRD 确认");
    expect(current.textContent).toContain("待确认");
    expect(
      strip.querySelector('[data-epic-gate-step="gate_5"]')?.getAttribute("data-epic-gate-state"),
    ).toBe("todo");
  });

  it("需求尚未进入分析阶段时以未开始弱化态渲染", () => {
    render(<EpicGateStrip stage={RESEARCH_STAGE} />);
    const strip = screen.getByRole("region", { name: "Epic 门禁进度" });
    expect(
      strip.querySelector('[data-epic-gate-step="gate_2"]')?.getAttribute("data-epic-gate-state"),
    ).toBe("unstarted");
    expect(strip.textContent).toContain("未开始");
  });
});

describe("EpicNextStrip", () => {
  it("展示当前门禁与唯一下一步按钮，点击定位到对应确认卡", () => {
    const target = document.createElement("section");
    target.dataset.gateCard = "gate_3";
    const scrollIntoView = vi.fn();
    target.scrollIntoView = scrollIntoView;
    document.body.appendChild(target);

    render(<EpicNextStrip stage={GATE_3_STAGE} />);
    const strip = screen.getByRole("region", { name: "下一步动作" });
    expect(strip.textContent).toContain("G3 PRD 确认");
    fireEvent.click(strip.querySelector("[data-epic-next-action]") as HTMLElement);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    target.remove();
  });

  it("门禁全部通过时只给出说明，不渲染下一步按钮", () => {
    render(<EpicNextStrip stage={ALL_PASSED_STAGE} />);
    const strip = screen.getByRole("region", { name: "下一步动作" });
    expect(strip.textContent).toContain("已全部通过");
    expect(strip.querySelector("[data-epic-next-action]")).toBeNull();
  });

  it("调研阶段提示尚未开始文档分析，不渲染下一步按钮", () => {
    render(<EpicNextStrip stage={RESEARCH_STAGE} />);
    const strip = screen.getByRole("region", { name: "下一步动作" });
    expect(strip.textContent).toContain("尚未开始文档分析");
    expect(strip.querySelector("[data-epic-next-action]")).toBeNull();
  });
});

describe("EpicOutputPanel", () => {
  it("列出 Epic 的 L1 子项与数量，并提供各项操作", () => {
    const onSelect = vi.fn();
    const onOpenDoc = vi.fn();
    const onRequestArtifact = vi.fn();
    const onOpenTrace = vi.fn();
    render(
      <EpicOutputPanel
        epic={TREES[0]!}
        onSelect={onSelect}
        onOpenDoc={onOpenDoc}
        onRequestArtifact={onRequestArtifact}
        onOpenTrace={onOpenTrace}
      />,
    );
    const panel = screen.getByRole("region", { name: "Feature / Story 产出" });
    expect(panel.querySelector("[data-epic-output-count]")?.textContent).toBe("已产出 1 条");
    expect(panel.querySelectorAll("[data-epic-output-node]")).toHaveLength(1);
    const child = panel.querySelector('[data-epic-output-node="FEAT-1"]') as HTMLElement;
    expect(child.textContent).toContain("导出任务异步执行");
    expect(child.querySelector('[data-split-action="studio"]')).toBeTruthy();
  });

  it("没有子项时展示空态，不再重复提供去范围确认入口", () => {
    render(
      <EpicOutputPanel
        epic={TREES[1]!}
        onSelect={() => undefined}
        onOpenDoc={() => undefined}
        onRequestArtifact={() => undefined}
        onOpenTrace={() => undefined}
      />,
    );
    const panel = screen.getByRole("region", { name: "Feature / Story 产出" });
    expect(panel.querySelector("[data-epic-output-count]")?.textContent).toBe("已产出 0 条");
    expect(panel.querySelector("[data-epic-output-empty]")?.textContent).toContain("尚未产出");
    expect(panel.querySelector("[data-epic-output-locate-g2]")).toBeNull();
  });
});
