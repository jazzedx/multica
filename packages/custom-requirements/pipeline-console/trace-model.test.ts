import { describe, expect, it } from "vitest";
import { loadDemoEnvelope } from "../server/pipeline-console/git";
import {
  buildTrace,
  traceExportPayload,
  type TraceSummary,
} from "./trace-model";
import type { ConsoleSnapshot } from "./model";

const demoSnapshot = (() => {
  const envelope = loadDemoEnvelope(Date.parse("2026-12-20T12:00:00.000Z"));
  if (!envelope.available) throw new Error("demo unavailable");
  return envelope.snapshot;
})();

describe("trace model", () => {
  it("builds the nine-step target -> acceptance chain from snapshot facts", () => {
    const trace = buildTrace(demoSnapshot);
    expect(trace.steps.map((step) => step.id)).toEqual([
      "goal",
      "acceptance",
      "design",
      "subissues",
      "evidence",
      "gates",
      "decisions",
      "merge",
      "final",
    ]);
    expect(trace.steps[0]?.chips).toContain("MULT-196");
    expect(trace.steps[0]?.detail).toContain("M1 单节点闭环试点");
    expect(trace.steps[2]?.detail).toContain("6 个节点");
    expect(trace.steps[4]?.statusLabel).toBe("哈希 14 / 14 一致");
    expect(trace.steps[5]?.statusLabel).toContain("通过");
    expect(trace.steps[6]?.detail).toContain("1 项升级待决策");
    expect(trace.steps[6]?.tone).toBe("amber");
    expect(trace.steps[7]?.detail).toContain("squash");
    expect(trace.steps[8]?.statusLabel).toBe("已升级");
    expect(trace.integrity).toEqual({ ok: true, verified: 14, total: 14 });
    expect(trace.kpis.nodes).toBe(6);
    expect(trace.kpis.gatesTotal).toBe(5);
    expect(trace.kpis.gatesPassed).toBe(1);
    expect(trace.kpis.rework).toBeGreaterThanOrEqual(3);
    expect(trace.kpis.signoffs).toBe(0);
    expect(trace.kpis.acceptance).toBeGreaterThan(0);
    expect(trace.kpis.durationSeconds).not.toBeNull();
    expect(trace.meta.runId).toBe("run-m1-196");
    expect(trace.meta.mergeCommit).toBe("165d914362f3805f9fbfa93f98c1c79b9ebaf150");
    expect(trace.meta.branch).toBe("pipeline/state");
    expect(trace.meta.fingerprint.lastHash.length).toBeGreaterThan(0);
  });

  it("reports a failed integrity banner for a tampered chain", () => {
    const tampered: ConsoleSnapshot = {
      ...demoSnapshot,
      health: { ...demoSnapshot.health, hash_chain_ok: false, hash_chain_verified: 13 },
    };
    const trace = buildTrace(tampered);
    expect(trace.integrity.ok).toBe(false);
    expect(trace.integrity.verified).toBe(13);
    expect(trace.steps[4]?.tone).toBe("red");
    expect(trace.steps[4]?.statusLabel).toBe("哈希 13 / 14 一致");
  });

  it("counts sign-off decisions in KPIs and exports an audit pack", () => {
    const withDecision: ConsoleSnapshot = {
      ...demoSnapshot,
      decisions: [
        {
          id: "dec-1",
          run_id: "run-m1-196",
          kind: "signoff",
          node_id: "n1",
          node_identifier: "MULT-199",
          issue_id: "i1",
          issue_identifier: "MULT-199",
          gate_name: "G5 人工审核",
          choice: "approve",
          choice_label: "确认（通过并签认）",
          actor: "XHB",
          comment: "",
          auto_advance: true,
          status_from: "flow_review",
          status_to: "flow_merge",
          conditions: [],
          at: "2026-12-20T12:00:00.000Z",
          path: "decisions/dec-1.json",
        },
      ],
    };
    const trace: TraceSummary = buildTrace(withDecision);
    expect(trace.kpis.signoffs).toBe(1);
    expect(trace.steps[6]?.detail).toContain("1 次成员签认");
    const exported = JSON.parse(traceExportPayload(withDecision)) as Record<string, unknown>;
    expect(exported.workflow).toBeTruthy();
    expect(Array.isArray(exported.evidence)).toBe(true);
    expect((exported.evidence as unknown[]).length).toBe(14);
    expect((exported.decisions as unknown[]).length).toBe(1);
    expect((exported.health as Record<string, unknown>).hash_chain_ok).toBe(true);
  });
});
