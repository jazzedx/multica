// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  CockpitHomeGuidance,
  CockpitHomeTeaching,
  ContextualComposer,
  GuideOverlay,
  SmartEmptyState,
  StepProgress,
  TermHint,
} from "./guidance";
import { deriveGuidanceState, TOUR_STORAGE_KEY, type TourStorage } from "./guidance-model";

afterEach(() => cleanup());

function makeStorage(): TourStorage & { data: Record<string, string> } {
  const data: Record<string, string> = {};
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("CockpitHomeGuidance", () => {
  it("首屏只保留 3 张真实起手式卡，教学文案不常驻", () => {
    render(
      <CockpitHomeGuidance
        cards={[
          { id: "continue", title: "接着上次做", hint: "从最近对话继续", enabled: true },
          { id: "newRequirement", title: "开始新需求", hint: "进入规格流程", enabled: false },
          { id: "otherDoc", title: "写别的文档", hint: "用文档工坊", enabled: true },
        ]}
        onStarter={() => undefined}
      />,
    );
    expect(screen.queryByText("文档工作台：一步步把需求写成文档")).toBeNull();
    expect(screen.queryByText("这里怎么运作")).toBeNull();
    expect(screen.getAllByRole("button", { name: /接着上次做|开始新需求|写别的文档/ })).toHaveLength(3);
    expect((screen.getByText("开始新需求").closest("button") as HTMLButtonElement).disabled).toBe(true);
  });

  it("点击起手式卡触发回调", () => {
    const onStarter = vi.fn();
    render(
      <CockpitHomeGuidance
        cards={[
          { id: "continue", title: "接着上次做", hint: "", enabled: true },
          { id: "newRequirement", title: "开始新需求", hint: "", enabled: true },
          { id: "otherDoc", title: "写别的文档", hint: "", enabled: true },
        ]}
        onStarter={onStarter}
      />,
    );
    fireEvent.click(screen.getByText("接着上次做"));
    expect(onStarter).toHaveBeenCalledWith("continue");
  });
});

describe("CockpitHomeTeaching", () => {
  it("教学收纳区包含运作说明、术语、职责边界与可重看的新手引导入口", () => {
    const onStartTour = vi.fn();
    const onBoundary = vi.fn();
    render(<CockpitHomeTeaching onStartTour={onStartTour} onBoundary={onBoundary} />);
    expect(document.querySelector("[data-guidance-teaching]")).toBeTruthy();
    expect(screen.getByText("这里怎么运作")).toBeTruthy();
    expect(screen.getByText("去调研工作台")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "看 1 分钟新手引导" }));
    expect(onStartTour).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText("去调研工作台"));
    expect(onBoundary).toHaveBeenCalledOnce();
  });
});

describe("StepProgress", () => {
  it("5 步可读进度，当前步高亮，完成态来自真实状态，并渲染打勾清单", () => {
    const state = deriveGuidanceState({
      currentGate: "gate_3",
      approvedGates: ["gate_2"],
      empty: "none",
    });
    render(<StepProgress state={state} onPrimaryAction={() => undefined} />);
    expect(screen.getAllByText("确认需求范围").length).toBeGreaterThan(0);
    expect(screen.getAllByText("写 PRD").length).toBeGreaterThan(0);
    expect(screen.getAllByText("汇总交付").length).toBeGreaterThan(0);
    expect(screen.getByText("当前这一步")).toBeTruthy();
    expect(screen.getByText("按真实规则生成 PRD，逐条核对验收标准。")).toBeTruthy();
    expect(document.querySelector('[data-step="scope"][data-step-state="done"]')).toBeTruthy();
    expect(document.querySelector('[data-step="prd"][data-step-state="current"]')).toBeTruthy();
    expect(
      (document.querySelector("[data-guidance-checklist]") as HTMLDetailsElement).open,
    ).toBe(false);
    expect(document.querySelector('[data-guidance-checklist]')).toBeTruthy();
    expect(
      document.querySelector('[data-guidance-checklist-item="scope"]')?.getAttribute("data-checklist-done"),
    ).toBe("true");
    expect(
      document.querySelector('[data-guidance-checklist-item="prd"]')?.getAttribute("data-checklist-done"),
    ).toBe("false");
  });
});

describe("SmartEmptyState", () => {
  it("按原因区分空态并给出可点击下一步", () => {
    const onAction = vi.fn();
    render(<SmartEmptyState kind="no-artifacts" onAction={onAction} />);
    expect(screen.getByText("还没有产物")).toBeTruthy();
    fireEvent.click(screen.getByText("试着写第一份 PRD"));
    expect(onAction).toHaveBeenCalledOnce();
  });

  it("无空态时不渲染", () => {
    const { container } = render(<SmartEmptyState kind="none" onAction={() => undefined} />);
    expect(container.firstChild).toBeNull();
  });
});

describe("ContextualComposer", () => {
  it("点击示例只填入输入框，不发送", () => {
    const onPick = vi.fn();
    render(<ContextualComposer examples={["给「多镜头分镜」写一份 PRD"]} onPick={onPick} />);
    fireEvent.click(screen.getByText("给「多镜头分镜」写一份 PRD"));
    expect(onPick).toHaveBeenCalledWith("给「多镜头分镜」写一份 PRD");
  });

  it("示例提示可收起且子项响应窄视口不横向溢出", () => {
    const example = "给「多镜头分镜」写一份 PRD";
    render(<ContextualComposer examples={[example]} onPick={() => undefined} />);
    const composer = document.querySelector("[data-guidance-composer]") as HTMLElement;
    expect(composer.className).toContain("shrink-0");
    expect(composer.className).toContain("bg-background");
    const details = document.querySelector("[data-guidance-composer-more]") as HTMLDetailsElement;
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
    const summary = details.querySelector("summary") as HTMLElement;
    expect(summary.className).toContain("min-h-5");
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    const chip = screen.getByText(example);
    expect(chip.className).toContain("min-w-0");
    expect(chip.className).toContain("max-w-full");
    expect(chip.className).toContain("break-words");
    expect(chip.getAttribute("title")).toBe(example);
  });
});

describe("TermHint", () => {
  it("就地展开术语解释，不在主界面直接抛内部代号", () => {
    render(<TermHint term="oq" />);
    expect(screen.queryByText(/Open Question/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /OQ/ }));
    expect(screen.getByRole("note").textContent).toContain("Open Question");
  });
});

describe("GuideOverlay", () => {
  it("6 步覆盖分类栏/产物卡/待我拍板/输入框/专注审阅，可跳过并写入 shown 标记", () => {
    const storage = makeStorage();
    const onClose = vi.fn();
    render(<GuideOverlay open onClose={onClose} storage={storage} />);
    expect(screen.getByText("1 / 6")).toBeTruthy();
    const titles = ["主页只有一个主按钮", "从这里开始", "左侧分类", "待我拍板", "底部输入框", "专注审阅"];
    for (let index = 0; index < titles.length; index += 1) {
      expect(screen.getByText(`${index + 1} / 6`)).toBeTruthy();
      expect(screen.getByText(titles[index]!)).toBeTruthy();
      if (index < titles.length - 1) fireEvent.click(screen.getByText("下一步"));
    }
    fireEvent.click(screen.getAllByText("我知道了").at(-1)!);
    expect(storage.data[TOUR_STORAGE_KEY]).toBe("1");
    expect(onClose).toHaveBeenCalledOnce();
    const overlay = document.querySelector("[data-guidance-tour]") as HTMLElement;
    expect(overlay.tagName).toBe("SECTION");
    expect(overlay.getAttribute("role")).toBe("region");
    expect(overlay.className).not.toContain("fixed");
    expect(overlay.className).not.toContain("z-50");
    expect(overlay.className).not.toContain("pointer-events-none");
    expect(overlay.className).not.toContain("inset-0");
    expect(overlay.className).not.toContain("bg-foreground/20");
  });

  it("跳过引导与关闭按钮都会写入已读标记并关闭", () => {
    const storage = makeStorage();
    const onClose = vi.fn();
    render(<GuideOverlay open onClose={onClose} storage={storage} />);
    fireEvent.click(document.querySelector("[data-guidance-tour-skip]") as HTMLElement);
    expect(storage.data[TOUR_STORAGE_KEY]).toBe("1");
    expect(onClose).toHaveBeenCalledOnce();

    const closeStorage = makeStorage();
    const onCloseAgain = vi.fn();
    cleanup();
    render(<GuideOverlay open onClose={onCloseAgain} storage={closeStorage} />);
    const close = document.querySelector("[data-guidance-tour-close]") as HTMLElement;
    expect(close.getAttribute("aria-label")).toBe("关闭引导");
    fireEvent.click(close);
    expect(closeStorage.data[TOUR_STORAGE_KEY]).toBe("1");
    expect(onCloseAgain).toHaveBeenCalledOnce();
  });

  it("Escape 关闭也写入 shown 标记，且重渲染不把步骤重置回第 1 步", () => {
    const storage = makeStorage();
    const onClose = vi.fn();
    const { rerender } = render(<GuideOverlay open onClose={onClose} storage={storage} />);
    fireEvent.click(screen.getByText("下一步"));
    expect(screen.getByText("2 / 6")).toBeTruthy();
    rerender(<GuideOverlay open onClose={() => undefined} storage={storage} />);
    expect(screen.getByText("2 / 6")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(storage.data[TOUR_STORAGE_KEY]).toBe("1");
  });

  it("不打开时不渲染，不影响操作", () => {
    const { container } = render(<GuideOverlay open={false} onClose={() => undefined} storage={null} />);
    expect(container.firstChild).toBeNull();
  });
});
