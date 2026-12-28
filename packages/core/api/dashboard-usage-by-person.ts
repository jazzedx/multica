import { z } from "zod";

// GET /api/dashboard/usage/by-person. A user id of "" is the bucket of runs
// with no accountable human (unattributed).
const PersonModelUsageSchema = z.object({
  provider: z.string().default(""),
  model: z.string().default(""),
  input_tokens: z.number().default(0),
  output_tokens: z.number().default(0),
  cache_read_tokens: z.number().default(0),
  cache_write_tokens: z.number().default(0),
  cost_usd_ticks: z.number().optional(),
  uncosted_input_tokens: z.number().optional(),
  uncosted_output_tokens: z.number().optional(),
  uncosted_cache_read_tokens: z.number().optional(),
  uncosted_cache_write_tokens: z.number().optional(),
  task_count: z.number().default(0),
}).loose();

const DashboardUsageByPersonSchema = z.object({
  user_id: z.string().default(""),
  user_name: z.string().default(""),
  models: z.array(PersonModelUsageSchema).catch([]),
  total_seconds: z.number().default(0),
  task_count: z.number().default(0),
  metered_task_count: z.number().optional().catch(undefined),
  failed_count: z.number().default(0),
  cancelled_count: z.number().default(0),
}).loose();

export const DashboardUsageByPersonListSchema = z.array(DashboardUsageByPersonSchema);

export type DashboardUsageByPerson = z.infer<typeof DashboardUsageByPersonSchema>;
