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
  materialBodyWriteDecision,
  materialSpeakerSummary,
  resolveMaterialParagraphs,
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


describe("resolved paragraph evidence metadata", () => {
  it("inherits material source and collected time, and builds default positions", () => {
    const item = material({
      source: "客户现场",
      collectedAt: "2026-12-20",
      searchableText: "§2.1 差异复核\n\n张明（采购主管）：库存盘点每月一次。\n\n李华：差异复核。",
    });
    const resolved = resolveMaterialParagraphs(item);
    expect(resolved).toHaveLength(2);
    expect(resolved[0]).toMatchObject({
      anchor: "p-01",
      index: 1,
      source: "客户现场",
      collectedAt: "2026-12-20",
      speaker: "张明",
      role: "采购主管",
      speakerLabel: "张明（采购主管）",
      position: "第 1 段 · §2.1",
    });
    expect(resolved[1]).toMatchObject({
      anchor: "p-02",
      index: 2,
      speaker: "李华",
      speakerLabel: "李华",
      position: "第 2 段 · §2.1",
    });
  });

  it("lets paragraph metadata override source, time, speaker, role and position", () => {
    const item = material({
      source: "材料级来源",
      collectedAt: "2026-12-20",
      searchableText: "张明：库存盘点每月一次。\n\n李华：差异复核。",
      paragraphMeta: [
        {
          anchor: "P-01",
          source: "客户现场访谈",
          collectedAt: "2026-12-19 14:00",
          speaker: "王磊",
          role: "仓库主管",
          position: "第 8 段 · §2.1",
        },
        { anchor: "p-01", source: "重复锚点应被忽略" },
      ],
    });
    const resolved = resolveMaterialParagraphs(item);
    expect(resolved[0]).toMatchObject({
      anchor: "p-01",
      source: "客户现场访谈",
      collectedAt: "2026-12-19 14:00",
      speaker: "王磊",
      role: "仓库主管",
      speakerLabel: "王磊（仓库主管）",
      position: "第 8 段 · §2.1",
    });
    expect(resolved[0]?.meta?.source).toBe("客户现场访谈");
    expect(resolved[1]).toMatchObject({
      source: "材料级来源",
      collectedAt: "2026-12-20",
      speaker: "李华",
      position: "第 2 段",
    });
  });

  it("leaves unknown speakers out of resolved speaker labels", () => {
    const resolved = resolveMaterialParagraphs(
      material({ searchableText: "没有前缀的段落。\n\n访谈人：提问。", speaker: "" }),
    );
    expect(resolved[0]?.speakerLabel).toBe("");
    expect(resolved[1]?.speakerLabel).toBe("访谈人");
  });

  it("summarizes the material speaker with role from paragraph metadata or paragraphs", () => {
    expect(materialSpeakerSummary(material({ speaker: "" }))).toBeNull();
    expect(
      materialSpeakerSummary(
        material({
          speaker: "王磊",
          searchableText: "王磊：盘点。",
          paragraphMeta: [{ anchor: "p-01", speaker: "王磊", role: "仓库主管" }],
        }),
      ),
    ).toEqual({ speaker: "王磊", role: "仓库主管" });
    expect(
      materialSpeakerSummary(
        material({ speaker: "张明", searchableText: "张明（采购主管）：盘点。" }),
      ),
    ).toEqual({ speaker: "张明", role: "采购主管" });
    expect(
      materialSpeakerSummary(material({ speaker: "赵六", searchableText: "张明：盘点。" })),
    ).toEqual({ speaker: "赵六", role: "" });
  });

  it("guards material body writes: rename allowed, editBody denied, supplement once on failure", () => {
    const failed = material({ docId: "doc-1", parseStatus: "解析失败" });
    expect(materialBodyWriteDecision(failed, "rename")).toEqual({ allowed: true });
    expect(materialBodyWriteDecision(failed, "editBody")).toEqual({
      allowed: false,
      denial: "original_readonly",
    });
    expect(materialBodyWriteDecision(failed, "supplement")).toEqual({ allowed: true });
    expect(
      materialBodyWriteDecision(material({ docId: null, parseStatus: "解析失败" }), "supplement"),
    ).toEqual({ allowed: false, denial: "missing_doc" });
    expect(
      materialBodyWriteDecision(material({ parseStatus: "已解析" }), "supplement"),
    ).toEqual({ allowed: false, denial: "not_failed" });
    expect(
      materialBodyWriteDecision(
        material({ parseStatus: "解析失败", parseMethod: "补录" }),
        "supplement",
      ),
    ).toEqual({ allowed: false, denial: "already_supplemented" });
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
