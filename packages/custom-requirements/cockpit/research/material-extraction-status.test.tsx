// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { RESEARCH_COPY } from "./copy";
import { manualHintFor, type MaterialRefinementState } from "./extraction-model";
import {
  MaterialExtractionStatus,
  MaterialRefinementNotice,
} from "./material-extraction-status";

afterEach(() => cleanup());

type ExtractionFailedState = Extract<MaterialRefinementState, { kind: "extraction_failed" }>;

function failedState(overrides: Partial<ExtractionFailedState> = {}): ExtractionFailedState {
  return {
    kind: "extraction_failed",
    failureClass: "retryable",
    retryable: true,
    reason: "助手暂时不可用",
    autoRetries: 1,
    maxAutoRetries: 3,
    nextRetryAt: "2026-12-26T02:00:15.000Z",
    ...overrides,
  };
}

describe("MaterialExtractionStatus", () => {
  it("renders nothing for parsing and parse_failed materials", () => {
    const onRetry = vi.fn();
    const parsing = render(
      <MaterialExtractionStatus
        materialId="MAT-001"
        state={{ kind: "parsing", status: "解析中", progress: 40 }}
        variant="row"
        onRetry={onRetry}
      />,
    );
    expect(parsing.container.innerHTML).toBe("");
    parsing.unmount();
    const failed = render(
      <MaterialExtractionStatus
        materialId="MAT-001"
        state={{ kind: "parse_failed", error: "损坏" }}
        variant="row"
        onRetry={onRetry}
      />,
    );
    expect(failed.container.innerHTML).toBe("");
  });

  it("renders the extracting spinner with row and detail copy", () => {
    const row = render(
      <MaterialExtractionStatus
        materialId="MAT-002"
        state={{ kind: "extracting", autoRetry: false }}
        variant="row"
        onRetry={vi.fn()}
      />,
    );
    expect(row.container.querySelector('[data-extraction-state="extracting"]')?.textContent).toContain(
      RESEARCH_COPY.materialExtractingBadge,
    );
    row.unmount();

    const detail = render(
      <MaterialExtractionStatus
        materialId="MAT-002"
        state={{ kind: "extracting", autoRetry: true }}
        variant="detail"
        onRetry={vi.fn()}
      />,
    );
    const status = detail.container.querySelector("[data-extract-status]");
    expect(status?.textContent).toContain(RESEARCH_COPY.materialExtractGenerating("MAT-002"));
  });

  it("renders retryable failures with a retry button and auto-retry progress", () => {
    const onRetry = vi.fn();
    const row = render(
      <MaterialExtractionStatus
        materialId="MAT-002"
        state={failedState()}
        variant="row"
        onRetry={onRetry}
      />,
    );
    const badge = row.container.querySelector('[data-extraction-state="extraction-failed-retryable"]');
    expect(badge?.getAttribute("data-extraction-failure")).toBe("retryable");
    expect(badge?.textContent).toContain(RESEARCH_COPY.materialExtractFailedRetryableBadge);
    const retry = row.container.querySelector('[data-material-extract-retry="MAT-002"]') as HTMLButtonElement;
    expect(retry.getAttribute("aria-label")).toBe(RESEARCH_COPY.materialExtractRetryLabel("MAT-002"));
    expect(retry.textContent).toBe(RESEARCH_COPY.retry);
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledWith("MAT-002");
    row.unmount();

    const detail = render(
      <MaterialExtractionStatus
        materialId="MAT-002"
        state={failedState()}
        variant="detail"
        onRetry={onRetry}
      />,
    );
    expect(detail.container.querySelector("[data-extract-reason]")?.textContent).toContain(
      "助手暂时不可用",
    );
    const progress = detail.container.querySelector('[data-extract-auto-retry="1/3"]');
    expect(progress?.textContent).toContain("已自动重试 1/3 · 下次 ");
    expect(progress?.textContent).toMatch(/\d{2}:\d{2}:\d{2}/);
    const detailRetry = detail.container.querySelector(
      '[data-material-extract-retry="MAT-002"]',
    ) as HTMLButtonElement;
    expect(detailRetry.textContent).toBe(RESEARCH_COPY.materialExtractRetry);
    fireEvent.click(detailRetry);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it("shows the exhausted copy and keeps manual retry available after 3 auto retries", () => {
    const detail = render(
      <MaterialExtractionStatus
        materialId="MAT-002"
        state={failedState({ autoRetries: 3, nextRetryAt: null })}
        variant="detail"
        onRetry={vi.fn()}
      />,
    );
    expect(
      detail.container.querySelector('[data-extract-auto-retry="3/3"]')?.textContent,
    ).toContain(RESEARCH_COPY.materialExtractAutoRetryExhausted(3));
    const retry = detail.container.querySelector(
      '[data-material-extract-retry="MAT-002"]',
    ) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
  });

  it("renders manual failures with the reason and a manual hint instead of auto-retry copy", () => {
    const state = failedState({
      failureClass: "manual",
      retryable: false,
      reason: "服务端未配置模型，助手不可用",
      autoRetries: 0,
      nextRetryAt: null,
    });
    const detail = render(
      <MaterialExtractionStatus
        materialId="MAT-003"
        state={state}
        variant="detail"
        onRetry={vi.fn()}
      />,
    );
    const badge = detail.container.querySelector('[data-extraction-state="extraction-failed-manual"]');
    expect(badge?.getAttribute("data-extraction-failure")).toBe("manual");
    expect(badge?.textContent).toContain(RESEARCH_COPY.materialExtractFailedManualBadge);
    expect(detail.container.querySelector("[data-extraction-manual-hint]")?.textContent).toBe(
      manualHintFor(state.reason),
    );
    expect(detail.container.querySelector("[data-extract-auto-retry]")).toBeNull();
  });

  it("respects the disabled prop on the retry button", () => {
    const onRetry = vi.fn();
    const view = render(
      <MaterialExtractionStatus
        materialId="MAT-002"
        state={failedState()}
        variant="row"
        disabled
        onRetry={onRetry}
      />,
    );
    const retry = view.container.querySelector(
      '[data-material-extract-retry="MAT-002"]',
    ) as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    fireEvent.click(retry);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("renders the remaining extraction states with their existing contracts", () => {
    const draft = render(
      <MaterialExtractionStatus
        materialId="MAT-001"
        state={{ kind: "draft_pending", count: 2 }}
        variant="row"
        onRetry={vi.fn()}
      />,
    );
    const draftBadge = draft.container.querySelector('[data-extraction-state="draft-pending"]');
    expect(draftBadge?.getAttribute("data-draft-pending-count")).toBe("2");
    expect(draftBadge?.textContent).toContain(RESEARCH_COPY.materialDraftPendingBadge);
    draft.unmount();

    const extracted = render(
      <MaterialExtractionStatus
        materialId="MAT-001"
        state={{ kind: "extracted" }}
        variant="row"
        onRetry={vi.fn()}
      />,
    );
    expect(extracted.container.querySelector('[data-extraction-state="extracted"]')?.textContent).toContain(
      RESEARCH_COPY.materialExtractedBadge,
    );
    extracted.unmount();

    const unextracted = render(
      <MaterialExtractionStatus
        materialId="MAT-001"
        state={{ kind: "unextracted" }}
        variant="row"
        onRetry={vi.fn()}
      />,
    );
    expect(
      unextracted.container.querySelector('[data-extraction-state="unextracted"]')?.textContent,
    ).toContain(RESEARCH_COPY.materialReadyUnextractedBadge);
    unextracted.unmount();

    const notExtractable = render(
      <MaterialExtractionStatus
        materialId="MAT-001"
        state={{ kind: "not_extractable" }}
        variant="row"
        onRetry={vi.fn()}
      />,
    );
    expect(
      notExtractable.container.querySelector('[data-extraction-state="not-extractable"]')?.textContent,
    ).toContain(RESEARCH_COPY.materialNotExtractableBadge);
  });
});

describe("MaterialRefinementNotice", () => {
  const summary = {
    unextractedReadyCount: 2,
    extractingCount: 1,
    failedRetryableCount: 3,
    failedManualCount: 1,
  };

  it("renders the overview notice with counts and a jump to the materials zone", () => {
    const onGoMaterials = vi.fn();
    const view = render(
      <MaterialRefinementNotice summary={summary} variant="overview" onGoMaterials={onGoMaterials} />,
    );
    const notice = view.container.querySelector("[data-overview-refinement]") as HTMLElement;
    expect(notice).toBeTruthy();
    expect(notice.textContent).toContain(RESEARCH_COPY.refinementNotice.overviewTitle(7));
    expect(notice.querySelector("[data-overview-refinement-unextracted]")?.textContent).toContain("2");
    expect(notice.querySelector("[data-overview-refinement-extracting]")?.textContent).toContain("1");
    expect(notice.querySelector("[data-overview-refinement-failed]")?.textContent).toContain(
      "可重试 3",
    );
    expect(notice.querySelector("[data-overview-refinement-failed]")?.textContent).toContain(
      "需人工 1",
    );
    fireEvent.click(notice.querySelector("[data-overview-refinement-go]") as HTMLElement);
    expect(onGoMaterials).toHaveBeenCalledTimes(1);
  });

  it("renders the knowledge notice for all knowledge views", () => {
    const onGoMaterials = vi.fn();
    const view = render(
      <MaterialRefinementNotice summary={summary} variant="knowledge" onGoMaterials={onGoMaterials} />,
    );
    const notice = view.container.querySelector("[data-knowledge-refinement-notice]") as HTMLElement;
    expect(notice).toBeTruthy();
    expect(notice.textContent).toContain(RESEARCH_COPY.refinementNotice.knowledgeTitle(2, 4));
    expect(notice.textContent).toContain("可重试 3");
    expect(notice.textContent).toContain("需人工 1");
    fireEvent.click(notice.querySelector("[data-knowledge-refinement-go]") as HTMLElement);
    expect(onGoMaterials).toHaveBeenCalledTimes(1);
  });

  it("returns null when nothing is waiting for refinement", () => {
    const empty = {
      unextractedReadyCount: 0,
      extractingCount: 0,
      failedRetryableCount: 0,
      failedManualCount: 0,
    };
    const overview = render(
      <MaterialRefinementNotice summary={empty} variant="overview" onGoMaterials={vi.fn()} />,
    );
    expect(overview.container.innerHTML).toBe("");
    overview.unmount();
    const knowledge = render(
      <MaterialRefinementNotice summary={empty} variant="knowledge" onGoMaterials={vi.fn()} />,
    );
    expect(knowledge.container.innerHTML).toBe("");
  });

  it("shows only the unextracted title without failure copy when no failures exist", () => {
    const view = render(
      <MaterialRefinementNotice
        summary={{
          unextractedReadyCount: 2,
          extractingCount: 0,
          failedRetryableCount: 0,
          failedManualCount: 0,
        }}
        variant="knowledge"
        onGoMaterials={vi.fn()}
      />,
    );
    const notice = view.container.querySelector("[data-knowledge-refinement-notice]") as HTMLElement;
    expect(notice.textContent).toContain(RESEARCH_COPY.refinementNotice.knowledgeTitle(2, 0));
    expect(notice.textContent).not.toContain("份提炼失败");
  });
});
