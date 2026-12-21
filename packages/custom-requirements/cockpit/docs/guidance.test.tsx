// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  CockpitHomeGuidance,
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
  it("首屏给出价值说明、职责边界、3 张起手式卡与 3 步运作说明", () => {
    render(
      <CockpitHomeGuidance
        cards={[
          { id: "continue", title: "接着上次做", hint: "从最近对话继续", enabled: true },
          { id: "newRequirement", title: "开始新需求", hint: "进入规格流程", enabled: false },
          { id: "otherDoc", title: "写别的文档", hint: "用文档工坊", enabled: true },
        ]}
        onStarter={() => undefined}
        onStartTour={() => undefined}
        onBoundary={() => undefined}
      />,
    );
    expect(screen.getByText("文档工作台：一步步把需求写成文档")).toBeTruthy();
    expect(screen.getByText("去调研工作台")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /接着上次做|开始新需求|写别的文档/ })).toHaveLength(3);
    expect((screen.getByText("开始新需求").closest("button") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "看 1 分钟新手引导" })).toBeTruthy();
  });

  it("点击起手式卡与边界入口触发回调", () => {
    const onStarter = vi.fn();
    const onBoundary = vi.fn();
    render(
      <CockpitHomeGuidance
        cards={[
          { id: "continue", title: "接着上次做", hint: "", enabled: true },
          { id: "newRequirement", title: "开始新需求", hint: "", enabled: true },
          { id: "otherDoc", title: "写别的文档", hint: "", enabled: true },
        ]}
        onStarter={onStarter}
        onStartTour={() => undefined}
        onBoundary={onBoundary}
      />,
    );
    fireEvent.click(screen.getByText("接着上次做"));
    expect(onStarter).toHaveBeenCalledWith("continue");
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
    const titles = ["左侧分类", "起手式卡片", "产物卡", "待我拍板 / 等我确认", "底部输入框", "专注审阅入口"];
    for (let index = 0; index < titles.length; index += 1) {
      expect(screen.getByText(`${index + 1} / 6`)).toBeTruthy();
      expect(screen.getByText(titles[index]!)).toBeTruthy();
      if (index < titles.length - 1) fireEvent.click(screen.getByText("下一步"));
    }
    fireEvent.click(screen.getAllByText("我知道了").at(-1)!);
    expect(storage.data[TOUR_STORAGE_KEY]).toBe("1");
    expect(onClose).toHaveBeenCalledOnce();
    const overlay = document.querySelector("[data-guidance-tour]") as HTMLElement;
    expect(overlay.className).toContain("pointer-events-none");
    expect(overlay.className).not.toContain("inset-0");
    expect(overlay.className).not.toContain("bg-foreground/20");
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
