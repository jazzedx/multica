import { describe, expect, it } from "vitest";
import { parseYaml } from "@multica/custom-omac/server/pipeline/yaml-lite";
import {
  buildConfigFromForm,
  configDiff,
  DEFAULT_SETTINGS_CONFIG,
  formFromConfig,
  parseSettingsEnvelope,
  renderConfigYaml,
  type PipelineSettingsConfig,
} from "./settings-model";

function sampleConfig(): PipelineSettingsConfig {
  return {
    ...DEFAULT_SETTINGS_CONFIG,
    project: "流水线定制",
    workflow: "线性研发流水线",
    max_parallel: 3,
    max_retries: 2,
    merge_strategy: "squash",
    gate: {
      ...DEFAULT_SETTINGS_CONFIG.gate,
      path_allowlist: ["packages/**", "docs/**"],
      required_evidence: ["implementation", "review"],
      require_ci_green: true,
    },
  };
}

describe("settings model", () => {
  it("round-trips a config through the form without losing fields", () => {
    const base = sampleConfig();
    const form = formFromConfig(base);
    const built = buildConfigFromForm(base, form);
    expect(built.ok).toBe(true);
    expect(built.errors).toHaveLength(0);
    expect(built.config).toEqual(base);
    expect(configDiff(base, built.config)).toHaveLength(0);
  });

  it("rejects illegal values and locked rule toggles", () => {
    const base = sampleConfig();
    const form = formFromConfig(base);
    const invalid = buildConfigFromForm(base, {
      ...form,
      max_parallel: "0",
      max_retries: "-1",
      escalation_exit_code: "200",
      state_branch: "  ",
      rules: { ...form.rules, independent_review: false, evidence_chain: false },
    });
    expect(invalid.ok).toBe(false);
    const fields = invalid.errors.map((issue) => issue.field);
    expect(fields).toContain("max_parallel");
    expect(fields).toContain("max_retries");
    expect(fields).toContain("escalation_exit_code");
    expect(fields).toContain("state_branch");
    expect(fields).toContain("locked");
    expect(invalid.config.gate.rules.independent_review).toBe(true);
    expect(invalid.config.gate.rules.evidence_chain).toBe(true);

    const nonNumeric = buildConfigFromForm(base, { ...form, max_parallel: "abc" });
    expect(nonNumeric.ok).toBe(false);
    expect(nonNumeric.errors.some((issue) => issue.message.includes("整数"))).toBe(true);

    const badStrategy = buildConfigFromForm(base, { ...form, merge_strategy: "ff-only" });
    expect(badStrategy.ok).toBe(false);
    expect(badStrategy.errors.some((issue) => issue.field === "merge_strategy")).toBe(true);
  });

  it("computes confirm diffs for changed settings", () => {
    const base = sampleConfig();
    const form = formFromConfig(base);
    const next = buildConfigFromForm(base, {
      ...form,
      merge_strategy: "rebase",
      max_parallel: "4",
      require_ci_green: false,
      path_allowlist: "packages/**\ndocs/**\nscripts/**",
    });
    expect(next.ok).toBe(true);
    const diffs = configDiff(base, next.config);
    expect(diffs.map((item) => item.label)).toEqual(
      expect.arrayContaining(["合并策略", "最大并行节点", "要求 CI 通过后才允许合并", "路径白名单"]),
    );
    expect(diffs.find((item) => item.label === "合并策略")?.after).toBe("rebase");
  });

  it("renders YAML that matches the control loop's YAML subset", () => {
    const config = sampleConfig();
    const yaml = renderConfigYaml(config);
    expect(yaml).toContain("project: 流水线定制");
    expect(yaml).toContain("max_parallel: 3");
    expect(yaml).toContain("merge_strategy: squash");
    expect(yaml).toContain("require_ci_green: true");
    const parsed = parseYaml(yaml) as Record<string, unknown>;
    expect(parsed.project).toBe("流水线定制");
    expect(parsed.max_parallel).toBe(3);
    expect(parsed.merge_strategy).toBe("squash");
    expect(parsed.gate).toMatchObject({
      require_ci_green: true,
      required_evidence: ["implementation", "review"],
      path_allowlist: ["packages/**", "docs/**"],
    });
  });

  it("parses availability, read-only reasons and malformed payloads defensively", () => {
    expect(parseSettingsEnvelope(null)).toBeNull();
    expect(parseSettingsEnvelope({ available: false, code: "config_invalid", message: "坏配置" })).toEqual({
      available: false,
      code: "config_invalid",
      message: "坏配置",
    });
    const parsed = parseSettingsEnvelope({
      available: true,
      repo: "repo",
      path: ".pipeline/config.yaml",
      exists: true,
      config: sampleConfig(),
      yaml: "project: x",
      editable: false,
      read_only_reason: "当前工作区角色为 member",
      saved_at: "2026-12-20T12:00:00.000Z",
    });
    expect(parsed?.available).toBe(true);
    if (parsed?.available) {
      expect(parsed.editable).toBe(false);
      expect(parsed.read_only_reason).toContain("member");
      expect(parsed.config.max_parallel).toBe(3);
    }
  });
});
