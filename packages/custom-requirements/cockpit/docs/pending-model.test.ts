// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { WorkbenchRequirement } from "../workbench-model";
import type { DocsCatalog, DocsKnowledgeEntry } from "./model";
import {
  buildInlinePendingDecisions,
  buildPendingDecisions,
  deriveGateWaitingSince,
  filterPendingDecisions,
  pendingBatchPolicy,
  pendingDecisionCounts,
  pendingFilterCounts,
  pendingWaitInfo,
  suggestGateNextStep,
} from "./pending-model";
import type { GateQueueItem } from "./queue-model";

function entry(overrides: Partial<DocsKnowledgeEntry> & { id: string }): DocsKnowledgeEntry {
  return {
    title: "条目",
    content: "内容",
    condition: "",
    action: "",
    exception: "",
    flowSteps: "",
    flowException: "",
    constraintCategory: "",
    constraintImpact: "",
    source: "素材：M-001",
    relatedRequirements: [],
    status: "待确认",
    sourceDocIds: [],
    sourceMaterialIds: [],
    line: 1,
    issues: [],
    ...overrides,
  };
}

function folder(id: string, title: string) {
  return { id, title, parentId: "folder-project", exists: true };
}

function docSummary(id: string, title: string, revision = 1) {
  return { id, title, revision, folderId: "folder-knowledge" };
}

function catalog(overrides: Partial<DocsCatalog> = {}): DocsCatalog {
  return {
    projectId: "p1",
    projectName: "项目一",
    rootFolderTitle: "项目知识库",
    exists: true,
    tree: {
      rootFolder: { id: "folder-root", title: "项目知识库", parentId: null, exists: true },
      projectFolder: { id: "folder-project", title: "项目一", parentId: "folder-root", exists: true },
      folders: {
        materials: folder("folder-materials", "01 原始素材"),
        knowledge: folder("folder-knowledge", "02 业务知识"),
        stages: folder("folder-stages", "03 阶段文档"),
        archive: folder("folder-archive", "04 复盘归档"),
      },
      indexDoc: { id: "doc-index", title: "索引", revision: 1, folderId: "folder-project" },
    },
    materials: [],
    knowledge: [
      {
        key: "biz",
        title: "业务规则",
        prefix: "BR",
        documents: [docSummary("doc-br", "业务规则")],
        entries: [
          entry({
            id: "BR-005",
            title: "超期 30 天禁用",
            source: "素材：M-001",
            relatedRequirements: ["REQ-0241"],
          }),
        ],
      },
      {
        key: "oq",
        title: "待确认问题",
        prefix: "OQ",
        documents: [docSummary("doc-oq", "待确认问题")],
        entries: [
          entry({
            id: "OQ-001",
            title: "支付方式？",
            content: "待业务确认",
            source: "需求：REQ-0241",
            relatedRequirements: ["REQ-0241"],
          }),
          entry({
            id: "OQ-002",
            title: "另一需求的问题",
            content: "待确认",
            source: "需求：REQ-999",
            relatedRequirements: ["REQ-999"],
          }),
        ],
      },
    ],
    stageDocs: [
      {
        docId: "doc-prd",
        docTitle: "REQ-0241 PRD",
        revision: 2,
        category: "PRD",
        project: "项目一",
        relatedRequirements: ["REQ-0241"],
        versionNote: "v2",
        sourceKnowledgeIds: ["BR-005"],
        issues: [],
      },
      {
        docId: "doc-ued",
        docTitle: "REQ-0241 UED",
        revision: 1,
        category: "UED",
        project: "项目一",
        relatedRequirements: ["REQ-0241"],
        versionNote: "v1",
        sourceKnowledgeIds: [],
        issues: [],
      },
    ],
    archiveDocs: [],
    validationIssues: [],
    ...overrides,
  };
}

function requirement(overrides: Partial<WorkbenchRequirement> & { id: string }): WorkbenchRequirement {
  return {
    title: "跨端消息已读同步",
    group: "human",
    statusKey: "gate_2",
    status: "需求调研",
    priority: "必达",
    specStatus: "draft",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    issueId: `issue-${overrides.id}`,
    requirementType: "标准",
    startPhase: "调研",
    projectId: "p1",
    href: "/acme",
    ...overrides,
  };
}

describe("MULT-185 pending decision model", () => {
  it("projects gate, pending knowledge and unresolved OQ cards from real data with counts", () => {
    const rows = [requirement({ id: "REQ-0241" })];
    const gateTodos: GateQueueItem[] = [
      {
        id: "REQ-0241",
        title: "跨端消息已读同步",
        status: "需求调研",
        gate: "gate_3",
        gateShortLabel: "G3",
        gateTitle: "G3 PRD 确认",
      },
    ];
    const decisions = buildPendingDecisions({
      catalog: catalog(),
      requirements: rows,
      gateTodos,
      pendingKnowledge: [catalog().knowledge[0]!.entries[0]!],
      unresolvedOq: [catalog().knowledge[1]!.entries[0]!],
    });

    expect(decisions.map((item) => item.kind)).toEqual(["gate", "knowledge", "oq"]);
    expect(pendingDecisionCounts(decisions)).toEqual({
      total: 3,
      gate: 1,
      knowledge: 1,
      oq: 1,
    });

    const gate = decisions[0]!;
    expect(gate.kind).toBe("gate");
    if (gate.kind === "gate") {
      expect(gate.gateId).toBe("gate_3");
      expect(gate.relatedDoc?.docId).toBe("doc-prd");
      expect(gate.suggestion).toContain("G3");
      expect(gate.risks).toHaveLength(2);
      expect(gate.jump?.label).toContain("PRD");
      expect(gate.jump?.ref.docId).toBe("doc-prd");
    }

    const knowledge = decisions[1]!;
    expect(knowledge.kind).toBe("knowledge");
    if (knowledge.kind === "knowledge") {
      expect(knowledge.entry.id).toBe("BR-005");
      expect(knowledge.categoryKey).toBe("biz");
      expect(knowledge.suggestion).toContain("素材：M-001");
      expect(knowledge.suggestion).toContain("REQ-0241");
      expect(knowledge.jump?.ref.docId).toBe("doc-prd");
    }

    const oq = decisions[2]!;
    expect(oq.kind).toBe("oq");
    if (oq.kind === "oq") {
      expect(oq.entry.id).toBe("OQ-001");
      expect(oq.relatedRequirementId).toBe("REQ-0241");
      expect(oq.suggestion).toContain("OQ-001");
      expect(oq.suggestion).toContain("REQ-0241");
      expect(oq.jump?.ref.docId).toBe("doc-ued");
    }
  });

  it("hides jump targets when no real stage doc is linked", () => {
    const decisions = buildPendingDecisions({
      catalog: catalog({ stageDocs: [] }),
      requirements: [],
      gateTodos: [],
      pendingKnowledge: [
        entry({ id: "BR-009", title: "无关联规则", relatedRequirements: [] }),
      ],
      unresolvedOq: [entry({ id: "OQ-009", title: "孤立问题", relatedRequirements: [] })],
    });
    expect(decisions).toHaveLength(2);
    expect(decisions.every((item) => item.jump === null)).toBe(true);
    expect(decisions[0]!.suggestion).toContain("素材：M-001");
    expect(decisions[1]!.suggestion).toContain("延期");
  });

  it("filters dismissed cards and scopes inline cards to the active requirement/artifact", () => {
    const cat = catalog();
    const rows = [requirement({ id: "REQ-0241" })];
    const decisions = buildPendingDecisions({
      catalog: cat,
      requirements: rows,
      gateTodos: [],
      pendingKnowledge: [cat.knowledge[0]!.entries[0]!],
      unresolvedOq: [entry({ id: "OQ-002", title: "另一需求的问题", relatedRequirements: ["REQ-999"] })],
      dismissed: new Set(["knowledge:BR-005"]),
    });
    expect(decisions.map((item) => item.key)).toEqual(["oq:OQ-002"]);

    const inline = buildInlinePendingDecisions({
      catalog: cat,
      requirements: rows,
      requirementId: "REQ-0241",
      sourceKnowledgeIds: ["BR-005"],
    });
    expect(inline.map((item) => item.key)).toEqual(["knowledge:BR-005", "oq:OQ-001"]);

    const other = buildInlinePendingDecisions({
      catalog: cat,
      requirements: rows,
      requirementId: "REQ-999",
    });
    expect(other.map((item) => item.key)).toEqual(["oq:OQ-002"]);
  });

  it("derives G3 suggestion from real soft risk count and gate 2 from requirement title", () => {
    expect(
      suggestGateNextStep({
        gateId: "gate_2",
        requirementTitle: "已读同步",
        risks: [],
        relatedDoc: null,
      }),
    ).toContain("已读同步");
    expect(
      suggestGateNextStep({
        gateId: "gate_3",
        requirementTitle: "已读同步",
        risks: ["风险一", "风险二"],
        relatedDoc: null,
      }),
    ).toContain("2 项软风险");
  });
});

describe("MULT-189 pending compact model, filters and batch protection", () => {
  const NOW = Date.parse("2026-12-20T12:00:00Z");

  it("derives wait duration buckets from real timestamps and returns null without one", () => {
    expect(pendingWaitInfo(null, NOW)).toBeNull();
    expect(pendingWaitInfo("not-a-date", NOW)).toBeNull();
    expect(pendingWaitInfo("2026-12-20T11:40:00Z", NOW)).toEqual({
      bucket: "under1h",
      minutes: 20,
    });
    expect(pendingWaitInfo("2026-12-20T10:30:00Z", NOW)).toEqual({
      bucket: "1to24h",
      minutes: 90,
    });
    expect(pendingWaitInfo("2026-12-18T12:00:00Z", NOW)).toEqual({
      bucket: "over24h",
      minutes: 2880,
    });
  });

  it("derives gate waiting start from the previous real gate approval comment", () => {
    const comments = [
      {
        content: "/note\n<!-- pipeline:gate gate=gate_2 -->",
        created_at: "2026-12-18T00:00:00Z",
      },
      {
        content: "/note\n<!-- pipeline:gate gate=gate_2 -->",
        created_at: "2026-12-17T00:00:00Z",
      },
      { content: "普通评论", created_at: "2026-12-19T00:00:00Z" },
    ];
    expect(deriveGateWaitingSince("gate_3", comments)).toBe("2026-12-18T00:00:00Z");
    expect(deriveGateWaitingSince("gate_2", comments)).toBeNull();
    expect(deriveGateWaitingSince("gate_4", comments)).toBeNull();
    expect(deriveGateWaitingSince("gate_3", [])).toBeNull();
  });

  it("filters by kind and wait bucket with counts derived from the same decisions", () => {
    const cat = catalog();
    const decisions = buildPendingDecisions({
      catalog: cat,
      requirements: [requirement({ id: "REQ-0241" })],
      gateTodos: [
        {
          id: "REQ-0241",
          title: "跨端消息已读同步",
          status: "需求调研",
          gate: "gate_3",
          gateShortLabel: "G3",
          gateTitle: "G3 PRD 确认",
        },
      ],
      pendingKnowledge: [cat.knowledge[0]!.entries[0]!],
      unresolvedOq: [cat.knowledge[1]!.entries[0]!],
      now: NOW,
      gateWaitingSince: { "REQ-0241": "2026-12-18T12:00:00Z" },
      knowledgeWaitingSince: { "BR-005": "2026-12-20T11:40:00Z" },
    });

    expect(decisions.map((item) => item.wait?.bucket ?? null)).toEqual([
      "over24h",
      "under1h",
      null,
    ]);
    expect(decisions[0]?.wait?.minutes).toBe(2880);
    expect(decisions[2]?.wait).toBeNull();
    expect(decisions[2]?.waitingSince).toBeNull();

    const allCounts = pendingFilterCounts(decisions, { kind: "all", wait: "all" });
    expect(allCounts.kinds).toEqual({ all: 3, gate: 1, knowledge: 1, oq: 1 });
    expect(allCounts.waits).toEqual({ all: 3, under1h: 1, "1to24h": 0, over24h: 1 });

    const knowledgeOnly = filterPendingDecisions(decisions, {
      kind: "knowledge",
      wait: "all",
    });
    expect(knowledgeOnly.map((item) => item.key)).toEqual(["knowledge:BR-005"]);

    const over24 = filterPendingDecisions(decisions, { kind: "all", wait: "over24h" });
    expect(over24.map((item) => item.key)).toEqual(["gate:REQ-0241:gate_3"]);

    const over24Counts = pendingFilterCounts(decisions, { kind: "all", wait: "over24h" });
    expect(over24Counts.kinds).toEqual({ all: 1, gate: 1, knowledge: 0, oq: 0 });
    expect(over24Counts.waits.over24h).toBe(1);

    const knowledgeOver24 = filterPendingDecisions(decisions, {
      kind: "knowledge",
      wait: "over24h",
    });
    expect(knowledgeOver24).toEqual([]);
    expect(
      filterPendingDecisions(decisions, { kind: "oq", wait: "under1h" }),
    ).toEqual([]);
  });

  it("marks high-risk gates and knowledge/OQ as non-batchable while keeping gate protection", () => {
    const cat = catalog();
    const decisions = buildPendingDecisions({
      catalog: cat,
      requirements: [requirement({ id: "REQ-0241" })],
      gateTodos: [
        {
          id: "REQ-0241",
          title: "跨端消息已读同步",
          status: "需求调研",
          gate: "gate_3",
          gateShortLabel: "G3",
          gateTitle: "G3 PRD 确认",
        },
      ],
      pendingKnowledge: [cat.knowledge[0]!.entries[0]!],
      unresolvedOq: [cat.knowledge[1]!.entries[0]!],
      now: NOW,
      precheckProblems: { "gate:REQ-0241:gate_3": ["PRD 缺少验收标准"] },
    });
    const [gate, knowledge, oq] = decisions;
    expect(gate?.kind).toBe("gate");
    if (gate?.kind === "gate") {
      expect(gate.highRisk).toBe(true);
      expect(gate.highRiskReason).toContain("预检未通过");
    }
    expect(pendingBatchPolicy(gate!)).toMatchObject({ batchable: false, highRisk: true });
    expect(pendingBatchPolicy(gate!).reason).toContain("高风险门禁禁止批量通过");
    expect(pendingBatchPolicy(knowledge!)).toMatchObject({ batchable: false, highRisk: false });
    expect(pendingBatchPolicy(knowledge!).reason).toContain("调研工作台");
    expect(pendingBatchPolicy(oq!)).toMatchObject({ batchable: false, highRisk: false });
    expect(pendingBatchPolicy(oq!).reason).toContain("逐条");

    const normalGate = buildPendingDecisions({
      catalog: cat,
      requirements: [requirement({ id: "REQ-0241", statusKey: "station_1" })],
      gateTodos: [
        {
          id: "REQ-0241",
          title: "跨端消息已读同步",
          status: "需求调研",
          gate: "gate_2",
          gateShortLabel: "G2",
          gateTitle: "G2 范围确认",
        },
      ],
      pendingKnowledge: [],
      unresolvedOq: [],
      now: NOW,
    })[0]!;
    expect(normalGate.kind).toBe("gate");
    if (normalGate.kind === "gate") {
      expect(normalGate.highRisk).toBe(false);
    }
    expect(pendingBatchPolicy(normalGate)).toMatchObject({ batchable: false, highRisk: false });
  });

  it("marks full-review gates high risk even without precheck failures or soft risks", () => {
    const cat = catalog({ stageDocs: [] });
    const gate = buildPendingDecisions({
      catalog: cat,
      requirements: [requirement({ id: "REQ-0241" })],
      gateTodos: [
        {
          id: "REQ-0241",
          title: "跨端消息已读同步",
          status: "需求调研",
          gate: "gate_4",
          gateShortLabel: "G4",
          gateTitle: "G4 设计确认",
        },
      ],
      pendingKnowledge: [],
      unresolvedOq: [],
      now: NOW,
    })[0]!;
    expect(gate.kind).toBe("gate");
    if (gate.kind === "gate") {
      expect(gate.risks).toEqual([]);
      expect(gate.highRisk).toBe(true);
      expect(gate.highRiskReason).toContain("完整审阅");
    }
  });
});
