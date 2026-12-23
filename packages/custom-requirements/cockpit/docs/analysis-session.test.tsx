// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { G2ConfirmationCard } from "./analysis-session";
import type { AnalysisPackage, AnalysisSplitDraftSnapshot } from "./analysis-model";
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
    const card = screen.getByRole("region", { name: "范围确认卡" });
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
    const card = screen.getByRole("region", { name: "范围确认卡" });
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
    const card = screen.getByRole("region", { name: "范围确认卡" });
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

describe("MULT-239 manual split with sources, drafts, focus and 409 errors", () => {
  const sourceOptions = [
    { id: "MAT-001", kind: "material" as const, label: "MAT-001 访谈纪要", status: "已处理" },
    { id: "BR-001", kind: "knowledge" as const, label: "BR-001 导出规则", status: "已确认" },
  ];

  it("adds a source-backed L1 item without AI suggestions and confirms it", async () => {
    const { onConfirmSplit } = renderCard({ suggestions: null, sourceOptions });
    const card = screen.getByRole("region", { name: "范围确认卡" });
    expect(within(card).getByText(/可直接点击「添加 L1 拆分项」手动拆分/)).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "添加 L1 拆分项" }));
    fireEvent.change(within(card).getByLabelText("L1 拆分项 1 标题"), {
      target: { value: "手动拆分项" },
    });
    fireEvent.change(within(card).getByLabelText("L1 拆分项 1 受影响质量属性"), {
      target: { value: "性能效率" },
    });
    const issueItem = card.querySelector('[data-split-issue-code="sources_missing"]');
    expect(issueItem?.getAttribute("data-split-issue-target")).toBe("split-child-0-sources");
    expect(
      (within(card).getByRole("button", { name: "确认拆分清单" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(
      within(card).getByRole("button", {
        name: "去补全：L1「手动拆分项」缺少可追溯来源（素材/知识条目 ID）",
      }),
    );
    const checkbox = within(card).getByLabelText("L1 拆分项 1 来源 MAT-001 访谈纪要");
    expect(document.activeElement).toBe(checkbox);

    fireEvent.click(checkbox);
    expect(card.querySelector('[data-split-issue-code="sources_missing"]')).toBeNull();
    const confirm = within(card).getByRole("button", { name: "确认拆分清单" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(onConfirmSplit).toHaveBeenCalledTimes(1));
    expect(onConfirmSplit.mock.calls[0]?.[0].children[0]?.sources).toEqual(["MAT-001"]);
  });

  it("saves a draft snapshot and restores confirmed snapshots on mount", async () => {
    const onSaveSplitDraft = vi.fn(async (_snapshot: AnalysisSplitDraftSnapshot) => {});
    const draftChild: SplitDraftChild = {
      title: "草稿拆分项",
      scope: "范围",
      exclusions: ["导入"],
      affectedQualityAttributes: ["性能效率"],
      sources: ["MAT-001"],
      independentAcceptance: true,
      independentDelivery: true,
    };
    renderCard({
      suggestions: null,
      sourceOptions,
      onSaveSplitDraft,
      initialSplitDraft: { state: "draft", scope: ["列表导出"], exclusions: ["导入"], children: [draftChild] },
    });
    const card = screen.getByRole("region", { name: "范围确认卡" });
    expect((within(card).getByLabelText("L1 拆分项 1 标题") as HTMLInputElement).value).toBe(
      "草稿拆分项",
    );
    fireEvent.change(within(card).getByLabelText("L1 拆分项 1 标题"), {
      target: { value: "草稿拆分项（已改）" },
    });
    fireEvent.click(within(card).getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(onSaveSplitDraft).toHaveBeenCalledTimes(1));
    expect(onSaveSplitDraft.mock.calls[0]?.[0]).toMatchObject({
      state: "draft",
      children: [{ title: "草稿拆分项（已改）" }],
    });
    expect(await within(card).findByText("草稿已保存到需求时间线。")).toBeTruthy();
    cleanup();

    const onCreateSplitChildren = vi.fn(async (_input: { children: SplitDraftChild[]; enterGate2: boolean }) => ({
      issueId: "issue-1",
      created: [{ id: "c1", title: "草稿拆分项", status: "gate_2" }],
      existing: [],
    }));
    renderCard({
      suggestions: null,
      sourceOptions,
      initialSplitDraft: {
        state: "confirmed",
        scope: ["列表导出"],
        exclusions: ["导入"],
        children: [draftChild],
      },
      onCreateSplitChildren,
    });
    const restored = screen.getByRole("region", { name: "范围确认卡" });
    expect(within(restored).getByRole("button", { name: "一键创建 L1 子 Issue（1）" })).toBeTruthy();
    fireEvent.click(within(restored).getByRole("button", { name: "一键创建 L1 子 Issue（1）" }));
    await waitFor(() => expect(onCreateSplitChildren).toHaveBeenCalledTimes(1));
  });

  it("renders a 409 split failure as readable text with actions instead of the raw error", async () => {
    const onConfirmSplit = vi.fn(async () => {
      throw {
        status: 409,
        body: {
          code: "requirement_split_blocked",
          problems: ["L1「按审批状态筛选并导出订单」缺少可追溯来源（素材/知识条目 ID）"],
          issues: [
            {
              code: "sources_missing",
              message: "L1「按审批状态筛选并导出订单」缺少可追溯来源（素材/知识条目 ID）",
              childIndex: 0,
              field: "sources",
            },
          ],
        },
      };
    });
    renderCard({ sourceOptions, onConfirmSplit });
    const card = screen.getByRole("region", { name: "范围确认卡" });
    fireEvent.click(within(card).getByRole("button", { name: "确认拆分清单" }));
    const alert = await within(card).findByRole("alert");
    expect(alert.getAttribute("data-docs-actionable-error")).toBe("split_blocked");
    expect(alert.textContent).toContain("拆分创建未通过校验（409 冲突）");
    expect(alert.textContent).toContain("缺少可追溯来源");
    expect(alert.textContent).not.toContain("API error");
    expect(alert.querySelector('[data-docs-error-relocate="split-child-0-sources"]')).toBeTruthy();
    expect(within(alert).getByRole("button", { name: "刷新最新内容" })).toBeTruthy();
    expect(within(alert).getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("focuses the G2 control requested by the precheck panel", async () => {
    renderCard({ sourceOptions, focusRequest: { target: "scope", nonce: 1 } });
    const card = screen.getByRole("region", { name: "范围确认卡" });
    const scope = within(card).getByLabelText("范围（每行一条）");
    await waitFor(() => expect(document.activeElement).toBe(scope));
  });
});
