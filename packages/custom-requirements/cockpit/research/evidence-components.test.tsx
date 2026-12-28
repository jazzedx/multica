// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MaterialParagraphs } from "./material-paragraphs";
import { EvidenceReferenceCard } from "./evidence-reference-card";
import { resolveMaterialParagraphs } from "./evidence-model";
import { resolveEvidenceRef } from "./evidence-references";
import { RESEARCH_COPY } from "./copy";
import type { KnowledgeBaseMaterial, ProjectKnowledgeBase } from "./model";

afterEach(cleanup);

function material(overrides: Partial<KnowledgeBaseMaterial> = {}): KnowledgeBaseMaterial {
  return {
    docId: "doc-1",
    docTitle: "MAT-001 客户访谈",
    revision: 1,
    materialId: "MAT-001",
    name: "客户访谈",
    materialType: "访谈纪要",
    source: "客户现场",
    collectedAt: "2026-12-20",
    relatedRequirements: [],
    status: "待处理",
    sourceDocIds: [],
    searchableText: "张明：库存盘点每月一次。\n\n李华：差异复核。",
    attachments: [],
    issues: [],
    extracted: false,
    extractedEntryIds: [],
    ...overrides,
  };
}

describe("MaterialParagraphs", () => {
  it("renders anchored paragraphs with speaker, source, time and position and highlights the linked paragraph", () => {
    const paragraphs = resolveMaterialParagraphs(material());
    render(
      <MaterialParagraphs materialId="MAT-001" paragraphs={paragraphs} highlightAnchor="p-02" />,
    );
    const first = document.querySelector('[data-anchor="p-01"]') as HTMLElement;
    const second = document.querySelector('[data-anchor="p-02"]') as HTMLElement;
    expect(first.getAttribute("data-anchor-highlight")).toBeNull();
    expect(second.getAttribute("data-anchor-highlight")).toBe("");
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(first.querySelector("[data-paragraph-speaker]")?.textContent).toBe("张明：");
    expect(first.querySelector("[data-paragraph-source]")?.textContent).toBe("来源：客户现场");
    expect(first.querySelector("[data-paragraph-time]")?.textContent).toBe("时间：2026-12-20");
    expect(first.querySelector("[data-paragraph-position]")?.textContent).toBe("位置：第 1 段");
    expect(second.textContent).toContain("差异复核");
    expect(second.querySelector("[data-paragraph-speaker]")?.textContent).toBe("李华：");
  });

  it("prefers paragraph metadata overrides and falls back to dashes for missing values", () => {
    const item = material({
      source: "",
      collectedAt: "",
      paragraphMeta: [
        {
          anchor: "p-01",
          source: "客户现场访谈",
          collectedAt: "2026-12-19 14:00",
          speaker: "王磊",
          role: "仓库主管",
          position: "第 8 段 · §2.1",
        },
      ],
    });
    const paragraphs = resolveMaterialParagraphs(item);
    render(<MaterialParagraphs materialId="MAT-001" paragraphs={paragraphs} />);
    const first = document.querySelector('[data-anchor="p-01"]') as HTMLElement;
    const second = document.querySelector('[data-anchor="p-02"]') as HTMLElement;
    expect(first.querySelector("[data-paragraph-speaker]")?.textContent).toBe("王磊（仓库主管）：");
    expect(first.querySelector("[data-paragraph-source]")?.textContent).toBe("来源：客户现场访谈");
    expect(first.querySelector("[data-paragraph-time]")?.textContent).toBe("时间：2026-12-19 14:00");
    expect(first.querySelector("[data-paragraph-position]")?.textContent).toBe("位置：第 8 段 · §2.1");
    expect(second.querySelector("[data-paragraph-source]")?.textContent).toBe("来源：—");
    expect(second.querySelector("[data-paragraph-time]")?.textContent).toBe("时间：—");
  });

  it("copies the evidence reference of a paragraph", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const paragraphs = resolveMaterialParagraphs(material());
    render(<MaterialParagraphs materialId="MAT-001" paragraphs={paragraphs} />);
    fireEvent.click(screen.getByRole("button", { name: `${RESEARCH_COPY.evidence.copyAnchor} p-01` }));
    expect(writeText).toHaveBeenCalledWith("MAT-001#p-01");
    expect(await screen.findByText(RESEARCH_COPY.evidence.anchorCopied)).toBeTruthy();
  });

  it("renders no speaker line for paragraphs without an identified speaker", () => {
    const paragraphs = resolveMaterialParagraphs(
      material({ searchableText: "没有发言人的段落。", speaker: "" }),
    );
    render(<MaterialParagraphs materialId="MAT-001" paragraphs={paragraphs} />);
    const first = document.querySelector('[data-anchor="p-01"]') as HTMLElement;
    expect(first.querySelector("[data-paragraph-speaker]")).toBeNull();
    expect(first.textContent).not.toContain("未识别发言人");
    expect(first.querySelector("[data-paragraph-meta]")?.textContent).toContain("来源：客户现场");
  });

  it("renders an empty hint when there are no paragraphs", () => {
    render(<MaterialParagraphs materialId="MAT-001" paragraphs={[]} />);
    expect(document.querySelector("[data-paragraphs-empty]")).toBeTruthy();
  });
});

describe("EvidenceReferenceCard", () => {
  it("shows material name, anchor, quote and the four evidence elements and opens the original paragraph", () => {
    const onOpen = vi.fn();
    const catalog = {
      materials: [material()],
      knowledge: [],
    } as never;
    const evidence = resolveEvidenceRef(catalog, { materialId: "MAT-001", anchor: "p-02" })!;
    render(<EvidenceReferenceCard evidence={evidence} onOpen={onOpen} reviewLocate="MAT-001#p-02" />);
    const card = document.querySelector("[data-evidence-ref]") as HTMLElement;
    expect(card.getAttribute("data-evidence-ref")).toBe("MAT-001#p-02");
    expect(card.getAttribute("data-review-locate")).toBe("MAT-001#p-02");
    expect(card.textContent).toContain("客户访谈 · p-02");
    expect(card.textContent).toContain("差异复核。");
    expect(card.querySelector("[data-evidence-meta]")?.textContent).toContain("来源：客户现场");
    expect(card.querySelector("[data-evidence-meta]")?.textContent).toContain("时间：2026-12-20");
    expect(card.querySelector("[data-evidence-meta]")?.textContent).toContain("发言人：李华");
    expect(card.querySelector("[data-evidence-meta]")?.textContent).toContain("位置：第 2 段");
    expect(card.textContent).toContain(RESEARCH_COPY.evidence.locateOriginal);
    fireEvent.click(card);
    expect(onOpen).toHaveBeenCalledWith({ materialId: "MAT-001", anchor: "p-02" });
  });

  it("shows a dash for the speaker when the paragraph has no identified speaker", () => {
    const catalog = {
      materials: [
        material({ searchableText: "没有发言人的段落。", speaker: "", source: "客户现场" }),
      ],
      knowledge: [],
    } as unknown as ProjectKnowledgeBase;
    const evidence = resolveEvidenceRef(catalog, { materialId: "MAT-001", anchor: "p-01" })!;
    render(<EvidenceReferenceCard evidence={evidence} />);
    const meta = document.querySelector("[data-evidence-meta]") as HTMLElement;
    expect(meta.textContent).toContain("发言人：—");
    expect(meta.textContent).not.toContain("未识别发言人");
    expect(meta.textContent).toContain("来源：客户现场");
  });

  it("renders nothing without evidence", () => {
    const { container } = render(<EvidenceReferenceCard evidence={null} />);
    expect(container.firstChild).toBeNull();
  });
});
