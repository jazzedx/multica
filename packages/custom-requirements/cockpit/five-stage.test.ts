import { describe, expect, it } from "vitest";
import type { Requirement } from "../delivery-control/model";
import {
  FIVE_STAGES,
  buildFiveStageTrack,
  fiveStageOfRequirement,
  fiveStageOfStatusKey,
} from "./five-stage";

function requirement(overrides: Partial<Requirement>): Requirement {
  return {
    id: "REQ-1",
    title: "需求",
    group: "human",
    status: "待处理",
    priority: "必达",
    specStatus: "missing",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    ...overrides,
  };
}

describe("five-stage model", () => {
  it("maps every unified workflow column onto a stage", () => {
    expect(fiveStageOfStatusKey("backlog")).toBe("research");
    expect(fiveStageOfStatusKey("design_spec")).toBe("analysis");
    expect(fiveStageOfStatusKey("ready")).toBe("analysis");
    expect(fiveStageOfStatusKey("in_progress")).toBe("development");
    expect(fiveStageOfStatusKey("code_review")).toBe("development");
    expect(fiveStageOfStatusKey("biz_audit")).toBe("release");
    expect(fiveStageOfStatusKey("ready_to_release")).toBe("release");
    expect(fiveStageOfStatusKey("station_1")).toBe("research");
    expect(fiveStageOfStatusKey("gate_1")).toBe("research");
    expect(fiveStageOfStatusKey("station_2")).toBe("analysis");
    expect(fiveStageOfStatusKey("gate_4")).toBe("analysis");
    expect(fiveStageOfStatusKey("station_5")).toBe("development");
    expect(fiveStageOfStatusKey("gate_8")).toBe("development");
    expect(fiveStageOfStatusKey("station_9")).toBe("release");
    expect(fiveStageOfStatusKey("gate_9")).toBe("release");
    expect(fiveStageOfStatusKey("released")).toBe("release");
    expect(fiveStageOfStatusKey("archive_summary")).toBe("retro");
    expect(fiveStageOfStatusKey("archive_confirm")).toBe("retro");
    expect(fiveStageOfStatusKey("archived")).toBe("retro");
    expect(fiveStageOfStatusKey("unknown")).toBeNull();
    expect(fiveStageOfStatusKey(null)).toBeNull();
  });

  it("prefers the status key, then the status name, then the projection group", () => {
    expect(
      fiveStageOfRequirement(
        requirement({ statusKey: "station_7", status: "任意名称", group: "human" }),
      ),
    ).toBe("development");
    expect(
      fiveStageOfRequirement(
        requirement({ status: "UED 设计", group: "ai", specStatus: "finalized" }),
      ),
    ).toBe("analysis");
    expect(
      fiveStageOfRequirement(requirement({ status: "暂停", group: "abnormal" })),
    ).toBe("development");
    expect(
      fiveStageOfRequirement(requirement({ status: "待处理", group: "human", specStatus: "missing" })),
    ).toBe("research");
    expect(
      fiveStageOfRequirement(requirement({ status: "待处理", group: "human", specStatus: "draft" })),
    ).toBe("analysis");
    expect(
      fiveStageOfRequirement(requirement({ status: "待处理", group: "milestone" })),
    ).toBe("release");
    expect(
      fiveStageOfRequirement(requirement({ status: "待处理", group: "terminal" })),
    ).toBe("retro");
  });

  it("counts requirements per stage and marks the selected row's stage", () => {
    const rows = [
      requirement({ id: "REQ-1", statusKey: "station_1" }),
      requirement({ id: "REQ-2", statusKey: "gate_5" }),
      requirement({ id: "REQ-3", statusKey: "station_7" }),
      requirement({ id: "REQ-4", statusKey: "archived" }),
    ];
    expect(FIVE_STAGES.map((stage) => stage.label)).toEqual(["调研", "分析", "研发", "发布", "复盘"]);

    const track = buildFiveStageTrack(rows, "REQ-3");
    expect(track.map((stage) => stage.key)).toEqual([
      "research",
      "analysis",
      "development",
      "release",
      "retro",
    ]);
    expect(track.map((stage) => stage.count)).toEqual([1, 0, 2, 0, 1]);
    expect(track.filter((stage) => stage.active).map((stage) => stage.key)).toEqual(["development"]);

    const inactive = buildFiveStageTrack(rows);
    expect(inactive.every((stage) => !stage.active)).toBe(true);
  });
});

describe("MULT-237 linear five-stage mapping", () => {
  it("maps linear status keys explicitly without regex guessing", () => {
    expect(fiveStageOfStatusKey("backlog")).toBe("research");
    expect(fiveStageOfStatusKey("todo")).toBe("research");
    expect(fiveStageOfStatusKey("flow_design")).toBe("analysis");
    expect(fiveStageOfStatusKey("flow_design_review")).toBe("analysis");
    expect(fiveStageOfStatusKey("flow_dev")).toBe("development");
    expect(fiveStageOfStatusKey("flow_self_review")).toBe("development");
    expect(fiveStageOfStatusKey("flow_test")).toBe("development");
    expect(fiveStageOfStatusKey("flow_review")).toBe("release");
    expect(fiveStageOfStatusKey("flow_merge")).toBe("release");
    expect(fiveStageOfStatusKey("blocked")).toBe("development");
    expect(fiveStageOfStatusKey("done")).toBe("release");
    expect(fiveStageOfStatusKey("cancelled")).toBe("retro");
  });
});
