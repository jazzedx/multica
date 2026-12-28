import { describe, expect, it } from "vitest";
import {
  evidenceHref,
  formatEvidenceRef,
  parseEvidenceParams,
  parseEvidenceRef,
  refFromCitation,
  resolveEvidenceRef,
} from "./evidence-references";
import type { ProjectKnowledgeBase } from "./model";

describe("evidence references", () => {
  it("round-trips and tolerates full-width separators", () => {
    expect(formatEvidenceRef({ materialId: "MAT-001", anchor: "p-09" })).toBe("MAT-001#p-09");
    expect(parseEvidenceRef("mat-001＃p-09")).toEqual({ materialId: "MAT-001", anchor: "p-09" });
    expect(parseEvidenceRef("MAT-001 p-09")).toBeNull();
    expect(parseEvidenceRef("XX#p-01")).toBeNull();
  });

  it("resolves only inside the given project catalog", () => {
    const catalog = {
      materials: [
        {
          materialId: "MAT-001",
          docId: "doc-1",
          name: "客户访谈",
          source: "客户现场",
          collectedAt: "2026-12-20",
          searchableText: "张明：库存盘点每月一次。\n\n李华：差异复核。",
          speaker: "",
        },
      ],
    } as unknown as ProjectKnowledgeBase;
    const resolved = resolveEvidenceRef(catalog, { materialId: "MAT-001", anchor: "p-02" });
    expect(resolved?.quote).toBe("差异复核。");
    expect(resolved?.speaker).toBe("李华");
    expect(resolved?.source).toBe("客户现场");
    expect(resolved?.materialName).toBe("客户访谈");
    expect(resolved?.speakerLabel).toBe("李华");
    expect(resolved?.position).toBe("第 2 段");
    expect(resolved?.paragraphIndex).toBe(2);
    expect(resolved?.collectedAt).toBe("2026-12-20");
    expect(resolveEvidenceRef(catalog, { materialId: "MAT-001", anchor: "p-99" })).toBeNull();
    expect(resolveEvidenceRef(catalog, { materialId: "MAT-009", anchor: "p-01" })).toBeNull();
    expect(resolveEvidenceRef(null, { materialId: "MAT-001", anchor: "p-01" })).toBeNull();
  });

  it("applies paragraph metadata overrides to resolved evidence", () => {
    const catalog = {
      materials: [
        {
          materialId: "MAT-001",
          docId: "doc-1",
          name: "客户访谈",
          source: "客户现场",
          collectedAt: "2026-12-20",
          searchableText: "张明：库存盘点每月一次。\n\n李华：差异复核。",
          speaker: "",
          paragraphMeta: [
            {
              anchor: "p-02",
              source: "客户现场访谈",
              collectedAt: "2026-12-19 14:00",
              speaker: "王磊",
              role: "仓库主管",
              position: "第 8 段 · §2.1",
            },
          ],
        },
      ],
    } as unknown as ProjectKnowledgeBase;
    const resolved = resolveEvidenceRef(catalog, { materialId: "MAT-001", anchor: "p-02" });
    expect(resolved).toMatchObject({
      materialName: "客户访谈",
      source: "客户现场访谈",
      collectedAt: "2026-12-19 14:00",
      speaker: "王磊",
      speakerLabel: "王磊（仓库主管）",
      position: "第 8 段 · §2.1",
    });
  });

  it("builds shareable deep links and filters invalid params", () => {
    const href = evidenceHref("acme", "p1", { materialId: "MAT-001", anchor: "p-09" });
    expect(href).toContain("project=p1");
    expect(href).toContain("zone=materials");
    expect(href).toContain("material=MAT-001");
    expect(href).toContain("anchor=p-09");
    const params = parseEvidenceParams(
      new URLSearchParams("material=MAT-001&anchor=p-09&materialStatus=failed"),
    );
    expect(params).toEqual({ material: "MAT-001", anchor: "p-09", materialStatus: "failed" });
    expect(parseEvidenceParams(new URLSearchParams("material=bad&anchor=x&materialStatus=x"))).toEqual({});
  });

  it("converts assistant citations into paragraph references", () => {
    const material = {
      materialId: "MAT-001",
      searchableText: "张明：库存盘点每月一次。\n\n李华：差异复核。",
      speaker: "",
    };
    expect(refFromCitation(material, { id: "MAT-001", quote: "差异复核", start: 0, end: 0 })).toEqual({
      materialId: "MAT-001",
      anchor: "p-02",
    });
    expect(refFromCitation(material, { id: "MAT-001", quote: "无关", start: 0, end: 0 })).toBeNull();
    expect(refFromCitation(null, { id: "MAT-001", quote: "差异", start: 0, end: 0 })).toBeNull();
  });
});
