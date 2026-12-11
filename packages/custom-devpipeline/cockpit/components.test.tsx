// @vitest-environment node

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApprovalPanel } from "./approval-panel";
import { COCKPIT_COPY } from "./copy";
import { MetricsBar } from "./metrics-bar";
import type { PipelineMetrics } from "./metrics-model";
import { PipelineEmptyState } from "./pipeline-empty-state";
import { QueuePanel, type QueueRow } from "./queue-panel";
import { StageBar } from "./stage-bar";
import { buildStageCounts } from "./stage-model";

/** The text a reader gets: shadow templates and styles carry no copy. */
function text(html: string): string {
  return html
    .replace(/<template[\s\S]*?<\/template\s*>/g, "")
    .replace(/<style[\s\S]*?<\/style\s*>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const METRICS: PipelineMetrics = {
  active: 3,
  aiRunning: 1,
  waitingHuman: 2,
  deliveredToday: 1,
  deliveredTotal: 4,
  medianCycleMs: 2 * 60 * 60_000,
};

const COUNTS = buildStageCounts([
  { stageKey: "build", statusKey: "dev_build", state: "running" },
  { stageKey: "build", statusKey: "dev_gate_design", state: "waiting" },
  { stageKey: "release", statusKey: "dev_released", state: "done" },
]);

function row(overrides: Partial<QueueRow> = {}): QueueRow {
  return {
    id: "i-1",
    identifier: "MUL-1",
    title: "把登录页拆成可复用的表单",
    status: {
      key: "dev_gate_design",
      label: "设计审查",
      category: "started",
      color: "#6b7280",
      icon: null,
    },
    stageKey: "build",
    state: "waiting",
    aiRunning: false,
    ...overrides,
  };
}

describe("MetricsBar", () => {
  it("shows the five pipeline metrics", () => {
    const html = renderToStaticMarkup(<MetricsBar metrics={METRICS} />);
    const copy = text(html);
    for (const label of [
      COCKPIT_COPY.metrics.active,
      COCKPIT_COPY.metrics.aiRunning,
      COCKPIT_COPY.metrics.waiting,
      COCKPIT_COPY.metrics.deliveredToday,
      COCKPIT_COPY.metrics.medianCycle,
    ]) {
      expect(copy).toContain(label);
    }
  });

  it("states the median cycle's basis next to the number", () => {
    const copy = text(renderToStaticMarkup(<MetricsBar metrics={METRICS} />));
    expect(copy).toContain(COCKPIT_COPY.metrics.medianCycleHint);
    expect(copy).toMatch(new RegExp(`2\\s*${COCKPIT_COPY.metrics.unit.hour}`));
  });

  it("says so when no delivery gives a median yet", () => {
    const copy = text(
      renderToStaticMarkup(
        <MetricsBar metrics={{ ...METRICS, medianCycleMs: null, deliveredTotal: 0 }} />,
      ),
    );
    expect(copy).toContain(COCKPIT_COPY.noValue);
  });

  it("keeps no hint that only restates the metric it sits under", () => {
    const copy = text(renderToStaticMarkup(<MetricsBar metrics={METRICS} />));
    expect(copy).not.toContain("有智能体任务正在跑");
    expect(copy).not.toContain("停在门禁列等人处理");
  });

  it("still says which columns the waiting count is drawn from", () => {
    const copy = text(renderToStaticMarkup(<MetricsBar metrics={METRICS} />));
    expect(copy).toContain(COCKPIT_COPY.metrics.waitingHint);
  });
});

describe("StageBar", () => {
  it("names every stage, including the empty ones", () => {
    const copy = text(renderToStaticMarkup(<StageBar counts={COUNTS} selectedStageKey={null} />));
    for (const name of Object.values(COCKPIT_COPY.stage.names)) {
      expect(copy).toContain(name);
    }
  });

  it("keeps a stage's running and gate-waiting counts apart", () => {
    const copy = text(renderToStaticMarkup(<StageBar counts={COUNTS} selectedStageKey={null} />));
    expect(copy).toMatch(new RegExp(`${COCKPIT_COPY.stage.running}\\s*1`));
    expect(copy).toMatch(new RegExp(`${COCKPIT_COPY.stage.waiting}\\s*1`));
    expect(copy).toMatch(new RegExp(`${COCKPIT_COPY.stage.done}\\s*1`));
  });

  it("marks the stage the selected task sits in, and only that one", () => {
    const html = renderToStaticMarkup(<StageBar counts={COUNTS} selectedStageKey="build" />);
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(text(html)).toContain(COCKPIT_COPY.stage.selected);
  });

  it("marks nothing when no task is selected", () => {
    const html = renderToStaticMarkup(<StageBar counts={COUNTS} selectedStageKey={null} />);
    expect(html).not.toContain('aria-current="step"');
  });
});

describe("QueuePanel", () => {
  it("lists tasks with their column and presses the selected one", () => {
    const html = renderToStaticMarkup(
      <QueuePanel
        rows={[row(), row({ id: "i-2", identifier: "MUL-2", title: "补齐门禁回归用例" })]}
        loaded={2}
        total={2}
        selectedId="i-2"
        onSelect={() => {}}
        onlyMine={false}
        mineCount={1}
        onOnlyMineChange={() => {}}
      />,
    );
    const copy = text(html);
    expect(copy).toContain("MUL-1");
    expect(copy).toContain("把登录页拆成可复用的表单");
    expect(copy).toContain("设计审查");
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  });

  it("offers the my-todos filter with the number of tasks behind it", () => {
    const copy = text(
      renderToStaticMarkup(
        <QueuePanel
          rows={[row()]}
          loaded={1}
          total={1}
          selectedId={null}
          onSelect={() => {}}
          onlyMine
          mineCount={2}
          onOnlyMineChange={() => {}}
        />,
      ),
    );
    expect(copy).toContain(COCKPIT_COPY.queue.onlyMine);
    expect(copy).toMatch(new RegExp(`${COCKPIT_COPY.queue.mineCount}\\s*2`));
  });

  it("says the list is a window when the pipeline has more tasks than it loaded", () => {
    const copy = text(
      renderToStaticMarkup(
        <QueuePanel
          rows={[row()]}
          loaded={1}
          total={12}
          selectedId={null}
          onSelect={() => {}}
          onlyMine={false}
          mineCount={0}
          onOnlyMineChange={() => {}}
        />,
      ),
    );
    expect(copy).toContain(
      COCKPIT_COPY.queue.truncated.replace("{shown}", "1").replace("{total}", "12"),
    );
  });

  it("tells an empty pipeline apart from an empty todo list", () => {
    const empty = text(
      renderToStaticMarkup(
        <QueuePanel
          rows={[]}
          loaded={0}
          total={0}
          selectedId={null}
          onSelect={() => {}}
          onlyMine={false}
          mineCount={0}
          onOnlyMineChange={() => {}}
        />,
      ),
    );
    expect(empty).toContain(COCKPIT_COPY.queue.empty);

    const mine = text(
      renderToStaticMarkup(
        <QueuePanel
          rows={[]}
          loaded={3}
          total={3}
          selectedId={null}
          onSelect={() => {}}
          onlyMine
          mineCount={0}
          onOnlyMineChange={() => {}}
        />,
      ),
    );
    expect(mine).toContain(COCKPIT_COPY.queue.emptyMine);
  });
});

describe("ApprovalPanel", () => {
  it("offers the approval for a gate task and names where it goes", () => {
    const copy = text(
      renderToStaticMarkup(
        <ApprovalPanel
          issue={{ identifier: "MUL-1", title: "把登录页拆成可复用的表单" }}
          approval={{
            fromLabel: "设计审查",
            toLabel: "独立验证",
            handlerLabel: "质量保障小队",
          }}
          blockedReason={null}
          pending={false}
          onApprove={() => {}}
        />,
      ),
    );
    expect(copy).toContain(COCKPIT_COPY.approve.action);
    expect(copy).toContain("设计审查");
    expect(copy).toContain("独立验证");
    expect(copy).toContain("质量保障小队");
  });

  it("explains a task that needs no approval instead of offering one", () => {
    const html = renderToStaticMarkup(
      <ApprovalPanel
        issue={{ identifier: "MUL-1", title: "把登录页拆成可复用的表单" }}
        approval={null}
        blockedReason="not_gate"
        pending={false}
        onApprove={() => {}}
      />,
    );
    expect(text(html)).toContain(COCKPIT_COPY.approve.notGate);
    expect(html).not.toContain(COCKPIT_COPY.approve.action);
  });

  it("asks for a selection when no task is chosen", () => {
    const copy = text(
      renderToStaticMarkup(
        <ApprovalPanel
          issue={null}
          approval={null}
          blockedReason={null}
          pending={false}
          onApprove={() => {}}
        />,
      ),
    );
    expect(copy).toContain(COCKPIT_COPY.approve.empty);
  });
});

describe("PipelineEmptyState", () => {
  it("explains a workspace without the seeded pipeline", () => {
    const copy = text(renderToStaticMarkup(<PipelineEmptyState />));
    expect(copy).toContain(COCKPIT_COPY.empty.title);
    expect(copy).toContain(COCKPIT_COPY.empty.body);
  });
});
