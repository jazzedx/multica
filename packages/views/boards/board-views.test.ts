// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  BOARD_VIEWS,
  boardViewFromParam,
  aiDeliveryBoardSearch,
  siliconBoardSearch,
  boardViewSearch,
  deliveryBoardSearch,
  pipelineBoardSearch,
  taskBoardSearch,
  taskFilterFromParam,
  taskListOrderFromParam,
  taskListSortFromParam,
  taskListStagesFromParam,
  taskTabFromParam,
} from "./board-views";

describe("boardViewFromParam", () => {
  it("defaults to task", () => {
    expect(boardViewFromParam(null)).toBe("task");
    expect(boardViewFromParam("nonsense")).toBe("task");
  });

  it("maps legacy views to task", () => {
    expect(boardViewFromParam("agents")).toBe("task");
    expect(boardViewFromParam("squads")).toBe("task");
    expect(boardViewFromParam("tasks")).toBe("task");
  });

  it("accepts pipeline and ops", () => {
    expect(boardViewFromParam("pipeline")).toBe("pipeline");
    expect(boardViewFromParam("ops")).toBe("ops");
  });

  it("accepts delivery and still falls back to task for anything else", () => {
    expect(boardViewFromParam("delivery")).toBe("delivery");
    expect(boardViewFromParam("deliveries")).toBe("task");
    expect(boardViewFromParam("")).toBe("task");
  });

  it("adds the workbench without disturbing existing board links", () => {
    expect(BOARD_VIEWS).toEqual(["task", "pipeline", "ops", "delivery", "workbench", "platform", "ai-delivery", "silicon"]);
    expect(boardViewFromParam("workbench")).toBe("workbench");
    expect(boardViewSearch("workbench")).toBe("?view=workbench");
  });

  it("accepts the platform management view", () => {
    expect(boardViewFromParam("platform")).toBe("platform");
    expect(boardViewSearch("platform")).toBe("?view=platform");
  });

  it("accepts the AI delivery view", () => {
    expect(boardViewFromParam("ai-delivery")).toBe("ai-delivery");
    expect(boardViewSearch("ai-delivery")).toBe("?view=ai-delivery");
    expect(aiDeliveryBoardSearch()).toBe("?view=ai-delivery");
  });

  it("accepts the silicon view", () => {
    expect(boardViewFromParam("silicon")).toBe("silicon");
    expect(boardViewSearch("silicon")).toBe("?view=silicon");
    expect(siliconBoardSearch()).toBe("?view=silicon");
  });
});

describe("taskTabFromParam", () => {
  it("defaults to panel", () => {
    expect(taskTabFromParam(null)).toBe("panel");
  });

  it("accepts list and stats", () => {
    expect(taskTabFromParam("list")).toBe("list");
    expect(taskTabFromParam("stats")).toBe("stats");
  });
});

describe("boardViewSearch", () => {
  it("omits params for default task panel", () => {
    expect(boardViewSearch("task")).toBe("");
    expect(boardViewSearch("task", "panel")).toBe("");
  });

  it("includes view when needed", () => {
    expect(boardViewSearch("pipeline")).toBe("?view=pipeline");
    expect(pipelineBoardSearch()).toBe("?view=pipeline");
    expect(deliveryBoardSearch()).toBe("?view=delivery");
    expect(boardViewSearch("ops")).toBe("?view=ops");
    expect(boardViewSearch("task", "list")).toBe("");
    expect(boardViewSearch("task", "panel", { issueId: "a", filter: "confirm" })).toBe(
      "?filter=confirm&issue=a",
    );
  });
});

describe("taskFilterFromParam", () => {
  it("defaults to all", () => {
    expect(taskFilterFromParam(null)).toBe("all");
  });

  it("accepts triage filters and maps legacy human", () => {
    expect(taskFilterFromParam("confirm")).toBe("confirm");
    expect(taskFilterFromParam("human")).toBe("confirm");
  });
});

describe("taskBoardSearch", () => {
  it("links to task board", () => {
    expect(taskBoardSearch()).toBe("");
    expect(taskBoardSearch("list")).toBe("");
  });
});

describe("task list URL params", () => {
  it("parses stage and sort params", () => {
    expect(taskListStagesFromParam(null)).toBeNull();
    expect(taskListStagesFromParam("dev,test")).toEqual(new Set(["dev", "test"]));
    expect(taskListSortFromParam("wait")).toBe("wait");
    expect(taskListSortFromParam("nope")).toBeNull();
    expect(taskListOrderFromParam("asc")).toBe("asc");
    expect(taskListOrderFromParam(null)).toBe("desc");
  });
});