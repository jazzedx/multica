import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import enIssues from "../../locales/en/issues.json";
import { IssueWaitingFloat, type IssueWaitingFloatState } from "./issue-waiting-float";

const RESOURCES = { en: { issues: enIssues } } as never;

function renderFloat(state: IssueWaitingFloatState) {
  return render(
    <I18nProvider locale="en" resources={RESOURCES}>
      <IssueWaitingFloat state={state} />
    </I18nProvider>,
  );
}

describe("IssueWaitingFloat", () => {
  it("shows the loading hint with three reduced-motion-safe dots", () => {
    const { container } = renderFloat({ kind: "loading" });
    expect(screen.getByRole("status")).toHaveTextContent("Loading task details, please wait");
    const dots = container.querySelectorAll("[data-waiting-dots] > span");
    expect(dots).toHaveLength(3);
    for (const dot of dots) {
      expect(dot.className).toContain("motion-reduce:animate-none");
    }
  });

  it("shows the processing hint while an agent run is active", () => {
    renderFloat({ kind: "processing" });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Processing information, please wait for more",
    );
  });

  it("replaces the dots with a failure reason and retry action", () => {
    const onRetry = vi.fn();
    const { container } = renderFloat({
      kind: "failed",
      reason: "Runtime crashed",
      onRetry,
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Processing failed");
    expect(screen.getByText("Runtime crashed")).toBeInTheDocument();
    expect(container.querySelector("[data-waiting-dots]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("disables the retry action while retrying", () => {
    renderFloat({ kind: "failed", reason: "boom", onRetry: vi.fn(), retrying: true });
    expect(screen.getByRole("button", { name: "Retrying..." })).toBeDisabled();
  });
});
