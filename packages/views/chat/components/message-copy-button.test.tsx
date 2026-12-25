import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { renderWithI18n } from "../../test/i18n";
import { MessageCopyButton } from "./message-copy-button";

const copyTextMock = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@multica/ui/lib/clipboard", () => ({ copyText: copyTextMock }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

describe("MessageCopyButton", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("copies the raw content and clears its reset timer on unmount", async () => {
    vi.useFakeTimers();
    const setSpy = vi.spyOn(globalThis, "setTimeout");
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    const { unmount } = renderWithI18n(<MessageCopyButton content="**raw** text" />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button"));
    });
    expect(copyTextMock).toHaveBeenCalledWith("**raw** text");

    const resetIndex = setSpy.mock.calls.findIndex(([, ms]) => ms === 2000);
    expect(resetIndex).toBeGreaterThanOrEqual(0);
    const resetTimer = setSpy.mock.results[resetIndex]?.value;

    // Unmounting inside the 2 s "copied" window must cancel the pending reset.
    unmount();
    expect(clearSpy).toHaveBeenCalledWith(resetTimer);
  });
});
