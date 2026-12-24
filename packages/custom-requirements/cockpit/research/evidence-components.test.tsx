// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MaterialParagraphs } from "./material-paragraphs";
import { EvidenceReferenceCard } from "./evidence-reference-card";
import { splitMaterialParagraphs } from "./evidence-model";
import { RESEARCH_COPY } from "./copy";

afterEach(cleanup);

describe("MaterialParagraphs", () => {
  it("renders anchored paragraphs and highlights the linked paragraph", () => {
    const paragraphs = splitMaterialParagraphs("张明：库存盘点每月一次。\n\n李华：差异复核。");
    render(
      <MaterialParagraphs materialId="MAT-001" paragraphs={paragraphs} highlightAnchor="p-02" />,
    );
    const first = document.querySelector('[data-anchor="p-01"]') as HTMLElement;
    const second = document.querySelector('[data-anchor="p-02"]') as HTMLElement;
    expect(first.getAttribute("data-anchor-highlight")).toBeNull();
    expect(second.getAttribute("data-anchor-highlight")).toBe("");
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(second.textContent).toContain("差异复核");
    expect(second.textContent).toContain("李华");
  });

  it("copies the evidence reference of a paragraph", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const paragraphs = splitMaterialParagraphs("张明：库存盘点每月一次。");
    render(<MaterialParagraphs materialId="MAT-001" paragraphs={paragraphs} />);
    fireEvent.click(screen.getByRole("button", { name: `${RESEARCH_COPY.evidence.copyAnchor} p-01` }));
    expect(writeText).toHaveBeenCalledWith("MAT-001#p-01");
    expect(await screen.findByText(RESEARCH_COPY.evidence.anchorCopied)).toBeTruthy();
  });

  it("renders an empty hint when there are no paragraphs", () => {
    render(<MaterialParagraphs materialId="MAT-001" paragraphs={[]} />);
    expect(document.querySelector("[data-paragraphs-empty]")).toBeTruthy();
  });
});

describe("EvidenceReferenceCard", () => {
  it("shows source, time, speaker and position and opens the original paragraph", () => {
    const onOpen = vi.fn();
    const evidence = {
      ref: { materialId: "MAT-001", anchor: "p-02" },
      material: { name: "客户访谈", source: "客户现场" },
      paragraph: {
        anchor: "p-02",
        label: "§2.1",
        speaker: "李华",
        role: "",
        text: "差异复核。",
        start: 0,
        end: 4,
      },
      quote: "差异复核。",
      source: "客户现场",
      collectedAt: "2026-12-20",
      speaker: "李华",
      position: "§2.1",
    } as never;
    render(<EvidenceReferenceCard evidence={evidence} onOpen={onOpen} />);
    const card = document.querySelector("[data-evidence-ref]") as HTMLElement;
    expect(card.textContent).toContain("客户现场");
    expect(card.textContent).toContain("2026-12-20");
    expect(card.textContent).toContain("李华");
    expect(card.textContent).toContain("§2.1");
    fireEvent.click(card);
    expect(onOpen).toHaveBeenCalledWith({ materialId: "MAT-001", anchor: "p-02" });
  });

  it("renders nothing without evidence", () => {
    const { container } = render(<EvidenceReferenceCard evidence={null} />);
    expect(container.firstChild).toBeNull();
  });
});
