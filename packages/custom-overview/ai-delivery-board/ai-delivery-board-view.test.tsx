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

import { AI_DELIVERY_MOCK } from "./ai-delivery-board-mock";
import { AiDeliveryBoardView } from "./ai-delivery-board-view";

afterEach(cleanup);

it("renders the KPI band, stage nav, three columns, closure rule and event stream", () => {
  render(<AiDeliveryBoardView snapshot={AI_DELIVERY_MOCK} />);
  expect(document.querySelectorAll("[data-kpi]")).toHaveLength(7);
  expect(screen.getByTestId("kpi-active-members").textContent).toContain("198");
  expect(screen.getByText("开发与修复")).toBeTruthy();
  expect(screen.getAllByText("调度中心").length).toBeGreaterThan(0);
  expect(screen.getByText("门禁检查")).toBeTruthy();
  expect(screen.getAllByText("测试验证").length).toBeGreaterThan(0);
  expect(screen.getAllByText("成果交付").length).toBeGreaterThan(0);
  expect(screen.getByText("测试发现问题 → 返回问题修复")).toBeTruthy();
  expect(screen.getByText("修复通过关闭缺陷 · 测试通过合入")).toBeTruthy();
  expect(screen.getAllByTestId("ai-agent-avatar")).toHaveLength(13);
  expect(screen.getByText("根因：镜像矩阵归一化；已同步至开发 2")).toBeTruthy();
});

it("keeps the 03 and 04 stage numbers in the merged nav pill", () => {
  render(<AiDeliveryBoardView snapshot={AI_DELIVERY_MOCK} />);
  const nav = screen.getByRole("navigation");
  expect(nav.textContent).toContain("开发实现");
  expect(nav.textContent).toContain("问题修复");
  expect(nav.textContent).toContain("MR → 测试");
  expect(nav.textContent).toContain("← 缺陷回流");
});
