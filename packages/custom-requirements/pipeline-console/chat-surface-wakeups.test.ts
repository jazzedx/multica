import { describe, expect, it } from "vitest";
import { chatWakeupSessionId } from "./chat-surface";

describe("ChatSurface wakeup session guard", () => {
  it("only queries wakeups for real server chat session UUIDs", () => {
    const shared = "00000000-0000-0000-0000-000000000001";
    expect(chatWakeupSessionId(shared)).toBe(shared);
    expect(chatWakeupSessionId("conversation-abc")).toBeNull();
    expect(chatWakeupSessionId("docs-scenario-pending")).toBeNull();
    expect(chatWakeupSessionId("")).toBeNull();
    expect(chatWakeupSessionId(null)).toBeNull();
  });
});
