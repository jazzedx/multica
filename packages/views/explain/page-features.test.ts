// @vitest-environment node

import { describe, expect, it } from "vitest";
import { BOARD_VIEWS } from "../boards/board-views";
import { OVERVIEW_BOARD_KEYS } from "../feature-map/registry";
import enFeatureMap from "../locales/en/feature-map.json";
import zhFeatureMap from "../locales/zh-Hans/feature-map.json";
import { boardViewFeature, overviewBoardFeature } from "./page-features";

describe("page intro features", () => {
  it("gives every Boards view its own registry entry", () => {
    expect(Object.fromEntries(BOARD_VIEWS.map((view) => [view, boardViewFeature(view)]))).toEqual({
      task: "boards_efficiency",
      pipeline: "boards_pipeline",
      ops: "boards_ops",
      delivery: "boards_delivery",
      workbench: "boards_workbench",
      platform: "boards_platform_admin",
      "ai-delivery": "boards_ai_delivery",
      "silicon": "boards_silicon",
    });
  });

  it("gives the overview and every overview board its own registry entry", () => {
    expect(overviewBoardFeature(null)).toBe("boards_overview");
    expect(
      Object.fromEntries(OVERVIEW_BOARD_KEYS.map((board) => [board, overviewBoardFeature(board)])),
    ).toEqual({
      agents: "boards_silicon",
      squads: "boards_silicon",
      tasks: "boards_silicon",
      usage: "boards_usage",
      missions: "boards_missions",
    });
  });

  it("has a one-line purpose in en and zh-Hans for every introduced page", () => {
    const ids = [
      ...BOARD_VIEWS.map(boardViewFeature),
      overviewBoardFeature(null),
      ...OVERVIEW_BOARD_KEYS.map(overviewBoardFeature),
      "boards_code_activity",
      "boards_servers",
      "chat_history",
    ] as const;
    for (const id of ids) {
      for (const copy of [enFeatureMap, zhFeatureMap]) {
        const purpose = copy.entries[id].purpose;
        expect(purpose.trim()).not.toBe("");
        expect(purpose).not.toMatch(/\n/);
      }
    }
  });
});
