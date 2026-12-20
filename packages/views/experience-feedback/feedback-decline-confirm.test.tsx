import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { FeedbackDeclineConfirmDialog } from "./feedback-decline-confirm";

afterEach(cleanup);

const target = { display_id: "VERT-BUG-3", type_key: "problem" };

it("hands the trimmed reason to the caller", () => {
  const onConfirm = vi.fn();
  renderWithI18n(
    <FeedbackDeclineConfirmDialog target={target} open onOpenChange={vi.fn()} onConfirm={onConfirm} />,
    { locale: "zh-Hans" },
  );
  const dialog = screen.getByRole("alertdialog");
  fireEvent.change(within(dialog).getByLabelText("不接纳的原因"), { target: { value: "  Works as designed " } });
  fireEvent.click(within(dialog).getByRole("button", { name: "继续" }));
  expect(onConfirm).toHaveBeenCalledWith("Works as designed");
});

it("allows declining without a reason", () => {
  const onConfirm = vi.fn();
  renderWithI18n(
    <FeedbackDeclineConfirmDialog target={target} open onOpenChange={vi.fn()} onConfirm={onConfirm} />,
    { locale: "en" },
  );
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Continue" }));
  expect(onConfirm).toHaveBeenCalledWith("");
});
