// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Issue, IssueProperty } from "@multica/core/types";
import type { ContractRecord } from "@multica/custom-omac/model";
import type { WorkbenchRequirement } from "../workbench-model";
import { COCKPIT_COPY } from "../copy";
import { DEV_COPY } from "./copy";
import {
  createdRequirementRef,
  deliveryBucketOf,
  devGateTitle,
  devOverview,
  directInputPayload,
  groupDeliveryRequirements,
  parseDirectInputResponse,
  pendingDevGateFor,
  releaseRequirements,
  sourceTraceLines,
  splitIssuesOf,
  standardRequirementPropertyOp,
  validateDirectInput,
} from "./model";

function req(overrides: Partial<WorkbenchRequirement>): WorkbenchRequirement {
  return {
    id: "REQ-0241",
    issueId: "issue-uuid-1",
    projectId: "p1",
    title: "跨端消息已读同步",
    group: "ai",
    statusKey: "station_6",
    status: "需求拆分",
    priority: "必达",
    specStatus: "finalized",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    requirementType: "标准",
    startPhase: "调研",
    ...overrides,
  } as WorkbenchRequirement;
}

function contract(overrides: Partial<ContractRecord>): ContractRecord {
  return {
    id: "contract-1",
    version: 1,
    wish: "实现需求",
    attachments: [],
    createdAt: 1,
    contractPath: "/tmp/contract.json",
    execution: "not_configured",
    sync: "disabled",
    tasks: [],
    ...overrides,
  };
}

describe("dev workbench copy", () => {
  it("renames the blueprint zone to 许愿台 and removes the old label", () => {
    expect(DEV_COPY.zoneLabels.blueprint).toBe("许愿台");
    expect(DEV_COPY.blueprintsTitle).toBe("许愿台");
    expect(JSON.stringify(DEV_COPY)).not.toContain("蓝图与任务");
    expect(JSON.stringify(COCKPIT_COPY)).not.toContain("蓝图与任务");
    expect(COCKPIT_COPY.requirementChangeConfirmInDev).toContain("许愿台");
  });
});

describe("dev workbench delivery slices", () => {
  it("maps lifecycle states to delivery buckets and groups requirements", () => {
    expect(deliveryBucketOf(req({ lifecycle: "ready_for_dev" }))).toBe("ready");
    expect(deliveryBucketOf(req({ statusKey: "station_7" }))).toBe("in_dev");
    expect(deliveryBucketOf(req({ statusKey: "released" }))).toBe("released");
    expect(deliveryBucketOf(req({ statusKey: "archived" }))).toBe("retro_done");
    expect(deliveryBucketOf(req({ statusKey: "backlog" }))).toBeNull();

    const groups = groupDeliveryRequirements([
      req({ id: "A", lifecycle: "ready_for_dev" }),
      req({ id: "B", statusKey: "station_7" }),
      req({ id: "C", statusKey: "released" }),
      req({ id: "D", statusKey: "archived" }),
      req({ id: "E", statusKey: "backlog" }),
    ]);
    expect(groups.ready.map((row) => row.id)).toEqual(["A"]);
    expect(groups.in_dev.map((row) => row.id)).toEqual(["B"]);
    expect(groups.released.map((row) => row.id)).toEqual(["C"]);
    expect(groups.retro_done.map((row) => row.id)).toEqual(["D"]);
    expect(releaseRequirements([...groups.ready, ...groups.in_dev, ...groups.released, ...groups.retro_done].map((r) => r)).map((r) => r.id)).toEqual([
      "C",
      "D",
    ]);
  });

  it("derives the next dev gate from the workflow column and clears it on release", () => {
    expect(pendingDevGateFor(req({ lifecycle: "ready_for_dev" }))).toBe("gate_6");
    expect(pendingDevGateFor(req({ statusKey: "station_6" }))).toBe("gate_6");
    expect(pendingDevGateFor(req({ statusKey: "biz_audit" }))).toBe("biz_audit_review");
    expect(devGateTitle("biz_audit_review")).toBe("业务审核");
    expect(pendingDevGateFor(req({ statusKey: "code_review" }))).toBeNull();
    expect(pendingDevGateFor(req({ statusKey: "gate_6" }))).toBe("gate_7");
    expect(pendingDevGateFor(req({ statusKey: "station_7" }))).toBe("gate_7");
    expect(pendingDevGateFor(req({ statusKey: "station_8" }))).toBe("gate_8");
    expect(pendingDevGateFor(req({ statusKey: "station_9" }))).toBe("gate_9");
    expect(pendingDevGateFor(req({ statusKey: "released" }))).toBeNull();
    expect(pendingDevGateFor(req({ statusKey: "archived" }))).toBeNull();
  });

  it("maps the unified eight-stage keys onto delivery buckets and the 人工审核 gate", () => {
    expect(deliveryBucketOf(req({ statusKey: "stage_1" }))).toBeNull();
    expect(deliveryBucketOf(req({ statusKey: "stage_2" }))).toBeNull();
    expect(deliveryBucketOf(req({ statusKey: "stage_3" }))).toBe("in_dev");
    expect(deliveryBucketOf(req({ statusKey: "stage_6" }))).toBe("in_dev");
    expect(deliveryBucketOf(req({ statusKey: "stage_7" }))).toBe("released");
    expect(deliveryBucketOf(req({ statusKey: "stage_8" }))).toBe("retro_done");

    expect(pendingDevGateFor(req({ statusKey: "stage_5" }))).toBe("stage_6_review");
    expect(pendingDevGateFor(req({ statusKey: "stage_6" }))).toBe("stage_6_review");
    expect(devGateTitle("stage_6_review")).toBe("人工审核");
    expect(pendingDevGateFor(req({ statusKey: "stage_7" }))).toBeNull();
    expect(pendingDevGateFor(req({ statusKey: "stage_8" }))).toBeNull();
  });
});

describe("dev workbench overview", () => {
  it("counts buckets, pending gates, blocked rows and evidence from contracts", () => {
    const requirements = [
      req({ id: "A", issueId: "issue-A", lifecycle: "ready_for_dev" }),
      req({ id: "B", issueId: "issue-B", statusKey: "station_7", group: "abnormal" }),
      req({ id: "C", issueId: "issue-C", statusKey: "released" }),
    ];
    const contracts = [
      contract({
        id: "cta",
        parentIssueId: "issue-A",
        createdAt: 20,
        wish: "蓝图 A",
        tasks: [
          {
            id: "T1",
            title: "任务一",
            role: "Worker",
            deps: [],
            stage: "exec",
            acceptance: [
              { text: "演示视频", status: "passed", evidence: "https://cdn.example.com/demo.mp4" },
            ],
            logs: [],
          },
        ],
      }),
    ];
    const overview = devOverview(requirements, contracts);
    expect(overview.counts).toEqual({ ready: 1, in_dev: 1, released: 1, retro_done: 0 });
    expect(overview.pendingGates.map((item) => `${item.requirementId}:${item.gateId}`)).toEqual([
      "A:gate_6",
      "B:gate_7",
    ]);
    expect(overview.blocked.map((item) => item.requirementId)).toEqual(["B"]);
    expect(overview.evidence.video).toBe(1);
    expect(overview.recentContracts.map((item) => item.contractId)).toEqual(["cta"]);
    expect(overview.recentContracts[0]!.requirementId).toBe("A");
  });

  it("flags linked requirements that have no delivery evidence", () => {
    const requirements = [req({ id: "A", statusKey: "station_6" })];
    const contracts = [
      contract({ id: "cta", parentIssueId: "issue-uuid-1", tasks: [] }),
    ];
    const overview = devOverview(requirements, contracts);
    expect(overview.evidenceMissing.map((item) => item.requirementId)).toEqual(["A"]);
  });
});

describe("dev workbench direct input and split projection", () => {
  it("validates and builds a direct-input payload with start phase", () => {
    expect(validateDirectInput({ title: "  ", description: "", requirementType: "轻量" })).toEqual([
      "请输入需求标题。",
    ]);
    expect(validateDirectInput({ title: "新需求", description: "", requirementType: "标准" })).toEqual([]);
    expect(directInputPayload("p1", { title: " 新需求 ", description: " 说明 ", requirementType: "轻量" })).toEqual({
      projectId: "p1",
      title: "新需求",
      description: "说明",
      requirementType: "轻量",
      startPhase: "研发",
    });
    expect(directInputPayload("p1", { title: "新需求", description: "", requirementType: "标准" }).startPhase).toBe("调研");
  });

  it("parses a created requirement response and projects its ref", () => {
    expect(parseDirectInputResponse(null)).toBeNull();
    expect(parseDirectInputResponse({ issue: {} })).toBeNull();
    const created = parseDirectInputResponse({
      issue: { id: "uuid-1", identifier: "MUL-9" },
      requirementType: "轻量",
      projectId: "p1",
    });
    expect(created).toEqual({ issueId: "uuid-1", identifier: "MUL-9", requirementType: "轻量", projectId: "p1" });
    expect(createdRequirementRef(created!)).toBe("MUL-9");
    expect(createdRequirementRef({ issueId: "uuid-2" })).toBe("uuid-2");
  });

  it("projects child issues and detects contract-task markers", () => {
    const children = [
      {
        id: "i1",
        identifier: "MUL-10",
        title: "子需求",
        status: "s1",
        status_name: "拆分",
        description: null,
      },
      {
        id: "i2",
        identifier: "",
        title: "合同任务",
        status: "s2",
        status_name: "执行",
        description: "<!-- omac:contract:v1 -->",
      },
    ] as unknown as Issue[];
    expect(splitIssuesOf(children)).toEqual([
      { id: "i1", identifier: "MUL-10", title: "子需求", status: "s1", statusName: "拆分", isContractTask: false },
      { id: "i2", identifier: "i2", title: "合同任务", status: "s2", statusName: "执行", isContractTask: true },
    ]);
  });

  it("finds the 需求类型=标准 property option for upgrades", () => {
    const definitions = [
      { id: "prop-type", name: "需求类型", type: "select" },
      { id: "opt-standard", name: "标准", property_id: "prop-type" },
    ] as unknown as IssueProperty[];
    expect(standardRequirementPropertyOp(definitions)).toBeNull();
  });

  it("renders source-trace lines including direct input", () => {
    expect(sourceTraceLines(undefined)).toEqual([]);
    expect(sourceTraceLines({ present: false } as never)).toEqual([]);
    const lines = sourceTraceLines({
      present: true,
      source: "内部",
      materials: ["MAT-001"],
      knowledge: ["BR-001"],
      stageDocs: [],
      feedback: null,
      directInputBy: "张三",
      note: "补充说明",
    });
    expect(lines).toEqual([
      { label: "来源", value: "内部" },
      { label: "素材", value: "MAT-001" },
      { label: "知识条目", value: "BR-001" },
      { label: "工程师直接输入", value: "张三" },
      { label: "备注", value: "补充说明" },
    ]);
  });
});
