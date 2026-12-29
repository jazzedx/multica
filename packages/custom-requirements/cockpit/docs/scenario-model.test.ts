// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DOCS_DEFAULT_SCENARIO_ID,
  DOCS_OTHER_CATEGORY,
  DOCS_OTHER_CATEGORY_ID,
  DOCS_SCENARIOS,
  DOCS_SCENARIO_IDS,
  buildScenarioAssistantRequest,
  docsScenarioComposerHint,
  docsScenarioComposerPlaceholder,
  docsScenarioStorageKey,
  docsSessionScenarioStorageKey,
  docsSessionCategoryLabel,
  findDocsScenario,
  isBlankDocsConversation,
  isDocsScenarioId,
  isDocsSessionCategoryId,
  parseScenarioAssistantReply,
  readStoredDocsScenario,
  readSessionDocsScenario,
  readSessionDocsScenarioBinding,
  resolveDocsSessionCategory,
  resolveScenarioAgent,
  scenarioAgentStorageKey,
  scenarioNewSessionAgentId,
  writeSessionDocsScenario,
  writeStoredDocsScenario,
} from "./scenario-model";
import type { AssistantAgentsConfig, StoredAssistantSelection } from "../assistant-picker-model";
import { assistantStorageKey } from "../assistant-picker-model";

const MIKA_ID = "11111111-1111-1111-1111-111111111111";
const SPLIT_ID = "22222222-2222-2222-2222-222222222222";
const OFFLINE_ID = "33333333-3333-3333-3333-333333333333";

function config(): AssistantAgentsConfig {
  return {
    defaultAgentKey: "mika",
    defaultAgentId: MIKA_ID,
    defaultAgentName: "Mika",
    defaultAvailable: true,
    defaultReason: null,
    defaultRetryable: false,
    assistants: [],
    agents: [
      {
        id: MIKA_ID,
        name: "Mika",
        description: null,
        runtimeStatus: "online",
        available: true,
        reason: null,
      },
      {
        id: SPLIT_ID,
        name: "需求拆分助手",
        description: "把 PRD 拆成 Feature / Story",
        runtimeStatus: "online",
        available: true,
        reason: null,
      },
      {
        id: OFFLINE_ID,
        name: "离线助手",
        description: null,
        runtimeStatus: "offline",
        available: false,
        reason: "助手智能体运行时离线",
      },
    ],
  };
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  window.localStorage.clear();
});

describe("VTX-339 docs scenarios", () => {
  it("defines the five scenarios in design order with name, description, starter, default agent and artifact", () => {
    expect(DOCS_SCENARIO_IDS).toEqual(["prd", "spec", "research", "meeting", "split"]);
    expect(DOCS_SCENARIOS.map((item) => item.label)).toEqual([
      "写需求文档",
      "写规格与契约",
      "调研整理",
      "会议纪要",
      "需求拆分建议",
    ]);
    expect(DOCS_SCENARIOS.map((item) => item.description)).toEqual([
      "PRD、验收标准、范围确认",
      "接口契约、字段、数据模型",
      "调研纪要、结论与待确认项",
      "纪要、结论、待办与负责人",
      "Feature / Story 拆分与拆分依据",
    ]);
    expect(DOCS_SCENARIOS.map((item) => item.starter)).toEqual([
      "把「智能体任务工作区可视化」的客户反馈整理成 PRD，重点写方案对比和工作过程可视化。",
      "为方案对比与工作过程可视化补一份接口契约和数据模型。",
      "把最近一周的客户反馈和竞品调研整理成调研纪要。",
      "把今天的方案评审会整理成纪要和待办。",
      "把 PRD 拆成 Feature 和 Story，按最小可交付切片排序。",
    ]);
    for (const scenario of DOCS_SCENARIOS) {
      expect(scenario.starter.trim().length).toBeGreaterThan(0);
      expect(scenario.defaultAgentName).toBe("Mika");
      expect(scenario.artifact.trim().length).toBeGreaterThan(0);
    }
    expect(DOCS_DEFAULT_SCENARIO_ID).toBe("prd");
    expect(DOCS_SCENARIOS.map((item) => item.artifactStorage)).toEqual([
      "stage-doc",
      "session-transcript",
      "session-transcript",
      "session-transcript",
      "stage-doc",
    ]);
  });

  it("selects the scenario composer placeholder and hint from the scenario and turn state", () => {
    expect(
      docsScenarioComposerPlaceholder({
        scenarioId: "prd",
        hasMessages: false,
        running: false,
        agentName: "Mika",
      }),
    ).toBe("描述你要写的文档，或从上面的场景开始…");
    expect(
      docsScenarioComposerPlaceholder({
        scenarioId: "prd",
        hasMessages: true,
        running: false,
        agentName: "Mika",
      }),
    ).toBe("继续补充要求，例如：只做桌面端…");
    expect(
      docsScenarioComposerPlaceholder({
        scenarioId: "split",
        hasMessages: true,
        running: false,
        agentName: "Mika",
      }),
    ).toBe("补充拆分口径，例如：每个 Story 不超过 3 天…");
    expect(
      docsScenarioComposerPlaceholder({
        scenarioId: "meeting",
        hasMessages: true,
        running: true,
        agentName: "需求拆分助手",
      }),
    ).toBe("补充要求，或等 需求拆分助手 写完…");

    expect(
      docsScenarioComposerPlaceholder({
        scenarioId: "prd",
        hasMessages: true,
        running: true,
        agentName: "Mika",
        otherSession: true,
      }),
    ).toBe("当前会话来自其他入口，请先选择文档场景后再发送");

    expect(docsScenarioComposerHint({ running: false, agentName: "Mika" })).toBe(
      "Enter 发送 · Shift+Enter 换行",
    );
    expect(docsScenarioComposerHint({ running: true, agentName: "Mika" })).toBe(
      "Mika 回复中，可随时停止",
    );
  });

  it("maps every scenario onto an existing workbench assistant kind, stage and intent (no new endpoint)", () => {
    const knownKinds = new Set([
      "research_question",
      "knowledge_drafts",
      "gap_scan",
      "requirement_analysis",
      "workshop_assistant",
      "architecture_assistant",
      "research_report",
      "research_meeting",
    ]);
    for (const scenario of DOCS_SCENARIOS) {
      expect(knownKinds.has(scenario.capability.kind)).toBe(true);
      expect(scenario.capability.stageId).toMatch(/^(docs|research)\./);
      expect(scenario.capability.intent.length).toBeGreaterThan(0);
    }
    expect(findDocsScenario("meeting").capability).toEqual({
      kind: "research_meeting",
      stageId: "research.meeting",
      intent: "question",
      scope: "project",
    });
    expect(findDocsScenario("split").capability).toMatchObject({
      kind: "requirement_analysis",
      stageId: "docs.analysis",
      intent: "question",
      scope: "requirement",
    });
    expect(findDocsScenario("split").capability.directive).toContain("splitSuggestions");
  });

  it("builds existing workbench assistant request bodies and forwards an explicit agentId", () => {
    const body = buildScenarioAssistantRequest({
      scenarioId: "prd",
      projectId: "p1",
      requirementId: "REQ-0241",
      issueId: "issue-1",
      message: " 写一份 PRD ",
      agentId: SPLIT_ID,
      contextRefs: ["M-001"],
    });
    expect(body).toEqual({
      projectId: "p1",
      issueId: "issue-1",
      requirementId: "REQ-0241",
      stageId: "docs.spec",
      intent: "spec_draft",
      draftKind: "prd",
      message: "引用来源：M-001\n写一份 PRD",
      userMessage: "写一份 PRD",
      agentId: SPLIT_ID,
    });
    const noAgent = buildScenarioAssistantRequest({
      scenarioId: "meeting",
      projectId: "p1",
      message: "整理纪要",
      agentId: null,
    });
    expect(noAgent.agentId).toBeUndefined();
    expect(noAgent).toEqual({
      projectId: "p1",
      stageId: "research.meeting",
      intent: "question",
      message: "整理纪要",
      userMessage: "整理纪要",
    });
  });

  it("routes every scenario to a different existing capability body", () => {
    const base = {
      projectId: "p1",
      requirementId: "REQ-0241",
      issueId: "issue-1",
      message: "同一句话",
      agentId: null,
    };
    const bodies = Object.fromEntries(
      DOCS_SCENARIO_IDS.map((scenarioId) => [
        scenarioId,
        buildScenarioAssistantRequest({ ...base, scenarioId }),
      ]),
    );
    expect(bodies.prd).toMatchObject({
      stageId: "docs.spec",
      intent: "spec_draft",
      draftKind: "prd",
      issueId: "issue-1",
      requirementId: "REQ-0241",
    });
    expect(bodies.spec).toMatchObject({ stageId: "docs.spec", intent: "question" });
    expect(bodies.research).toMatchObject({ stageId: "research.report", intent: "question" });
    expect(bodies.meeting).toMatchObject({ stageId: "research.meeting", intent: "question" });
    expect(bodies.split).toMatchObject({
      stageId: "docs.analysis",
      intent: "question",
      issueId: "issue-1",
      requirementId: "REQ-0241",
    });
    expect(String(bodies.split!.message)).toContain("同一句话");
    expect(String(bodies.split!.message)).toContain("splitSuggestions");
    expect(bodies.prd).not.toEqual(bodies.split);
    const distinct = new Set(
      DOCS_SCENARIO_IDS.map((id) => `${bodies[id]!.stageId}|${bodies[id]!.intent}|${bodies[id]!.draftKind ?? ""}`),
    );
    expect(distinct.size).toBe(DOCS_SCENARIO_IDS.length);
  });

  it("falls back to a project-scoped docs question when the PRD scenario has no requirement", () => {
    const body = buildScenarioAssistantRequest({
      scenarioId: "prd",
      projectId: "p1",
      requirementId: null,
      issueId: null,
      message: "写一份 PRD",
    });
    expect(body).toEqual({
      projectId: "p1",
      stageId: "docs.spec",
      intent: "question",
      message: "写一份 PRD",
      userMessage: "写一份 PRD",
    });
    expect(body.draftKind).toBeUndefined();
  });

  it("parses project replies, spec draft bodies and unavailable reasons", () => {
    expect(parseScenarioAssistantReply({ available: true, reply: "  回复 " })).toEqual({
      available: true,
      text: "回复",
    });
    expect(parseScenarioAssistantReply({ available: true, body: "PRD 正文" })).toEqual({
      available: true,
      text: "PRD 正文",
    });
    expect(parseScenarioAssistantReply({ available: false, reason: "助手智能体运行时离线" })).toEqual({
      available: false,
      reason: "助手智能体运行时离线",
    });
    expect(parseScenarioAssistantReply({ available: true })).toEqual({
      available: false,
      reason: "助手返回的内容无法识别",
    });
    expect(parseScenarioAssistantReply(null).available).toBe(false);
  });

  it("isolates the persisted scenario per workspace, project and requirement", () => {
    const a = docsScenarioStorageKey("ws-1", "p1", "REQ-1");
    const b = docsScenarioStorageKey("ws-1", "p1", "REQ-2");
    const c = docsScenarioStorageKey("ws-1", "p2", "REQ-1");
    const d = docsScenarioStorageKey("ws-2", "p1", "REQ-1");
    expect(new Set([a, b, c, d]).size).toBe(4);

    writeStoredDocsScenario(a, "spec");
    expect(readStoredDocsScenario(a)).toBe("spec");
    expect(readStoredDocsScenario(b)).toBeNull();
    expect(readStoredDocsScenario(c)).toBeNull();
    expect(readStoredDocsScenario(d)).toBeNull();

    window.localStorage.setItem(a, "not-a-scenario");
    expect(readStoredDocsScenario(a)).toBeNull();
  });

  it("treats a conversation as blank only without an active session and without history", () => {
    expect(isBlankDocsConversation({ activeSessionId: null, hasMessages: false })).toBe(true);
    expect(isBlankDocsConversation({ activeSessionId: "s-1", hasMessages: false })).toBe(false);
    expect(isBlankDocsConversation({ activeSessionId: null, hasMessages: true })).toBe(false);
    expect(isBlankDocsConversation({ activeSessionId: "s-1", hasMessages: true })).toBe(false);
  });

  it("persists the agent selection per workspace + scenario (+ project/requirement)", () => {
    const prd = scenarioAgentStorageKey({
      wsId: "ws-1",
      projectId: "p1",
      requirementId: "REQ-1",
      scenarioId: "prd",
    });
    const split = scenarioAgentStorageKey({
      wsId: "ws-1",
      projectId: "p1",
      requirementId: "REQ-1",
      scenarioId: "split",
    });
    const otherProject = scenarioAgentStorageKey({
      wsId: "ws-1",
      projectId: "p2",
      requirementId: "REQ-1",
      scenarioId: "prd",
    });
    const otherRequirement = scenarioAgentStorageKey({
      wsId: "ws-1",
      projectId: "p1",
      requirementId: "REQ-2",
      scenarioId: "prd",
    });
    expect(new Set([prd, split, otherProject, otherRequirement]).size).toBe(4);
    expect(prd).toBe(
      assistantStorageKey("ws-1", "p1:REQ-1", "docs_scenario:prd"),
    );
  });

  it("resolves Mika by default and greys out unavailable selections with a reason", () => {
    const fallback = resolveScenarioAgent({
      config: null,
      selected: null,
      scenarioId: "prd",
    });
    expect(fallback.choice.name).toBe("Mika");
    expect(fallback.choice.available).toBe(true);
    expect(fallback.explicitAgentId).toBeNull();

    const selected = (id: string, name: string): StoredAssistantSelection => ({ id, name });
    const available = resolveScenarioAgent({
      config: config(),
      selected: selected(SPLIT_ID, "需求拆分助手"),
      scenarioId: "split",
    });
    expect(available.choice.available).toBe(true);
    expect(available.explicitAgentId).toBe(SPLIT_ID);

    const offline = resolveScenarioAgent({
      config: config(),
      selected: selected(OFFLINE_ID, "离线助手"),
      scenarioId: "prd",
    });
    expect(offline.choice.available).toBe(false);
    expect(offline.choice.reason).toBe("助手智能体运行时离线");
    expect(offline.choice.retryable).toBe(true);

    const missing = resolveScenarioAgent({
      config: config(),
      selected: selected("gone", "已删除助手"),
      scenarioId: "prd",
    });
    expect(missing.choice.available).toBe(false);
    expect(missing.choice.reason).toContain("已停用、删除");

    const failed = resolveScenarioAgent({
      config: null,
      selected: null,
      scenarioId: "prd",
      loadFailed: true,
    });
    expect(failed.choice.available).toBe(false);
    expect(failed.choice.reason).toBe("智能体列表加载失败");
  });
});

describe("VTX-339 shared chat session linkage", () => {
  const config = {
    defaultAgentKey: "mika",
    defaultAgentId: "11111111-1111-1111-1111-111111111111",
    defaultAgentName: "Mika",
    defaultAvailable: true,
    defaultReason: null,
    defaultRetryable: false,
    assistants: [
      {
        kind: "requirement_analysis",
        agentId: "22222222-2222-2222-2222-222222222222",
        agentName: "需求拆分助手",
        source: "configured" as const,
        available: true,
        reason: null,
        retryable: false,
      },
    ],
    agents: [
      {
        id: "11111111-1111-1111-1111-111111111111",
        name: "Mika",
        description: null,
        runtimeStatus: "online",
        available: true,
        reason: null,
        retryable: false,
        systemKey: "mika",
      },
    ],
  };

  it("carries chatSessionId on every scenario request body", () => {
    const body = buildScenarioAssistantRequest({
      scenarioId: "spec",
      projectId: "p1",
      message: "问题",
      chatSessionId: "33333333-3333-3333-3333-333333333333",
    });
    expect(body.chatSessionId).toBe("33333333-3333-3333-3333-333333333333");
    expect(body.stageId).toBe("docs.spec");
  });

  it("binds a scenario to a shared chat session and restores it", () => {
    expect(readSessionDocsScenario("ws-1", "p1", "s-1")).toBeNull();
    expect(readSessionDocsScenarioBinding("ws-1", "p1", "s-1")).toBeNull();
    writeSessionDocsScenario("ws-1", "p1", "s-1", "meeting");
    expect(readSessionDocsScenario("ws-1", "p1", "s-1")).toBe("meeting");
    expect(readSessionDocsScenarioBinding("ws-1", "p1", "s-1")).toEqual({
      scenarioId: "meeting",
      sinceMessageId: null,
    });
    expect(readSessionDocsScenario("ws-1", "p2", "s-1")).toBeNull();
  });

  it("reads legacy plain scenario values and persists the sinceMessageId anchor", () => {
    const key = "multica:docs:scenario:v1:session:ws-1:p1:s-legacy";
    window.localStorage.setItem(key, "research");
    expect(readSessionDocsScenarioBinding("ws-1", "p1", "s-legacy")).toEqual({
      scenarioId: "research",
      sinceMessageId: null,
    });

    // Switching scenario writes the new anchor.
    writeSessionDocsScenario("ws-1", "p1", "s-legacy", "spec", "msg-9");
    expect(readSessionDocsScenarioBinding("ws-1", "p1", "s-legacy")).toEqual({
      scenarioId: "spec",
      sinceMessageId: "msg-9",
    });

    // Writing the same scenario again keeps the existing anchor.
    writeSessionDocsScenario("ws-1", "p1", "s-legacy", "spec", "msg-99");
    expect(readSessionDocsScenarioBinding("ws-1", "p1", "s-legacy")).toEqual({
      scenarioId: "spec",
      sinceMessageId: "msg-9",
    });
    expect(readSessionDocsScenario("ws-1", "p1", "s-legacy")).toBe("spec");

    // Invalid payloads are ignored.
    window.localStorage.setItem(key, JSON.stringify({ scenarioId: "nope", sinceMessageId: "m" }));
    expect(readSessionDocsScenarioBinding("ws-1", "p1", "s-legacy")).toBeNull();
    window.localStorage.setItem(key, "not-json");
    expect(readSessionDocsScenarioBinding("ws-1", "p1", "s-legacy")).toBeNull();
  });

  it("picks the concrete agent a new shared session is created with", () => {
    expect(
      scenarioNewSessionAgentId({
        config: config as never,
        scenarioId: "split",
        explicitAgentId: null,
      }),
    ).toBe("22222222-2222-2222-2222-222222222222");
    expect(
      scenarioNewSessionAgentId({
        config: config as never,
        scenarioId: "spec",
        explicitAgentId: null,
      }),
    ).toBe("11111111-1111-1111-1111-111111111111");
    expect(
      scenarioNewSessionAgentId({
        config: config as never,
        scenarioId: "spec",
        explicitAgentId: "44444444-4444-4444-4444-444444444444",
      }),
    ).toBe("44444444-4444-4444-4444-444444444444");
  });
});

describe("MULT-291 其他分类与归属判定", () => {
  it("keeps 其他 as a read-only category outside the five writing scenarios", () => {
    expect(DOCS_OTHER_CATEGORY_ID).toBe("other");
    expect(DOCS_OTHER_CATEGORY).toEqual({ id: "other", label: "其他", writable: false });
    expect(isDocsScenarioId("other")).toBe(false);
    expect(isDocsSessionCategoryId("other")).toBe(true);
    for (const id of DOCS_SCENARIO_IDS) {
      expect(isDocsSessionCategoryId(id)).toBe(true);
    }
    expect(isDocsSessionCategoryId("unknown")).toBe(false);
    expect(isDocsSessionCategoryId(null)).toBe(false);
    expect(DOCS_SCENARIOS.map((item) => item.id)).not.toContain("other");
  });

  it("resolves a bound session to its writing scenario and an unbound or invalid one to 其他", () => {
    for (const id of DOCS_SCENARIO_IDS) {
      writeSessionDocsScenario("ws-1", "p1", `s-${id}`, id);
      expect(resolveDocsSessionCategory("ws-1", "p1", `s-${id}`)).toBe(id);
      expect(docsSessionCategoryLabel(id)).toBe(findDocsScenario(id).label);
    }
    expect(docsSessionCategoryLabel("other")).toBe("其他");

    // No binding, other project/workspace, empty and corrupted values all fall back to 其他.
    expect(resolveDocsSessionCategory("ws-1", "p1", "s-none")).toBe("other");
    expect(resolveDocsSessionCategory("ws-1", "p2", "s-prd")).toBe("other");
    expect(resolveDocsSessionCategory("ws-2", "p1", "s-prd")).toBe("other");

    const key = docsSessionScenarioStorageKey("ws-1", "p1", "s-invalid");
    for (const raw of ["", "other", "unknown", "not-json", JSON.stringify({ scenarioId: "other" })]) {
      window.localStorage.setItem(key, raw);
      expect(readSessionDocsScenario("ws-1", "p1", "s-invalid")).toBeNull();
      expect(resolveDocsSessionCategory("ws-1", "p1", "s-invalid")).toBe("other");
    }
  });

  it("reads legacy plain values and JSON bindings into the owning writing scenario", () => {
    const key = docsSessionScenarioStorageKey("ws-1", "p1", "s-legacy");
    window.localStorage.setItem(key, "research");
    expect(resolveDocsSessionCategory("ws-1", "p1", "s-legacy")).toBe("research");

    window.localStorage.setItem(
      key,
      JSON.stringify({ scenarioId: "meeting", sinceMessageId: "m1" }),
    );
    expect(resolveDocsSessionCategory("ws-1", "p1", "s-legacy")).toBe("meeting");
  });
});
