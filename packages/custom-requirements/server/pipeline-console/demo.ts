import { defaultConfig } from "@multica/custom-omac/server/pipeline/config";
import { parseYaml, type YamlValue } from "@multica/custom-omac/server/pipeline/yaml-lite";
import type { SnapshotEnvelope } from "../../pipeline-console/model";
import {
  parseWorkflowMappingToDefinition,
  type WorkflowDefinition,
  type WorkflowEnvelope,
} from "../../pipeline-console/workflow-definition";
import { DEMO_EVIDENCE, DEMO_FILE_TIMES, DEMO_STATE, DEMO_WORKFLOW_YAML } from "./fixture";
import { normalizeSnapshot, type PipelineState } from "./normalize";

const DEFAULT_STATE_BRANCH = "pipeline/state";
const DEFAULT_WORKFLOW_FILE = "pipeline/workflow.yaml";

const DEMO_INSTRUCTIONS: Record<string, string> = {
  backlog: "需求池：尚未排期的需求在此停放，确认排期后进入待办。",
  todo: "待办：进入本列后由方案设计智能体执行设计并进入方案确认。",
  flow_design:
    "输出方案设计：范围边界、技术方案、影响面与实施步骤，完成后进入方案确认。",
  flow_design_review: "人工确认方案边界与需求理解，确认后进入开发中，退回则回到方案设计。",
  flow_dev:
    "按已确认的方案在独立任务分支实现代码与单元测试，记录变更文件与自测结果，完成后进入 AI 代码自审。",
  flow_self_review: "AI 代码自审：检查代码规范、Diff 覆盖率与安全漏洞，通过后进入业务验证。",
  flow_test:
    "业务验证：按验收标准执行测试与回归，记录用例、结果与证据，通过后进入人工验收。",
  flow_review:
    "人工验收：基于《验收证据包》确认业务效果，通过后进入待合并/批量发版，退回则回到开发中。",
  flow_merge:
    "按仓库规则创建 PR 并合入默认集成分支，合并后清理任务分支，完成后进入已完成。",
  blocked: "阻塞/需介入：请负责人排查后恢复到开发中或退回方案设计。",
  done: "流程完成，保留证据链与合并结果记录。",
  cancelled: "流程取消。",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Bundled demo snapshot, explicitly labeled and never mixed with live data. */
export function loadDemoEnvelope(now: number = Date.now()): SnapshotEnvelope {
  const snapshot = normalizeSnapshot({
    state: DEMO_STATE as PipelineState,
    workflowYaml: DEMO_WORKFLOW_YAML,
    evidence: DEMO_EVIDENCE,
    fileTimes: DEMO_FILE_TIMES,
    pathAllowlist: {
      paths: defaultConfig().gate.path_allowlist,
      status: "default",
      note: "演示数据使用控制循环默认白名单",
    },
    source: {
      mode: "demo",
      repo: "ps-harness-platform",
      state_branch: DEFAULT_STATE_BRANCH,
      revision: "run-m1-196",
      synced_at: "2026-12-20T11:22:19.759Z",
      state_branch_updated_at: "2026-12-20T11:22:19.759Z",
      generated_at: new Date(now).toISOString(),
      workflow_file: DEFAULT_WORKFLOW_FILE,
    },
    facts: {
      initiator: "XHB",
    },
    now,
  });
  snapshot.source.revision_short = "run-m1-196";
  return { available: true, snapshot };
}

function demoDefinitionFromYaml(yaml: string): WorkflowDefinition | null {
  let parsed: YamlValue;
  try {
    parsed = parseYaml(yaml);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const definition = parseWorkflowMappingToDefinition(parsed);
  if (!definition) return null;
  return {
    ...definition,
    source: "demo",
    editable: false,
    read_only_reason:
      "演示数据模式：仅预览演示工作流映射，不写回原生工作流；切换到真实数据后可编辑并保存。",
    steps: definition.steps.map((step) => ({
      ...step,
      instructions: step.instructions || DEMO_INSTRUCTIONS[step.status_key] || "",
    })),
  };
}

/** Read-only demo workflow definition for `?mode=demo`. */
export function loadDemoWorkflowEnvelope(): WorkflowEnvelope {
  const definition = demoDefinitionFromYaml(DEMO_WORKFLOW_YAML);
  if (!definition) {
    return { available: false, code: "workflow_invalid", message: "演示工作流定义无法解析" };
  }
  return {
    available: true,
    repo: "ps-harness-platform",
    branch: DEFAULT_STATE_BRANCH,
    revision: "run-m1-196",
    active_id: definition.id,
    workflows: [definition],
  };
}
