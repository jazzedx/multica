// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { GatePrecheckItemView, GatePrecheckReportView } from "../p3/model";
import type { InlineGateRecord } from "./inline-artifact-model";
import {
  artifactGateCards,
  artifactGateCode,
  artifactGateItemsFromPrecheck,
  artifactHeaderTitle,
  artifactSignatureState,
  artifactVersionLabel,
  findArtifactSectionIndex,
  locateTargetForItem,
  splitArtifactDocSections,
} from "./docs-artifact-panel-model";

function item(over: Partial<GatePrecheckItemView>): GatePrecheckItemView {
  return {
    id: "gate_3-item",
    key: "item",
    checklist: "检查项",
    category: "acceptance",
    status: "missing",
    detail: "",
    evidence: [],
    requiresConfirmation: false,
    question: "",
    options: [],
    selectedOptionId: "",
    selectedOptionLabel: "",
    ...over,
  };
}

function report(over: Partial<GatePrecheckReportView> = {}): GatePrecheckReportView {
  return {
    available: true,
    degraded: false,
    reason: "",
    retryable: false,
    gateId: "gate_3",
    gateTitle: "PRD 确认",
    requirementType: "标准",
    conclusion: "blocked",
    passed: 1,
    missing: 1,
    risks: 0,
    disputed: 0,
    items: [],
    signoffItems: [],
    evidence: [],
    ...over,
  };
}

const DOC = [
  "# 智能体任务工作区 PRD",
  "",
  "1. 背景",
  "现状以长文为主。",
  "",
  "2. 目标与范围",
  "方案对比以表格呈现。",
  "",
  "4. 风险与假设",
  "4.1 窄屏溢出。",
  "",
  "### 4.3 风险等级与应对",
  "此字段未填写。",
].join("\n");

describe("VTX-340 artifact panel model", () => {
  it("splits the doc into addressable sections and finds a § target", () => {
    const sections = splitArtifactDocSections(DOC);
    expect(sections.map((section) => section.key)).toEqual([
      "",
      "1",
      "2",
      "4",
      "4.3",
    ]);
    expect(sections[1]).toMatchObject({ heading: "1. 背景", level: 2 });
    expect(sections[1]?.lines.join("")).toContain("现状以长文为主。");

    expect(locateTargetForItem(item({ checklist: "风险等级", detail: "§4.3 风险等级待补全" }))).toBe("4.3");
    expect(locateTargetForItem(item({ checklist: "4.3 风险等级与应对", detail: "缺风险等级" }))).toBe("4.3");
    expect(locateTargetForItem(item({ checklist: "范围是否包含移动端", detail: "待确认" }))).toBeNull();

    expect(findArtifactSectionIndex(sections, "4.3")).toBe(4);
    // A parent target resolves to its first nested section.
    expect(findArtifactSectionIndex(sections, "4")).toBe(3);
    expect(findArtifactSectionIndex(sections, "9.9")).toBe(-1);
  });

  it("maps precheck exceptions into 待补全 / 待确认 rows and ignores passes", () => {
    const precheck = report({
      items: [
        item({ id: "pass", status: "pass" }),
        item({
          id: "risk-level",
          checklist: "风险等级与应对",
          status: "missing",
          detail: "§4.3 缺风险等级与应对措施",
        }),
      ],
      signoffItems: [
        item({
          id: "mobile-scope",
          checklist: "范围是否包含移动端窄屏？",
          detail: "PRD 只写了 1440 桌面端",
          status: "disputed",
          requiresConfirmation: true,
        }),
      ],
    });
    const rows = artifactGateItemsFromPrecheck(precheck);
    expect(rows.map((row) => [row.id, row.kind, row.target])).toEqual([
      ["risk-level", "supplement", "4.3"],
      ["mobile-scope", "confirm", null],
    ]);

    // A degraded report contributes no items (never fabricates them).
    expect(artifactGateItemsFromPrecheck({ ...precheck, degraded: true })).toEqual([]);
    expect(artifactGateItemsFromPrecheck(null)).toEqual([]);
  });

  it("derives G2→G5 cards with passed/pending/locked states and human-only signing", () => {
    const record: InlineGateRecord = {
      gateId: "gate_2",
      approvedAt: "2026-12-23T10:20:00Z",
      signer: "徐海波",
      result: "已通过",
    };
    const precheck = report({
      items: [
        item({
          id: "risk-level",
          checklist: "风险等级与应对",
          status: "missing",
          detail: "§4.3 缺风险等级与应对措施",
        }),
        item({
          id: "mobile-scope",
          checklist: "范围是否包含移动端窄屏？",
          status: "disputed",
          requiresConfirmation: true,
        }),
      ],
    });
    const cards = artifactGateCards({
      approvedGates: ["gate_2"],
      records: { gate_2: record },
      precheck,
    });
    expect(cards.map((card) => [card.code, card.state])).toEqual([
      ["G2", "passed"],
      ["G3", "pending"],
      ["G4", "locked"],
      ["G5", "locked"],
    ]);
    expect(cards[0]?.record?.signer).toBe("徐海波");
    // G3 has an unresolved 待补全 item, so signing stays disabled.
    expect(cards[1]?.canSign).toBe(false);
    // G4 is locked by G3.
    expect(cards[2]?.lockedBy).toBe("gate_3");
    expect(cards[2]?.canSign).toBe(false);
    expect(artifactGateCode("gate_5")).toBe("G5");

    const withoutSupplement = artifactGateCards({
      approvedGates: ["gate_2"],
      records: {},
      precheck: report({
        conclusion: "attention",
        missing: 0,
        items: [
          item({
            id: "mobile-scope",
            status: "pass",
            requiresConfirmation: true,
            selectedOptionId: "ack",
            selectedOptionLabel: "已核对",
          }),
        ],
      }),
    });
    expect(withoutSupplement[1]?.canSign).toBe(true);

    const allApproved = artifactGateCards({
      approvedGates: ["gate_2", "gate_3", "gate_4", "gate_5"],
      records: {},
      precheck: null,
    });
    expect(allApproved.every((card) => card.state === "passed")).toBe(true);
    expect(allApproved.every((card) => !card.canSign)).toBe(true);
  });

  it("keeps confirm items blocked until the server reports a selection", () => {
    const precheck = report({
      conclusion: "blocked",
      items: [
        item({
          id: "gate_3-scope",
          checklist: "范围是否包含移动端窄屏？",
          question: "范围是否包含移动端窄屏？",
          options: [
            { id: "opt-mobile", label: "包含移动端" },
            { id: "opt-desktop", label: "仅桌面端" },
          ],
          status: "missing",
          requiresConfirmation: true,
        }),
      ],
    });
    const rows = artifactGateItemsFromPrecheck(precheck);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "confirm",
      title: "范围是否包含移动端窄屏？",
      resolved: false,
      selectedOptionId: "",
    });
    expect(rows[0]?.options.map((option) => option.label)).toEqual(["包含移动端", "仅桌面端"]);
    expect(
      artifactGateCards({ approvedGates: ["gate_2"], records: {}, precheck })[1]?.canSign,
    ).toBe(false);

    const resolvedPrecheck = report({
      conclusion: "attention",
      missing: 0,
      items: [
        item({
          id: "gate_3-scope",
          checklist: "范围是否包含移动端窄屏？",
          question: "范围是否包含移动端窄屏？",
          options: [
            { id: "opt-mobile", label: "包含移动端" },
            { id: "opt-desktop", label: "仅桌面端" },
          ],
          status: "pass",
          requiresConfirmation: true,
          selectedOptionId: "opt-mobile",
          selectedOptionLabel: "包含移动端",
        }),
      ],
    });
    const resolvedRows = artifactGateItemsFromPrecheck(resolvedPrecheck);
    expect(resolvedRows[0]).toMatchObject({
      kind: "confirm",
      resolved: true,
      selectedOptionId: "opt-mobile",
      selectedOptionLabel: "包含移动端",
    });
    expect(
      artifactGateCards({ approvedGates: ["gate_2"], records: {}, precheck: resolvedPrecheck })[1]
        ?.canSign,
    ).toBe(true);
  });

  it("treats a legacy precheck item without options as an acknowledgement, not a fake choice", () => {
    const legacy = {
      id: "gate_3-legacy",
      key: "scope",
      checklist: "范围是否包含移动端窄屏？",
      category: "acceptance",
      status: "disputed",
      detail: "PRD 只写了 1440 桌面端",
      evidence: [],
      requiresConfirmation: true,
    } as unknown as GatePrecheckItemView;
    const rows = artifactGateItemsFromPrecheck(report({ items: [legacy] }));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "gate_3-legacy",
      kind: "confirm",
      title: "范围是否包含移动端窄屏？",
      options: [],
      selectedOptionId: "",
      selectedOptionLabel: "",
      resolved: false,
    });
  });

  it("labels the header status and version", () => {
    expect(artifactSignatureState(["gate_2"])).toBe("awaiting");
    expect(artifactSignatureState(["gate_2", "gate_3", "gate_4", "gate_5"])).toBe("signed");
    expect(artifactVersionLabel(3)).toBe("v3");
    expect(artifactHeaderTitle("PRD", "跨端消息已读同步")).toBe("PRD · 跨端消息已读同步");
    expect(artifactHeaderTitle("PRD", "  ")).toBe("PRD");
  });
});
