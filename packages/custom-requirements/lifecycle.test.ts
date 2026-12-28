// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Issue, IssueProperty } from "@multica/core/types";
import {
  analysisArtifactsComplete,
  analysisGateProblems,
  devGateProblems,
  devGateTargetStatus,
  gateArtifactProblems,
  nextAnalysisGate,
  nextDevGate,
  prdApprovalProblems,
  progressDenominator,
  progressStages,
  requirementLifecycle,
  requirementOriginOf,
  requirementSlicesOf,
  requirementStages,
  statusNeedsGateEvidence,
} from "./lifecycle";
import {
  normalizeDirectInput,
  parseSourceTrace,
  requirementMetaFromIssue,
  requirementPropertyValues,
  resolveRequirementProperties,
  sourceTraceSection,
  withSourceTrace,
} from "./model";

const base = { requirementType: "标准" as const, startPhase: "调研" as const };

describe("requirement lifecycle (derived seven states)", () => {
  it("maps candidate, analyzing, ready, dev, released, archived and cancelled states", () => {
    expect(requirementLifecycle({ ...base, statusKey: "design_spec", approvedGates: [] }).state).toBe("analyzing");
    expect(requirementLifecycle({ ...base, statusKey: "ready", approvedGates: [] }).state).toBe("ready_for_dev");
    expect(requirementLifecycle({ ...base, statusKey: "in_progress", approvedGates: [] }).state).toBe("in_dev");
    expect(requirementLifecycle({ ...base, statusKey: "biz_audit", approvedGates: [] }).state).toBe("in_dev");
    expect(requirementLifecycle({ ...base, statusKey: "ready_to_release", approvedGates: [] }).state).toBe("in_dev");
    expect(requirementLifecycle({ ...base, statusKey: "backlog" }).state).toBe("candidate");
    expect(requirementLifecycle({ ...base, statusKey: "station_1" }).state).toBe("candidate");
    expect(requirementLifecycle({ ...base, statusKey: "station_3" }).state).toBe("analyzing");
    expect(requirementLifecycle({ ...base, statusKey: "gate_5", approvedGates: ["gate_5"], artifacts: [] }).state).toBe(
      "analyzing",
    );
    expect(
      requirementLifecycle({
        ...base,
        statusKey: "gate_5",
        approvedGates: ["gate_5"],
        artifacts: [
          { kind: "prd" },
          { kind: "ued" },
          { kind: "contract" },
        ],
      }).state,
    ).toBe("ready_for_dev");
    expect(requirementLifecycle({ ...base, statusKey: "station_6", approvedGates: ["gate_5"] }).state).toBe("in_dev");
    expect(requirementLifecycle({ ...base, statusKey: "released" }).state).toBe("released");
    expect(requirementLifecycle({ ...base, statusKey: "archived" }).state).toBe("retro_done");
    expect(requirementLifecycle({ ...base, statusKey: "cancelled" }).state).toBe("terminated");
  });

  it("MULT-237: projects linear pipeline nodes into in_dev without gate_5 timeline evidence", () => {
    const view = requirementLifecycle({
      ...base,
      statusKey: "flow_dev",
      approvedGates: [],
    });
    expect(view.state).toBe("in_dev");
    expect(view.label).toBe("研发中");
    for (const statusKey of [
      "flow_design",
      "flow_design_review",
      "flow_dev",
      "flow_self_review",
      "flow_test",
      "flow_review",
      "flow_merge",
    ]) {
      expect(requirementLifecycle({ ...base, statusKey, approvedGates: [] }).state).toBe("in_dev");
      expect(requirementSlicesOf({
        requirementType: "标准",
        lifecycle: requirementLifecycle({ ...base, statusKey, approvedGates: [] }),
      })).toEqual(["dev"]);
    }
    expect(requirementLifecycle({ ...base, statusKey: "todo" }).state).toBe("candidate");
    expect(requirementLifecycle({ ...base, statusKey: "done" }).state).toBe("released");
    expect(requirementLifecycle({ ...base, statusKey: "cancelled" }).state).toBe("terminated");
  });

  it("projects flow_test business validation into in_dev without gate_5 timeline evidence", () => {
    const view = requirementLifecycle({ ...base, statusKey: "flow_test", approvedGates: [] });
    expect(view.state).toBe("in_dev");
    expect(view.label).toBe("研发中");
    expect(statusNeedsGateEvidence("flow_test")).toBe(false);
    expect(requirementSlicesOf({ requirementType: "标准", lifecycle: view })).toEqual(["dev"]);
  });

  it("MULT-237: reports an unknown status key explicitly instead of analyzing", () => {
    const view = requirementLifecycle({ ...base, statusKey: "mystery_status" });
    expect(view.state).toBe("unknown");
    expect(view.label).toBe("待识别");
    expect(view.stage).toBe("development");
    expect(requirementSlicesOf({ requirementType: "标准", lifecycle: view })).toEqual(["dev"]);
  });

  it("keeps blocking orthogonal to the lifecycle state", () => {
    const view = requirementLifecycle({ ...base, statusKey: "blocked", status: "阻塞" });
    expect(view.state).toBe("candidate");
    expect(view.blocked).toBe(true);
  });

  it("marks lightweight front stages as not applicable and excludes them from the denominator", () => {
    const stages = requirementStages("轻量", "研发");
    expect(stages.map((stage) => stage.applicable)).toEqual([false, false, true, true, true]);
    expect(stages[0]?.displayNote).toBe("不适用");
    expect(progressDenominator("轻量", "研发")).toBe(3);
    expect(progressStages("轻量", "研发")).toEqual(["development", "release", "retro"]);
    expect(progressDenominator("标准", "调研")).toBe(5);
  });

  it("places lightweight requirements directly in dev, never in docs/research slices", () => {
    const lifecycle = requirementLifecycle({
      statusKey: "station_6",
      requirementType: "轻量",
      startPhase: "研发",
    });
    expect(lifecycle.state).toBe("in_dev");
    expect(
      requirementSlicesOf({
        requirementType: "轻量",
        lifecycle,
        sourceTrace: parseSourceTrace("## 来源追溯\n\n- 来源：内部\n- 工程师直接输入：alice"),
      }),
    ).toEqual(["dev"]);
  });

  it("slices standard requirements into research+docs while candidate, docs while analyzing, dev after G5", () => {
    const candidate = requirementLifecycle({ ...base, statusKey: "backlog" });
    const analyzing = requirementLifecycle({ ...base, statusKey: "station_2" });
    const ready = requirementLifecycle({
      ...base,
      statusKey: "gate_5",
      approvedGates: ["gate_5"],
      artifacts: [{ kind: "prd" }, { kind: "ued" }, { kind: "contract" }],
    });
    expect(requirementSlicesOf({ requirementType: "标准", lifecycle: candidate })).toEqual([
      "research",
      "docs",
    ]);
    expect(requirementSlicesOf({ requirementType: "标准", lifecycle: analyzing })).toEqual(["docs"]);
    expect(requirementSlicesOf({ requirementType: "标准", lifecycle: ready })).toEqual(["dev"]);
    expect(requirementOriginOf({ requirementType: "标准", lifecycle: ready })).toBe("analysis_passed");
  });
});

describe("G2–G5 release rules", () => {
  it("requires gates in G2→G5 order", () => {
    expect(analysisGateProblems("gate_2", [])).toEqual([]);
    expect(analysisGateProblems("gate_3", ["gate_2"])).toEqual([]);
    expect(analysisGateProblems("gate_4", ["gate_2"])).toEqual([
      "必须先通过 PRD 确认",
    ]);
    expect(nextAnalysisGate(["gate_2", "gate_3"])).toBe("gate_4");
    expect(nextAnalysisGate(["gate_2", "gate_3", "gate_4", "gate_5"])).toBeNull();
  });

  it("rejects a PRD whose rules lack acceptance criteria or has no rules", () => {
    expect(prdApprovalProblems("")).toEqual(["PRD 还没有 REQ 规则条目"]);
    const prd = `### REQ-001 导出报表

**验收标准**：
- 给出导出结果与筛选条件一致

### REQ-002 权限校验
`;
    expect(prdApprovalProblems(prd)).toEqual(["REQ-002 缺少可验证验收标准"]);
  });

  it("checks registered artifacts per gate and 4A reference on G5", () => {
    const artifacts = [{ kind: "prd" }, { kind: "ued" }];
    expect(gateArtifactProblems("gate_3", artifacts)).toEqual([]);
    expect(gateArtifactProblems("gate_4", artifacts)).toEqual([]);
    expect(gateArtifactProblems("gate_5", artifacts)).toContain("契约确认需要已登记的契约/数据模型/ADR 文档");
    expect(gateArtifactProblems("gate_5", [...artifacts, { kind: "contract" }])).toEqual([]);
    expect(
      gateArtifactProblems("gate_5", [...artifacts, { kind: "contract" }], { architectureChanged: true }),
    ).toEqual(["涉架构变更的契约确认需要引用或更新 4A 架构章节"]);
    expect(analysisArtifactsComplete([...artifacts, { kind: "adr" }])).toBe(true);
  });
});

describe("G6–G9 delivery gates", () => {
  it("lets lightweight requirements start at G6 and requires G5 first for standard ones", () => {
    expect(devGateProblems("gate_6", [], "轻量")).toEqual([]);
    expect(devGateProblems("gate_6", [], "标准")).toEqual([
      "必须先通过契约确认",
    ]);
    expect(devGateProblems("gate_6", ["gate_5"], "标准")).toEqual([]);
    expect(devGateProblems("gate_7", ["gate_6"], "轻量")).toEqual([]);
    expect(devGateProblems("gate_8", ["gate_6"], "轻量")).toEqual([
      "必须先通过提测确认",
    ]);
    expect(devGateProblems("gate_9", ["gate_6", "gate_7", "gate_8"], "轻量")).toEqual([]);
    expect(nextDevGate(["gate_6", "gate_7"])).toBe("gate_8");
    expect(nextDevGate(["gate_6", "gate_7", "gate_8", "gate_9"])).toBeNull();
    expect(devGateTargetStatus("gate_8")).toBe("gate_8");
    expect(devGateTargetStatus("gate_9")).toBe("released");
    expect(devGateProblems("gate_4", [], "轻量")).toEqual(["未知研发门禁：gate_4"]);
  });

  it("maps lightweight requirements to released and retro_done once the status moves", () => {
    expect(
      requirementLifecycle({ statusKey: "released", requirementType: "轻量", startPhase: "研发" }).state,
    ).toBe("released");
    expect(
      requirementLifecycle({ statusKey: "archived", requirementType: "轻量", startPhase: "研发" }).state,
    ).toBe("retro_done");
  });
});

describe("source trace and requirement properties", () => {
  it("writes and parses the fixed ## 来源追溯 section without replacing other sections", () => {
    const description = withSourceTrace("背景说明", {
      source: "客户",
      materials: ["MAT-001", "MAT-002"],
      knowledge: ["BP-001", "OQ-003"],
      stageDocs: ["PRD - MULT-1"],
      feedback: "客户访谈 12/16",
    });
    expect(description).toContain("背景说明");
    expect(description).toContain(sourceTraceSection({ source: "客户", materials: ["MAT-001"] }));
    const parsed = parseSourceTrace(description);
    expect(parsed.present).toBe(true);
    expect(parsed.source).toBe("客户");
    expect(parsed.materials).toEqual(["MAT-001", "MAT-002"]);
    expect(parsed.knowledge).toEqual(["BP-001", "OQ-003"]);
    expect(parsed.stageDocs).toEqual(["PRD - MULT-1"]);
    expect(parsed.feedback).toBe("客户访谈 12/16");
    expect(parseSourceTrace("没有小节").present).toBe(false);
  });

  it("normalizes paragraph anchors (MAT-NNN#p-NN) in the 素材 list to the bare id", () => {
    const parsed = parseSourceTrace("## 来源追溯\n\n- 素材：MAT-001#p-03、MAT-002");
    expect(parsed.materials).toEqual(["MAT-001", "MAT-002"]);
    expect(parsed.materialRefs?.[0]).toEqual({
      id: "MAT-001",
      label: "MAT-001#p-03",
      docId: "",
    });
  });

  it("normalizes engineer direct input to 内部 with default 轻量 and 研发", () => {
    const input = normalizeDirectInput({ title: "修复导出", description: "用户反馈导出失败", operatorName: "alice" });
    expect(input.requirementType).toBe("轻量");
    expect(input.startPhase).toBe("研发");
    expect(input.source).toBe("内部");
    expect(input.description).toContain("用户反馈导出失败");
    const parsed = parseSourceTrace(input.description);
    expect(parsed.source).toBe("内部");
    expect(parsed.directInputBy).toBe("alice");
  });

  it("resolves 需求类型 / 起始阶段 values and defaults from the property catalog", () => {
    const definitions: IssueProperty[] = [
      {
        id: "prop-type",
        name: "需求类型",
        type: "select",
        config: {
          options: [
            { id: "opt-standard", name: "标准", color: "#0" },
            { id: "opt-light", name: "轻量", color: "#0" },
          ],
        },
      },
      {
        id: "prop-phase",
        name: "起始阶段",
        type: "select",
        config: {
          options: [
            { id: "opt-research", name: "调研", color: "#0" },
            { id: "opt-analysis", name: "分析", color: "#0" },
            { id: "opt-dev", name: "研发", color: "#0" },
          ],
        },
      },
    ] as IssueProperty[];
    const issue = { properties: { "prop-type": "opt-light" } } as unknown as Pick<Issue, "properties">;
    expect(requirementMetaFromIssue(issue, definitions)).toEqual({
      requirementType: "轻量",
      startPhase: "研发",
      level: null,
      hasRequirementTypeValue: true,
      hasStartPhaseValue: false,
      hasLevelValue: false,
    });
    expect(requirementMetaFromIssue({ properties: {} } as Pick<Issue, "properties">, definitions)).toEqual({
      requirementType: "标准",
      startPhase: "调研",
      level: null,
      hasRequirementTypeValue: false,
      hasStartPhaseValue: false,
      hasLevelValue: false,
    });
    const ids = resolveRequirementProperties(definitions, "内部");
    expect(requirementPropertyValues(ids, "", { requirementType: "轻量" })).toMatchObject({
      "prop-type": "opt-light",
      "prop-phase": "opt-dev",
    });
  });
});
