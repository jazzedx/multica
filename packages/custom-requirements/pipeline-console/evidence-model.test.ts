import { describe, expect, it } from "vitest";
import { loadDemoEnvelope } from "../server/pipeline-console/git";
import { DEMO_EVIDENCE, DEMO_STATE, DEMO_WORKFLOW_YAML } from "../server/pipeline-console/fixture";
import { normalizeSnapshot, type PipelineState } from "../server/pipeline-console/normalize";
import {
  evidenceChainFingerprint,
  evidenceChainLinks,
  evidenceCounts,
  evidenceGateChecks,
  evidenceImplementationView,
  evidencePayloadExcerpt,
  evidenceReviewFindings,
  evidenceRunIds,
  evidenceVerdict,
  evidenceVerdictLabel,
  evidenceVerificationItems,
  filterEvidence,
  gateCheckFixHint,
  groupEvidenceByNode,
  type EvidenceFilters,
} from "./evidence-model";
import type { EvidenceDetail } from "./model";

const demoSnapshot = (() => {
  const envelope = loadDemoEnvelope(Date.parse("2026-12-20T12:00:00.000Z"));
  if (!envelope.available) throw new Error("demo unavailable");
  return envelope.snapshot;
})();

const baseFilters: EvidenceFilters = {
  keyword: "",
  type: "all",
  verdict: "all",
  run: "all",
  window: "all",
};

const demoEvidence: EvidenceDetail[] = demoEvidenceInit();
function demoEvidenceInit(): EvidenceDetail[] {
  const envelope = loadDemoEnvelope(Date.parse("2026-12-20T12:00:00.000Z"));
  if (!envelope.available) throw new Error("demo unavailable");
  return envelope.snapshot.evidence;
}

function itemBySuffix(suffix: string): EvidenceDetail {
  const found = demoEvidence.find((item) => item.id.endsWith(suffix));
  if (!found) throw new Error(`missing evidence ${suffix}`);
  return found;
}

describe("evidence model", () => {
  it("classifies verdicts for pass, fail and pending evidence", () => {
    const gatePass = itemBySuffix("01a29316-b308-7dc2-8681-bcc96628206d/3.json");
    expect(evidenceVerdict(gatePass)).toBe("pass");
    const gateFail = itemBySuffix("01a29313-cb4a-7168-97f8-1e65d7c1269a/7.json");
    expect(evidenceVerdict(gateFail)).toBe("fail");
    const implementation = itemBySuffix("01a29313-8f27-7566-8f67-69fa04edf11d/1.json");
    expect(evidenceVerdict(implementation)).toBe("pending");
    expect(evidenceVerdictLabel(implementation)).toBe("待校验");
  });

  it("counts evidence and treats a broken hash chain as failed", () => {
    const counts = evidenceCounts(demoSnapshot.evidence);
    expect(counts.total).toBe(14);
    expect(counts.verified).toBe(14);
    expect(counts.passRate).toBe(100);
    expect(counts.pass + counts.fail + counts.pending).toBe(14);
    const tampered = { ...itemBySuffix("01a29316-b308-7dc2-8681-bcc96628206d/3.json"), chain_ok: false, chain_error: "hash mismatch" };
    expect(evidenceVerdict(tampered)).toBe("fail");
    expect(evidenceVerificationItems(tampered)[0]?.ok).toBe(false);
  });

  it("filters by keyword, type, verdict, run and time window", () => {
    expect(filterEvidence(demoSnapshot.evidence, { ...baseFilters, type: "gate" })).toHaveLength(5);
    expect(filterEvidence(demoSnapshot.evidence, { ...baseFilters, type: "merge" })).toHaveLength(1);
    expect(filterEvidence(demoSnapshot.evidence, { ...baseFilters, verdict: "pending" })).toHaveLength(3);
    expect(filterEvidence(demoSnapshot.evidence, { ...baseFilters, keyword: "MULT-201" })).toHaveLength(7);
    expect(filterEvidence(demoSnapshot.evidence, { ...baseFilters, keyword: "not-there" })).toHaveLength(0);
    expect(filterEvidence(demoSnapshot.evidence, { ...baseFilters, run: "run-m1-196" })).toHaveLength(14);
    expect(filterEvidence(demoSnapshot.evidence, { ...baseFilters, run: "run-other" })).toHaveLength(0);
    const now = Date.parse("2026-12-20T12:00:00.000Z");
    expect(filterEvidence(demoSnapshot.evidence, { ...baseFilters, window: "24h" }, now)).toHaveLength(14);
    expect(filterEvidence(demoSnapshot.evidence, { ...baseFilters, window: "7d" }, now + 8 * 86400 * 1000)).toHaveLength(0);
    expect(evidenceRunIds(demoSnapshot.evidence)).toEqual(["run-m1-196"]);
  });

  it("walks the hash chain prev -> current -> next within a node", () => {
    const first = itemBySuffix("01a29313-cb4a-7168-97f8-1e65d7c1269a/1.json");
    const second = itemBySuffix("01a29313-cb4a-7168-97f8-1e65d7c1269a/2.json");
    const third = itemBySuffix("01a29313-cb4a-7168-97f8-1e65d7c1269a/3.json");
    expect(evidenceChainLinks(demoSnapshot.evidence, first).prev).toBeNull();
    expect(evidenceChainLinks(demoSnapshot.evidence, first).next).toBe(second.id);
    expect(evidenceChainLinks(demoSnapshot.evidence, second).prev).toBe(first.id);
    expect(evidenceChainLinks(demoSnapshot.evidence, second).next).toBe(third.id);
    expect(evidenceChainLinks(demoSnapshot.evidence, third).prevHash).toBe(second.hash);
    expect(evidenceChainLinks(demoSnapshot.evidence, third).next).toBe(
      "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/4.json",
    );
    const last = itemBySuffix("01a29313-cb4a-7168-97f8-1e65d7c1269a/7.json");
    expect(evidenceChainLinks(demoSnapshot.evidence, last).next).toBeNull();
    const fingerprint = evidenceChainFingerprint(demoSnapshot.evidence);
    expect(fingerprint.lastHash.length).toBeGreaterThan(0);
  });

  it("builds payload excerpts and verification items from the stored payload", () => {
    const gate = itemBySuffix("01a29313-cb4a-7168-97f8-1e65d7c1269a/7.json");
    const checks = evidenceVerificationItems(gate);
    expect(checks[0]?.label).toContain("哈希链");
    expect(checks.some((check) => check.label.includes("独立评审"))).toBe(true);
    expect(evidencePayloadExcerpt(gate, 40)).toContain("已截取前 40 字符");
    const implementation = itemBySuffix("01a29313-8f27-7566-8f67-69fa04edf11d/1.json");
    const implChecks = evidenceVerificationItems(implementation);
    expect(implChecks.some((check) => check.label === "提交与变更文件" && check.ok === true)).toBe(true);
    expect(implChecks.some((check) => check.label === "自测命令")).toBe(true);
  });

  it("shows a failed verification item list when evidence is tampered", () => {
    const evidence = JSON.parse(JSON.stringify(DEMO_EVIDENCE)) as Record<string, unknown>;
    const path = "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/7.json";
    const record = evidence[path] as Record<string, unknown>;
    record.verdict = "pass";
    const snapshot = normalizeSnapshot({
      state: DEMO_STATE as PipelineState,
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence,
      source: {
        mode: "live",
        repo: "test",
        state_branch: "pipeline/state",
        revision: "abc1234",
        synced_at: null,
        generated_at: "2026-12-20T12:00:00.000Z",
        workflow_file: "pipeline/workflow.yaml",
      },
    });
    expect(snapshot.health.hash_chain_ok).toBe(false);
    const broken = snapshot.evidence.find((item) => item.id === path);
    expect(broken).toBeTruthy();
    if (!broken) return;
    expect(evidenceVerdict(broken)).toBe("fail");
    expect(evidenceVerificationItems(broken)[0]?.ok).toBe(false);
  });

  it("expands implementation evidence into changed files, commands and a copyable reproduce command", () => {
    const implementation = itemBySuffix("01a29313-8f27-7566-8f67-69fa04edf11d/1.json");
    const view = evidenceImplementationView(implementation);
    expect(view).toBeTruthy();
    if (!view) return;
    expect(view.changed_files.length).toBeGreaterThan(0);
    expect(view.changed_files).toContain("docs/branch-naming.md");
    expect(view.commands).toHaveLength(2);
    expect(view.commands[0]?.cmd).toBe("git diff --check");
    expect(view.commands[0]?.exit_code).toBe(0);
    expect(view.commands[0]?.exit_ok).toBe(true);
    expect(view.commands[0]?.stdout_hash).toHaveLength(64);
    expect(view.commands[1]?.tail).toContain("conforms to the naming specification");
    expect(view.reproduce_command).toContain("git diff --check && ");
    expect(view.contract_refs).toContain("docs/branch-naming.md");
    expect(evidenceImplementationView(itemBySuffix("01a29313-cb4a-7168-97f8-1e65d7c1269a/7.json"))).toBeNull();
  });

  it("expands gate checks with failure hints", () => {
    const gate = itemBySuffix("01a29313-cb4a-7168-97f8-1e65d7c1269a/7.json");
    const checks = evidenceGateChecks(gate);
    expect(checks.length).toBeGreaterThan(0);
    const failed = checks.filter((check) => !check.passed);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((check) => check.hint && check.hint.length > 0)).toBe(true);
    expect(checks.filter((check) => check.passed).every((check) => check.hint === null)).toBe(true);
    expect(gateCheckFixHint("changed_files")).toContain("白名单");
    expect(gateCheckFixHint("unknown_check", "station_7")).toContain("station_7");
    expect(evidenceGateChecks(itemBySuffix("01a29313-8f27-7566-8f67-69fa04edf11d/1.json"))).toEqual([]);
  });

  it("lists review findings and marks missing findings schema as a data gap", () => {
    const review = itemBySuffix("01a29313-8f27-7566-8f67-69fa04edf11d/2.json");
    const view = evidenceReviewFindings(review);
    expect(view).toBeTruthy();
    if (!view) return;
    expect(view.verdict).toBe("reject");
    expect(view.findings_gap).toBe(false);
    expect(view.findings).toHaveLength(1);
    expect(view.findings[0]?.severity).toBe("major");
    expect(view.findings[0]?.file).toBe("docs/branch-naming.md");
    expect(view.status_label).toContain("待处理");

    const legacy = {
      ...review,
      payload: { type: "review", reviewer: "reviewer-qa", author: "dev", verdict: "approve" },
    };
    const gapView = evidenceReviewFindings(legacy);
    expect(gapView?.findings_gap).toBe(true);
    expect(gapView?.findings).toEqual([]);
    expect(evidenceReviewFindings(itemBySuffix("01a29313-8f27-7566-8f67-69fa04edf11d/1.json"))).toBeNull();
  });

  it("groups evidence by station node while preserving every item in seq order", () => {
    const groups = groupEvidenceByNode(demoSnapshot.evidence, demoSnapshot.nodes);
    expect(groups.length).toBeLessThan(demoSnapshot.evidence.length);
    expect(groups.flatMap((group) => group.items)).toHaveLength(demoSnapshot.evidence.length);
    const uniqueKeys = new Set(groups.map((group) => group.key));
    expect(uniqueKeys.size).toBe(groups.length);
    const blockedGroup = groups.find((group) => group.node_identifier === "MULT-201");
    expect(blockedGroup).toBeTruthy();
    expect(blockedGroup?.station_name).toBeTruthy();
    const seqs = blockedGroup?.items.map((item) => item.seq) ?? [];
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(blockedGroup?.items.every((item) => item.node_id === blockedGroup?.node_id)).toBe(true);
  });
});
