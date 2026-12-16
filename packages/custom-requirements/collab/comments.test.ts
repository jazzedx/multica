// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { TimelineEntry } from "@multica/core/types";
import { chatMessages } from "./comments";
import {
  MESSAGE_RUNE_LIMIT,
  chatComment,
  chatRoleOf,
  chatTextOf,
  messageTooLong,
  withoutMarkerComments,
} from "./chat";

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

  it("reads workbench-chat comments with their side, author and text", () => {
    expect(
      chatMessages([
        entry({ id: "u1", actor_name: "李娜", content: chatComment("user", "范围是否包含导出？") }),
        entry({ id: "a1", actor_name: "李娜", content: chatComment("assistant", "目前只覆盖列表导出。") }),
        entry({ id: "c1", actor_name: "张敏", content: "同意范围。" }),
      ]),
    ).toEqual([
      { id: "u1", author: "李娜", at: "09:22", text: "范围是否包含导出？", role: "user" },
      { id: "a1", author: "调研追问助手", at: "09:22", text: "目前只覆盖列表导出。", role: "assistant" },
      { id: "c1", author: "张敏", at: "09:22", text: "同意范围。" },
    ]);
  });

  it("drops a chat comment whose whole body is the marker", () => {
    expect(chatMessages([entry({ id: "empty", content: chatComment("user", "  ") })])).toEqual([]);
  });
});

describe("workbench chat format", () => {
  it("writes the note prefix, the role marker and the body", () => {
    expect(chatComment("user", "范围是否包含导出？")).toBe(
      "/note <!-- workbench:chat role=user -->\n范围是否包含导出？",
    );
  });

  it("reads the side back out of the marker, and null for a plain comment", () => {
    expect(chatRoleOf(chatComment("user", "问题"))).toBe("user");
    expect(chatRoleOf(chatComment("assistant", "回答"))).toBe("assistant");
    expect(chatRoleOf("普通评论")).toBeNull();
    expect(chatRoleOf("/note <!-- workbench:chat role=system -->\n忽略")).toBeNull();
  });

  it("strips the note prefix and every machine marker from the text", () => {
    expect(
      chatTextOf("/note <!-- workbench:chat role=user -->\n关联节点：③ PRD 草案\n\n范围是否包含导出？"),
    ).toBe("关联节点：③ PRD 草案\n\n范围是否包含导出？");
  });

  it("neutralises markers the model quotes in an answer", () => {
    const answer = chatComment("assistant", "门禁 <!-- pipeline:gate gate=materials --> 还没通过 <!-- 未闭合");
    expect(answer).toContain("role=assistant");
    expect(answer).not.toContain("pipeline:gate");
    expect(answer).not.toContain("<!-- 未闭合");
    expect(chatRoleOf(answer)).toBe("assistant");
    expect(withoutMarkerComments("干净的回答")).toBe("干净的回答");
  });

  it("counts code points the way the server does", () => {
    expect(messageTooLong("长".repeat(MESSAGE_RUNE_LIMIT))).toBe(false);
    expect(messageTooLong("长".repeat(MESSAGE_RUNE_LIMIT + 1))).toBe(true);
    expect(messageTooLong("😀".repeat(MESSAGE_RUNE_LIMIT))).toBe(false);
  });
});
