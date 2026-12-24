// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DOCS_DEFAULT_SCENARIO_ID,
  DOCS_SCENARIOS,
  DOCS_SCENARIO_IDS,
  buildScenarioAssistantRequest,
  docsScenarioStorageKey,
  docsSessionScenarioStorageKey,
  findDocsScenario,
  readSessionDocsScenario,
  readStoredDocsScenario,
  resolveDocsScenario,
  resolveScenarioAgent,
  scenarioAgentStorageKey,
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
    for (const scenario of DOCS_SCENARIOS) {
      expect(scenario.starter.trim().length).toBeGreaterThan(0);
      expect(scenario.defaultAgentName).toBe("Mika");
      expect(scenario.artifact.trim().length).toBeGreaterThan(0);
    }
    expect(DOCS_DEFAULT_SCENARIO_ID).toBe("prd");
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
      intent: "research",
    });
    expect(findDocsScenario("split").capability.kind).toBe("requirement_analysis");
    expect(resolveDocsScenario("unknown").id).toBe("prd");
    expect(resolveDocsScenario(null).id).toBe("prd");
  });

  it("builds existing workbench assistant request bodies and forwards an explicit agentId", () => {
    const body = buildScenarioAssistantRequest({
      scenarioId: "prd",
      projectId: "p1",
      message: " 写一份 PRD ",
      agentId: SPLIT_ID,
      contextRefs: ["M-001"],
    });
    expect(body).toEqual({
      projectId: "p1",
      stageId: "docs.spec",
      intent: "spec_draft",
      draftKind: "prd",
      message: "写一份 PRD\n已挂载上下文：M-001",
      agentId: SPLIT_ID,
    });
    const noAgent = buildScenarioAssistantRequest({
      scenarioId: "meeting",
      projectId: "p1",
      message: "整理纪要",
      agentId: null,
    });
    expect(noAgent.agentId).toBeUndefined();
    expect(noAgent.stageId).toBe("research.meeting");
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

  it("keeps a scenario binding per session so older threads do not change scenario", () => {
    expect(docsSessionScenarioStorageKey("ws-1", "p1")).not.toBe(
      docsSessionScenarioStorageKey("ws-1", "p2"),
    );
    writeSessionDocsScenario("ws-1", "p1", "s1", "meeting");
    writeSessionDocsScenario("ws-1", "p1", "s2", "split");
    expect(readSessionDocsScenario("ws-1", "p1", "s1")).toBe("meeting");
    expect(readSessionDocsScenario("ws-1", "p1", "s2")).toBe("split");
    expect(readSessionDocsScenario("ws-1", "p1", "s3")).toBeNull();
    expect(readSessionDocsScenario("ws-1", "p2", "s1")).toBeNull();
    expect(readSessionDocsScenario("ws-2", "p1", "s1")).toBeNull();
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
