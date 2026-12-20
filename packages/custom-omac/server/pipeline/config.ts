import { z } from "zod";
import { parseYaml, stringifyYaml, type YamlValue } from "./yaml-lite.ts";

export const DEFAULT_STATE_BRANCH = "pipeline/state";
export const DEFAULT_STATE_FILE = "pipeline/state.json";
export const DEFAULT_WORKFLOW_FILE = "pipeline/workflow.yaml";
export const DEFAULT_EVIDENCE_DIR = "evidence";
export const DEFAULT_EVIDENCE_SCHEMA_DIR = "packages/custom-omac/server/pipeline/fixtures";
export const DEFAULT_ESCALATION_EXIT_CODE = 20;

const gateRuleTogglesSchema = z
  .object({
    schema: z.boolean().default(true),
    evidence_chain: z.boolean().default(true),
    required_evidence: z.boolean().default(true),
    independent_review: z.boolean().default(true),
    commands: z.boolean().default(true),
    ci: z.boolean().default(true),
    changed_files: z.boolean().default(true),
  })
  .strict();

export const pipelineConfigSchema = z
  .object({
    project: z.string().trim().default(""),
    workflow: z.string().trim().default(""),
    root_issue: z.string().trim().min(1).optional(),
    run_id: z.string().trim().min(1).optional(),
    max_parallel: z.number().int().min(1).max(64).default(1),
    max_retries: z.number().int().min(0).max(20).default(2),
    merge_strategy: z.enum(["squash", "merge", "rebase"]).default("squash"),
    escalation_exit_code: z.number().int().min(1).max(125).default(DEFAULT_ESCALATION_EXIT_CODE),
    evidence_schema_dir: z.string().trim().min(1).default(DEFAULT_EVIDENCE_SCHEMA_DIR),
    state_branch: z.string().trim().min(1).default(DEFAULT_STATE_BRANCH),
    state_file: z.string().trim().min(1).default(DEFAULT_STATE_FILE),
    workflow_file: z.string().trim().min(1).default(DEFAULT_WORKFLOW_FILE),
    evidence_dir: z.string().trim().min(1).default(DEFAULT_EVIDENCE_DIR),
    multica_bin: z.string().trim().min(1).optional(),
    workspace_id: z.string().trim().min(1).optional(),
    agents: z.record(z.string(), z.string()).default({}),
    gate: z
      .object({
        rules: gateRuleTogglesSchema.default({
          schema: true,
          evidence_chain: true,
          required_evidence: true,
          independent_review: true,
          commands: true,
          ci: true,
          changed_files: true,
        }),
        path_allowlist: z.array(z.string().trim().min(1)).default(["packages/**", "docs/**", "scripts/**"]),
        required_evidence: z
          .array(z.enum(["implementation", "review"]))
          .default(["implementation", "review"]),
        require_ci_green: z.boolean().default(true),
      })
      .default({
        rules: {
          schema: true,
          evidence_chain: true,
          required_evidence: true,
          independent_review: true,
          commands: true,
          ci: true,
          changed_files: true,
        },
        path_allowlist: ["packages/**", "docs/**", "scripts/**"],
        required_evidence: ["implementation", "review"],
        require_ci_green: true,
      }),
  })
  .strict();

export type PipelineConfig = z.infer<typeof pipelineConfigSchema>;

export function defaultConfig(overrides: Partial<PipelineConfig> = {}): PipelineConfig {
  return pipelineConfigSchema.parse(overrides);
}

export function serializeConfigYaml(config: PipelineConfig): string {
  const parsed = pipelineConfigSchema.parse(config);
  const value = JSON.parse(JSON.stringify(parsed)) as YamlValue;
  return stringifyYaml(value);
}

export function parseConfigYaml(source: string): PipelineConfig {
  const raw = parseYaml(source);
  return pipelineConfigSchema.parse(raw);
}

export function configToJson(config: PipelineConfig): Record<string, unknown> {
  return JSON.parse(JSON.stringify(pipelineConfigSchema.parse(config))) as Record<string, unknown>;
}
