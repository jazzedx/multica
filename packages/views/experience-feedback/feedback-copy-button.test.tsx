import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { FeedbackCopyButton } from "./feedback-copy-button";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

describe("FeedbackCopyButton", () => {
  it("copies 单号 + 标题 by default without bubbling to the row", async () => {
    const writeText = stubClipboard();
    const onRowClick = vi.fn();
    renderWithI18n(
      <div onClick={onRowClick}>
        <FeedbackCopyButton
          target={{ display_id: "VERT-IMPROVE-16", title: "列表筛选优化", url: "https://x/feedback?ref=VERT-IMPROVE-16" }}
        />
      </div>,
      { locale: "zh-Hans" },
    );

    fireEvent.click(screen.getByRole("button", { name: "复制单号和标题" }));
    await vi.waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("VERT-IMPROVE-16 列表筛选优化"),
    );
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("opens the format menu on hover and copies the chosen format", async () => {
    const writeText = stubClipboard();
    renderWithI18n(
      <FeedbackCopyButton
        target={{ display_id: "VERT-BUG-3", title: "崩溃", url: "https://x/feedback?ref=VERT-BUG-3" }}
      />,
      { locale: "zh-Hans" },
    );

    const trigger = screen.getByRole("button", { name: "复制单号和标题" });
    fireEvent.pointerEnter(trigger.parentElement!);
    fireEvent.click(await screen.findByText("仅复制单号"));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("VERT-BUG-3"));

    fireEvent.pointerEnter(trigger.parentElement!);
    fireEvent.click(await screen.findByText("复制为 Markdown 链接"));
    await vi.waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("[VERT-BUG-3 崩溃](https://x/feedback?ref=VERT-BUG-3)"),
    );
  });

  it("highlights the trigger in primary blue while hovered/open", async () => {
    stubClipboard();
    renderWithI18n(
      <FeedbackCopyButton
        target={{ display_id: "VERT-BUG-4", title: "高亮" }}
        revealOnHover
      />,
      { locale: "zh-Hans" },
    );

    const trigger = screen.getByRole("button", { name: "复制单号和标题" });
    const wrapper = trigger.parentElement!;
    expect(wrapper.className).toContain("opacity-0");
    expect(wrapper.className).toContain("group-hover:opacity-100");
    expect(trigger.className.split(" ")).not.toContain("bg-primary/10");

    fireEvent.pointerEnter(wrapper);
    await vi.waitFor(() =>
      expect(trigger.className.split(" ")).toContain("bg-primary/10"),
    );
    expect(wrapper.className).toContain("opacity-100");
  });
});
