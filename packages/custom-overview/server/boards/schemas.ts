import { z } from "zod";

const id = z.string().min(1);
const text = z.string().nullish().catch(undefined);
const name = z.string().catch("");
const base = z.object({ id, created_at: z.string().catch("") });
export const workspace = z.object({ id, slug: text, name: text });
export const member = base.extend({ user_id: id, workspace_id: text, name, role: text, kind: text });
export const agent = base.extend({
  name,
  description: text,
  status: text,
  archived_at: text,
  avatar_url: text,
});
export const squad = base.extend({
  name,
  description: text,
  handoff_mode: text,
  leader_id: text,
  archived_at: text,
});
export const seat = z.object({ member_id: id, member_type: text, role: text });
export const project = base.extend({ title: name, description: text, status: text, archived_at: text });
export const autopilot = z.object({ name: text, title: text, status: text });
export const issue = base.extend({
  number: z.number().int().positive(),
  identifier: id,
  title: name,
  status: id,
  status_category: text,
  priority: text,
  assignee_type: text,
  assignee_id: text,
  creator_type: text,
  creator_id: text,
  requester_id: text,
  parent_issue_id: text,
  project_id: text,
  stage: z.number().nullish().catch(undefined),
  updated_at: text,
  last_activity_at: text,
});
export const event = base.extend({
  type: id,
  action: text,
  actor_type: text,
  actor_id: text,
  actor_name: text,
  content: text,
  comment_type: text,
  source_task_id: text,
  deleted_at: text,
  details: z.record(z.string(), z.unknown()).nullish().catch(undefined),
});
const party = z.object({ id: text }).nullish().catch(undefined);
export const attribution = z.object({
  delegated_from_task_id: text,
  retry_of_task_id: text,
  rerun_of_task_id: text,
  initiator: party,
  originator: party,
  evidence: z.object({ kind: text, ref_id: text }).nullish().catch(undefined),
});
export const task = base.extend({
  agent_id: id,
  issue_id: text,
  squad_id: text,
  is_leader_task: z.boolean().nullish().catch(undefined),
  kind: text,
  status: id,
  attempt: z.number().nullish().catch(undefined),
  wakeup_system_rule: z.boolean().nullish().catch(undefined),
  dispatched_at: text,
  started_at: text,
  completed_at: text,
  failure_reason: text,
  error: text,
  trigger_summary: text,
  cancelled_by: z.object({ name: text }).nullish().catch(undefined),
  attribution: attribution.nullish().catch(undefined),
});
export const batchEvents = z.object({
  timelines: z.record(z.string(), z.array(event)),
  individual: z.array(id).default([]),
});
export const issuePage = z.object({
  issues: z.array(issue),
  total: z.number().nonnegative().int().optional(),
  has_more: z.boolean().optional(),
});
export const projects = z.object({ projects: z.array(project) });
export const autopilots = z.object({ autopilots: z.array(autopilot) });
