import { z } from "zod";

const id = z.string().min(1);
const text = z.string().nullish().catch(undefined);
const name = z.string().catch("");
const base = z.object({ id, created_at: z.string().catch("") });
export const workspace = z.object({ id, slug: text, name: text });
export const member = base.extend({ user_id: id, workspace_id: text, name, role: text, kind: text });
// Parse only the fields the collaboration graph reads, so unrelated text
// (descriptions, failure messages) never enters a board response.
export const agent = base.extend({ name, archived_at: text });
export const squad = base.extend({ name, leader_id: text, archived_at: text });
export const seat = z.object({ member_id: id });
export const project = base.extend({ title: name });
export const issue = base.extend({
  number: z.number().int().positive(),
  identifier: id,
  title: name,
  status: id,
  status_category: text,
  assignee_type: text,
  assignee_id: text,
  creator_id: text,
  requester_id: text,
  project_id: text,
  updated_at: text,
  last_activity_at: text,
});
export const event = base.extend({
  type: id,
  action: text,
  actor_id: text,
  content: text,
  comment_type: text,
  deleted_at: text,
  details: z.record(z.string(), z.unknown()).nullish().catch(undefined),
});
const party = z.object({ id: text }).nullish().catch(undefined);
const attribution = z.object({ delegated_from_task_id: text, initiator: party });
export const task = base.extend({
  agent_id: id,
  issue_id: text,
  squad_id: text,
  status: id,
  dispatched_at: text,
  started_at: text,
  completed_at: text,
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
