import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { useFeedbackSceneCatalog } from "./feedback-scene-catalog";

vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return { ...actual, useWorkspacePaths: () => actual.paths.workspace("acme") };
});

vi.mock("../navigation", () => ({
  useNavigation: () => ({ pathname: "/acme/servers", searchParams: new URLSearchParams() }),
}));

afterEach(cleanup);

function Catalog() {
  const { groups, defaultSceneKey } = useFeedbackSceneCatalog();
  return (
    <pre data-testid="catalog">
      {JSON.stringify({ defaultSceneKey, groups: groups.map((g) => [g.label, g.items.map((i) => `${i.key}=${i.label}`)]) })}
    </pre>
  );
}

function read() {
  return JSON.parse(screen.getByTestId("catalog").textContent ?? "{}") as {
    defaultSceneKey: string;
    groups: [string, string[]][];
  };
}

// The server keeps a copy of this catalog for the CLI
// (server/internal/handler/experience_feedback_detail.go); keep both in step.
it("groups the Boards scenes like the Boards panel, with the current board names", () => {
  renderWithI18n(<Catalog />, { locale: "zh-Hans" });
  const { groups, defaultSceneKey } = read();
  expect(defaultSceneKey).toBe("servers.hub");
  expect(groups).toEqual([
    ["工作", ["work.inbox=收件箱", "work.my_issues=我的任务", "work.views=视图", "work.projects=项目"]],
    ["看板 · 概览", ["boards.overview=工作区总览", "boards.collab.workbench=个人工作台"]],
    [
      "看板 · 交付",
      [
        "boards.collab.delivery=项目交付",
        "boards.collab.task=交付效率",
        "boards.overview.missions=任务拆解",
        "boards.overview.workload=工作量",
      ],
    ],
    [
      "看板 · 协作",
      ["boards.overview.agents=智能体协作", "boards.overview.squads=小队动态", "boards.overview.tasks=任务时间线"],
    ],
    [
      "看板 · 研发与运维",
      [
        "boards.collab.pipeline=代码流水线",
        "repositories.hub=代码活动",
        "boards.collab.ops=运维看板",
        "servers.hub=服务器",
      ],
    ],
    ["看板 · 用量", ["boards.overview.usage=用量与成本"]],
    ["团队", ["team.agents=智能体", "team.squads=小队", "team.skills=Skills", "team.runtimes=运行时", "team.usage=统计"]],
    [
      "体验反馈与其它",
      ["docs.hub=知识库", "chat.hub=聊天", "autopilots.hub=自动化", "settings.hub=设置", "feedback.hub=体验反馈"],
    ],
  ]);
});
