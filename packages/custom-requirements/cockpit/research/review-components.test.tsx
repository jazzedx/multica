// @vitest-environment jsdom

import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { RESEARCH_COPY } from "./copy";
import type { KnowledgeBaseCategory, KnowledgeBaseEntry, ProjectKnowledgeBase } from "./model";
import type { CandidateFact, ChangeProposal, ReviewRecord, ReviewStore } from "./review-model";
import { emptyReviewStore } from "./review-model";
import { ReviewDiff } from "./review-diff";
import { ReviewHistory } from "./review-history";
import { proposalSummary, queueBatchAcceptable, ReviewQueue } from "./review-queue";
import { ConflictArbitration } from "./conflict-arbitration";

const copy = RESEARCH_COPY.review;

function entry(overrides: Partial<KnowledgeBaseEntry> = {}): KnowledgeBaseEntry {
  return {
    id: "BR-001",
    title: "退款规则",
    content: "7 天内可退款。",
    condition: "",
    action: "",
    exception: "",
    flowSteps: "",
    flowException: "",
    constraintCategory: "",
    constraintImpact: "",
    arbitration: "",
    arbitratedAt: "",
    confirmedBy: "",
    confirmedAt: "",
    confirmedRevision: 0,
    source: "MAT-001",
    relatedRequirements: [],
    status: "待确认",
    sourceDocIds: [],
    sourceMaterialIds: ["MAT-001"],
    line: 3,
    issues: [],
    secondaryType: "",
    flowStage: "",
    keyPoints: [],
    details: "",
    evidenceRefs: ["MAT-001#p-02"],
    owner: "",
    updatedAt: "",
    changeLog: [],
    ...overrides,
  };
}

function category(key: string, title: string, entries: KnowledgeBaseEntry[]): KnowledgeBaseCategory {
  return { key, title, prefix: "BR", documents: [], entries };
}

function catalog(
  knowledge: KnowledgeBaseCategory[],
  materials: unknown[] = [],
): ProjectKnowledgeBase {
  return {
    projectId: "p1",
    projectName: "项目一",
    rootFolderTitle: "项目知识库",
    exists: true,
    tree: {
      rootFolder: { id: null, title: "项目知识库", parentId: null, exists: true },
      projectFolder: { id: null, title: "项目一 (p1)", parentId: null, exists: true },
      folders: {},
      indexDoc: null,
    },
    materials,
    knowledge,
    archiveDocs: [],
    stageDocs: [],
    validationIssues: [],
  } as unknown as ProjectKnowledgeBase;
}

function candidate(overrides: Partial<CandidateFact> = {}): CandidateFact {
  return {
    id: "CF-001",
    materialId: "MAT-001",
    anchor: "p-02",
    evidenceRef: "MAT-001#p-02",
    quote: "客服在 30 分钟内完成审核。",
    category: "business_rule",
    title: "退款规则",
    content: "7 天内可退款",
    confidence: "高",
    createdAt: "2026-12-20T00:00:00Z",
    fingerprint: "fp-1",
    ...overrides,
  };
}

function proposal(overrides: Partial<ChangeProposal> = {}): ChangeProposal {
  return {
    id: "CP-001",
    target: { kind: "update", categoryKey: "business_rule", entryId: "BR-001", docId: "doc-br" },
    kind: "update",
    candidateIds: ["CF-001"],
    sources: [
      {
        materialId: "MAT-001",
        quotes: [{ quote: "30 天内可退款。", evidenceRef: "MAT-001#p-02" }],
      },
    ],
    diff: {
      added: [{ field: "content", text: "30 天内可退款。", evidenceRefs: ["MAT-001#p-02"] }],
      removed: [{ field: "content", text: "7 天内可退款。", evidenceRefs: ["MAT-001#p-02"] }],
    },
    proposed: {
      title: "退款规则",
      content: "30 天内可退款。",
      keyPoints: ["要点一", "要点二"],
      details: "详细说明",
      evidenceRefs: ["MAT-001#p-02"],
    },
    status: "待审核",
    requiresReconfirm: false,
    fingerprint: "pfp-1",
    ...overrides,
  };
}

function conflictProposal(overrides: Partial<ChangeProposal> = {}): ChangeProposal {
  return proposal({
    id: "CP-003",
    kind: "conflict",
    candidateIds: ["CF-003"],
    fingerprint: "pfp-3",
    conflict: {
      existing: {
        entryId: "BR-001",
        title: "退款规则",
        content: "7 天内可退款。",
        evidenceRefs: ["MAT-001#p-02"],
      },
      incoming: {
        title: "退款规则",
        content: "30 天内可退款。",
        evidenceRefs: ["MAT-002#p-01"],
      },
      reason: "新来源与现行页面口径不一致",
    },
    ...overrides,
  });
}

function store(
  proposals: ChangeProposal[],
  candidates: CandidateFact[] = [],
  records: ReviewRecord[] = [],
): ReviewStore {
  return { ...emptyReviewStore(), proposals, candidates, records };
}

function record(overrides: Partial<ReviewRecord> = {}): ReviewRecord {
  return {
    id: "RR-001",
    proposalId: "CP-001",
    action: "accepted",
    entryId: "BR-001",
    actor: "张三",
    at: "2026-12-20T10:00:00Z",
    note: "确认",
    ...overrides,
  };
}

function byData<T extends Element = HTMLElement>(root: HTMLElement, selector: string): T | null {
  return root.querySelector(selector) as T | null;
}

function byDataAll<T extends Element = HTMLElement>(root: HTMLElement, selector: string): T[] {
  return Array.from(root.querySelectorAll(selector)) as T[];
}

afterEach(() => cleanup());

const baseCatalog = catalog([
  category("business_rule", "业务规则", [entry()]),
  category("business_process", "业务流程", [entry({ id: "BP-001", title: "订单审核", content: "审核摘要" })]),
]);

const materialCatalog = catalog(
  [
    category("business_rule", "业务规则", [entry()]),
    category("business_process", "业务流程", [entry({ id: "BP-001", title: "订单审核", content: "审核摘要" })]),
  ],
  [
    {
      materialId: "MAT-001",
      name: "客户访谈",
      source: "客户现场",
      collectedAt: "2026-12-20",
      searchableText: "张明：7 天内可退款。\n\n李华：30 天内可退款。",
      speaker: "",
    },
    {
      materialId: "MAT-002",
      name: "财务访谈",
      source: "线上",
      collectedAt: "2026-12-21",
      searchableText: "李华：30 天内可退款。",
      speaker: "",
    },
  ],
);

function queueHandlers() {
  return {
    onAccept: vi.fn(),
    onModifyAccept: vi.fn(),
    onReject: vi.fn(),
    onMarkConflict: vi.fn(),
    onOpenConflict: vi.fn(),
    onLocate: vi.fn(),
    onBatchAccept: vi.fn(),
  };
}

function expandEvidence(card: HTMLElement) {
  fireEvent.click(byData<HTMLButtonElement>(card, "[data-review-evidence-toggle]")!);
}

describe("ReviewDiff", () => {
  it("shows an empty message when there is no difference", () => {
    render(<ReviewDiff diff={{ added: [], removed: [] }} />);
    expect(screen.getByText(copy.diffEmpty)).toBeTruthy();
  });

  it("renders added and removed lines with field labels and evidence refs", () => {
    const onLocate = vi.fn();
    const { container } = render(
      <ReviewDiff
        diff={{
          added: [{ field: "content", text: "30 天内可退款。", evidenceRefs: ["MAT-001#p-02"] }],
          removed: [{ field: "content", text: "7 天内可退款。", evidenceRefs: ["MAT-001#p-02"] }],
        }}
        onLocate={onLocate}
      />,
    );
    const added = byData(container, '[data-diff-line="+"]');
    const removed = byData(container, '[data-diff-line="-"]');
    expect(added?.textContent).toContain("30 天内可退款。");
    expect(added?.textContent).toContain("摘要");
    expect(removed?.textContent).toContain("7 天内可退款。");
    fireEvent.click(byData<HTMLButtonElement>(container, "[data-diff-evidence-ref]")!);
    expect(onLocate).toHaveBeenCalledWith("MAT-001#p-02");
  });

  it("collapses and expands the removed section", () => {
    const { container } = render(
      <ReviewDiff
        diff={{
          added: [],
          removed: [{ field: "title", text: "旧标题", evidenceRefs: [] }],
        }}
      />,
    );
    expect(byData(container, "[data-review-diff-removed]")).toBeTruthy();
    fireEvent.click(screen.getByText(copy.diffRemovedHide));
    expect(byData(container, "[data-review-diff-removed]")).toBeNull();
    fireEvent.click(screen.getByText(copy.diffRemovedShow));
    expect(byData(container, "[data-review-diff-removed]")).toBeTruthy();
  });

  it("expands a long line on demand", () => {
    const longText = "长".repeat(300);
    render(<ReviewDiff diff={{ added: [{ field: "content", text: longText, evidenceRefs: [] }], removed: [] }} />);
    const toggle = screen.getByRole("button", { name: copy.expand });
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: copy.collapse })).toBeTruthy();
  });

  it("can start with the replaced current content collapsed", () => {
    const { container } = render(
      <ReviewDiff
        diff={{ added: [], removed: [{ field: "title", text: "旧标题", evidenceRefs: [] }] }}
        removedDefaultOpen={false}
      />,
    );
    expect(byData(container, "[data-review-diff-removed]")).toBeNull();
    fireEvent.click(screen.getByText(copy.diffRemovedShow));
    expect(byData(container, "[data-review-diff-removed]")).toBeTruthy();
  });
});

describe("review queue summary and batch rules", () => {
  it("derives a single-line proposal summary with priority warnings", () => {
    expect(
      proposalSummary(proposal(), {
        confidence: "高",
        targetMissing: false,
        alreadyMarked: false,
        materialCount: 1,
      }),
    ).toBe(copy.summaryPrimary("摘要", "30 天内可退款。"));
    expect(
      proposalSummary(proposal({ requiresReconfirm: true }), {
        confidence: "高",
        targetMissing: false,
        alreadyMarked: false,
        materialCount: 1,
      }),
    ).toBe(copy.summaryReconfirm);
    expect(
      proposalSummary(conflictProposal(), {
        confidence: "高",
        targetMissing: false,
        alreadyMarked: false,
        materialCount: 1,
      }),
    ).toBe("新来源与现行页面口径不一致");
    expect(
      proposalSummary(proposal(), {
        confidence: "低",
        targetMissing: false,
        alreadyMarked: false,
        materialCount: 1,
      }),
    ).toBe(copy.lowConfidenceWarning);
    expect(
      proposalSummary(proposal(), {
        confidence: "高",
        targetMissing: true,
        alreadyMarked: false,
        materialCount: 1,
      }),
    ).toBe(copy.targetMissing);
  });

  it("keeps missing-target proposals out of the batch selection", () => {
    const missing = proposal({
      id: "CP-002",
      candidateIds: ["CF-002"],
      fingerprint: "pfp-2",
      target: { kind: "update", categoryKey: "business_rule", entryId: "BR-999", docId: "doc-br" },
    });
    expect(queueBatchAcceptable(proposal(), [candidate()], baseCatalog)).toBe(true);
    expect(queueBatchAcceptable(missing, [candidate({ id: "CF-002", fingerprint: "fp-2" })], baseCatalog)).toBe(
      false,
    );
  });
});


describe("ReviewQueue", () => {
  it("renders update / new / conflict cards with a summary", () => {
    const newProposal = proposal({
      id: "CP-002",
      kind: "new",
      target: { kind: "new", categoryKey: "business_process", title: "新流程" },
      candidateIds: ["CF-002"],
      fingerprint: "pfp-2",
      proposed: { ...proposal().proposed, title: "新流程" },
    });
    const { container } = render(
      <ReviewQueue
        store={store(
          [proposal(), newProposal, conflictProposal()],
          [
            candidate(),
            candidate({ id: "CF-002", category: "business_process", title: "新流程", fingerprint: "fp-2" }),
            candidate({ id: "CF-003", title: "退款规则", fingerprint: "fp-3" }),
          ],
        )}
        catalog={baseCatalog}
        actor="张三"
        {...queueHandlers()}
      />,
    );
    expect(screen.getByText(copy.queueSummaryLine(1, 3, 1))).toBeTruthy();
    expect(byData(container, '[data-review-card="CP-001"]')?.getAttribute("data-review-kind")).toBe("update");
    expect(byData(container, '[data-review-card="CP-002"]')?.getAttribute("data-review-kind")).toBe("new");
    expect(byData(container, '[data-review-card="CP-003"]')?.getAttribute("data-review-kind")).toBe("conflict");
    expect(screen.getAllByText("更新 BR-001 退款规则").length).toBeGreaterThan(0);
    expect(screen.getByText("新建 业务流程 · 新流程")).toBeTruthy();
  });

  it("highlights the current extraction batch, puts its cards first and filters to it", () => {
    const other = proposal({
      id: "CP-002",
      candidateIds: ["CF-002"],
      fingerprint: "pfp-2",
      target: { kind: "new", categoryKey: "business_rule", title: "其它建议" },
      kind: "new",
    });
    const batchProposal = proposal({ id: "CP-003", candidateIds: ["CF-003"], fingerprint: "pfp-3" });
    const { container } = render(
      <ReviewQueue
        store={store(
          [other, batchProposal],
          [
            candidate({ id: "CF-002", fingerprint: "fp-2" }),
            candidate({ id: "CF-003", fingerprint: "fp-3" }),
          ],
        )}
        catalog={baseCatalog}
        actor="张三"
        currentBatch={{
          id: "MAT-001@2026-12-27T10:00:00.000Z",
          materialId: "MAT-001",
          materialName: "客户访谈",
          at: "2026-12-27T10:00:00.000Z",
          outcome: "applied",
          addedCandidates: 1,
          addedProposals: 1,
          skipped: 2,
          candidateIds: ["CF-003"],
          proposalIds: ["CP-003"],
          notice: "",
        }}
        {...queueHandlers()}
      />,
    );
    const strip = byData(container, "[data-review-current-batch]")!;
    expect(strip.textContent).toContain(copy.currentBatchTitle("客户访谈"));
    expect(strip.textContent).toContain(copy.currentBatchStats(1, 1, 2));
    const cards = Array.from(container.querySelectorAll("[data-review-card]"));
    expect(cards.map((card) => card.getAttribute("data-review-card"))).toEqual(["CP-003", "CP-002"]);
    expect(byData(cards[0] as HTMLElement, "[data-review-batch-badge]")?.textContent).toBe(
      copy.currentBatchBadge,
    );
    expect(byData(cards[1] as HTMLElement, "[data-review-batch-badge]")).toBeNull();
    fireEvent.click(byData<HTMLButtonElement>(container, "[data-review-batch-filter]")!);
    expect(Array.from(container.querySelectorAll("[data-review-card]")).map((card) =>
      card.getAttribute("data-review-card"),
    )).toEqual(["CP-003"]);
    fireEvent.click(byData<HTMLButtonElement>(container, "[data-review-batch-filter]")!);
    expect(container.querySelectorAll("[data-review-card]")).toHaveLength(2);
  });

  it("shows the empty state when nothing is pending", () => {
    render(
      <ReviewQueue store={store([])} catalog={baseCatalog} actor="张三" {...queueHandlers()} />,
    );
    expect(screen.getByText(copy.queueEmpty)).toBeTruthy();
  });

  it("gives conflict cards arbitration instead of accept and opens the conflict view", () => {
    const handlers = queueHandlers();
    const { container } = render(
      <ReviewQueue
        store={store([conflictProposal()], [candidate({ id: "CF-003" })])}
        catalog={baseCatalog}
        actor="张三"
        {...handlers}
      />,
    );
    const card = byData(container, '[data-review-card="CP-003"]')!;
    expect(byData(card, '[data-review-action="accept"]')).toBeNull();
    expect(byData(card, '[data-review-conflict]')?.textContent).toContain("新来源与现行页面口径不一致");
    fireEvent.click(byData<HTMLButtonElement>(card, '[data-review-action="arbitrate"]')!);
    expect(handlers.onOpenConflict).toHaveBeenCalledWith("CP-003");
  });

  it("only lets traceable, non-conflict, non-low-confidence proposals into batch accept", () => {
    const handlers = queueHandlers();
    const low = proposal({
      id: "CP-004",
      candidateIds: ["CF-004"],
      fingerprint: "pfp-4",
      target: { kind: "new", categoryKey: "business_rule", title: "低置信" },
      kind: "new",
    });
    const unresolved = proposal({
      id: "CP-005",
      candidateIds: ["CF-005"],
      fingerprint: "pfp-5",
      target: { kind: "new", categoryKey: "business_rule", title: "无引文" },
      kind: "new",
    });
    const { container } = render(
      <ReviewQueue
        store={store(
          [proposal(), low, unresolved, conflictProposal()],
          [
            candidate(),
            candidate({ id: "CF-004", confidence: "低", fingerprint: "fp-4" }),
            candidate({ id: "CF-005", evidenceRef: "", confidence: "高", fingerprint: "fp-5" }),
            candidate({ id: "CF-003", fingerprint: "fp-3" }),
          ],
        )}
        catalog={baseCatalog}
        actor="张三"
        {...handlers}
      />,
    );
    expect(byData(container, '[data-review-select="CP-001"]')).toBeTruthy();
    for (const id of ["CP-004", "CP-005", "CP-003"]) {
      const checkbox = byData<HTMLElement>(container, `[data-review-select="${id}"]`)!;
      expect(checkbox.getAttribute("aria-disabled")).toBe("true");
      expect(checkbox.getAttribute("title")).toBeTruthy();
    }

    const batch = byData<HTMLButtonElement>(container, "[data-review-batch-accept]")!;
    expect(batch.disabled).toBe(true);
    fireEvent.click(byData<HTMLButtonElement>(container, "[data-review-select-all]")!);
    expect(batch.disabled).toBe(false);
    expect(batch.textContent).toContain("1");
    fireEvent.click(batch);
    expect(handlers.onBatchAccept).toHaveBeenCalledWith(["CP-001"]);
  });

  it("prefills the modify editor and submits the edited proposal", () => {
    const handlers = queueHandlers();
    const { container } = render(
      <ReviewQueue store={store([proposal()], [candidate()])} catalog={baseCatalog} actor="张三" {...handlers} />,
    );
    const card = byData(container, '[data-review-card="CP-001"]')!;
    fireEvent.click(byData<HTMLButtonElement>(card, '[data-review-action="modify"]')!);
    const titleInput = byData<HTMLInputElement>(card, '[data-review-edit="title"]')!;
    const contentInput = byData<HTMLTextAreaElement>(card, '[data-review-edit="content"]')!;
    expect(titleInput.value).toBe("退款规则");
    expect(contentInput.value).toBe("30 天内可退款。");
    fireEvent.change(titleInput, { target: { value: "退款规则（修订）" } });
    fireEvent.change(contentInput, { target: { value: "15 天内可退款。" } });
    fireEvent.change(byData<HTMLTextAreaElement>(card, '[data-review-edit="keyPoints"]')!, {
      target: { value: "要点甲\n\n要点乙" },
    });
    fireEvent.change(byData<HTMLTextAreaElement>(card, '[data-review-edit="details"]')!, {
      target: { value: "新详细说明" },
    });
    fireEvent.click(screen.getByRole("button", { name: copy.saveModified }));
    expect(handlers.onModifyAccept).toHaveBeenCalledWith("CP-001", {
      ...proposal().proposed,
      title: "退款规则（修订）",
      content: "15 天内可退款。",
      keyPoints: ["要点甲", "要点乙"],
      details: "新详细说明",
    });
  });

  it("rejects with an optional note without any write request", () => {
    const handlers = queueHandlers();
    const { container } = render(
      <ReviewQueue store={store([proposal()], [candidate()])} catalog={baseCatalog} actor="张三" {...handlers} />,
    );
    const card = byData(container, '[data-review-card="CP-001"]')!;
    fireEvent.click(byData<HTMLButtonElement>(card, '[data-review-action="reject"]')!);
    fireEvent.change(byData<HTMLInputElement>(card, '[data-review-note="reject"]')!, {
      target: { value: "来源不足" },
    });
    const submit = within(card)
      .getAllByRole("button", { name: copy.rejectConfirm })
      .find((button) => !button.hasAttribute("data-review-action"))!;
    fireEvent.click(submit);
    expect(handlers.onReject).toHaveBeenCalledWith("CP-001", "来源不足");
    expect(handlers.onAccept).not.toHaveBeenCalled();
  });

  it("disables marking conflict until a conflict note is filled in", () => {
    const handlers = queueHandlers();
    const { container } = render(
      <ReviewQueue store={store([proposal()], [candidate()])} catalog={baseCatalog} actor="张三" {...handlers} />,
    );
    const card = byData(container, '[data-review-card="CP-001"]')!;
    fireEvent.click(byData<HTMLButtonElement>(card, '[data-review-action="mark-conflict"]')!);
    const noteInput = byData<HTMLTextAreaElement>(card, '[data-review-note="conflict"]')!;
    const submit = within(card)
      .getAllByRole("button", { name: copy.markConflict })
      .find((button) => !button.hasAttribute("data-review-action")) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(noteInput, { target: { value: "   " } });
    expect(submit.disabled).toBe(true);
    fireEvent.change(noteInput, { target: { value: "新来源口径不同" } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect(handlers.onMarkConflict).toHaveBeenCalledWith("CP-001", "新来源口径不同");
  });

  it("requires an explicit reconfirmation before accepting an already-confirmed page", () => {
    const handlers = queueHandlers();
    const confirmedCatalog = catalog([
      category("business_rule", "业务规则", [entry({ status: "已确认" })]),
    ]);
    const { container } = render(
      <ReviewQueue
        store={store([proposal({ requiresReconfirm: true })], [candidate()])}
        catalog={confirmedCatalog}
        actor="张三"
        {...handlers}
      />,
    );
    const card = byData(container, '[data-review-card="CP-001"]')!;
    expect(byData(card, "[data-review-reconfirm]")).toBeTruthy();
    const accept = byData<HTMLButtonElement>(card, '[data-review-action="accept"]')!;
    expect(accept.disabled).toBe(true);
    fireEvent.click(accept);
    expect(handlers.onAccept).not.toHaveBeenCalled();
    fireEvent.click(byData<HTMLButtonElement>(card, '[data-review-action="modify"]')!);
    expect(
      screen.getByRole("button", { name: copy.saveModified }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(byData<HTMLButtonElement>(card, "[data-review-reconfirm-check]")!);
    expect(accept.disabled).toBe(false);
    expect(
      screen.getByRole("button", { name: copy.saveModified }).hasAttribute("disabled"),
    ).toBe(false);
    fireEvent.click(byData<HTMLButtonElement>(card, '[data-review-action="modify"]')!);
    fireEvent.click(accept);
    expect(handlers.onAccept).toHaveBeenCalledWith("CP-001", true);
  });

  it("requires the reconfirmation checkbox before submitting a modified acceptance", () => {
    const handlers = queueHandlers();
    const confirmedCatalog = catalog([
      category("business_rule", "业务规则", [entry({ status: "已确认" })]),
    ]);
    const { container } = render(
      <ReviewQueue
        store={store([proposal({ requiresReconfirm: true })], [candidate()])}
        catalog={confirmedCatalog}
        actor="张三"
        {...handlers}
      />,
    );
    const card = byData(container, '[data-review-card="CP-001"]')!;
    fireEvent.click(byData<HTMLButtonElement>(card, '[data-review-action="modify"]')!);
    fireEvent.change(byData<HTMLInputElement>(card, '[data-review-edit="title"]')!, {
      target: { value: "退款规则（修订）" },
    });
    const save = screen.getByRole("button", { name: copy.saveModified }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(handlers.onModifyAccept).not.toHaveBeenCalled();
    fireEvent.click(byData<HTMLButtonElement>(card, "[data-review-reconfirm-check]")!);
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(handlers.onModifyAccept).toHaveBeenCalledWith(
      "CP-001",
      { ...proposal().proposed, title: "退款规则（修订）" },
      true,
    );
  });

  it("marks a missing target page and only allows rejecting it", () => {
    const handlers = queueHandlers();
    const { container } = render(
      <ReviewQueue
        store={store(
          [proposal({ target: { kind: "update", categoryKey: "business_rule", entryId: "BR-999", docId: "doc-br" } })],
          [candidate()],
        )}
        catalog={baseCatalog}
        actor="张三"
        {...handlers}
      />,
    );
    const card = byData(container, '[data-review-card="CP-001"]')!;
    expect(byData(card, "[data-review-target-missing]")?.textContent).toContain(copy.targetMissing);
    expect(byData<HTMLButtonElement>(card, '[data-review-action="accept"]')!.disabled).toBe(true);
    expect(byData<HTMLButtonElement>(card, '[data-review-action="modify"]')!.disabled).toBe(true);
    expect(byData<HTMLButtonElement>(card, '[data-review-action="reject"]')!.disabled).toBe(false);
  });

  it("disables mark-conflict when the target page already carries a conflict note", () => {
    const handlers = queueHandlers();
    const markedCatalog = catalog([
      category("business_rule", "业务规则", [entry({ conflict: "已有冲突说明" })]),
    ]);
    const { container } = render(
      <ReviewQueue store={store([proposal()], [candidate()])} catalog={markedCatalog} actor="张三" {...handlers} />,
    );
    const card = byData(container, '[data-review-card="CP-001"]')!;
    expect(byData<HTMLButtonElement>(card, '[data-review-action="mark-conflict"]')!.disabled).toBe(true);
  });

  it("locates quotes and unresolved quotes are labelled as not traceable", () => {
    const handlers = queueHandlers();
    const { container } = render(
      <ReviewQueue
        store={store(
          [
            proposal({
              id: "CP-001",
              sources: [
                {
                  materialId: "MAT-001",
                  quotes: [
                    { quote: "30 天内可退款。", evidenceRef: "MAT-001#p-02" },
                    { quote: "推测内容", evidenceRef: "" },
                  ],
                },
              ],
            }),
          ],
          [candidate()],
        )}
        catalog={materialCatalog}
        actor="张三"
        {...handlers}
      />,
    );
    const card = byData(container, '[data-review-card="CP-001"]')!;
    expect(byData(card, "[data-evidence-ref]")).toBeNull();
    expandEvidence(card);
    const evidenceCard = byData<HTMLButtonElement>(card, '[data-evidence-ref="MAT-001#p-02"]')!;
    expect(evidenceCard.getAttribute("data-review-locate")).toBe("MAT-001#p-02");
    expect(evidenceCard.querySelector("[data-evidence-meta]")?.textContent).toContain("来源：客户现场");
    expect(evidenceCard.querySelector("[data-evidence-meta]")?.textContent).toContain("时间：2026-12-20");
    expect(evidenceCard.querySelector("[data-evidence-meta]")?.textContent).toContain("发言人：李华");
    expect(evidenceCard.querySelector("[data-evidence-meta]")?.textContent).toContain("位置：第 2 段");
    fireEvent.click(evidenceCard);
    expect(handlers.onLocate).toHaveBeenCalledWith("MAT-001#p-02");
    expect(byData(card, "[data-review-unresolved]")?.textContent).toBe(copy.unresolvedRef);
  });

  it("expands only the first pending row by default and keeps a single open accordion", () => {
    const second = proposal({
      id: "CP-002",
      candidateIds: ["CF-002"],
      fingerprint: "pfp-2",
      target: { kind: "new", categoryKey: "business_rule", title: "新规则" },
      kind: "new",
    });
    const { container } = render(
      <ReviewQueue
        store={store([proposal(), second], [candidate(), candidate({ id: "CF-002", fingerprint: "fp-2" })])}
        catalog={baseCatalog}
        actor="张三"
        {...queueHandlers()}
      />,
    );
    const firstCard = byData(container, '[data-review-card="CP-001"]')!;
    const secondCard = byData(container, '[data-review-card="CP-002"]')!;
    expect(firstCard.getAttribute("data-review-expanded")).toBe("true");
    expect(secondCard.getAttribute("data-review-expanded")).toBe("false");
    expect(byData(firstCard, "[data-review-detail]")).toBeTruthy();
    expect(byData(secondCard, "[data-review-detail]")).toBeNull();

    fireEvent.click(byData<HTMLButtonElement>(secondCard, "[data-review-expand]")!);
    expect(secondCard.getAttribute("data-review-expanded")).toBe("true");
    expect(firstCard.getAttribute("data-review-expanded")).toBe("false");
    expect(byData(secondCard, "[data-review-detail]")).toBeTruthy();
    expect(byData(firstCard, "[data-review-detail]")).toBeNull();

    fireEvent.click(byData<HTMLButtonElement>(secondCard, "[data-review-expand]")!);
    expect(secondCard.getAttribute("data-review-expanded")).toBe("false");
    expect(byData(container, "[data-review-detail]")).toBeNull();
  });

  it("shows compact rows with demoted metadata and collapsed evidence", () => {
    const { container } = render(
      <ReviewQueue
        store={store([proposal()], [candidate()])}
        catalog={materialCatalog}
        actor="张三"
        {...queueHandlers()}
      />,
    );
    const card = byData(container, '[data-review-card="CP-001"]')!;
    expect(byData(card, "[data-review-kind-label]")?.textContent).toBe(copy.kindShort.update);
    expect(byData(card, "[data-review-confidence]")?.getAttribute("aria-label")).toBe(copy.confidence.high);
    expect(card.textContent).toContain(copy.materialCount(1));
    expect(byData(card, "[data-review-metadata]")?.textContent).toContain(copy.metadataLabels.id);
    expect(byData(card, "[data-review-metadata]")?.textContent).toContain("CP-001");
    const evidenceToggle = byData<HTMLButtonElement>(card, "[data-review-evidence-toggle]")!;
    expect(evidenceToggle.getAttribute("aria-expanded")).toBe("false");
    expect(evidenceToggle.textContent).toContain(copy.evidenceSummary(1, "客户访谈"));
    expect(evidenceToggle.textContent).toContain(copy.evidenceToggle(1));
    expect(byData(card, "[data-review-source]")).toBeNull();
    fireEvent.click(evidenceToggle);
    expect(byData(card, "[data-review-source]")).toBeTruthy();
  });

  it("collapses the replaced current lines inside the expanded diff by default", () => {
    const { container } = render(
      <ReviewQueue store={store([proposal()], [candidate()])} catalog={baseCatalog} actor="张三" {...queueHandlers()} />,
    );
    const card = byData(container, '[data-review-card="CP-001"]')!;
    expect(byData(card, "[data-review-diff]")).toBeTruthy();
    expect(byData(card, "[data-review-diff-removed]")).toBeNull();
    fireEvent.click(within(card).getByText(copy.diffRemovedShow));
    expect(byData(card, "[data-review-diff-removed]")).toBeTruthy();
  });

  it("moves processed proposals and review history into their own tabs", () => {
    const onLocateEntry = vi.fn();
    const accepted = proposal({ id: "CP-009", status: "已接受", fingerprint: "pfp-9" });
    const { container } = render(
      <ReviewQueue
        store={store([accepted], [candidate()], [record({ id: "RR-009", entryId: "BR-001" })])}
        catalog={baseCatalog}
        actor="张三"
        onLocateEntry={onLocateEntry}
        {...queueHandlers()}
      />,
    );
    expect(byData(container, '[data-review-tab="pending"]')?.textContent).toBe(copy.tabPending(0));
    expect(byData(container, '[data-review-tab="processed"]')?.textContent).toBe(copy.tabProcessed(1));
    expect(byData(container, '[data-review-tab="history"]')?.textContent).toBe(copy.tabHistory(1));
    expect(byData(container, "[data-review-empty]")).toBeTruthy();
    expect(byData(container, "[data-review-processed]")).toBeNull();

    fireEvent.click(byData<HTMLButtonElement>(container, '[data-review-tab="processed"]')!);
    const item = byData(container, '[data-review-processed-item="CP-009"]')!;
    expect(item.getAttribute("data-review-processed-status")).toBe("已接受");

    fireEvent.click(byData<HTMLButtonElement>(container, '[data-review-tab="history"]')!);
    const history = byData(container, "[data-review-history]")!;
    fireEvent.click(within(history).getByRole("button", { name: "BR-001" }));
    expect(onLocateEntry).toHaveBeenCalledWith("BR-001");
  });

  it("excludes missing-target proposals from selectable items and explains disabled ones", () => {
    const missing = proposal({
      id: "CP-002",
      candidateIds: ["CF-002"],
      fingerprint: "pfp-2",
      target: { kind: "update", categoryKey: "business_rule", entryId: "BR-999", docId: "doc-br" },
    });
    const handlers = queueHandlers();
    const { container } = render(
      <ReviewQueue
        store={store([proposal(), missing], [candidate(), candidate({ id: "CF-002", fingerprint: "fp-2" })])}
        catalog={baseCatalog}
        actor="张三"
        {...handlers}
      />,
    );
    expect(byData(container, '[data-review-select="CP-002"]')?.getAttribute("aria-disabled")).toBe("true");
    expect(byData(container, '[data-review-select="CP-002"]')?.getAttribute("title")).toBe(
      copy.selectBlockedTargetMissing,
    );
    expect(byData(container, "[data-review-batch-selectable]")?.textContent).toBe(copy.batchSelectable(1));
    fireEvent.click(byData<HTMLButtonElement>(container, "[data-review-select-all]")!);
    expect(byData(container, "[data-review-batch-selected]")?.textContent).toBe(copy.batchSelected(1));
    fireEvent.click(byData<HTMLButtonElement>(container, "[data-review-batch-accept]")!);
    expect(handlers.onBatchAccept).toHaveBeenCalledWith(["CP-001"]);
  });

  it("offers a jump back to the materials zone from the empty state", () => {
    const onGoMaterials = vi.fn();
    const { container } = render(
      <ReviewQueue
        store={store([])}
        catalog={baseCatalog}
        actor="张三"
        onGoMaterials={onGoMaterials}
        {...queueHandlers()}
      />,
    );
    expect(byData(container, "[data-review-empty]")?.textContent).toContain(copy.emptyTitle);
    fireEvent.click(byData<HTMLButtonElement>(container, "[data-review-go-materials]")!);
    expect(onGoMaterials).toHaveBeenCalled();
  });

  it("disables saving a modified acceptance when the title is empty", () => {
    const handlers = queueHandlers();
    const { container } = render(
      <ReviewQueue store={store([proposal()], [candidate()])} catalog={baseCatalog} actor="张三" {...handlers} />,
    );
    const card = byData(container, '[data-review-card="CP-001"]')!;
    fireEvent.click(byData<HTMLButtonElement>(card, '[data-review-action="modify"]')!);
    fireEvent.change(byData<HTMLInputElement>(card, '[data-review-edit="title"]')!, {
      target: { value: "   " },
    });
    const save = screen.getByRole("button", { name: copy.saveModified }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });
});

describe("ConflictArbitration", () => {
  const conflictEntry = entry({
    id: "BR-001",
    title: "退款规则",
    content: "7 天内可退款。",
    status: "待确认",
  });

  function renderArbitration(overrides: Partial<ComponentProps<typeof ConflictArbitration>> = {}) {
    const onArbitrate = vi.fn();
    const onBack = vi.fn();
    const onLocate = vi.fn();
    const result = render(
      <ConflictArbitration
        proposal={conflictProposal()}
        entry={conflictEntry}
        change={{
          change: "conflict",
          conflict: true,
          conflictReason: "新来源与现行页面口径不一致",
          docId: "doc-br",
          revision: 2,
          versionNumber: 2,
          previousVersion: 1,
          changedFields: ["conflict"],
        }}
        actor="张三"
        records={[]}
        onArbitrate={onArbitrate}
        onBack={onBack}
        onLocate={onLocate}
        {...overrides}
      />,
    );
    return { ...result, onArbitrate, onBack, onLocate };
  }

  function submitButton(container: HTMLElement): HTMLButtonElement {
    return byData<HTMLButtonElement>(container, "[data-arbitrate-submit]")!;
  }

  it("shows an empty state when the page has no pending conflict", () => {
    const { container, onBack } = renderArbitration({ proposal: null, entry: null });
    expect(screen.getByText(copy.arbitrateEmpty)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: copy.arbitrateBack }));
    expect(onBack).toHaveBeenCalled();
    expect(byData(container, "[data-conflict-arbitration-empty]")).toBeTruthy();
  });

  it("renders both evidence sides and locates evidence refs", () => {
    const { container, onLocate } = renderArbitration();
    expect(byData(container, '[data-arbitrate-side="existing"]')?.textContent).toContain("7 天内可退款。");
    expect(byData(container, '[data-arbitrate-side="incoming"]')?.textContent).toContain("30 天内可退款。");
    expect(byData(container, "[data-arbitrate-reason]")?.textContent).toContain("新来源与现行页面口径不一致");
    fireEvent.click(byData<HTMLButtonElement>(container, '[data-arbitrate-evidence-ref="MAT-001#p-02"]')!);
    expect(onLocate).toHaveBeenCalledWith("MAT-001#p-02");
  });

  it("renders evidence cards for resolvable incoming quotes when a catalog is provided", () => {
    const { container, onLocate } = renderArbitration({ catalog: materialCatalog });
    const incoming = byData(container, '[data-arbitrate-side="incoming"]')!;
    const card = byData<HTMLButtonElement>(incoming, '[data-evidence-ref="MAT-001#p-02"]')!;
    expect(card.getAttribute("data-review-locate")).toBe("MAT-001#p-02");
    expect(card.textContent).toContain("客户访谈 · p-02");
    expect(card.textContent).toContain("30 天内可退款。");
    expect(card.querySelector("[data-evidence-meta]")?.textContent).toContain("来源：客户现场");
    expect(card.querySelector("[data-evidence-meta]")?.textContent).toContain("发言人：李华");
    fireEvent.click(card);
    expect(onLocate).toHaveBeenCalledWith("MAT-001#p-02");
  });

  it("requires an arbitration note and submits keep_existing by default", () => {
    const { container, onArbitrate } = renderArbitration();
    expect(submitButton(container).disabled).toBe(true);
    fireEvent.change(byData<HTMLTextAreaElement>(container, "[data-arbitrate-note]")!, {
      target: { value: "以现行口径为准" },
    });
    expect(submitButton(container).disabled).toBe(false);
    fireEvent.click(submitButton(container));
    expect(onArbitrate).toHaveBeenCalledWith({ code: "keep_existing", note: "以现行口径为准" });
  });

  it("submits adopt_new when selected", () => {
    const { container, onArbitrate } = renderArbitration();
    fireEvent.click(byData<HTMLInputElement>(container, '[data-arbitrate-option="adopt_new"] input')!);
    fireEvent.change(byData<HTMLTextAreaElement>(container, "[data-arbitrate-note]")!, {
      target: { value: "采用新来源" },
    });
    fireEvent.click(submitButton(container));
    expect(onArbitrate).toHaveBeenCalledWith({ code: "adopt_new", note: "采用新来源" });
  });

  it("requires a branch condition for merge_branch and passes it along", () => {
    const { container, onArbitrate } = renderArbitration();
    fireEvent.click(byData<HTMLInputElement>(container, '[data-arbitrate-option="merge_branch"] input')!);
    const branch = byData<HTMLTextAreaElement>(container, "[data-arbitrate-branch]")!;
    expect(branch).toBeTruthy();
    fireEvent.change(byData<HTMLTextAreaElement>(container, "[data-arbitrate-note]")!, {
      target: { value: "分场景保留" },
    });
    expect(submitButton(container).disabled).toBe(true);
    fireEvent.change(branch, { target: { value: "企业客户走新口径" } });
    expect(submitButton(container).disabled).toBe(false);
    fireEvent.click(submitButton(container));
    expect(onArbitrate).toHaveBeenCalledWith({
      code: "merge_branch",
      note: "分场景保留",
      branchText: "企业客户走新口径",
    });
  });

  it("shows the defer hint for defer_customer and submits without a branch condition", () => {
    const { container, onArbitrate } = renderArbitration();
    expect(byData(container, "[data-arbitrate-defer-hint]")).toBeNull();
    fireEvent.click(byData<HTMLInputElement>(container, '[data-arbitrate-option="defer_customer"] input')!);
    expect(byData(container, "[data-arbitrate-defer-hint]")?.textContent).toBe(copy.arbitrateDeferHint);
    expect(byData(container, "[data-arbitrate-branch]")).toBeNull();
    fireEvent.change(byData<HTMLTextAreaElement>(container, "[data-arbitrate-note]")!, {
      target: { value: "等客户确认" },
    });
    fireEvent.click(submitButton(container));
    expect(onArbitrate).toHaveBeenCalledWith({ code: "defer_customer", note: "等客户确认" });
  });

  it("lists only this page's arbitration records", () => {
    const { container } = renderArbitration({
      records: [
        record({ id: "RR-001", action: "accepted", entryId: "BR-001", note: "接受" }),
        record({
          id: "RR-002",
          action: "arbitrated",
          entryId: "BR-001",
          actor: "李四",
          at: "2026-12-21T08:00:00Z",
          note: "采用现行结论",
          decisionCode: "keep_existing",
        }),
        record({
          id: "RR-003",
          action: "arbitrated",
          entryId: "BP-001",
          note: "别的页面",
          decisionCode: "adopt_new",
        }),
      ],
    });
    const records = byData(container, "[data-arbitrate-records]")!;
    expect(records.textContent).toContain("采用现行结论");
    expect(records.textContent).toContain("李四");
    expect(records.textContent).toContain("keep_existing");
    expect(records.textContent).not.toContain("别的页面");
  });
});

describe("ReviewHistory", () => {
  it("shows an empty state when there are no records", () => {
    render(<ReviewHistory records={[]} />);
    expect(screen.getByText(copy.historyEmpty)).toBeTruthy();
  });

  it("lists records newest first with time, actor and action label", () => {
    const { container } = render(
      <ReviewHistory
        records={[
          record({ id: "RR-001", action: "accepted", actor: "张三", at: "2026-12-20T10:00:00Z", note: "确认" }),
          record({
            id: "RR-002",
            action: "rejected",
            entryId: "BP-001",
            actor: "李四",
            at: "2026-12-21T10:00:00Z",
            note: "不采纳",
          }),
        ]}
      />,
    );
    const items = byDataAll(container, "[data-review-record]");
    expect(items.map((item) => item.getAttribute("data-review-record"))).toEqual(["RR-002", "RR-001"]);
    expect(items[0]?.textContent).toContain("2026-12-21T10:00:00Z");
    expect(items[0]?.textContent).toContain("李四");
    expect(items[0]?.textContent).toContain(copy.actionLabels.rejected);
    expect(items[0]?.textContent).toContain("不采纳");
  });

  it("filters records by action", () => {
    const { container } = render(
      <ReviewHistory
        records={[
          record({ id: "RR-001", action: "accepted" }),
          record({ id: "RR-002", action: "marked_conflict", note: "口径冲突" }),
          record({ id: "RR-003", action: "modified", note: "改后接受" }),
        ]}
      />,
    );
    fireEvent.change(byData<HTMLSelectElement>(container, "[data-review-history-filter]")!, {
      target: { value: "marked_conflict" },
    });
    const items = byDataAll(container, "[data-review-record]");
    expect(items.map((item) => item.getAttribute("data-review-record"))).toEqual(["RR-002"]);
    fireEvent.change(byData<HTMLSelectElement>(container, "[data-review-history-filter]")!, {
      target: { value: "all" },
    });
    expect(byDataAll(container, "[data-review-record]")).toHaveLength(3);
  });

  it("opens the target page from a record when onLocate is provided", () => {
    const onLocate = vi.fn();
    const { container } = render(
      <ReviewHistory records={[record({ entryId: "BR-001" })]} onLocate={onLocate} />,
    );
    fireEvent.click(within(byData(container, "[data-review-record]")!).getByRole("button", { name: "BR-001" }));
    expect(onLocate).toHaveBeenCalledWith("BR-001");
  });
});
