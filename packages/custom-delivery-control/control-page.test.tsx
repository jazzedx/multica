// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Requirement } from "./model";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  search: "",
  requirements: [] as readonly Requirement[],
  loading: false,
  listError: false,
  refresh: vi.fn(),
  start: vi.fn(),
  pending: false,
  error: null as string | null,
}));

vi.mock("@multica/views/navigation", () => ({
  useOptionalNavigation: () => ({
    push: mocks.push,
    pathname: "/acme/delivery",
    searchParams: new URLSearchParams(mocks.search),
  }),
}));

vi.mock("./use-delivery-requirements", () => ({
  useDeliveryRequirements: () => ({
    requirements: mocks.requirements,
    isLoading: mocks.loading,
    isError: mocks.listError,
    refresh: mocks.refresh,
  }),
}));

vi.mock("./use-mika-requirement-chat", () => ({
  useMikaRequirementChat: () => ({
    start: mocks.start,
    pending: mocks.pending,
    error: mocks.error,
  }),
}));

import { DeliveryControlPage } from "./control-page";

const REQUIREMENTS: readonly Requirement[] = [
  {
    id: "REQ-0241",
    title: "跨端消息已读同步",
    group: "human",
    status: "待基线确认",
    priority: "必达",
    href: "/acme/requirements/collab/issue-1",
  },
  { id: "REQ-0235", title: "需求池字段与看板筛选对齐", group: "ai", status: "研发中", priority: "期望" },
  { id: "REQ-0221", title: "需求覆盖率统计接入", group: "milestone", status: "上线确认", priority: "必达" },
];

beforeEach(() => {
  mocks.search = "";
  mocks.requirements = REQUIREMENTS;
  mocks.loading = false;
  mocks.listError = false;
  mocks.pending = false;
  mocks.error = null;
  mocks.push.mockReset();
  mocks.refresh.mockReset();
  mocks.start.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("DeliveryControlPage", () => {
  it("shows the three-step overview flow without the console header", () => {
    render(<DeliveryControlPage />);

    expect(screen.queryByRole("banner")).toBeNull();
    expect(screen.queryByText("oh-my-multica")).toBeNull();
    expect(screen.queryByRole("heading", { name: "需求交付看板" })).toBeNull();
    expect(screen.getByText("用户需要")).toBeTruthy();
    for (const step of ["调研", "分析", "需求基线"]) {
      expect(screen.getByText(step)).toBeTruthy();
    }
    expect(screen.getByText("AI 分析产出的验收标准")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows phases counted from the loaded requirements", () => {
    render(<DeliveryControlPage />);
    expect(screen.getByText("等待人类 / 需求池")).toBeTruthy();
    expect(document.querySelectorAll("[data-phase]")).toHaveLength(4);
    expect(document.querySelector('[data-phase="discovery"]')?.getAttribute("data-active")).toBe("true");
  });

  it("shows the grouped requirement table on the requirements tab", () => {
    render(<DeliveryControlPage tab="requirements" />);

    const table = screen.getByRole("table");
    for (const group of ["等待人类", "AI 执行中", "结果里程碑"]) {
      expect(within(table).getByText(group)).toBeTruthy();
    }
    expect(within(table).queryByText("异常")).toBeNull();
    expect(within(table).getByText("REQ-0241")).toBeTruthy();
    expect(within(table).getByText("跨端消息已读同步")).toBeTruthy();
    expect(screen.getByText("3 条")).toBeTruthy();
    expect(screen.getByText("自动跳转到聊天菜单（miki）")).toBeTruthy();
  });

  it("reads the requirements tab from the query string", () => {
    mocks.search = "?tab=requirements";
    render(<DeliveryControlPage />);
    expect(screen.getByRole("table")).toBeTruthy();
  });

  it("opens Mika chat when creating a requirement", () => {
    render(<DeliveryControlPage tab="requirements" />);
    fireEvent.click(screen.getByRole("button", { name: "新建需求" }));
    expect(mocks.start).toHaveBeenCalledOnce();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("disables the new-requirement button while Mika chat is starting", () => {
    mocks.pending = true;
    render(<DeliveryControlPage tab="requirements" />);
    const button = screen.getByRole("button", { name: "新建需求" });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("shows loading, error, and empty states", () => {
    mocks.loading = true;
    const { rerender } = render(<DeliveryControlPage tab="requirements" />);
    expect(screen.getByText("正在加载需求…")).toBeTruthy();

    mocks.loading = false;
    mocks.listError = true;
    rerender(<DeliveryControlPage tab="requirements" />);
    expect(screen.getByText("需求加载失败，请稍后重试")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(mocks.refresh).toHaveBeenCalledOnce();

    mocks.listError = false;
    mocks.requirements = [];
    rerender(<DeliveryControlPage tab="requirements" />);
    expect(screen.getByText("暂无需求")).toBeTruthy();
  });

  it("shows the chat entry error and opens linked requirement rows", () => {
    mocks.error = "Mika 已被归档，无法开始新建需求对话。";
    render(<DeliveryControlPage tab="requirements" />);
    expect(screen.getByRole("alert").textContent).toContain("Mika 已被归档");

    fireEvent.click(screen.getByText("跨端消息已读同步"));
    expect(mocks.push).toHaveBeenCalledWith("/acme/requirements/collab/issue-1");
  });
});
