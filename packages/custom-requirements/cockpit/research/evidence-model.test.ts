import { describe, expect, it } from "vitest";
import type { KnowledgeBaseMaterial } from "./model";
import {
  UNKNOWN_SPEAKER,
  UNTAGGED_TOPIC,
  anchorForQuote,
  groupMaterialsBy,
  isMaterialParseReady,
  parseMaterialMeta,
  materialMatchesStatus,
  splitMaterialParagraphs,
} from "./evidence-model";

function material(overrides: Partial<KnowledgeBaseMaterial> = {}): KnowledgeBaseMaterial {
  return {
    docId: "doc-1",
    docTitle: "MAT-001 访谈",
    revision: 1,
    materialId: "MAT-001",
    name: "访谈",
    materialType: "访谈纪要",
    source: "客户现场",
    collectedAt: "2026-12-20",
    relatedRequirements: [],
    status: "待处理",
    sourceDocIds: [],
    searchableText: "",
    attachments: [],
    issues: [],
    extracted: false,
    extractedEntryIds: [],
    ...overrides,
  };
}

describe("evidence model", () => {
  it("treats missing or unknown parse status as parsed", () => {
    expect(parseMaterialMeta(material()).status).toBe("已解析");
    expect(isMaterialParseReady(material())).toBe(true);
    expect(parseMaterialMeta(material({ parseStatus: "解析失败" })).status).toBe("解析失败");
    expect(isMaterialParseReady(material({ parseStatus: "解析中" }))).toBe(false);
    expect(isMaterialParseReady(material({ parseStatus: "未知" }))).toBe(true);
  });

  it("splits paragraphs with stable anchors, rune offsets and sections", () => {
    const text = "# 访谈背景\n\n张明（采购主管）：库存盘点每月一次。\n\n§2.1 差异复核\n\n李华：盘点差异需复核。\n\n\n";
    const paragraphs = splitMaterialParagraphs(text);
    expect(paragraphs.map((p) => p.anchor)).toEqual(["p-01", "p-02"]);
    expect(paragraphs[0]!).toMatchObject({
      speaker: "张明",
      role: "采购主管",
      text: "库存盘点每月一次。",
    });
    expect(paragraphs[1]!).toMatchObject({ speaker: "李华", section: "§2.1" });
    expect(text.slice(paragraphs[0]!.start, paragraphs[0]!.end)).toContain("张明");
    expect(text.slice(paragraphs[0]!.start).codePointAt(0)).toBeDefined();
  });

  it("falls back to material speaker and unknown speaker", () => {
    const paragraphs = splitMaterialParagraphs("没有前缀的段落。\n\n访谈人：问个问题。", "王强");
    expect(paragraphs[0]!.speaker).toBe("王强");
    expect(paragraphs[1]!.speaker).toBe("访谈人");
    expect(splitMaterialParagraphs("没有前缀的段落。")[0]!.speaker).toBe(UNKNOWN_SPEAKER);
    expect(splitMaterialParagraphs("")).toHaveLength(0);
  });

  it("maps quotes onto paragraph anchors", () => {
    const item = material({ searchableText: "张明：库存盘点每月一次。\n\n李华：盘点差异需复核。" });
    expect(anchorForQuote(item, "盘点差异需复核")).toBe("p-02");
    expect(anchorForQuote(item, { quote: "库存盘点" })).toBe("p-01");
    expect(anchorForQuote(item, "不存在的句子")).toBeNull();
  });

  it("groups materials by material, topic and speaker", () => {
    const a = material({ materialId: "MAT-001", topics: ["库存", "盘点"], searchableText: "张明：库存盘点。\n\n李华：差异复核。" });
    const b = material({ materialId: "MAT-002", docId: "doc-2", topics: [], searchableText: "" });
    expect(groupMaterialsBy([a, b], "material")).toHaveLength(1);
    const topics = groupMaterialsBy([a, b], "topic");
    expect(topics.map((group) => group.title)).toContain("库存");
    expect(topics.map((group) => group.title)).toContain(UNTAGGED_TOPIC);
    const speakers = groupMaterialsBy([a, b], "speaker");
    expect(speakers.map((group) => group.key)).toEqual(expect.arrayContaining(["张明", "李华", UNKNOWN_SPEAKER]));
    expect(speakers.find((group) => group.key === "张明")!.count).toBe(1);
  });
});


describe("material parse state filter", () => {
  it("matches the four parse states from parseMaterialMeta", () => {
    const failed = material({ materialId: "MAT-001", parseStatus: "解析失败" });
    const parsing = material({ materialId: "MAT-002", parseStatus: "解析中", parseProgress: 40 });
    const importing = material({ materialId: "MAT-003", parseStatus: "导入中", parseProgress: 20 });
    const ready = material({ materialId: "MAT-004", parseStatus: "已解析" });
    const all = [failed, parsing, importing, ready];
    expect(all.filter((item) => materialMatchesStatus(item, "failed")).map((item) => item.materialId)).toEqual(["MAT-001"]);
    expect(all.filter((item) => materialMatchesStatus(item, "parsing")).map((item) => item.materialId)).toEqual(["MAT-002"]);
    expect(all.filter((item) => materialMatchesStatus(item, "importing")).map((item) => item.materialId)).toEqual(["MAT-003"]);
    expect(all.filter((item) => materialMatchesStatus(item, "ready")).map((item) => item.materialId)).toEqual(["MAT-004"]);
    expect(all.filter((item) => materialMatchesStatus(item, "all"))).toHaveLength(4);
  });
});
