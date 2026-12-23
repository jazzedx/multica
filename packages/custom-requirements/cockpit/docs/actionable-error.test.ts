import { describe, expect, it } from "vitest";
import { describeDocsActionError } from "./actionable-error";

describe("MULT-239 describeDocsActionError", () => {
  it("classifies split blocked 409 with readable problems and issues", () => {
    const error = {
      status: 409,
      body: {
        code: "requirement_split_blocked",
        error: "L1「导出」缺少可追溯来源（素材/知识条目 ID）",
        problems: ["L1「导出」缺少可追溯来源（素材/知识条目 ID）"],
        issues: [
          {
            code: "sources_missing",
            message: "L1「导出」缺少可追溯来源（素材/知识条目 ID）",
            childIndex: 0,
            field: "sources",
          },
        ],
      },
    };
    const described = describeDocsActionError(error);
    expect(described.kind).toBe("split_blocked");
    expect(described.title).toContain("409");
    expect(described.title).not.toContain("API error");
    expect(described.problems).toEqual(["L1「导出」缺少可追溯来源（素材/知识条目 ID）"]);
    expect(described.issues[0]).toMatchObject({
      code: "sources_missing",
      childIndex: 0,
      field: "sources",
      target: "split-child-0-sources",
    });
    expect(described.actions).toContain("relocate");
    expect(described.actions).toContain("refresh");
  });

  it("distinguishes gate blocked, revision conflict and merge conflict", () => {
    expect(
      describeDocsActionError({
        status: 409,
        body: { code: "requirement_gate_blocked", problems: ["范围确认预检：缺少范围说明"] },
      }).kind,
    ).toBe("gate_blocked");
    const revision = describeDocsActionError({
      status: 409,
      body: { code: "revision_conflict", actual_revision: 7 },
    });
    expect(revision.kind).toBe("revision_conflict");
    expect(revision.actualRevision).toBe(7);
    expect(revision.actions).not.toContain("retry");
    expect(revision.detail).toContain("7");
    expect(
      describeDocsActionError({ status: 409, body: { code: "doc_merge_conflict" } }).kind,
    ).toBe("doc_merge_conflict");
    const generic = describeDocsActionError({
      status: 409,
      body: { problems: ["必须先通过范围确认"] },
    });
    expect(generic.kind).toBe("conflict");
    expect(generic.problems).toEqual(["必须先通过范围确认"]);
  });

  it("turns timeout and unknown errors into Chinese text without raw backend strings", () => {
    const timeout = describeDocsActionError(new Error("API error: 504 Gateway Timeout"));
    expect(timeout.kind).toBe("timeout");
    expect(timeout.title).not.toContain("API error");
    const unknown = describeDocsActionError(new Error("API error: 500 Internal Server Error"));
    expect(unknown.kind).toBe("unknown");
    expect(unknown.title).toBe("操作失败");
    expect(unknown.title).not.toContain("Internal Server Error");
    const forbidden = describeDocsActionError({ status: 403, message: "forbidden" });
    expect(forbidden.kind).toBe("forbidden");
    expect(forbidden.detail).not.toContain("forbidden");
  });
});
