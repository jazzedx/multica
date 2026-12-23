import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  configToJson,
  defaultConfig,
  parseConfigYaml,
  type PipelineConfig,
} from "@multica/custom-omac/server/pipeline/config";
import {
  readPipelineConfig,
  validateConfigInput,
  writePipelineConfig,
} from "./config-store";

let repoDir = "";

beforeEach(async () => {
  repoDir = await mkdtemp(path.join(os.tmpdir(), "pipeline-config-test-"));
});

afterEach(async () => {
  await rm(repoDir, { recursive: true, force: true });
});

function sampleConfig(): PipelineConfig {
  return defaultConfig({
    project: "流水线定制",
    workflow: "线性研发流水线",
    max_parallel: 4,
    max_retries: 3,
    merge_strategy: "rebase",
    escalation_exit_code: 20,
    gate: {
      rules: {
        schema: true,
        evidence_chain: true,
        required_evidence: true,
        independent_review: true,
        commands: true,
        ci: false,
        changed_files: true,
      },
      path_allowlist: ["packages/**", "docs/**"],
      required_evidence: ["implementation", "review"],
      require_ci_green: false,
    },
  });
}

describe("pipeline config store", () => {
  it("reads defaults when .pipeline/config.yaml does not exist", async () => {
    const result = await readPipelineConfig(repoDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.exists).toBe(false);
    expect(result.config).toEqual(defaultConfig());
    expect(result.yaml).toContain("max_parallel: 1");
  });

  it("writes config and reads it back through the control loop schema", async () => {
    const config = sampleConfig();
    const written = await writePipelineConfig(repoDir, configToJson(config));
    expect(written.ok).toBe(true);
    if (!written.ok) return;
    expect(written.path).toBe(".pipeline/config.yaml");
    expect(written.saved_at).toBeTruthy();

    const onDisk = await readFile(path.join(repoDir, ".pipeline", "config.yaml"), "utf8");
    // The control loop CLI reads this exact file through parseConfigYaml.
    expect(parseConfigYaml(onDisk)).toEqual(config);

    const read = await readPipelineConfig(repoDir);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.exists).toBe(true);
    expect(read.config).toEqual(config);
    expect(read.config.merge_strategy).toBe("rebase");
    expect(read.config.gate.rules.ci).toBe(false);
  });

  it("rejects illegal values and leaves the existing file untouched", async () => {
    const initial = sampleConfig();
    const seeded = await writePipelineConfig(repoDir, configToJson(initial));
    expect(seeded.ok).toBe(true);
    const before = await readFile(path.join(repoDir, ".pipeline", "config.yaml"), "utf8");

    const illegal = configToJson(initial) as Record<string, unknown>;
    illegal.max_parallel = 0;
    illegal.merge_strategy = "ff-only";
    const rejected = await writePipelineConfig(repoDir, illegal);
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.stage).toBe("validate");
    expect(rejected.errors?.some((item) => item.includes("max_parallel"))).toBe(true);
    expect(rejected.errors?.some((item) => item.includes("merge_strategy"))).toBe(true);

    const after = await readFile(path.join(repoDir, ".pipeline", "config.yaml"), "utf8");
    expect(after).toBe(before);

    const validation = validateConfigInput(illegal);
    expect(validation.ok).toBe(false);
  });

  it("refuses to disable locked gate rules", async () => {
    const config = configToJson(sampleConfig()) as Record<string, unknown>;
    const gate = config.gate as Record<string, unknown>;
    const rules = gate.rules as Record<string, unknown>;
    rules.independent_review = false;
    rules.evidence_chain = false;
    const rejected = await writePipelineConfig(repoDir, config);
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.errors?.some((item) => item.includes("independent_review"))).toBe(true);
    expect(rejected.errors?.some((item) => item.includes("evidence_chain"))).toBe(true);
  });

  it("reports a malformed existing config instead of silently defaulting", async () => {
    await writePipelineConfig(repoDir, configToJson(sampleConfig()));
    await writeFile(path.join(repoDir, ".pipeline", "config.yaml"), "max_parallel: 0\n", "utf8");
    const read = await readPipelineConfig(repoDir);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.code).toBe("config_invalid");
    expect(read.message).toContain("max_parallel");
  });
});
