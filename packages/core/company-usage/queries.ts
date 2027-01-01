import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../api";
import { parseWithFallback } from "../api/schema";

/** The periods the company usage page offers; the server refuses more than 90 days. */
export const COMPANY_USAGE_PERIODS = [7, 30, 90] as const;
/** 1 is today, offered by the platform management board. */
export type CompanyUsagePeriod = (typeof COMPANY_USAGE_PERIODS)[number] | 1;

export const COMPANY_USAGE_MEASURES = [
  "chats_started",
  "messages_sent",
  "issues_created",
  "comments",
] as const;
export type CompanyUsageMeasure = (typeof COMPANY_USAGE_MEASURES)[number];

/** Company filter of the platform management board (VTX-380). */
export const COMPANY_FILTERS = ["all", "poisson", "hustcad", "other"] as const;
export type CompanyFilter = (typeof COMPANY_FILTERS)[number];

/** Workspace scope: every workspace, the viewer's, or one workspace id. */
export const SCOPE_ALL = "all";
export const SCOPE_MINE = "mine";

// Null is "could not be read". A count that is missing or malformed reads the
// same way: a number nobody sent must not show up as zero.
const count = z.number().nullable().catch(null);
const counts = {
  chats_started: count,
  messages_sent: count,
  issues_created: count,
  comments: count,
};

const EMPTY_AGENTS = {
  total: null,
  runs: null,
  runs_succeeded: null,
  runs_failed: null,
  runs_cancelled: null,
};
const EMPTY_TASKS = { created: null, done: null, closed: null, completed: null, blocked: null };
const EMPTY_CODE = { repositories: null, commits: null, additions: null, deletions: null, refreshed_at: null };
const EMPTY_PROJECTS = { total: null, active: null, completed: null, issues: null, done_issues: null };

const WorkspaceAgentsSchema = z
  .object({
    total: count,
    runs: count,
    runs_succeeded: count,
    runs_failed: count,
    runs_cancelled: count,
  })
  .loose()
  .catch(EMPTY_AGENTS);

const WorkspaceTasksSchema = z
  .object({
    created: count,
    done: count,
    closed: count,
    completed: count,
    blocked: count,
    daily: z
      .array(z.object({ date: z.string(), created: count, completed: count }).loose())
      .catch([]),
  })
  .loose()
  .catch({ ...EMPTY_TASKS, daily: [] });

const WorkspaceCodeSchema = z
  .object({ repositories: count, commits: count, additions: count, deletions: count, refreshed_at: z.string().nullable().catch(null) })
  .loose()
  .catch(EMPTY_CODE);

const WorkspaceProjectsSchema = z
  .object({
    total: count,
    active: count,
    completed: count,
    issues: count,
    done_issues: count,
  })
  .loose()
  .catch(EMPTY_PROJECTS);

const CompanyAgentsSchema = z
  .object({
    ...EMPTY_AGENTS,
    total: count,
    runs: count,
    runs_succeeded: count,
    runs_failed: count,
    runs_cancelled: count,
    daily: z
      .array(
        z
          .object({
            date: z.string(),
            runs: count,
            runs_succeeded: count,
            runs_failed: count,
            runs_cancelled: count,
          })
          .loose(),
      )
      .catch([]),
  })
  .loose()
  .catch({ ...EMPTY_AGENTS, daily: [] });

const CompanyTasksSchema = z
  .object({
    created: count,
    done: count,
    closed: count,
    completed: count,
    blocked: count,
    daily: z
      .array(z.object({ date: z.string(), created: count, completed: count }).loose())
      .catch([]),
  })
  .loose()
  .catch({ ...EMPTY_TASKS, daily: [] });

const CompanyCodeSchema = z
  .object({ repositories: count, commits: count, additions: count, deletions: count, refreshed_at: z.string().nullable().catch(null) })
  .loose()
  .catch(EMPTY_CODE);

export const CompanyModelUsageSchema = z
  .object({
    provider: z.string().catch(""),
    model: z.string().catch(""),
    input_tokens: z.number().catch(0),
    output_tokens: z.number().catch(0),
    cache_read_tokens: z.number().catch(0),
    cache_write_tokens: z.number().catch(0),
    cost_usd_ticks: z.number().catch(0),
    uncosted_input_tokens: z.number().catch(0),
    uncosted_output_tokens: z.number().catch(0),
    uncosted_cache_read_tokens: z.number().catch(0),
    uncosted_cache_write_tokens: z.number().catch(0),
  })
  .loose();

export const CompanyWorkspaceMemberModelSchema = CompanyModelUsageSchema.extend({
  user_id: z.string().catch(""),
  user_name: z.string().catch(""),
}).loose();

const BoardKpiSideSchema = z
  .object({
    label: z.string().catch(""),
    value: z.string().optional(),
    tone: z.enum(["green", "spark"]).optional(),
  })
  .loose();

/** One cell of the shared KPI band of the platform, AI delivery and silicon boards. */
export const BoardKpiSchema = z
  .object({
    key: z.string().catch(""),
    label: z.string().catch(""),
    hint: z.string().optional(),
    value: z.string().catch(""),
    unit: z.string().optional(),
    icon: z.string().catch(""),
    tone: z.enum(["green", "amber", "blue", "red", "cyan", "teal", "purple"]).catch("blue"),
    side: z.array(BoardKpiSideSchema).catch([]),
    ring: z.number().nullable().optional(),
    spark: z.array(z.number()).optional(),
  })
  .loose();

export type BoardKpi = z.infer<typeof BoardKpiSchema>;

const CompanyWorkspaceMemberStatSchema = z
  .object({
    user_id: z.string().catch(""),
    user_name: z.string().catch(""),
    email: z.string().catch(""),
    name: z.string().catch(""),
    issues_created: z.number().catch(0),
    issues_done: z.number().catch(0),
    issues_completed: z.number().catch(0),
    priority_score: z.number().catch(0),
    priority_score_completed: z.number().catch(0),
    comments: z.number().catch(0),
    runs: z.number().catch(0),
    runs_succeeded: z.number().catch(0),
    runs_failed: z.number().catch(0),
  })
  .loose();

const CompanyWorkspaceMemberCodeSchema = z
  .object({
    user_id: z.string().catch(""),
    commits: z.number().catch(0),
    additions: z.number().catch(0),
    deletions: z.number().catch(0),
    repositories: z.number().catch(0),
  })
  .loose();

const CompanyWorkspaceProjectDetailSchema = z
  .object({
    id: z.string().catch(""),
    title: z.string().catch(""),
    status: z.string().catch(""),
    lead_name: z.string().catch(""),
    due_date: z.string().nullable().catch(null),
    issues: z.number().catch(0),
    done_issues: z.number().catch(0),
    blocked_issues: z.number().catch(0),
    overdue_issues: z.number().catch(0),
  })
  .loose();

const CompanyWorkspaceUsageDaySchema = CompanyModelUsageSchema.extend({
  date: z.string().catch(""),
}).loose();

const CompanyWorkspaceAgentUsageSchema = CompanyModelUsageSchema.extend({
  agent_id: z.string().catch(""),
  agent_name: z.string().catch(""),
}).loose();

const CompanyWorkspaceProjectUsageSchema = CompanyModelUsageSchema.extend({
  project_id: z.string().catch(""),
  project_title: z.string().catch(""),
}).loose();

const CompanyOriginSchema = z
  .object({
    total: z.number().catch(0),
    multica: z.number().catch(0),
    multica_inferred: z.number().catch(0),
    ai_outside: z.number().catch(0),
    other: z.number().catch(0),
    agent_share: z.number().nullable().catch(null),
  })
  .loose();

const CompanyComparisonDailySchema = z
  .object({
    date: z.string(),
    active_members: count,
    issues_created: count,
    issues_completed: count,
    commits: count,
  })
  .loose();

const CompanyComparisonSchema = z
  .object({
    from: z.string().catch(""),
    to: z.string().catch(""),
    active_members: count,
    tasks_created: count,
    tasks_completed: count,
    runs: count,
    runs_succeeded: count,
    cost_usd_ticks: count,
    attention_projects: count,
    blocked_tasks: count,
    daily: z.array(CompanyComparisonDailySchema).catch([]),
  })
  .loose();

const CompanyProjectRowSchema = z
  .object({
    workspace_id: z.string().catch(""),
    workspace_name: z.string().catch(""),
    project_id: z.string().catch(""),
    project_name: z.string().catch(""),
    owner_name: z.string().catch(""),
    status: z.string().catch(""),
    due_date: z.string().nullable().catch(null),
    issues_total: z.number().catch(0),
    issues_done: z.number().catch(0),
    risk: z.enum(["overdue", "blocked_or_failed", "started_without_task", "none"]).catch("none"),
  })
  .loose();

export const CompanyAccessSchema = z
  .object({ available: z.boolean().catch(false) })
  .loose();

export type CompanyAccess = z.infer<typeof CompanyAccessSchema>;

export const CompanyMemberActivitySchema = z
  .object({
    days: z.number().catch(30),
    timezone: z.string().catch("UTC"),
    from: z.string().catch(""),
    to: z.string().catch(""),
    generated_at: z.string().catch(""),
    company: z.string().catch("all"),
    scope: z.string().catch("all"),
    admin_workspace: z
      .object({
        id: z.string().catch(""),
        name: z.string().catch(""),
        slug: z.string().catch(""),
      })
      .loose()
      .catch({ id: "", name: "", slug: "" }),
    totals: z
      .object({
        workspaces: z.number().catch(0),
        members: z.number().catch(0),
        active_members: count,
        ...counts,
        group_channel_messages: count,
      })
      .loose()
      .catch({
        workspaces: 0,
        members: 0,
        active_members: null,
        chats_started: null,
        messages_sent: null,
        issues_created: null,
        comments: null,
        group_channel_messages: null,
      }),
    daily: z
      .array(
        z
          .object({ date: z.string(), active_members: count, commits: count, ...counts })
          .loose(),
      )
      .catch([]),
    workspaces: z
      .array(
        z
          .object({
            id: z.string(),
            name: z.string().catch(""),
            slug: z.string().catch(""),
            members: z.number().catch(0),
            active_members: count,
            ...counts,
            last_active_on: z.string().nullable().catch(null),
            viewer_role: z.string().nullable().catch(null),
            owner_email: z.string().catch(""),
            owner_name: z.string().catch(""),
            agents: WorkspaceAgentsSchema,
            tasks: WorkspaceTasksSchema,
            models: z.array(CompanyModelUsageSchema).nullable().catch(null),
            member_models: z.array(CompanyWorkspaceMemberModelSchema).nullable().catch(null),
            member_stats: z.array(CompanyWorkspaceMemberStatSchema).nullable().catch(null),
            member_code: z.array(CompanyWorkspaceMemberCodeSchema).nullable().catch(null),
            projects: WorkspaceProjectsSchema,
            code: WorkspaceCodeSchema,
            project_details: z.array(CompanyWorkspaceProjectDetailSchema).nullable().catch(null),
            usage_daily: z.array(CompanyWorkspaceUsageDaySchema).nullable().catch(null),
            usage_agents: z.array(CompanyWorkspaceAgentUsageSchema).nullable().catch(null),
            usage_projects: z.array(CompanyWorkspaceProjectUsageSchema).nullable().catch(null),
            origin: CompanyOriginSchema.nullable().catch(null),
          })
          .loose(),
      )
      .catch([]),
    agents: CompanyAgentsSchema,
    tasks: CompanyTasksSchema,
    models: z.array(CompanyModelUsageSchema).nullable().catch(null),
    code: CompanyCodeSchema,
    comparison: CompanyComparisonSchema.nullable().catch(null),
    project_rows: z.array(CompanyProjectRowSchema).catch([]),
    kpis: z.array(BoardKpiSchema).catch([]),
    models_total: z.array(CompanyModelUsageSchema).nullable().catch(null),
    today_merged: z.number().catch(0),
  })
  .loose();

export type CompanyMemberActivity = z.infer<typeof CompanyMemberActivitySchema>;
export type CompanyWorkspaceMemberStat = z.infer<typeof CompanyWorkspaceMemberStatSchema>;
export type CompanyWorkspaceMemberCode = z.infer<typeof CompanyWorkspaceMemberCodeSchema>;
export type CompanyUsageWorkspace = CompanyMemberActivity["workspaces"][number];
export type CompanyUsageModel = z.infer<typeof CompanyModelUsageSchema>;
export type CompanyUsageMemberModel = z.infer<typeof CompanyWorkspaceMemberModelSchema>;
export type CompanyUsageProjects = CompanyUsageWorkspace["projects"];
export type CompanyUsageProjectDetails = NonNullable<CompanyUsageWorkspace["project_details"]>;
export type CompanyUsageProjectDetail = CompanyUsageProjectDetails[number];
export type CompanyUsageDays = NonNullable<CompanyUsageWorkspace["usage_daily"]>;
export type CompanyUsageDay = CompanyUsageDays[number];
export type CompanyUsageAgentUsages = NonNullable<CompanyUsageWorkspace["usage_agents"]>;
export type CompanyUsageAgentUsage = CompanyUsageAgentUsages[number];
export type CompanyUsageProjectUsages = NonNullable<CompanyUsageWorkspace["usage_projects"]>;
export type CompanyUsageProjectUsage = CompanyUsageProjectUsages[number];
export type CompanyUsageAgents = CompanyMemberActivity["agents"];
export type CompanyUsageTasks = CompanyMemberActivity["tasks"];
export type CompanyUsageCode = CompanyMemberActivity["code"];
export type CompanyUsageComparison = NonNullable<CompanyMemberActivity["comparison"]>;
export type CompanyUsageComparisonDay = CompanyUsageComparison["daily"][number];
export type CompanyUsageProjectRow = CompanyMemberActivity["project_rows"][number];
export type CompanyUsageOrigin = NonNullable<CompanyUsageWorkspace["origin"]>;

export async function getCompanyAccess(): Promise<CompanyAccess> {
  const data = parseWithFallback<CompanyAccess>(
    await api.request("/api/company/access"),
    CompanyAccessSchema,
    { available: false },
    { endpoint: "GET /api/company/access" },
  );
  return data;
}

export async function getCompanyMemberActivity(
  days: CompanyUsagePeriod,
  tz: string,
  company: CompanyFilter = "all",
  scope: string = SCOPE_ALL,
): Promise<CompanyMemberActivity> {
  const search = new URLSearchParams({ days: String(days), tz, company, scope });
  const data = parseWithFallback<CompanyMemberActivity | null>(
    await api.request(`/api/company/member-activity?${search}`),
    CompanyMemberActivitySchema,
    null,
    { endpoint: "GET /api/company/member-activity" },
  );
  // An empty report would read as "nobody did anything".
  if (!data) throw new Error("Invalid company member activity response");
  return data;
}

/**
 * Whether the current workspace shows the company usage entry to this viewer.
 * Not retried: an error simply keeps the entry hidden, like a "no".
 */
export function companyAccessOptions(wsId: string) {
  return queryOptions({
    queryKey: ["company-usage", "access", wsId] as const,
    queryFn: getCompanyAccess,
    enabled: !!wsId,
    staleTime: 60_000,
    retry: false,
  });
}

/**
 * Not under `dashboardKeys`: the company rollups count rows across every
 * workspace in the instance and refresh on their own cadence.
 */
export function companyMemberActivityOptions(
  wsId: string,
  days: CompanyUsagePeriod,
  tz: string,
  company: CompanyFilter = "all",
  scope: string = SCOPE_ALL,
) {
  return queryOptions({
    queryKey: ["company-usage", "member-activity", wsId, days, tz, company, scope] as const,
    queryFn: () => getCompanyMemberActivity(days, tz, company, scope),
    enabled: !!wsId,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

const PlatformAdminAccessSchema = z
  .object({ is_platform_admin: z.boolean().catch(false) })
  .loose();

export type PlatformAdminAccess = z.infer<typeof PlatformAdminAccessSchema>;

/**
 * Whether the signed-in person is a platform administrator (VTX-345), read
 * from the instance-wide endpoint every signed-in user may call. Not retried:
 * a refusal is the ordinary answer for a non-administrator.
 */
export function platformAdminAccessOptions() {
  return queryOptions({
    queryKey: ["company-usage", "platform-admin"] as const,
    queryFn: async (): Promise<PlatformAdminAccess> =>
      parseWithFallback<PlatformAdminAccess>(
        await api.request("/api/global-admins"),
        PlatformAdminAccessSchema,
        { is_platform_admin: false },
        { endpoint: "GET /api/global-admins" },
      ),
    staleTime: 60_000,
    retry: false,
  });
}
