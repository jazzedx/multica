// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { G2ConfirmationCard } from "./analysis-session";
import type { AnalysisPackage } from "./analysis-model";
import type { SplitChildrenCreateResult, SplitDraftChild } from "./split-model";

const pkg: AnalysisPackage = {
  requirementId: "REQ-0241",
  requirementTitle: "订单导出",
  issueId: "issue-1",
  trace: {
    present: true,
    source: "客户",
    materials: ["MAT-001"],
    knowledge: ["BR-001"],
    stageDocs: [],
    feedback: null,
    directInputBy: null,
    note: null,
  },
  materials: [
    { id: "MAT-001", name: "访谈纪要", docId: "doc-mat", docTitle: "MAT-001 访谈纪要", found: true },
  ],
  knowledge: [
    {
      id: "BR-001",
      title: "导出规则",
      status: "已确认",
      found: true,
      categoryKey: "business_rule",
    },
  ],
  openQuestions: [],
  stageDocs: [],
  scope: {
    scope: ["列表导出"],
    exclusions: ["导入"],
    scopeRecorded: true,
    exclusionsRecorded: true,
    dispositions: {},
  },
  gaps: [],
};

const suggestions = {
  scopeDraft: [],
  exclusionDraft: [],
  oqSuggestions: [],
  knowledgeSuggestions: [],
  splitSuggestions: [
    {
      title: "按审批状态筛选并导出订单",
      level: "L1",
      scope: "按审批状态筛选并导出一页订单",
      exclusions: [],
      independentAcceptance: true,
      independentDelivery: true,
      affectedQualityAttributes: ["性能效率"],
      sources: ["MAT-001", "BR-001"],
      investNote: "可独立验收、可独立交付",
    },
    {
      title: "导出结果分页下载",
      level: "L1",
      scope: "导出文件分页下载",
      exclusions: [],
      independentAcceptance: true,
      independentDelivery: true,
      affectedQualityAttributes: ["易用性"],
      sources: ["BR-001"],
    },
  ],
};

function renderCard(overrides: Partial<Parameters<typeof G2ConfirmationCard>[0]> = {}) {
  const onConfirmSplit = vi.fn(
    async (_input: {
      scope: string[];
      exclusions: string[];
      children: SplitDraftChild[];
    }) => {},
  );
  const onCreateSplitChildren = vi.fn(
    async (_input: {
      children: SplitDraftChild[];
      enterGate2: boolean;
    }): Promise<SplitChildrenCreateResult> => ({
      issueId: "issue-1",
      created: [
        { id: "c1", title: "按审批状态筛选并导出订单", status: "gate_2" },
        { id: "c2", title: "导出结果分页下载", status: "gate_2" },
      ],
      existing: [],
    }),
  );
  render(
    <G2ConfirmationCard
      requirementId="REQ-0241"
      pkg={pkg}
      suggestions={suggestions}
      gateBusy={false}
      busy={false}
      splitConfirmed={false}
      onSaveDecision={vi.fn(async () => {})}
      onApproveG2={vi.fn(async () => {})}
      onRequestChanges={vi.fn(async () => true)}
      onConfirmSplit={onConfirmSplit}
      onCreateSplitChildren={onCreateSplitChildren}
      {...overrides}
    />,
  );
  return { onConfirmSplit, onCreateSplitChildren };
}

afterEach(() => cleanup());

describe("G2 confirmation card Epic split list", () => {
  it("labels unconfirmed AI suggestions, edits them, confirms and batch-creates L1 children", async () => {
    const { onConfirmSplit, onCreateSplitChildren } = renderCard();
    const card = screen.getByRole("region", { name: "G2 范围确认卡" });
    expect(within(card).getByText("AI 建议（未确认）")).toBeTruthy();
    const createButton = within(card).getByRole("button", {
      name: "一键创建 L1 子 Issue（2）",
    }) as HTMLButtonElement;
    expect(createButton.disabled).toBe(true);

    const firstTitle = within(card).getByLabelText("L1 拆分项 1 标题") as HTMLInputElement;
    expect(firstTitle.value).toBe("按审批状态筛选并导出订单");
    fireEvent.change(firstTitle, { target: { value: "按审批状态筛选并导出订单（已编辑）" } });
    fireEvent.click(within(card).getByRole("button", { name: "确认拆分清单" }));

    await waitFor(() => expect(onConfirmSplit).toHaveBeenCalledTimes(1));
    const confirmed = onConfirmSplit.mock.calls[0]?.[0];
    if (!confirmed) throw new Error("onConfirmSplit was not called");
    expect(confirmed.scope).toEqual(["列表导出"]);
    expect(confirmed.exclusions).toEqual(["导入"]);
    expect(confirmed.children.map((child) => child.title)).toEqual([
      "按审批状态筛选并导出订单（已编辑）",
      "导出结果分页下载",
    ]);
    expect(confirmed.children[0]?.sources).toEqual(["MAT-001", "BR-001"]);
    expect(await within(card).findByText("已确认")).toBeTruthy();

    const enabledCreate = within(card).getByRole("button", {
      name: "一键创建 L1 子 Issue（2）",
    }) as HTMLButtonElement;
    fireEvent.click(enabledCreate);
    await waitFor(() => expect(onCreateSplitChildren).toHaveBeenCalledTimes(1));
    expect(onCreateSplitChildren.mock.calls[0]?.[0]).toMatchObject({ enterGate2: true });
    expect(await within(card).findByText("已创建 2 个 L1 子 Issue。")).toBeTruthy();
  });

  it("blocks confirmation when an added split child is incomplete and supports removal", async () => {
    renderCard();
    const card = screen.getByRole("region", { name: "G2 范围确认卡" });
    fireEvent.click(within(card).getByRole("button", { name: "添加 L1 拆分项" }));
    expect(within(card).getByLabelText("L1 拆分项 3 标题")).toBeTruthy();
    const confirm = within(card).getByRole("button", { name: "确认拆分清单" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(within(card).getByRole("button", { name: "删除 L1 拆分项 3" }));
    expect(within(card).queryByLabelText("L1 拆分项 3 标题")).toBeNull();
    expect(
      (within(card).getByRole("button", { name: "确认拆分清单" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("shows idempotent notice when repeated create finds all children already existing", async () => {
    const onCreateSplitChildren = vi.fn(
      async (_input: {
        children: SplitDraftChild[];
        enterGate2: boolean;
      }): Promise<SplitChildrenCreateResult> => ({
        issueId: "issue-1",
        created: [],
        existing: [
          { id: "c1", title: "按审批状态筛选并导出订单", status: "gate_2" },
          { id: "c2", title: "导出结果分页下载", status: "gate_2" },
        ],
      }),
    );
    renderCard({
      splitConfirmed: true,
      onCreateSplitChildren,
    });
    const card = screen.getByRole("region", { name: "G2 范围确认卡" });
    expect(within(card).getByText("已确认")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "一键创建 L1 子 Issue（2）" }));
    await waitFor(() =>
      expect(onCreateSplitChildren).toHaveBeenCalledTimes(1),
    );
    expect(
      await within(card).findByText("已创建 0 个 L1 子 Issue，已存在 2 个（未重复创建）。"),
    ).toBeTruthy();
  });
});
