import { describe, expect, it } from "vitest";
import type { IssueProperty } from "@multica/core/types";
import type { WorkbenchRequirement } from "../workbench-model";
import type { ResearchStageDoc } from "./model";
import {
  SPEC_TEMPLATES,
  buildSpecCardModel,
  buildSpecHandoffParams,
  buildSpecScopeOptions,
  formatSpecUpdatedAt,
  specTemplate,
} from "./spec-handoff-model";

const STATE_PROPERTY: IssueProperty = {
  id: "prop-state",
  workspace_id: "ws-1",
  name: "需求状态",
  type: "select",
  config: {
    options: [
      { id: "opt-confirmed", name: "已确认", color: "" },
      { id: "opt-scheduled", name: "已排期", color: "" },
      { id: "opt-pending", name: "待确认", color: "" },
      { id: "opt-candidate", name: "候选", color: "" },
      { id: "opt-rejected", name: "已拒绝", color: "" },
      { id: "opt-done", name: "已实现", color: "" },
    ],
  },
  position: 1,
  archived: false,
  created_at: "",
  updated_at: "",
};
const CONFIRMER_PROPERTY: IssueProperty = {
  id: "prop-confirmer",
  workspace_id: "ws-1",
  name: "确认人",
  type: "select",
  config: { options: [{ id: "opt-customer", name: "客户", color: "" }] },
  position: 2,
  archived: false,
  created_at: "",
  updated_at: "",
};

function requirement(
  id: string,
  state: string,
  overrides: Partial<WorkbenchRequirement> = {},
): WorkbenchRequirement {
  return {
    id,
    issueId: `issue-${id}`,
    projectId: "p1",
    title: `需求 ${id}`,
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "期望",
    specStatus: "clarifying",
    openQuestions: 0,
    slices: { done: 0, total: 1 },
    todos: [],
    properties: { "prop-state": state },
    ...overrides,
  } as WorkbenchRequirement;
}

const DEFINITIONS = [STATE_PROPERTY, CONFIRMER_PROPERTY];

describe("SPEC_TEMPLATES", () => {
  it("maps each template to the existing docs scenario", () => {
    expect(SPEC_TEMPLATES.map((entry) => entry.key)).toEqual(["standard", "research_minutes"]);
    expect(specTemplate("standard")).toMatchObject({ scenario: "prd", docType: "PRD" });
    expect(specTemplate("research_minutes")).toMatchObject({
      scenario: "research",
      docType: "调研纪要",
    });
  });
});

describe("buildSpecScopeOptions", () => {
  it("lists confirmed, scheduled and pending requirements, excluding candidate/rejected/implemented", () => {
    const { options, propertiesReady } = buildSpecScopeOptions({
      definitions: DEFINITIONS,
      requirements: [
        requirement("MULT-101", "opt-confirmed"),
        requirement("MULT-102", "opt-scheduled"),
        requirement("MULT-103", "opt-pending"),
        requirement("MULT-104", "opt-candidate"),
        requirement("MULT-105", "opt-rejected"),
        requirement("MULT-106", "opt-done"),
      ],
    });
    expect(propertiesReady).toBe(true);
    expect(options.map((option) => option.id)).toEqual(["MULT-101", "MULT-102", "MULT-103"]);
    expect(options.find((option) => option.id === "MULT-101")).toMatchObject({
      defaultSelected: true,
      pendingConfirm: false,
      issueId: "issue-MULT-101",
    });
    expect(options.find((option) => option.id === "MULT-102")?.defaultSelected).toBe(true);
    expect(options.find((option) => option.id === "MULT-103")).toMatchObject({
      defaultSelected: false,
      pendingConfirm: true,
    });
  });

  it("returns no options until the requirement state property exists", () => {
    expect(
      buildSpecScopeOptions({
        definitions: [CONFIRMER_PROPERTY],
        requirements: [requirement("MULT-101", "opt-confirmed")],
      }),
    ).toEqual({ options: [], propertiesReady: false });
  });
});

describe("buildSpecHandoffParams", () => {
  it("maps the standard template to the prd scenario and carries pending ids", () => {
    expect(
      buildSpecHandoffParams({
        projectId: "p1",
        selection: {
          requirementIds: ["MULT-101", "MULT-103", "MULT-102"],
          pendingRequirementIds: ["MULT-103", "MULT-999"],
          templateKey: "standard",
        },
      }),
    ).toEqual({
      project: "p1",
      req: "MULT-101",
      scenario: "prd",
      reqs: "MULT-101,MULT-103,MULT-102",
      reqPending: "MULT-103",
    });
  });

  it("maps the research-minutes template to the research scenario without pending ids", () => {
    expect(
      buildSpecHandoffParams({
        projectId: "p1",
        selection: {
          requirementIds: ["mult-101"],
          pendingRequirementIds: [],
          templateKey: "research_minutes",
        },
      }),
    ).toEqual({
      project: "p1",
      req: "MULT-101",
      scenario: "research",
      reqs: "MULT-101",
      reqPending: null,
    });
  });

  it("handles an empty selection", () => {
    expect(
      buildSpecHandoffParams({
        projectId: "p1",
        selection: { requirementIds: [], pendingRequirementIds: [], templateKey: "standard" },
      }),
    ).toEqual({ project: "p1", req: null, scenario: "prd", reqs: "", reqPending: null });
  });
});

function stageDoc(overrides: Partial<ResearchStageDoc> = {}): ResearchStageDoc {
  return {
    docId: "doc-prd-1",
    docTitle: "PRD - 支持门店退换货",
    revision: 4,
    category: "PRD",
    project: "项目一",
    relatedRequirements: ["MULT-101", "MULT-102"],
    versionNote: "待审 · v4",
    sourceKnowledgeIds: ["BR-001", "BP-001"],
    issues: [],
    ...overrides,
  };
}

describe("buildSpecCardModel", () => {
  it("returns null when the project has no PRD doc", () => {
    expect(
      buildSpecCardModel({
        projectName: "项目一",
        docs: [stageDoc({ docId: "doc-report-1", category: "调研成稿" })],
        docMetaByDocId: {},
        requirements: [],
        definitions: DEFINITIONS,
        signingByRequirement: new Map(),
      }),
    ).toBeNull();
  });

  it("summarises the newest PRD doc with range, evidence links and signing", () => {
    const card = buildSpecCardModel({
      projectName: "项目一",
      docs: [
        stageDoc({ docId: "doc-prd-2", revision: 2, relatedRequirements: ["MULT-102"] }),
        stageDoc({ docId: "doc-prd-1", revision: 4 }),
      ],
      docMetaByDocId: {
        "doc-prd-1": { updatedAt: "2026-12-26T10:02:00Z", owner: "张敏" },
      },
      requirements: [
        requirement("MULT-101", "opt-confirmed", {
          description:
            "门店退换货\n\n## 来源追溯\n\n- 素材：MAT-001#p-01、MAT-002\n- 知识条目：BR-001",
        }),
        requirement("MULT-102", "opt-pending"),
      ],
      definitions: DEFINITIONS,
      signingByRequirement: new Map([
        ["MULT-101", { signed: true, signer: "李四", signedAt: "2026-12-25" }],
        ["MULT-102", { signed: false }],
      ]),
      now: new Date("2026-12-27T09:00:00"),
    });
    expect(card).not.toBeNull();
    expect(card).toMatchObject({
      docId: "doc-prd-1",
      title: "需求规格说明书（项目一）",
      signed: true,
      signer: "李四",
      versionLabel: "v4",
      coveredCount: 2,
      confirmedCoveredCount: 1,
      owner: "张敏",
      sourceRangeLabel: "MULT-101 ~ MULT-102",
      evidenceRefCount: 4,
      relatedRequirementIds: ["MULT-101", "MULT-102"],
    });
    expect(card?.updatedAtLabel).toMatch(/^昨天 \d{2}:02$/);
  });

  it("falls back to — for missing metadata and keeps pending signing false", () => {
    const card = buildSpecCardModel({
      projectName: "项目一",
      docs: [stageDoc({ revision: null, relatedRequirements: ["MULT-102"] })],
      docMetaByDocId: {},
      requirements: [requirement("MULT-102", "opt-confirmed")],
      definitions: DEFINITIONS,
      signingByRequirement: new Map([["MULT-102", { signed: false }]]),
    });
    expect(card).toMatchObject({
      signed: false,
      versionLabel: "—",
      updatedAtLabel: "—",
      owner: "—",
      sourceRangeLabel: "MULT-102",
      coveredCount: 1,
      confirmedCoveredCount: 1,
    });
  });

  it("reports unknown signing for a doc without linked requirements", () => {
    const card = buildSpecCardModel({
      projectName: "项目一",
      docs: [stageDoc({ relatedRequirements: [] })],
      docMetaByDocId: {},
      requirements: [],
      definitions: DEFINITIONS,
      signingByRequirement: new Map(),
    });
    expect(card).toMatchObject({
      signed: null,
      coveredCount: 0,
      confirmedCoveredCount: 0,
      sourceRangeLabel: null,
      evidenceRefCount: 2,
    });
  });
});

describe("formatSpecUpdatedAt", () => {
  const now = new Date("2026-12-27T12:00:00");
  it("formats today, yesterday and older timestamps", () => {
    expect(formatSpecUpdatedAt("2026-12-27T08:05:00", now)).toBe("今天 08:05");
    expect(formatSpecUpdatedAt("2026-12-26T18:02:00", now)).toBe("昨天 18:02");
    expect(formatSpecUpdatedAt("2026-12-20T09:07:00", now)).toBe("2026-12-20 09:07");
  });

  it("falls back to — for missing or invalid timestamps", () => {
    expect(formatSpecUpdatedAt(undefined, now)).toBe("—");
    expect(formatSpecUpdatedAt("not-a-date", now)).toBe("—");
  });
});
