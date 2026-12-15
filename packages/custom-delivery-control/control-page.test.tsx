// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  search: "",
  pathname: "/acme/delivery",
}));

vi.mock("@multica/views/navigation", () => ({
  useOptionalNavigation: () => ({
    push: mocks.push,
    pathname: mocks.pathname,
    searchParams: new URLSearchParams(mocks.search),
  }),
}));

import { DeliveryControlPage } from "./control-page";

beforeEach(() => {
  mocks.search = "";
  mocks.pathname = "/acme/delivery";
  mocks.push.mockReset();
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
    expect(screen.getByText("12 项验收标准")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows the grouped requirement table on the requirements tab", () => {
    render(<DeliveryControlPage tab="requirements" />);

    const table = screen.getByRole("table");
    for (const group of ["等待人类", "AI 执行中", "结果里程碑", "异常", "终态"]) {
      expect(within(table).getByText(group)).toBeTruthy();
    }
    expect(within(table).getByText("REQ-0241")).toBeTruthy();
    expect(screen.getByText("跨端消息已读同步")).toBeTruthy();
    expect(screen.getByText("自动跳转到聊天菜单（miki）")).toBeTruthy();
  });

  it("reads the requirements tab from the query string", () => {
    mocks.search = "?tab=requirements";
    render(<DeliveryControlPage />);
    expect(screen.getByRole("table")).toBeTruthy();
  });

  it("jumps to the chat menu when creating a requirement", () => {
    render(<DeliveryControlPage tab="requirements" />);
    fireEvent.click(screen.getByRole("button", { name: "新建需求" }));
    expect(mocks.push).toHaveBeenCalledWith("/acme/chat");
  });
});
