import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  configToJson,
  defaultConfig,
  parseConfigYaml,
  pipelineConfigSchema,
  serializeConfigYaml,
  type PipelineConfig,
} from "@multica/custom-omac/server/pipeline/config";

export const CONFIG_RELATIVE_PATH = ".pipeline/config.yaml";

export type ReadConfigResult =
  | {
      ok: true;
      exists: boolean;
      path: string;
      config: PipelineConfig;
      yaml: string;
      saved_at: string | null;
    }
  | { ok: false; code: "config_invalid" | "config_unreadable"; message: string };

export interface WriteConfigSuccess {
  ok: true;
  path: string;
  config: PipelineConfig;
  yaml: string;
  saved_at: string;
}

export interface WriteConfigFailure {
  ok: false;
  stage: "validate" | "write";
  error: string;
  errors?: string[];
}

function describeZodIssues(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): string[] {
  return issues.map((issue) => {
    const field = issue.path.map((part) => String(part)).join(".") || "config";
    return `${field}: ${issue.message}`;
  });
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const maybe = error as Error & { issues?: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }> };
    if (Array.isArray(maybe.issues)) return describeZodIssues(maybe.issues).join("; ");
    return error.message;
  }
  return String(error);
}

/** Reads `.pipeline/config.yaml` with the control loop's canonical schema. */
export async function readPipelineConfig(repoPath: string): Promise<ReadConfigResult> {
  const filePath = path.join(repoPath, CONFIG_RELATIVE_PATH);
  let raw: string;
  let savedAt: string | null = null;
  try {
    raw = await readFile(filePath, "utf8");
    const info = await stat(filePath);
    savedAt = info.mtime.toISOString();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      const fallback = defaultConfig();
      return {
        ok: true,
        exists: false,
        path: CONFIG_RELATIVE_PATH,
        config: fallback,
        yaml: serializeConfigYaml(fallback),
        saved_at: null,
      };
    }
    return {
      ok: false,
      code: "config_unreadable",
      message: `无法读取 ${CONFIG_RELATIVE_PATH}：${describeError(error)}`,
    };
  }
  try {
    const parsed = parseConfigYaml(raw);
    const normalized = pipelineConfigSchema.parse(parsed);
    return {
      ok: true,
      exists: true,
      path: CONFIG_RELATIVE_PATH,
      config: normalized,
      yaml: serializeConfigYaml(normalized),
      saved_at: savedAt,
    };
  } catch (error) {
    return {
      ok: false,
      code: "config_invalid",
      message: `${CONFIG_RELATIVE_PATH} 不符合控制循环配置 schema：${describeError(error)}`,
    };
  }
}

function lockedRuleErrors(raw: unknown): string[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const gate = (raw as Record<string, unknown>).gate;
  if (!gate || typeof gate !== "object" || Array.isArray(gate)) return [];
  const rules = (gate as Record<string, unknown>).rules;
  if (!rules || typeof rules !== "object" || Array.isArray(rules)) return [];
  const record = rules as Record<string, unknown>;
  const errors: string[] = [];
  if (record.independent_review === false) {
    errors.push("gate.rules.independent_review: 强制独立评审为锁定项，不可关闭");
  }
  if (record.evidence_chain === false) {
    errors.push("gate.rules.evidence_chain: 证据只追加不可改写为锁定项，不可关闭");
  }
  return errors;
}

export type ValidateConfigResult =
  | { ok: true; config: PipelineConfig; yaml: string }
  | { ok: false; errors: string[] };

/** Validates a posted config against `pipelineConfigSchema` and locked rules. */
export function validateConfigInput(raw: unknown): ValidateConfigResult {
  const errors = lockedRuleErrors(raw);
  const parsed = pipelineConfigSchema.safeParse(raw);
  if (!parsed.success) {
    errors.push(...describeZodIssues(parsed.error.issues));
  }
  if (errors.length > 0) return { ok: false, errors };
  if (!parsed.success) return { ok: false, errors: ["config: 配置格式不合法"] };
  return { ok: true, config: parsed.data, yaml: serializeConfigYaml(parsed.data) };
}

/** Validates and writes `.pipeline/config.yaml` atomically (temp file + rename). */
export async function writePipelineConfig(
  repoPath: string,
  raw: unknown,
): Promise<WriteConfigSuccess | WriteConfigFailure> {
  const validation = validateConfigInput(raw);
  if (!validation.ok) {
    return {
      ok: false,
      stage: "validate",
      error: validation.errors.join("; "),
      errors: validation.errors,
    };
  }
  const filePath = path.join(repoPath, CONFIG_RELATIVE_PATH);
  const directory = path.dirname(filePath);
  const yaml = validation.yaml;
  try {
    await mkdir(directory, { recursive: true });
    const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(temporary, yaml, "utf8");
      await rename(temporary, filePath);
    } catch {
      await rm(temporary, { force: true }).catch(() => undefined);
      await writeFile(filePath, yaml, "utf8");
    }
    const info = await stat(filePath);
    return {
      ok: true,
      path: CONFIG_RELATIVE_PATH,
      config: validation.config,
      yaml,
      saved_at: info.mtime.toISOString(),
    };
  } catch (error) {
    return {
      ok: false,
      stage: "write",
      error: `写入 ${CONFIG_RELATIVE_PATH} 失败：${describeError(error)}`,
    };
  }
}

/** Serializes the config exactly as the control loop reads/writes it. */
export function configAsJson(config: PipelineConfig): Record<string, unknown> {
  return configToJson(config);
}
