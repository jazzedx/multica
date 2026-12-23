// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();

vi.mock("@multica/core/api", () => ({
  api: { request: (...args: unknown[]) => request(...args) },
}));

import { askWorkbenchAssistant, parseAssistantReply } from "./assistant";

describe("parseAssistantReply", () => {
  it("keeps a reply the endpoint marked available", () => {
    expect(parseAssistantReply({ available: true, reply: "  目前只覆盖列表导出。 " })).toEqual({
      available: true,
      reply: "目前只覆盖列表导出。",
    });
  });

  it("carries the reason an unavailable answer names", () => {
    expect(parseAssistantReply({ available: false, reason: "服务端未配置模型，助手不可用" })).toEqual({
      available: false,
      reason: "服务端未配置模型，助手不可用",
    });
  });

  it("treats a response without a usable answer as unavailable", () => {
    const cases: unknown[] = [
      null,
      "text",
      {},
      { available: true },
      { available: true, reply: "   " },
      { available: false },
      { available: false, reason: "  " },
    ];
    for (const data of cases) {
      const parsed = parseAssistantReply(data);
      expect(parsed.available).toBe(false);
      if (!parsed.available) expect(parsed.reason.trim()).not.toBe("");
    }
  });
});

describe("askWorkbenchAssistant", () => {
  beforeEach(() => {
    request.mockReset();
  });

  it("posts the issue, the selected stage and the question to the fixed endpoint", async () => {
    request.mockResolvedValue({ available: true, reply: "可以派发。" });
    const answer = await askWorkbenchAssistant({
      issueId: "issue-1",
      stageId: "prd",
      message: "PRD 草案现在可以派发吗？",
    });
    expect(answer).toEqual({ available: true, reply: "可以派发。" });
    expect(request).toHaveBeenCalledWith("/api/workbench/assistant", {
      method: "POST",
      body: JSON.stringify({ issueId: "issue-1", stageId: "prd", message: "PRD 草案现在可以派发吗？" }),
      signal: expect.any(AbortSignal),
    });
  });

  it("sends an empty stage id when no stage is selected", async () => {
    request.mockResolvedValue({ available: false, reason: "助手暂时不可用" });
    await askWorkbenchAssistant({ issueId: "issue-1", stageId: null, message: "现在到哪一步了？" });
    expect(request.mock.calls[0]?.[1]).toEqual({
      method: "POST",
      body: JSON.stringify({ issueId: "issue-1", stageId: "", message: "现在到哪一步了？" }),
      signal: expect.any(AbortSignal),
    });
  });

  it("sends the selected agent id with the question", async () => {
    request.mockResolvedValue({ available: true, reply: "可以派发。" });
    await askWorkbenchAssistant({
      issueId: "issue-1",
      stageId: "research",
      message: "访谈里最痛的环节是什么？",
      agentId: "agent-expert",
    });
    expect(request.mock.calls[0]?.[1]).toEqual({
      method: "POST",
      body: JSON.stringify({
        issueId: "issue-1",
        stageId: "research",
        message: "访谈里最痛的环节是什么？",
        agentId: "agent-expert",
      }),
      signal: expect.any(AbortSignal),
    });
  });

  it("omits agentId when no agent is selected", async () => {
    request.mockResolvedValue({ available: true, reply: "可以派发。" });
    for (const agentId of [undefined, null, "", "   "]) {
      request.mockClear();
      await askWorkbenchAssistant({
        issueId: "issue-1",
        stageId: null,
        message: "现在到哪一步了？",
        agentId,
      });
      const body = JSON.parse(String((request.mock.calls[0]?.[1] as { body?: string })?.body)) as Record<
        string,
        unknown
      >;
      expect(body).toEqual({ issueId: "issue-1", stageId: "", message: "现在到哪一步了？" });
      expect("agentId" in body).toBe(false);
    }
  });

  it("lets a non-2xx refusal reject rather than reading it as unavailable", async () => {
    request.mockRejectedValue(Object.assign(new Error("forbidden"), { status: 403 }));
    await expect(askWorkbenchAssistant({ issueId: "issue-1", stageId: null, message: "问题" })).rejects.toThrow(
      "forbidden",
    );
  });
});
