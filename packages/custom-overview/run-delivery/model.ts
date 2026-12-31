import { z } from "zod";
import { parseWithFallback } from "@multica/core/api";
import type { AgentTask } from "@multica/core/types";

const count = z.int().nonnegative().nullable().catch(null);
const flag = z.boolean().nullable().catch(null);
const label = z.string().regex(/^[a-z0-9][a-z0-9_.:/-]{0,119}$/i)
  .refine((value) => !/(secret|password|authorization|bearer|api[_-]?key|access[_-]?token|session[_-]?id|sk-|gh[pousr]_|glpat-|:\/\/|\.\.)/i.test(value))
  .catch("");
const stamp = z.iso.datetime({ offset: true }).catch("");
const kind = z.enum(["rerun", "retry", "wakeup", "delegated_failure", "delegation", "run"]).catch("run");
const reference = z.uuid().catch("");
const session = z.object({
  resume_status: z.enum(["not_requested", "resumed", "rejected", "new_session", "unknown"]).catch("unknown"),
  resume_reason: z.enum([
    "resume_rejected", "fresh_session_fallback", "working_directory_changed", "session_unavailable",
    "session_changed", "identity_changed", "configuration_changed", "permission_changed", "role_changed",
  ]).nullable().catch(null),
  resume_requested: flag,
  resumed: flag,
  resume_rejected: flag,
  work_dir_matches: flag,
});
const diagnostics = z.object({
  step: z.enum(["preflight", "environment", "launch", "recovery"]).nullable().catch(null),
  component: z.enum(["multica", "agent", "git", "workdir", "daemon"]).nullable().catch(null),
  version: z.string().regex(/^v?\d+(?:\.\d+){1,3}$/).catch(""),
  operation: z.enum([
    "resolve_executable", "stat_executable", "check_workdir", "validate_task_identity", "prepare_environment",
    "read_file", "write_file", "create_directory", "execute", "read_repository", "write_repository",
    "verify_certificate", "check_process", "observe_process",
  ]).nullable().catch(null),
  path: z.enum(["[executable]", "[workdir]", "[file]"]).nullable().catch(null),
  system_error_code: z.enum([
    "SEC_E_UNTRUSTED_ROOT", "CERTIFICATE_UNTRUSTED", "REPOSITORY_READ_DENIED", "REPOSITORY_WRITE_DENIED", "ACCESS_DENIED",
    "WINERROR_5", "EXECUTABLE_NOT_FOUND", "DIRECTORY_UNAVAILABLE", "UNKNOWN",
  ]).catch("UNKNOWN"),
  exit_code: z.int().nullable().catch(null),
  evidence_source: z.enum(["os", "runtime", "daemon", "process_group"]).nullable().catch(null),
  observed_at: stamp,
  at: stamp,
});
const outcome = session.extend({
  stop_reason_class: z.enum(["completed", "output_limit", "cancelled", "interrupted", "error", "unreported", "unknown"]).nullable().catch(null),
  relation_kind: kind,
  parent_run_id: reference,
  requested_max_output_tokens: count,
  sent_max_output_tokens: count,
  effective_max_output_tokens: count,
  last_turn_output_tokens: count,
  run_output_tokens: count,
  context_window_tokens: count,
  reasoning_tokens: count,
  visible_output_tokens: count,
  usage_basis: z.enum(["turn", "run"]).nullable().catch(null),
  limit_source: z.enum(["adapter", "runtime", "provider", "gateway", "config", "model", "model_service"]).nullable().catch(null),
  reported_model: label,
  model: label,
  turn_id: label,
  diagnostics: diagnostics.nullable().catch(null),
});
export type Outcome = z.infer<typeof outcome>;

export function readOutcome(task: Pick<AgentTask, "outcome">) {
  return parseWithFallback<Outcome | null>(task.outcome ?? null, outcome.nullable(), null, {
    endpoint: "task-run/outcome", sensitive: true,
  });
}

export const dispatchSchema = z.object({
  receipts: z.array(session.extend({
    request_id: z.string().min(1),
    source_run_id: reference,
    requested_run_id: reference,
    requested_session_ref: z.string().regex(/^[a-f0-9]{24}$/).catch(""),
    actual_session_ref: z.string().regex(/^[a-f0-9]{24}$/).catch(""),
    actual_run_id: reference,
    relation_kind: kind,
    purpose: kind,
    effect_state: z.enum(["queued", "started", "completed", "failed", "cancelled", "unknown"]).catch("unknown"),
    blocked_reason: z.enum([
      "awaiting_dispatch", "effect_unknown", "process_unknown", "process_running", "quota_exhausted",
      "confirmation_required", "cancelled", "unknown",
    ]).nullish().catch("unknown"),
    updated_at: stamp,
  })),
});
export type Dispatch = z.infer<typeof dispatchSchema>["receipts"][number];

const text = z.string().catch("");
const stage = z.enum(["technical", "release", "online"]);
const checkSchema = z.object({
  stage,
  version: z.string(),
  decision: z.enum(["passed", "returned"]),
  reason: z.string(),
  code_check: text.optional(),
  allowed_case: text.optional(),
  denied_case: text.optional(),
  authorization: text.optional(),
  rollback: text.optional(),
});
export type Verification = z.infer<typeof checkSchema>;
export const deliverySchema = z.object({
  run_id: z.string().min(1),
  issue_revision: z.int().positive().catch(0),
  scope_changed: z.boolean().default(false).catch(true),
  revision: z.int().nonnegative(),
  delivery: z.object({
    change: z.object({ track: z.enum(["fix", "project"]), version: z.string(), self_test: z.string() }).optional(),
    delivered_scope: z.string(),
    remaining_scope: text,
    next_action: text,
    blocking_reason: text,
    handoff_owner: text,
    artifact_refs: z.array(z.uuid()).nullish().transform((ids) => ids ?? []),
    created_at: stamp,
  }).nullable(),
  receipt: z.object({
    decision: z.enum(["received", "returned", "unknown"]).catch("unknown"),
    revision: z.int().nonnegative(),
    reason: text,
    created_at: stamp,
  }).nullable().default(null),
  acceptance: z.enum(["pending", "accepted", "returned", "unknown"]).catch("unknown"),
  pending_check: z.union([stage, z.literal("returned")]).optional(),
  can_check: z.boolean().catch(false),
  checks: z.partialRecord(stage, checkSchema.extend({ created_at: stamp })).optional(),
  can_edit: z.boolean().catch(false),
  can_receive: z.boolean().catch(false),
  required_track: z.enum(["fix", "project"]).optional(),
  can_accept: z.boolean().catch(false),
  can_review: z.boolean().catch(false),
});
export type Delivery = z.infer<typeof deliverySchema>;
export type DeliveryDraft = Omit<NonNullable<Delivery["delivery"]>, "created_at">;
export type Acceptance = { decision: "approve" | "return"; reason: string };
export type Decision = { decision: "received" | "returned"; reason: string };

export function currentReceipt(data: Delivery) {
  return !data.scope_changed && data.delivery && data.receipt?.revision === data.revision ? data.receipt : null;
}

export function reviewState(data: Delivery) {
  const receipt = currentReceipt(data);
  const received = receipt?.decision === "received";
  const acceptance = received ? data.acceptance : "pending";
  const actionable = data.issue_revision > 0 && data.acceptance !== "unknown" && data.acceptance !== "accepted";
  return {
    receipt,
    acceptance,
    edit: actionable && data.can_edit,
    receive: actionable && !data.scope_changed && data.can_receive && !!data.delivery && !receipt,
    accept: !data.pending_check && data.can_accept && data.issue_revision > 0 && received && acceptance === "pending",
    review: !data.pending_check && data.can_review && data.issue_revision > 0 && received && acceptance === "pending",
  };
}

type Run = Pick<AgentTask, "status" | "failure_reason" | "stop_reason_class" | "cancelled_by" | "reassigned_to_task_id" | "cancelled_by_comment_change">;

// Control decisions outrank late provider frames. No inference from logs, token
// counts or matching session IDs, even for clients that predate run outcomes.
export function runReason(task: Run, result: Outcome | null) {
  if (task.status === "cancelled" || task.failure_reason === "user_cancelled" || task.failure_reason === "manual") {
    return task.reassigned_to_task_id || task.cancelled_by_comment_change ? "withdrawn" : "stopped";
  }
  if (task.status !== "failed" && task.status !== "completed") return "active";
  switch (task.failure_reason) {
    case "agent_error.context_overflow": return "context";
    case "agent_error.provider_quota_limit": return "quota";
    case "agent_error.provider_capacity_or_rate_limit": return "rate";
    case "agent_error.provider_auth_or_access":
    case "runtime_access_denied":
    case "invalid_task_identity": return "auth";
  }
  const stop = task.stop_reason_class || result?.stop_reason_class;
  if (stop === "output_limit") return "output";
  if (stop === "cancelled") return "stopped";
  if (task.status === "completed") return stop === "completed" ? "normal" : "unreported";
  switch (result?.diagnostics?.system_error_code) {
    case "SEC_E_UNTRUSTED_ROOT":
    case "CERTIFICATE_UNTRUSTED": return "certificate";
    case "REPOSITORY_READ_DENIED": return "repository";
    case "REPOSITORY_WRITE_DENIED": return "repositoryWrite";
    case "ACCESS_DENIED":
    case "WINERROR_5": return "access";
    case "EXECUTABLE_NOT_FOUND": return "tool";
    case "DIRECTORY_UNAVAILABLE": return "directory";
  }
  if (task.failure_reason === "environment_prepare_failed" || result?.diagnostics?.step) return "startup";
  if (stop === "interrupted") return "interrupted";
  return "unknown";
}
