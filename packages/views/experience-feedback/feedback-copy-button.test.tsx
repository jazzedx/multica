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

  it("offers the bare id and Markdown link formats", async () => {
    const writeText = stubClipboard();
    renderWithI18n(
      <FeedbackCopyButton
        target={{ display_id: "VERT-BUG-3", title: "崩溃", url: "https://x/feedback?ref=VERT-BUG-3" }}
      />,
      { locale: "zh-Hans" },
    );

    fireEvent.click(screen.getByRole("button", { name: "更多复制格式" }));
    fireEvent.click(await screen.findByText("仅复制单号"));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("VERT-BUG-3"));

    fireEvent.click(screen.getByRole("button", { name: "更多复制格式" }));
    fireEvent.click(await screen.findByText("复制为 Markdown 链接"));
    await vi.waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("[VERT-BUG-3 崩溃](https://x/feedback?ref=VERT-BUG-3)"),
    );
  });
});
