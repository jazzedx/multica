// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { TimelineEntry } from "@multica/core/types";
import { chatMessages } from "./comments";

function entry(patch: Partial<TimelineEntry> = {}): TimelineEntry {
  return {
    type: "comment",
    id: "c1",
    actor_type: "member",
    actor_id: "u1",
    created_at: "2026-12-16T09:22:00Z",
    content: "批注内容",
    ...patch,
  };
}

describe("chatMessages", () => {
  it("keeps review comments and strips machine markers from them", () => {
    expect(
      chatMessages([
        entry({ id: "c1", actor_name: "李娜", content: "<!-- pipeline:note -->\n建议补充异常流。" }),
        entry({ id: "c2", actor_type: "agent", content: "已补全验收标准。" }),
      ]),
    ).toEqual([
      { id: "c1", author: "李娜", at: "09:22", text: "建议补充异常流。" },
      { id: "c2", author: "智能体", at: "09:22", text: "已补全验收标准。" },
    ]);
  });

  it("skips /note state records and marker-only comments", () => {
    expect(
      chatMessages([
        entry({ id: "n1", content: "/note\n<!-- pipeline:gate gate=gate_1 -->\n\n人工门禁「材料确认」已通过。" }),
        entry({ id: "n2", content: "/note\n<!-- pipeline:enter step=station_2 -->\n\n流程进入步骤「产品分析」。" }),
        entry({ id: "m1", content: "<!-- pipeline:artifact stage=station_3 kind=prd -->" }),
        entry({ id: "n3", type: "activity", content: "ignored" }),
        entry({ id: "c1", actor_name: "张敏", content: "同意范围。" }),
      ]),
    ).toEqual([{ id: "c1", author: "张敏", at: "09:22", text: "同意范围。" }]);
  });
});
