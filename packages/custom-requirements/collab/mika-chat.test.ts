import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@multica/core/types";
import {
  analysisConfirmStorageKey,
  defaultStorage,
  mikaChatItems,
  mikaSessionStorageKey,
  mikaSessionTitle,
  mikaUnavailableReason,
  readStoredValue,
  summarizeAutoPrompt,
  toMikaChatItem,
  writeStoredValue,
  type CollabStorage,
} from "./mika-chat";
import { buildAnalysisRequest } from "./mika-analysis";

function message(patch: Partial<ChatMessage> & { role: "user" | "assistant"; content: string }): ChatMessage {
  return {
    id: "msg-1",
    chat_session_id: "session-1",
    task_id: null,
    created_at: "2026-12-19T05:21:09Z",
    ...patch,
  };
}

const ANALYSIS_REPLY = [
  "我理解的目标是缩短资质审核周期。",
  "",
  "```analysis-package",
  '{"goal":"缩短资质审核周期","scope":["线上提交"]}',
  "```",
].join("\n");

function memoryStorage(): CollabStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

describe("mika-chat helpers", () => {
  it("存储键按工作区与需求区分，确认指纹与对话会话互不覆盖", () => {
    expect(mikaSessionStorageKey("ws-1", "issue-1")).not.toBe(mikaSessionStorageKey("ws-1", "issue-2"));
    expect(mikaSessionStorageKey("ws-1", "issue-1")).not.toBe(analysisConfirmStorageKey("ws-1", "issue-1"));
  });

  it("读写存储缺失、空值与异常时安全降级", () => {
    const storage = memoryStorage();
    expect(readStoredValue(null, "k")).toBeNull();
    expect(readStoredValue(storage, "k")).toBeNull();
    writeStoredValue(storage, "k", "  ");
    expect(readStoredValue(storage, "k")).toBeNull();
    writeStoredValue(storage, "k", "session-1");
    expect(readStoredValue(storage, "k")).toBe("session-1");
    writeStoredValue(storage, "k", null);
    expect(readStoredValue(storage, "k")).toBeNull();
    const broken: CollabStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readStoredValue(broken, "k")).toBeNull();
    expect(() => writeStoredValue(broken, "k", "v")).not.toThrow();
    expect(defaultStorage()).toBeNull();
  });

  it("会话标题带上需求编号与标题", () => {
    expect(mikaSessionTitle({ identifier: "MULT-144", title: "协同工作台改造" })).toBe(
      "需求分析 · MULT-144 协同工作台改造",
    );
  });

  it("用户与助手消息映射为可读条目，助手消息隐藏机器分析包代码块", () => {
    const user = toMikaChatItem(message({ id: "u1", role: "user", content: "  希望支持线上审核  " }));
    expect(user).toEqual({ id: "u1", role: "user", text: "希望支持线上审核", at: "05:21" });

    const assistant = toMikaChatItem(message({ id: "a1", role: "assistant", content: ANALYSIS_REPLY }));
    expect(assistant?.role).toBe("assistant");
    expect(assistant?.text).toBe("我理解的目标是缩短资质审核周期。");
    expect(assistant?.text).not.toContain("analysis-package");
    expect(assistant?.text).not.toContain("scope");
    expect(assistant?.at).toBe("05:21");
  });

  it("自动生成的超长分析请求折叠为标题与摘要，普通消息不折叠", () => {
    const prompt = buildAnalysisRequest({
      identifier: "MULT-167",
      title: "文档工作台太抽象",
      description: "文档工作台不易用，太抽象\n第二行细节\n## 来源追溯\n- 来源：内部",
      stages: [{ title: "需求分析/拆分" }, { title: "人工审核" }],
    });
    const summary = summarizeAutoPrompt(prompt);
    expect(summary).not.toBeNull();
    expect(summary?.title).toContain("MULT-167");
    expect(summary?.title).toContain("文档工作台太抽象");
    expect(summary?.summary).toContain("需求正文：");
    expect(summary?.summary).toContain("文档工作台不易用，太抽象");
    expect(summary?.summary).not.toContain("## 需求正文");
    expect(summary?.summary).not.toContain("来源追溯");
    expect(summary?.fullText).toBe(prompt);

    const item = toMikaChatItem(message({ id: "u2", role: "user", content: prompt }));
    expect(item?.role).toBe("user");
    expect(item?.autoPrompt?.title).toBe(summary?.title);
    expect(item?.autoPrompt?.fullText).toBe(prompt);

    const plain = toMikaChatItem(message({ id: "u3", role: "user", content: "补充：价格策略待确认" }));
    expect(plain).toEqual({ id: "u3", role: "user", text: "补充：价格策略待确认", at: "05:21" });
    expect(plain?.autoPrompt).toBeUndefined();
    expect(summarizeAutoPrompt("请分析需求 MULT-167「文档工作台太抽象」")).toBeNull();
    expect(summarizeAutoPrompt("普通消息\n## 需求正文\n正文")).toBeNull();
  });

  it("隐藏开场/唤醒等非对话消息，空助手占位保留服务端明确的无回复", () => {
    expect(toMikaChatItem(message({ role: "assistant", content: "x", message_kind: "wakeup" }))).toBeNull();
    expect(
      toMikaChatItem(message({ role: "user", content: "x", message_kind: "onboarding_kickoff" })),
    ).toBeNull();
    expect(toMikaChatItem(message({ role: "assistant", content: "   " }))).toBeNull();
    const noResponse = toMikaChatItem(
      message({ id: "a2", role: "assistant", content: "", message_kind: "no_response" }),
    );
    expect(noResponse).toEqual({ id: "a2", role: "assistant", text: "", at: "05:21" });
    expect(toMikaChatItem(message({ role: "assistant", content: "x", created_at: "" }))?.at).toBeNull();
  });

  it("按原顺序输出所有可见消息", () => {
    const items = mikaChatItems([
      message({ id: "m1", role: "user", content: "先分析" }),
      message({ id: "m2", role: "assistant", content: ANALYSIS_REPLY }),
      message({ id: "m3", role: "assistant", content: "隐藏", message_kind: "wakeup" }),
      message({ id: "m4", role: "assistant", content: "请确认" }),
    ]);
    expect(items.map((item) => item.id)).toEqual(["m1", "m2", "m4"]);
  });

  it("Mika 缺失或已归档时给出明确原因，可用时没有阻断原因", () => {
    expect(mikaUnavailableReason({ hasMika: false })).toContain("还没有可用的 Mika");
    expect(mikaUnavailableReason({ hasMika: true, archived: true })).toContain("已归档");
    expect(mikaUnavailableReason({ hasMika: true, archived: false })).toBeNull();
  });
});
