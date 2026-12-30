// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@multica/core/workspace/avatar-url", () => ({
  resolvePublicFileUrl: (url: string | null | undefined) => url ?? null,
}));
vi.mock("@multica/views/i18n", async () => {
  const zh = (await import("./locales/zh-Hans.json")).default as Record<string, unknown>;
  const lookup = (obj: unknown, path: string): unknown =>
    path.split(".").reduce<unknown>((acc, key) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[key] : undefined), obj);
  function pathProxy(path: string): unknown {
    return new Proxy(() => path, {
      get: (_target, key) => {
        if (key === Symbol.toPrimitive || key === "toString") return () => path;
        return pathProxy(path ? `${path}.${String(key)}` : String(key));
      },
      apply: () => path,
    });
  }
  return {
    useT: () => ({
      t: (selector: (value: unknown) => unknown, opts?: Record<string, unknown>) => {
        const path = String(selector(pathProxy("")));
        const out = lookup(zh, path);
        const text = typeof out === "string" ? out : path;
        return text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(opts?.[key] ?? ""));
      },
      i18n: {},
    }),
    invalidateTranslationNamespace: () => {},
  };
});

import { AgentAvatar } from "./agent-avatar";

afterEach(cleanup);

it("renders the system image avatar with an online status dot", () => {
  render(
    <AgentAvatar
      name="需求解析智能体"
      avatarUrl="/api/agent-avatars/v1/332.png"
      status="online"
      size="md"
    />,
  );
  const img = screen.getByRole("img", { name: "需求解析智能体" });
  expect(img.getAttribute("src")).toBe("/api/agent-avatars/v1/332.png");
  const dot = screen.getByRole("img", { name: "在岗" });
  expect(dot.className).toContain("is-online");
});

it("renders an idle gray dot for standby agents", () => {
  render(<AgentAvatar name="架构设计智能体" avatarUrl="/api/agent-avatars/v1/59.png" status="idle" />);
  const dot = screen.getByRole("img", { name: "待命" });
  expect(dot.className).toContain("is-idle");
});

it("supports emoji avatars and falls back to the Bot icon", () => {
  const { rerender } = render(<AgentAvatar name="Emoji" avatarUrl="emoji:🦊" status="online" />);
  expect(screen.getByText("🦊")).toBeTruthy();
  rerender(<AgentAvatar name="Fallback" avatarUrl={null} status="idle" />);
  expect(screen.queryByRole("img", { name: "Fallback" })).toBeNull();
  expect(screen.getByTestId("ai-agent-avatar").getAttribute("data-status")).toBe("idle");
});
