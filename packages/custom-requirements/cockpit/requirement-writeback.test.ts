// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import type { TimelineEntry } from "@multica/core/types";
import {
  ADOPTED_NOTE_HEADING,
  adoptCommentToIssue,
  adoptCommentToPrd,
  appendAdoptedNote,
  visibleRequirementComments,
} from "./requirement-writeback";

function timelineEntry(overrides: Partial<TimelineEntry>): TimelineEntry {
  return {
    type: "comment",
    id: "comment-1",
    actor_type: "member",
    actor_id: "member-1",
    created_at: "2026-12-16T08:00:00Z",
    content: "确认支付方式",
    ...overrides,
  };
}

describe("appendAdoptedNote", () => {
  it("creates the managed heading on first write and inserts into an existing section", () => {
    const first = appendAdoptedNote("# 需求\n\n正文", "支付方式待确认");
    expect(first).toBe(`# 需求\n\n正文\n\n${ADOPTED_NOTE_HEADING}\n\n- 支付方式待确认`);

    const second = appendAdoptedNote(first, "补充文案：正式语气");
    expect(second).toBe([
      "# 需求",
      "",
      "正文",
      "",
      ADOPTED_NOTE_HEADING,
      "",
      "- 支付方式待确认",
      "- 补充文案：正式语气",
    ].join("\n"));
  });

  it("keeps multiline notes under one bullet and inserts before later sections", () => {
    const base = [
      "# 需求",
      "",
      ADOPTED_NOTE_HEADING,
      "",
      "- 旧批注",
      "",
      "## 验收标准",
      "- 可验证",
    ].join("\n");
    const next = appendAdoptedNote(base, "第一行\n第二行");

    expect(next).toBe([
      "# 需求",
      "",
      ADOPTED_NOTE_HEADING,
      "",
      "- 旧批注",
      "- 第一行",
      "  第二行",
      "",
      "## 验收标准",
      "- 可验证",
    ].join("\n"));
  });

  it("is idempotent for repeated content and ignores blank content", () => {
    const once = appendAdoptedNote("正文", "支付方式待确认");
    expect(appendAdoptedNote(once, "支付方式待确认")).toBe(once);
    expect(appendAdoptedNote(once, "  \n ")).toBe(once);
    expect(appendAdoptedNote("", "唯一批注")).toBe(`${ADOPTED_NOTE_HEADING}\n\n- 唯一批注`);
  });
});

describe("adopt writes", () => {
  it("writes a comment into the issue description using the current text as base", async () => {
    const getIssue = vi.fn().mockResolvedValue({ description: "原描述" });
    const updateIssue = vi.fn().mockResolvedValue({});
    const result = await adoptCommentToIssue("issue-1", "已确认支付方式", {
      getIssue,
      updateIssue,
    });

    expect(result).toBe("updated");
    expect(getIssue).toHaveBeenCalledWith("issue-1");
    expect(updateIssue).toHaveBeenCalledWith("issue-1", {
      description: `原描述\n\n${ADOPTED_NOTE_HEADING}\n\n- 已确认支付方式`,
      description_base: "原描述",
    });

    updateIssue.mockClear();
    getIssue.mockResolvedValue({ description: null });
    await expect(adoptCommentToIssue("issue-1", "空描述写入", {
      getIssue,
      updateIssue,
    })).resolves.toBe("updated");
    expect(updateIssue).toHaveBeenCalledWith("issue-1", {
      description: `${ADOPTED_NOTE_HEADING}\n\n- 空描述写入`,
      description_base: "",
    });
  });

  it("skips updating an issue when the note already exists", async () => {
    const description = `${ADOPTED_NOTE_HEADING}\n\n- 已确认支付方式`;
    const updateIssue = vi.fn();
    await expect(adoptCommentToIssue("issue-1", "已确认支付方式", {
      getIssue: vi.fn().mockResolvedValue({ description }),
      updateIssue,
    })).resolves.toBe("unchanged");
    expect(updateIssue).not.toHaveBeenCalled();
  });

  it("writes a comment into the PRD document with its base revision", async () => {
    const getDoc = vi.fn().mockResolvedValue({ content: "# PRD", revision: 7 });
    const updateDoc = vi.fn().mockResolvedValue({});
    const result = await adoptCommentToPrd("doc-1", "支付方式已确认", { getDoc, updateDoc });

    expect(result).toBe("updated");
    expect(updateDoc).toHaveBeenCalledWith("doc-1", {
      baseRevision: 7,
      content: `# PRD\n\n${ADOPTED_NOTE_HEADING}\n\n- 支付方式已确认`,
      message: "采纳需求批注",
    });

    updateDoc.mockClear();
    getDoc.mockResolvedValue({
      content: `# PRD\n\n${ADOPTED_NOTE_HEADING}\n\n- 支付方式已确认`,
      revision: 8,
    });
    await expect(adoptCommentToPrd("doc-1", "支付方式已确认", { getDoc, updateDoc }))
      .resolves.toBe("unchanged");
    expect(updateDoc).not.toHaveBeenCalled();
  });
});

describe("visibleRequirementComments", () => {
  it("keeps human comments, strips machine markers and ignores activities", () => {
    const comments = visibleRequirementComments([
      timelineEntry({ type: "activity", id: "act-1", content: "status changed" }),
      timelineEntry({
        id: "comment-1",
        actor_name: "张三",
        content: "<!-- omac:marker -->\n/note 已确认支付方式",
      }),
      timelineEntry({ id: "comment-2", actor_type: "agent", content: "  <!-- only -->  \n" }),
      timelineEntry({ id: "comment-3", actor_type: "agent", content: "Agent 回复" }),
    ]);

    expect(comments).toEqual([
      {
        id: "comment-1",
        actorType: "member",
        authorName: "张三",
        createdAt: "2026-12-16T08:00:00Z",
        content: "已确认支付方式",
      },
      {
        id: "comment-3",
        actorType: "agent",
        createdAt: "2026-12-16T08:00:00Z",
        content: "Agent 回复",
      },
    ]);
    expect(visibleRequirementComments(undefined)).toEqual([]);
  });
});
