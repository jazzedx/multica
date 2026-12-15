// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DeliveryControlPage } from "./control-page";

let resizeObserverCallbacks: ResizeObserverCallback[] = [];

beforeEach(() => {
  resizeObserverCallbacks = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resizeObserverCallbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "fullscreenElement");
  Reflect.deleteProperty(document, "exitFullscreen");
  Reflect.deleteProperty(HTMLElement.prototype, "requestFullscreen");
});

describe("DeliveryControlPage", () => {
  it("opens Developer evidence by default and switches evidence with node selection", () => {
    render(<DeliveryControlPage />);

    const developer = screen.getByRole("button", { name: "Developer，已完成" });
    expect(developer.getAttribute("aria-pressed")).toBe("true");
    const panel = screen.getByRole("complementary", { name: "节点证据" });
    expect(panel.textContent).toContain("Developer");
    expect(panel.textContent).toContain("MR !184");

    const qa = screen.getByRole("button", { name: "QA，执行中" });
    qa.focus();
    expect(document.activeElement).toBe(qa);
    fireEvent.click(qa);
    expect(qa.getAttribute("aria-pressed")).toBe("true");
    expect(developer.getAttribute("aria-pressed")).toBe("false");
    const selectedPanel = screen.getByRole("complementary", { name: "节点证据" });
    expect(selectedPanel.textContent).toContain("质量验证");
    expect(selectedPanel.textContent).toContain("12 / 18");
    expect(selectedPanel.textContent).toContain("弱网场景验证中");
  });

  it("shows explicit artifact types for code, design, test and build outputs", () => {
    render(<DeliveryControlPage />);

    expect(within(screen.getByRole("complementary", { name: "节点证据" })).getAllByText("代码")).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "Architect，已完成" }));
    expect(within(screen.getByRole("complementary", { name: "节点证据" })).getAllByText("设计")).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "QA，执行中" }));
    expect(within(screen.getByRole("complementary", { name: "节点证据" })).getAllByText("测试")).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "候选构建，未解锁" }));
    expect(within(screen.getByRole("complementary", { name: "节点证据" })).getAllByText("构建")).toHaveLength(3);
  });

  it("switches to a phase graphic and returns to the development DAG", () => {
    render(<DeliveryControlPage />);

    const release = screen.getByRole("button", { name: /^上线/ });
    release.focus();
    expect(document.activeElement).toBe(release);
    fireEvent.click(release);
    expect(release.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("候选构建解锁后，部署、发布与终验将在这里接力。")).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "节点证据" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "返回研发地图" }));
    expect(screen.getByText("研发交付地图")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^研发/ }).getAttribute("aria-pressed")).toBe("true");
  });

  it("supports zooming and collapsing then reopening the evidence panel", () => {
    render(<DeliveryControlPage />);

    expect(screen.getByText("82%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    expect(screen.getByText("92%")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "收起证据面板" }));
    expect(screen.queryByRole("complementary", { name: "节点证据" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开节点证据" }));
    expect(screen.getByRole("complementary", { name: "节点证据" }).textContent).toContain("Developer");
  });

  it("toggles main-path emphasis without hiding nodes or changing selection", () => {
    render(<DeliveryControlPage />);

    const toggle = screen.getByRole("button", { name: "关闭主路径高亮" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);

    expect(screen.getByRole("button", { name: "高亮主路径" }).getAttribute("aria-pressed")).toBe("false");
    for (const name of [
      "Leader，已完成",
      "Architect，已完成",
      "Developer，已完成",
      "Reviewer，已完成",
      "QA，执行中",
      "候选构建，未解锁",
    ]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "Developer，已完成" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("fits the graph to the available width and reports the resulting zoom", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(820);
    render(<DeliveryControlPage />);

    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    expect(screen.getByText("92%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "适应画布" }));
    expect(screen.getByText("80%")).toBeTruthy();
  });

  it("preserves manual zoom when observers and window resize fire", () => {
    render(<DeliveryControlPage />);

    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    expect(screen.getByText("92%")).toBeTruthy();

    act(() => {
      for (const callback of resizeObserverCallbacks) {
        callback([{ contentRect: { width: 500 } } as ResizeObserverEntry], {} as ResizeObserver);
      }
      window.dispatchEvent(new Event("resize"));
    });

    expect(screen.getByText("92%")).toBeTruthy();
  });

  it("keeps the full graph horizontally scrollable at a narrow width", () => {
    render(<DeliveryControlPage />);

    const canvas = screen.getByRole("region", { name: "研发交付画布" });
    Object.defineProperties(canvas, {
      clientWidth: { configurable: true, value: 360 },
      scrollWidth: { configurable: true, value: 820 },
    });

    canvas.scrollLeft = 460;
    fireEvent.scroll(canvas);

    expect(canvas.scrollWidth).toBeGreaterThan(canvas.clientWidth);
    expect(canvas.scrollLeft).toBe(460);
  });

  it("synchronizes the fullscreen control with browser fullscreen state", async () => {
    let fullscreenElement: Element | null = null;
    let requestedElement: Element | null = null;
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => fullscreenElement,
    });
    const requestFullscreen = vi.fn(async () => {
      fullscreenElement = requestedElement;
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    const exitFullscreen = vi.fn(async () => {
      fullscreenElement = null;
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    Object.defineProperty(HTMLElement.prototype, "requestFullscreen", {
      configurable: true,
      value: requestFullscreen,
    });
    Object.defineProperty(document, "exitFullscreen", {
      configurable: true,
      value: exitFullscreen,
    });
    const { container } = render(<DeliveryControlPage />);
    requestedElement = container.firstElementChild;

    const enter = screen.getByRole("button", { name: "进入全屏" });
    expect(enter.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(enter);
    const exit = await screen.findByRole("button", { name: "退出全屏" });
    expect(requestFullscreen).toHaveBeenCalledOnce();
    expect(exit.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(exit);
    const reopened = await screen.findByRole("button", { name: "进入全屏" });
    expect(reopened.getAttribute("aria-pressed")).toBe("false");
    expect(exitFullscreen).toHaveBeenCalledOnce();
  });
});
