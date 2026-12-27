// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { IssueProperty } from "@multica/core/types";
import type { WorkbenchRequirement } from "../workbench-model";
import { RESEARCH_COPY } from "./copy";
import { GenerateSpecDialog } from "./generate-spec-dialog";

const STATE_PROPERTY: IssueProperty = {
  id: "prop-state",
  workspace_id: "ws-1",
  name: "需求状态",
  type: "select",
  config: {
    options: [
      { id: "opt-confirmed", name: "已确认", color: "" },
      { id: "opt-scheduled", name: "已排期", color: "" },
      { id: "opt-pending", name: "待确认", color: "" },
      { id: "opt-candidate", name: "候选", color: "" },
    ],
  },
  position: 1,
  archived: false,
  created_at: "",
  updated_at: "",
};
const CONFIRMER_PROPERTY: IssueProperty = {
  id: "prop-confirmer",
  workspace_id: "ws-1",
  name: "确认人",
  type: "select",
  config: { options: [{ id: "opt-customer", name: "客户", color: "" }] },
  position: 2,
  archived: false,
  created_at: "",
  updated_at: "",
};

function requirement(id: string, state: string, title = `需求 ${id}`): WorkbenchRequirement {
  return {
    id,
    issueId: `issue-${id}`,
    projectId: "p1",
    title,
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "期望",
    specStatus: "clarifying",
    openQuestions: 0,
    slices: { done: 0, total: 1 },
    todos: [],
    properties: { "prop-state": state },
  } as WorkbenchRequirement;
}

const REQUIREMENTS = [
  requirement("MULT-101", "opt-confirmed", "支持门店退换货"),
  requirement("MULT-102", "opt-scheduled", "门店调拨"),
  requirement("MULT-103", "opt-pending", "发票导出"),
  requirement("MULT-104", "opt-candidate", "候选需求"),
];

function renderDialog(
  overrides: Partial<React.ComponentProps<typeof GenerateSpecDialog>> = {},
) {
  const onConfirm = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <GenerateSpecDialog
      open
      onOpenChange={onOpenChange}
      projectName="项目一"
      requirements={REQUIREMENTS}
      definitions={[STATE_PROPERTY, CONFIRMER_PROPERTY]}
      onConfirm={onConfirm}
      {...overrides}
    />,
  );
  return { onConfirm, onOpenChange };
}

afterEach(() => cleanup());

describe("GenerateSpecDialog", () => {
  it("renders scope choices with default selection and the pending marker", () => {
    renderDialog();
    expect(document.querySelector("[data-spec-gen-dialog]")).toBeTruthy();
    expect(screen.getByText(RESEARCH_COPY.generateSpecDialog.title)).toBeTruthy();

    const confirmed = screen.getByRole("checkbox", { name: "MULT-101 支持门店退换货" });
    const scheduled = screen.getByRole("checkbox", { name: "MULT-102 门店调拨" });
    const pending = screen.getByRole("checkbox", { name: "MULT-103 发票导出" });
    expect((confirmed as HTMLElement).getAttribute("aria-checked")).toBe("true");
    expect((scheduled as HTMLElement).getAttribute("aria-checked")).toBe("true");
    expect((pending as HTMLElement).getAttribute("aria-checked")).toBe("false");

    const pendingRow = document.querySelector('[data-spec-scope-item="MULT-103"]') as HTMLElement;
    expect(pendingRow.hasAttribute("data-spec-scope-pending")).toBe(true);
    expect(pendingRow.textContent).toContain("待确认");
    expect(pendingRow.textContent).toContain(RESEARCH_COPY.generateSpecDialog.pendingBadge);
    expect(document.querySelector('[data-spec-scope-item="MULT-104"]')).toBeNull();

    const select = document.querySelector("[data-spec-template-select]") as HTMLSelectElement;
    expect(select.value).toBe("standard");
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
      "需求规格说明书（标准）",
      "调研纪要",
    ]);
  });

  it("preselects preset requirements and merges them with the defaults", () => {
    renderDialog({ presetRequirementIds: ["MULT-103"] });
    expect(
      (
        screen.getByRole("checkbox", { name: "MULT-101 支持门店退换货" }) as HTMLElement
      ).getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      (screen.getByRole("checkbox", { name: "MULT-103 发票导出" }) as HTMLElement).getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
  });

  it("submits the selected requirements, pending subset and template", () => {
    const { onConfirm } = renderDialog();
    fireEvent.click(screen.getByRole("checkbox", { name: "MULT-103 发票导出" }));
    fireEvent.change(document.querySelector("[data-spec-template-select]") as HTMLSelectElement, {
      target: { value: "research_minutes" },
    });
    fireEvent.click(document.querySelector("[data-spec-gen-confirm]") as HTMLElement);
    expect(onConfirm).toHaveBeenCalledWith({
      requirementIds: ["MULT-101", "MULT-102", "MULT-103"],
      pendingRequirementIds: ["MULT-103"],
      templateKey: "research_minutes",
    });
  });

  it("disables confirm when nothing is selected and cancels cleanly", () => {
    const { onConfirm, onOpenChange } = renderDialog();
    fireEvent.click(screen.getByRole("checkbox", { name: "MULT-101 支持门店退换货" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "MULT-102 门店调拨" }));
    const confirm = document.querySelector("[data-spec-gen-confirm]") as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(document.querySelector("[data-spec-gen-cancel]") as HTMLElement);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows the empty state when the state property is not ready", () => {
    renderDialog({ definitions: [] });
    expect(document.querySelector("[data-spec-scope-empty]")).toBeTruthy();
    expect((document.querySelector("[data-spec-gen-confirm]") as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
