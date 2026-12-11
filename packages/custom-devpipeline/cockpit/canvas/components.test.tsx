// @vitest-environment node

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CanvasView } from "./canvas-view";
import { CANVAS_COPY } from "./copy";
import type { CanvasGraph, CanvasNode } from "./model";

/** The text a reader gets: shadow templates and styles carry no copy. */
function text(html: string): string {
  return html
    .replace(/<template[\s\S]*?<\/template\s*>/g, "")
    .replace(/<style[\s\S]*?<\/style\s*>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function node(overrides: Partial<CanvasNode> = {}): CanvasNode {
  return {
    id: "agent:agent-arch",
    kind: "agent",
    refId: "agent-arch",
    columnKey: "dev_build",
    latestTaskId: "task-1",
    squadId: "squad-build",
    isLeader: true,
    runState: "completed",
    liveState: "idle",
    current: false,
    ...overrides,
  };
}

const GRAPH: CanvasGraph = {
  lanes: [
    { statusKey: "dev_build", nodes: [node()] },
    {
      statusKey: "dev_gate_design",
      nodes: [
        node({
          id: "member:owner-1",
          kind: "member",
          refId: "owner-1",
          columnKey: "dev_gate_design",
          latestTaskId: null,
          squadId: null,
          isLeader: false,
          runState: "waiting",
          liveState: null,
          current: true,
        }),
      ],
    },
  ],
  edges: [
    {
      id: "handoff:dev_build>dev_gate_design",
      kind: "handoff",
      fromStatusKey: "dev_build",
      toStatusKey: "dev_gate_design",
      count: 0,
      lastAt: null,
    },
    {
      id: "rework:dev_gate_design>dev_build",
      kind: "rework",
      fromStatusKey: "dev_gate_design",
      toStatusKey: "dev_build",
      count: 2,
      lastAt: "2026-01-01T00:40:00Z",
    },
  ],
};

const LABELS: Record<string, string> = {
  dev_build: "AI 设计开发",
  dev_gate_design: "设计审查",
};

function render(overrides: Partial<Parameters<typeof CanvasView>[0]> = {}) {
  return renderToStaticMarkup(
    <CanvasView
      graph={GRAPH}
      state="ready"
      labelOf={(statusKey) => LABELS[statusKey] ?? statusKey}
      resolveNode={(candidate) => ({
        name: candidate.refId === "owner-1" ? "张工" : "研发架构 Architect",
        role: candidate.kind === "agent" ? "研发交付小队 · leader" : null,
      })}
      selectedNodeId={null}
      onSelect={() => {}}
      action={null}
      {...overrides}
    />,
  );
}

describe("CanvasView", () => {
  it("names every participant with the state it is in, in words", () => {
    const copy = text(render());
    expect(copy).toContain("研发架构 Architect");
    expect(copy).toContain("张工");
    expect(copy).toContain(CANVAS_COPY.state.completed);
    expect(copy).toContain(CANVAS_COPY.state.waiting);
    expect(copy).toContain(CANVAS_COPY.live.idle);
  });

  it("shows the column each participant sits in", () => {
    const copy = text(render());
    expect(copy).toContain("AI 设计开发");
    expect(copy).toContain("设计审查");
  });

  it("draws the main chain solid and a real return dashed, with its count", () => {
    const html = render();
    expect(html).toContain("border-solid");
    expect(html).toContain("border-dashed");
    expect(text(html)).toContain(CANVAS_COPY.rework);
    expect(text(html)).toMatch(new RegExp(`${CANVAS_COPY.reworkCount.replace("{count}", "2")}`));
  });

  it("draws no return when the graph has none", () => {
    const html = render({ graph: { ...GRAPH, edges: GRAPH.edges.slice(0, 1) } });
    expect(html).not.toContain("border-dashed");
    expect(text(html)).not.toContain(CANVAS_COPY.rework);
  });

  it("presses the selected node and shows its recorded action", () => {
    const html = render({
      selectedNodeId: "agent:agent-arch",
      action: { text: "开始实现表单组件", at: "2026-01-01T00:06:00Z", source: "run" },
    });
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    const copy = text(html);
    expect(copy).toContain(CANVAS_COPY.action.title);
    expect(copy).toContain("开始实现表单组件");
    expect(copy).toContain(CANVAS_COPY.action.fromRun);
  });

  it("says a node has no action record instead of inventing one", () => {
    const copy = text(render({ selectedNodeId: "agent:agent-arch" }));
    expect(copy).toContain(CANVAS_COPY.action.none);
  });

  it("asks for a task when none is selected", () => {
    const copy = text(render({ graph: { lanes: [], edges: [] }, state: "no_issue" }));
    expect(copy).toContain(CANVAS_COPY.noIssue);
  });

  it("scrolls sideways instead of stretching the page", () => {
    expect(render()).toContain("overflow-x-auto");
  });
});
