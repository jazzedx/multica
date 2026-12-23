// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { FlowConfig, StepArtifact } from "./contract";
import { flowChain } from "./config";
import { createDefaultFlow } from "./template";
import {
  SCOPE_GATE_ID,
  artifactKind,
  isScopeGate,
  prdStepOf,
  scopeApprovalProblems,
  scopeArtifactInstruction,
  scopeArtifacts,
  scopeGateOf,
  withScopeGate,
} from "./scope";

/** The template plus the derived scope gate, which is what the page builds. */
function flow(): FlowConfig {
  return withScopeGate(
    createDefaultFlow({
      member: { kind: "member", id: "u1" },
      prd: { kind: "squad", id: "squad-1" },
      designer: { kind: "squad", id: "squad-1" },
    }),
  );
}

function artifact(patch: Partial<StepArtifact> = {}): StepArtifact {
  return { step: "prd", title: "PRD 草案", ...patch };
}

describe("范围门禁派生", () => {
  it("在产品步骤之后插入范围门禁，并解锁它之后的所有步骤", () => {
    const config = flow();
    const gate = scopeGateOf(config);
    expect(gate).toMatchObject({
      id: SCOPE_GATE_ID,
      title: "范围确认",
      afterStep: "prd",
      unlocks: ["ui_draft"],
    });
    expect(flowChain(config).map((item) => item.title)).toEqual([
      "客户调研",
      "材料确认",
      "PRD 草案",
      "范围确认",
      "交互草案",
    ]);
  });

  it("产品步骤由标题识别，工作流换名时仍能找到", () => {
    const renamed = createDefaultFlow({ prd: { kind: "agent", id: "a-pm" } });
    renamed.steps = renamed.steps.map((step) =>
      step.id === "prd" ? { ...step, title: "PRD/UED 草案" } : step,
    );
    expect(prdStepOf(renamed)?.id).toBe("prd");
    expect(scopeGateOf(withScopeGate(renamed))?.afterStep).toBe("prd");
  });

  it("已经没有后序步骤或工作流自带门禁时不重复插入", () => {
    const onlyPrd = createDefaultFlow();
    onlyPrd.steps = onlyPrd.steps.filter((step) => step.id !== "ui_draft");
    expect(scopeGateOf(withScopeGate(onlyPrd))).toBeNull();

    const own = flow();
    expect(withScopeGate(own)).toBe(own);
  });

  it("工作流自带的产品步骤门禁胜过派生门禁", () => {
    const config = createDefaultFlow({ prd: { kind: "squad", id: "squad-1" } });
    const withOwn: FlowConfig = {
      steps: config.steps,
      gates: [
        ...config.gates,
        { id: "scope_column", title: "范围确认", summary: "工作流自带", afterStep: "prd", unlocks: ["ui_draft"] },
      ],
    };
    const result = withScopeGate(withOwn);
    expect(result).toBe(withOwn);
    expect(scopeGateOf(result)?.id).toBe("scope_column");
  });

  it("只有范围门禁 id 才被当作范围门禁", () => {
    const config = flow();
    expect(isScopeGate(config, SCOPE_GATE_ID)).toBe(true);
    expect(isScopeGate(config, "materials")).toBe(false);
  });
});

describe("PRD 与 UED 产物", () => {
  it("缺少任一份时不能通过，两份都在时没有缺口", () => {
    const config = flow();
    expect(scopeApprovalProblems(config, SCOPE_GATE_ID, [])).toEqual([
      "还没有在根需求项登记 PRD 产物（挂在「PRD 草案」步骤下）",
      "还没有在根需求项登记 UED 产物（挂在「PRD 草案」步骤下）",
    ]);
    expect(
      scopeApprovalProblems(config, SCOPE_GATE_ID, [artifact({ kind: "prd", docId: "doc-prd" })]),
    ).toEqual(["还没有在根需求项登记 UED 产物（挂在「PRD 草案」步骤下）"]);

    const both = [artifact({ kind: "prd", docId: "doc-prd" }), artifact({ kind: "ued", docId: "doc-ued" })];
    expect(scopeApprovalProblems(config, SCOPE_GATE_ID, both)).toEqual([]);
  });

  it("返工重新登记时以最新一份为准，不因多一条记录而卡住", () => {
    const config = flow();
    const artifacts = [
      artifact({ kind: "prd", docId: "doc-prd-v1" }),
      artifact({ kind: "ued", docId: "doc-ued-v1" }),
      artifact({ kind: "prd", docId: "doc-prd-v2" }),
    ];
    expect(scopeApprovalProblems(config, SCOPE_GATE_ID, artifacts)).toEqual([]);
    expect(scopeArtifacts(config, artifacts).current.prd?.docId).toBe("doc-prd-v2");
  });

  it("没有 kind 的旧产物按标题回退区分", () => {
    expect(artifactKind(artifact({ title: "支付重构 PRD" }))).toBe("prd");
    expect(artifactKind(artifact({ title: "支付重构 UED 交互稿" }))).toBe("ued");
    expect(artifactKind(artifact({ title: "支付重构 PRD/UED 合集" }))).toBeNull();

    const config = flow();
    expect(
      scopeApprovalProblems(config, SCOPE_GATE_ID, [
        artifact({ title: "支付重构 PRD" }),
        artifact({ title: "支付重构 UED" }),
      ]),
    ).toEqual([]);
  });

  it("只统计产品步骤上的产物，其他步骤或特性子项上的不算", () => {
    const config = flow();
    const report = scopeArtifacts(config, [
      artifact({ kind: "prd" }),
      artifact({ kind: "ued" }),
      artifact({ step: "ui_draft", kind: "prd" }),
      artifact({ step: "research", kind: "ued" }),
    ]);
    expect(report).toMatchObject({ prd: [artifact({ kind: "prd" })], ued: [artifact({ kind: "ued" })] });
  });

  it("没有旧版产品步骤时，按 kind 汇总各工位登记的 PRD 与 UED", () => {
    const config: FlowConfig = {
      steps: [
        {
          id: "station_1",
          order: 1,
          title: "需求调研",
          summary: "",
          handler: { kind: "agent", id: "a-research" },
          role: null,
          expectedOutputs: [],
          assistants: [],
        },
        {
          id: "station_3",
          order: 2,
          title: "PRD 定稿",
          summary: "",
          handler: { kind: "agent", id: "a-prd" },
          role: null,
          expectedOutputs: [],
          assistants: [],
        },
      ],
      gates: [],
    };
    const report = scopeArtifacts(config, [
      artifact({ step: "station_3", kind: "prd", docId: "doc-prd" }),
      artifact({ step: "station_3", kind: "ued", docId: "doc-ued" }),
    ]);
    expect(report.current.prd?.docId).toBe("doc-prd");
    expect(report.current.ued?.docId).toBe("doc-ued");
  });

  it("无法区分 kind 的产物不算已登记，提示补齐标记", () => {
    const config = flow();
    const problems = scopeApprovalProblems(config, SCOPE_GATE_ID, [artifact({ title: "PRD/UED 合集" })]);
    expect(problems).toEqual([
      "还没有在根需求项登记 PRD 产物（挂在「PRD 草案」步骤下）",
      "还没有在根需求项登记 UED 产物（挂在「PRD 草案」步骤下）",
    ]);
    expect(scopeArtifacts(config, [artifact({ title: "PRD/UED 合集" })]).unknown).toHaveLength(1);
  });

  it("其他门禁不受产物检查影响", () => {
    const config = flow();
    expect(scopeApprovalProblems(config, "materials", [])).toEqual([]);
  });
});

describe("产物登记说明", () => {
  it("两种产物各一条标记，都指向根需求项，示例不会被当作真实登记", () => {
    const text = scopeArtifactInstruction("prd");
    expect(text).toContain("<!-- pipeline:instruction -->");
    expect(text).toContain("<!-- pipeline:artifact stage=prd kind=prd -->");
    expect(text).toContain("<!-- pipeline:artifact stage=prd kind=ued -->");
    expect(text).toContain("挂在根需求项");
  });
});
