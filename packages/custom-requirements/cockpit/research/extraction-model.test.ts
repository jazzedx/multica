// @vitest-environment node

import { describe, expect, it } from "vitest";
import { RESEARCH_COPY } from "./copy";
import {
  EXTRACTION_AUTO_RETRY_DELAYS_MS,
  EXTRACTION_MAX_AUTO_RETRIES,
  EXTRACTION_MAX_REASON_LENGTH,
  EXTRACTION_MAX_RECORDS,
  MATERIAL_EXTRACTION_STORAGE_PREFIX,
  classifyExtractionFailure,
  clearExtractionRecord,
  dueAutoRetryMaterialIds,
  emptyExtractionStore,
  manualHintFor,
  materialRefinementState,
  nextAutoRetryAt,
  parseExtractionStore,
  reconcileInterruptedExtractions,
  recordExtractionFailure,
  recordExtractionStart,
  recordExtractionSuccess,
  researchExtractionStorageKey,
  serializeExtractionStore,
  summarizeMaterialRefinement,
  type ExtractionStore,
} from "./extraction-model";
import type { KnowledgeBaseMaterial, ProjectKnowledgeBase } from "./model";

function material(overrides: Partial<KnowledgeBaseMaterial> = {}): KnowledgeBaseMaterial {
  return {
    docId: "doc-mat-1",
    docTitle: "MAT-001 访谈",
    revision: 1,
    materialId: "MAT-001",
    name: "访谈",
    materialType: "访谈纪要",
    source: "",
    collectedAt: "",
    relatedRequirements: [],
    status: "待处理",
    sourceDocIds: [],
    searchableText: "客户希望支持导出。",
    attachments: [],
    issues: [],
    extracted: null,
    extractedEntryIds: [],
    parseStatus: "已解析",
    parseProgress: 100,
    parseError: "",
    parseMethod: "自动",
    parseUpdatedAt: "",
    topics: [],
    speaker: "",
    originalSource: "导入",
    ...overrides,
  };
}

const CATALOG = { materials: [], knowledge: [] } as unknown as ProjectKnowledgeBase;
const T0 = new Date("2026-12-26T02:00:00.000Z");

function at(ms: number): Date {
  return new Date(T0.getTime() + ms);
}

function failedRecord(
  store: ExtractionStore,
  materialId: string,
  options: { retryable?: boolean; reason?: string; now?: Date; delaysMs?: readonly number[] } = {},
): ExtractionStore {
  return recordExtractionFailure(store, {
    materialId,
    reason: options.reason ?? "助手暂时不可用",
    retryable: options.retryable ?? true,
    now: options.now ?? T0,
    delaysMs: options.delaysMs,
  });
}

describe("extraction store persistence", () => {
  it("isolates storage keys per workspace and project", () => {
    expect(researchExtractionStorageKey("ws-1", "p1")).toBe(
      `${MATERIAL_EXTRACTION_STORAGE_PREFIX}:ws-1:p1`,
    );
    expect(researchExtractionStorageKey(" ws-1 ", " p1 ")).toBe(
      researchExtractionStorageKey("ws-1", "p1"),
    );
    expect(researchExtractionStorageKey("ws-1", "p1")).not.toBe(
      researchExtractionStorageKey("ws-2", "p1"),
    );
    expect(researchExtractionStorageKey("ws-1", "p1")).not.toBe(
      researchExtractionStorageKey("ws-1", "p2"),
    );
  });

  it("round-trips a store through serialize and parse", () => {
    const store = failedRecord(
      recordExtractionStart(emptyExtractionStore(), "MAT-001", { now: T0, trigger: "manual" }),
      "MAT-001",
    );
    const parsed = parseExtractionStore(serializeExtractionStore(store));
    expect(parsed).toEqual(store);
  });

  it("falls back to an empty store for invalid JSON, unknown versions and non-objects", () => {
    expect(parseExtractionStore(null)).toEqual(emptyExtractionStore());
    expect(parseExtractionStore("not json")).toEqual(emptyExtractionStore());
    expect(parseExtractionStore("[]")).toEqual(emptyExtractionStore());
    expect(parseExtractionStore(JSON.stringify({ version: 2, materials: {} }))).toEqual(
      emptyExtractionStore(),
    );
    expect(parseExtractionStore(JSON.stringify({ version: 1, materials: [] }))).toEqual(
      emptyExtractionStore(),
    );
  });

  it("drops malformed records and material ids that are not MAT-NNN", () => {
    const raw = JSON.stringify({
      version: 1,
      materials: {
        "MAT-001": {
          materialId: "MAT-001",
          phase: "failed",
          retryable: true,
          reason: "助手暂时不可用",
          autoRetries: 0,
          nextRetryAt: "2026-12-26T02:00:05.000Z",
          startedAt: "2026-12-26T02:00:00.000Z",
          updatedAt: "2026-12-26T02:00:00.000Z",
        },
        BAD: {
          materialId: "not-a-material",
          phase: "failed",
          retryable: true,
          reason: "x",
          autoRetries: 0,
          nextRetryAt: null,
          startedAt: "2026-12-26T02:00:00.000Z",
          updatedAt: "2026-12-26T02:00:00.000Z",
        },
        "MAT-002": {
          materialId: "MAT-002",
          phase: "weird",
          retryable: true,
          reason: "x",
          autoRetries: 0,
          nextRetryAt: null,
          startedAt: "2026-12-26T02:00:00.000Z",
          updatedAt: "2026-12-26T02:00:00.000Z",
        },
        "MAT-003": {
          materialId: "MAT-003",
          phase: "failed",
          retryable: true,
          reason: "x",
          autoRetries: 99,
          nextRetryAt: null,
          startedAt: "2026-12-26T02:00:00.000Z",
          updatedAt: "2026-12-26T02:00:00.000Z",
        },
        "MAT-004": {
          materialId: "MAT-004",
          phase: "failed",
          retryable: true,
          reason: "x",
          autoRetries: 0,
          nextRetryAt: null,
          startedAt: "bad-date",
          updatedAt: "2026-12-26T02:00:00.000Z",
        },
      },
    });
    const parsed = parseExtractionStore(raw);
    expect(Object.keys(parsed.materials)).toEqual(["MAT-001"]);
  });

  it("truncates long reasons and keeps at most the most recently updated 100 records", () => {
    const materials: Record<string, Record<string, unknown>> = {};
    for (let index = 1; index <= EXTRACTION_MAX_RECORDS + 5; index += 1) {
      const id = `MAT-${String(index).padStart(3, "0")}`;
      materials[id] = {
        materialId: id,
        phase: "failed",
        retryable: false,
        reason: "长".repeat(EXTRACTION_MAX_REASON_LENGTH + 50),
        autoRetries: 0,
        nextRetryAt: null,
        startedAt: T0.toISOString(),
        updatedAt: at(index * 1000).toISOString(),
      };
    }
    const parsed = parseExtractionStore(JSON.stringify({ version: 1, materials }));
    expect(Object.keys(parsed.materials)).toHaveLength(EXTRACTION_MAX_RECORDS);
    expect(parsed.materials["MAT-001"]).toBeUndefined();
    expect(parsed.materials["MAT-006"]).toBeDefined();
    expect(Array.from(parsed.materials["MAT-006"]!.reason)).toHaveLength(
      EXTRACTION_MAX_REASON_LENGTH,
    );
  });

  it("evicts the oldest record when a new state would exceed the record cap", () => {
    let store = emptyExtractionStore();
    for (let index = 1; index <= EXTRACTION_MAX_RECORDS; index += 1) {
      store = failedRecord(store, `MAT-${String(index).padStart(3, "0")}`, {
        retryable: false,
        now: at(index * 1000),
      });
    }
    store = failedRecord(store, "MAT-999", { retryable: false, now: at(999_000) });
    expect(Object.keys(store.materials)).toHaveLength(EXTRACTION_MAX_RECORDS);
    expect(store.materials["MAT-001"]).toBeUndefined();
    expect(store.materials["MAT-999"]).toBeDefined();
  });
});

describe("classifyExtractionFailure", () => {
  it("classifies canceled requests without persisting a failure", () => {
    expect(classifyExtractionFailure({ canceled: true, reason: "Aborted" })).toEqual({
      kind: "canceled",
    });
  });

  it("classifies retryable and manual failures from every source", () => {
    const cases = [
      {
        name: "client timeout",
        input: { timedOut: true, reason: "" },
        expected: { failureClass: "retryable", retryable: true, reason: RESEARCH_COPY.materialExtractTimeout },
      },
      {
        name: "retryable transport error",
        input: { transport: { retryable: true }, reason: "网络连接中断" },
        expected: { failureClass: "retryable", retryable: true, reason: "网络连接中断" },
      },
      {
        name: "server_error transport error",
        input: { transport: { retryable: false }, reason: "HTTP 500" },
        expected: { failureClass: "manual", retryable: false, reason: "HTTP 500" },
      },
      {
        name: "server retryable true",
        input: { retryable: true, reason: "助手智能体响应超时" },
        expected: { failureClass: "retryable", retryable: true, reason: "助手智能体响应超时" },
      },
      {
        name: "server retryable false",
        input: { retryable: false, reason: "服务端未配置模型，助手不可用" },
        expected: { failureClass: "manual", retryable: false, reason: "服务端未配置模型，助手不可用" },
      },
      {
        name: "legacy reply falling back to a retryable reason text",
        input: { reason: "助手暂时不可用" },
        expected: { failureClass: "retryable", retryable: true, reason: "助手暂时不可用" },
      },
      {
        name: "legacy reply falling back to a submit timeout text",
        input: { reason: "助手提交超时，请稍后重试" },
        expected: { failureClass: "retryable", retryable: true, reason: "助手提交超时，请稍后重试" },
      },
      {
        name: "legacy reply falling back to manual",
        input: { reason: "助手返回的内容无法解析" },
        expected: { failureClass: "manual", retryable: false, reason: "助手返回的内容无法解析" },
      },
    ] as const;
    for (const item of cases) {
      expect(classifyExtractionFailure(item.input as never), item.name).toEqual({
        kind: "failed",
        ...item.expected,
      });
    }
  });

  it("maps manual reasons to actionable hints", () => {
    const hints = RESEARCH_COPY.materialExtractManualHints;
    expect(manualHintFor("服务端未配置模型，助手不可用")).toBe(hints.modelUnconfigured);
    expect(manualHintFor("助手智能体未配置，助手不可用")).toBe(hints.assistantUnconfigured);
    expect(manualHintFor("助手智能体不存在或已删除")).toBe(hints.assistantUnconfigured);
    expect(manualHintFor("助手返回的内容无法解析")).toBe(hints.badOutput);
    expect(manualHintFor("附件超出直接解析上限，请拆分或补录正文后重试")).toBe(hints.attachment);
    expect(manualHintFor("其他未知错误")).toBe(hints.generic);
  });
});

describe("extraction state transitions and auto-retry backoff", () => {
  it("schedules 5s, 15s and 45s retries and stops after the third auto retry", () => {
    expect(EXTRACTION_AUTO_RETRY_DELAYS_MS).toEqual([5_000, 15_000, 45_000]);
    expect(EXTRACTION_MAX_AUTO_RETRIES).toBe(3);

    let store = recordExtractionStart(emptyExtractionStore(), "MAT-002", {
      now: T0,
      trigger: "auto_after_deliver",
    });
    expect(store.materials["MAT-002"]).toMatchObject({
      phase: "extracting",
      retryable: true,
      autoRetries: 0,
      nextRetryAt: null,
    });

    // initial attempt fails -> auto retry #1 in 5s
    store = failedRecord(store, "MAT-002", { now: at(1_000) });
    expect(store.materials["MAT-002"]).toMatchObject({
      phase: "failed",
      autoRetries: 0,
      nextRetryAt: at(6_000).toISOString(),
    });
    expect(dueAutoRetryMaterialIds(store, at(5_999))).toEqual([]);
    expect(dueAutoRetryMaterialIds(store, at(6_000))).toEqual(["MAT-002"]);

    // auto retry #1 starts (autoRetries 1) and fails -> next in 15s
    store = recordExtractionStart(store, "MAT-002", { now: at(6_000), trigger: "auto_retry" });
    expect(store.materials["MAT-002"]?.autoRetries).toBe(1);
    store = failedRecord(store, "MAT-002", { now: at(7_000) });
    expect(store.materials["MAT-002"]?.nextRetryAt).toBe(at(22_000).toISOString());

    // auto retry #2 -> next in 45s
    store = recordExtractionStart(store, "MAT-002", { now: at(22_000), trigger: "auto_retry" });
    expect(store.materials["MAT-002"]?.autoRetries).toBe(2);
    store = failedRecord(store, "MAT-002", { now: at(23_000) });
    expect(store.materials["MAT-002"]?.nextRetryAt).toBe(at(68_000).toISOString());

    // auto retry #3 -> budget exhausted, no further auto retry
    store = recordExtractionStart(store, "MAT-002", { now: at(68_000), trigger: "auto_retry" });
    expect(store.materials["MAT-002"]?.autoRetries).toBe(3);
    store = failedRecord(store, "MAT-002", { now: at(69_000) });
    expect(store.materials["MAT-002"]).toMatchObject({
      phase: "failed",
      retryable: true,
      autoRetries: 3,
      nextRetryAt: null,
    });
    expect(dueAutoRetryMaterialIds(store, at(1_000_000))).toEqual([]);
    expect(nextAutoRetryAt(store)).toBeNull();
  });

  it("never schedules an auto retry for manual failures", () => {
    const store = failedRecord(emptyExtractionStore(), "MAT-001", {
      retryable: false,
      reason: "服务端未配置模型，助手不可用",
    });
    expect(store.materials["MAT-001"]).toMatchObject({
      phase: "failed",
      retryable: false,
      nextRetryAt: null,
    });
    expect(dueAutoRetryMaterialIds(store, at(1_000_000))).toEqual([]);
    expect(nextAutoRetryAt(store)).toBeNull();
  });

  it("honours an injected empty delay list by keeping only the manual retry entry", () => {
    const store = failedRecord(emptyExtractionStore(), "MAT-001", {
      retryable: true,
      delaysMs: [],
    });
    expect(store.materials["MAT-001"]?.nextRetryAt).toBeNull();
  });

  it("resets the auto-retry budget on manual retry and clears the record on success", () => {
    let store = failedRecord(emptyExtractionStore(), "MAT-001", { now: at(1_000) });
    store = recordExtractionStart(store, "MAT-001", { now: at(6_000), trigger: "auto_retry" });
    store = failedRecord(store, "MAT-001", { now: at(7_000) });
    expect(store.materials["MAT-001"]?.autoRetries).toBe(1);

    store = recordExtractionStart(store, "MAT-001", { now: at(8_000), trigger: "manual" });
    expect(store.materials["MAT-001"]).toMatchObject({
      phase: "extracting",
      autoRetries: 0,
      startedAt: at(8_000).toISOString(),
    });
    store = recordExtractionSuccess(store, "MAT-001");
    expect(store.materials["MAT-001"]).toBeUndefined();

    const cleared = clearExtractionRecord(
      failedRecord(emptyExtractionStore(), "MAT-003"),
      "MAT-003",
    );
    expect(cleared).toEqual(emptyExtractionStore());
  });

  it("reconciles interrupted extracting records into retryable failures within the budget", () => {
    let store = recordExtractionStart(emptyExtractionStore(), "MAT-001", {
      now: T0,
      trigger: "auto_after_deliver",
    });
    store = recordExtractionStart(store, "MAT-002", { now: T0, trigger: "auto_retry" });
    const reconciled = reconcileInterruptedExtractions(store, at(1_000));
    expect(reconciled.materials["MAT-001"]).toMatchObject({
      phase: "failed",
      retryable: true,
      reason: RESEARCH_COPY.materialExtractInterrupted,
      autoRetries: 0,
      nextRetryAt: at(6_000).toISOString(),
      updatedAt: at(1_000).toISOString(),
    });
    expect(reconciled.materials["MAT-002"]).toMatchObject({
      phase: "failed",
      autoRetries: 1,
      nextRetryAt: at(16_000).toISOString(),
    });

    const exhausted = recordExtractionStart(emptyExtractionStore(), "MAT-003", {
      now: T0,
      trigger: "auto_retry",
    });
    const exhaustedRecord = {
      ...exhausted.materials["MAT-003"]!,
      autoRetries: EXTRACTION_MAX_AUTO_RETRIES,
    };
    const reconciledExhausted = reconcileInterruptedExtractions(
      { version: 1, materials: { "MAT-003": exhaustedRecord } },
      at(1_000),
    );
    expect(reconciledExhausted.materials["MAT-003"]).toMatchObject({
      phase: "failed",
      autoRetries: EXTRACTION_MAX_AUTO_RETRIES,
      nextRetryAt: null,
    });
  });

  it("returns due material ids in due order and the earliest next retry timestamp", () => {
    let store = failedRecord(emptyExtractionStore(), "MAT-002", { now: T0 });
    store = failedRecord(store, "MAT-001", { now: at(2_000) });
    expect(nextAutoRetryAt(store)).toBe(at(5_000).toISOString());
    expect(dueAutoRetryMaterialIds(store, at(4_999))).toEqual([]);
    expect(dueAutoRetryMaterialIds(store, at(7_000))).toEqual(["MAT-002", "MAT-001"]);
  });
});

describe("materialRefinementState and summarizeMaterialRefinement", () => {
  it("applies the precedence order parsing > parse_failed > extracting > failed > draft > extracted > not_extractable > unextracted", () => {
    const extracting = recordExtractionStart(emptyExtractionStore(), "MAT-001", {
      now: T0,
      trigger: "manual",
    });
    const failed = failedRecord(emptyExtractionStore(), "MAT-001", { retryable: true });
    const manual = failedRecord(emptyExtractionStore(), "MAT-001", { retryable: false });

    expect(
      materialRefinementState(material({ parseStatus: "解析中", parseProgress: 40 }), {
        catalog: CATALOG,
        extraction: failed,
      }),
    ).toEqual({ kind: "parsing", status: "解析中", progress: 40 });

    expect(
      materialRefinementState(material({ parseStatus: "解析失败", parseError: "读取失败" }), {
        catalog: CATALOG,
        extraction: failed,
      }),
    ).toEqual({ kind: "parse_failed", error: "读取失败" });

    expect(
      materialRefinementState(material(), { catalog: CATALOG, extraction: extracting }),
    ).toEqual({ kind: "extracting", autoRetry: false });

    expect(
      materialRefinementState(material(), { catalog: CATALOG, extraction: failed }),
    ).toMatchObject({
      kind: "extraction_failed",
      failureClass: "retryable",
      retryable: true,
      autoRetries: 0,
      maxAutoRetries: EXTRACTION_MAX_AUTO_RETRIES,
      nextRetryAt: at(5_000).toISOString(),
    });

    expect(
      materialRefinementState(material(), { catalog: CATALOG, extraction: manual }),
    ).toMatchObject({
      kind: "extraction_failed",
      failureClass: "manual",
      retryable: false,
      nextRetryAt: null,
    });

    expect(
      materialRefinementState(material(), {
        catalog: CATALOG,
        extraction: emptyExtractionStore(),
        pendingDraftCount: 2,
      }),
    ).toEqual({ kind: "draft_pending", count: 2 });

    expect(
      materialRefinementState(material({ extracted: true }), {
        catalog: CATALOG,
        extraction: emptyExtractionStore(),
      }),
    ).toEqual({ kind: "extracted" });

    expect(
      materialRefinementState(material({ searchableText: "", attachments: [] }), {
        catalog: CATALOG,
        extraction: emptyExtractionStore(),
      }),
    ).toEqual({ kind: "not_extractable" });

    expect(
      materialRefinementState(material(), { catalog: CATALOG, extraction: emptyExtractionStore() }),
    ).toEqual({ kind: "unextracted" });
  });

  it("summarizes each material into exactly one partition and satisfies the invariants", () => {
    const materials = [
      material({ materialId: "MAT-001", extracted: true }),
      material({ materialId: "MAT-002" }),
      material({ materialId: "MAT-003", extracted: true }),
      material({ materialId: "MAT-004" }),
      material({ materialId: "MAT-005" }),
      material({ materialId: "MAT-006", searchableText: "" }),
      material({ materialId: "MAT-007", parseStatus: "解析失败", parseError: "x" }),
      material({ materialId: "MAT-008", parseStatus: "解析中", parseProgress: 10 }),
      material({ materialId: "MAT-009", parseStatus: "导入中", parseProgress: 5 }),
      material({ materialId: "MAT-010" }),
    ];
    let extraction = emptyExtractionStore();
    extraction = recordExtractionStart(extraction, "MAT-002", { now: T0, trigger: "manual" });
    extraction = recordExtractionStart(extraction, "MAT-003", { now: T0, trigger: "manual" });
    extraction = failedRecord(extraction, "MAT-003", { retryable: true });
    extraction = failedRecord(extraction, "MAT-004", { retryable: false });
    const pendingDraftCounts = new Map<string, number>([["MAT-005", 3]]);

    const summary = summarizeMaterialRefinement(materials, {
      catalog: CATALOG,
      extraction,
      pendingDraftCounts,
    });
    expect(summary).toEqual({
      readyCount: 7,
      extractedCount: 1,
      draftPendingCount: 1,
      extractingCount: 1,
      failedRetryableCount: 1,
      failedManualCount: 1,
      unextractedReadyCount: 1,
      notExtractableCount: 1,
      parseFailedCount: 1,
      parsingCount: 2,
    });
    expect(summary.readyCount).toBe(
      summary.extractedCount +
        summary.draftPendingCount +
        summary.extractingCount +
        summary.failedRetryableCount +
        summary.failedManualCount +
        summary.unextractedReadyCount +
        summary.notExtractableCount,
    );
    expect(summary.readyCount + summary.parseFailedCount + summary.parsingCount).toBe(
      materials.length,
    );
  });

  it("does not count parse failures as extraction failures", () => {
    const summary = summarizeMaterialRefinement(
      [material({ materialId: "MAT-001", parseStatus: "解析失败", parseError: "x" })],
      {
        catalog: CATALOG,
        extraction: failedRecord(emptyExtractionStore(), "MAT-001", { retryable: true }),
      },
    );
    expect(summary.failedRetryableCount).toBe(0);
    expect(summary.failedManualCount).toBe(0);
    expect(summary.parseFailedCount).toBe(1);
  });
});
