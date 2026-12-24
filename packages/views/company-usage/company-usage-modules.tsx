"use client";

import { useMemo, type ReactNode } from "react";
import { useCustomPricingStore } from "@multica/core/runtimes/custom-pricing-store";
import { paths } from "@multica/core/paths";
import type {
  CompanyMemberActivity,
  CompanyUsageModel,
  CompanyUsageWorkspace,
} from "@multica/core/company-usage";
import { cn } from "@multica/ui/lib/utils";
import { useLocale } from "../i18n";
import { AppLink } from "../navigation";
import { formatTokenCount } from "../common/format-token-count";
import { estimateCost, formatUsd } from "../runtimes/utils";
import { useCompanyUsageT } from "./i18n";
import {
  companyRoleKey,
  companyWorkspaceIsOpenable,
  foldMemberModels,
  groupWorkspacesByCompany,
  modelName,
  modelTotalTokens,
  type CompanyWorkspaceGroup,
  type MemberModelSummary,
} from "./company-usage-model";

export function Unavailable() {
  const { t } = useCompanyUsageT();
  return <span className="text-body font-normal text-muted-foreground">{t(($) => $.unavailable)}</span>;
}

export function MutedDash() {
  const { t } = useCompanyUsageT();
  return <span className="text-body font-normal text-muted-foreground">{t(($) => $.no_rate)}</span>;
}

export function CountValue({ value, locale }: { value: number | null; locale: string }) {
  if (value === null) return <Unavailable />;
  return <>{value.toLocaleString(locale)}</>;
}

export function RateValue({ numerator, denominator }: { numerator: number | null; denominator: number | null }) {
  if (numerator === null || denominator === null) return <Unavailable />;
  if (denominator <= 0) return <MutedDash />;
  return <>{`${Math.round((numerator / denominator) * 100)}%`}</>;
}

/** Completed out of completed and failed; null when either count is missing. */
export function successDenominator(succeeded: number | null, failed: number | null): number | null {
  if (succeeded === null || failed === null) return null;
  return succeeded + failed;
}

export function modelCost(model: CompanyUsageModel): number {
  return estimateCost({
    model: model.model,
    provider: model.provider,
    input_tokens: model.input_tokens,
    output_tokens: model.output_tokens,
    cache_read_tokens: model.cache_read_tokens,
    cache_write_tokens: model.cache_write_tokens,
    cost_usd_ticks: model.cost_usd_ticks,
    uncosted_input_tokens: model.uncosted_input_tokens,
    uncosted_output_tokens: model.uncosted_output_tokens,
    uncosted_cache_read_tokens: model.uncosted_cache_read_tokens,
    uncosted_cache_write_tokens: model.uncosted_cache_write_tokens,
  });
}

export interface WorkspaceModelSummary {
  count: number;
  tokens: number;
  cost: number;
}

/** Folds one workspace's provider/model rows; null when the read failed. */
export function workspaceModelSummary(models: CompanyUsageModel[] | null): WorkspaceModelSummary | null {
  if (models === null) return null;
  const keys = new Set<string>();
  let tokens = 0;
  let cost = 0;
  for (const model of models) {
    keys.add(`${model.provider}\u0000${model.model}`);
    tokens += modelTotalTokens(model);
    cost += modelCost(model);
  }
  return { count: keys.size, tokens, cost };
}

/** The display name of a workspace and its viewer role badge. */
export function WorkspaceName({
  row,
  isAdminWorkspace,
}: {
  row: Pick<CompanyUsageWorkspace, "name" | "slug" | "viewer_role">;
  isAdminWorkspace: boolean;
}) {
  const { t } = useCompanyUsageT();
  const roleKey = companyRoleKey(row.viewer_role);
  const name = row.name || row.slug;
  const inner = (
    <span className="flex min-w-0 items-center gap-2">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-caption font-medium">
        {name.slice(0, 1).toUpperCase()}
      </span>
      <span className="truncate" title={name}>{name}</span>
      {isAdminWorkspace ? (
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-caption font-normal text-muted-foreground">
          {t(($) => $.table.admin_tag)}
        </span>
      ) : roleKey ? (
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-caption font-normal text-muted-foreground">
          {t(($) => $.table.roles[roleKey])}
        </span>
      ) : null}
    </span>
  );
  return companyWorkspaceIsOpenable(row) ? (
    <AppLink href={paths.workspace(row.slug).usage()} className="text-foreground hover:underline">
      {inner}
    </AppLink>
  ) : (
    inner
  );
}

/** The company name for a workspace group, from the owner email domain. */
export function useCompanyLabel() {
  const { t } = useCompanyUsageT();
  return (group: Pick<CompanyWorkspaceGroup<unknown>, "domain" | "company">): string => {
    if (group.company === "hustcad") return t(($) => $.companies.hustcad);
    if (group.company === "poissonsoft") return t(($) => $.companies.poissonsoft);
    if (!group.domain) return t(($) => $.companies.unknown);
    return group.domain;
  };
}

function GroupHeading({
  group,
  meta,
}: {
  group: Pick<CompanyWorkspaceGroup<unknown>, "domain" | "company">;
  meta: ReactNode;
}) {
  const companyLabel = useCompanyLabel();
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-body font-medium">{companyLabel(group)}</h2>
      <span className="text-caption text-muted-foreground">{meta}</span>
    </div>
  );
}

function SummaryTile({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="bg-card px-4 py-3">
      <div className="text-caption text-muted-foreground">{label}</div>
      <div className="mt-1 text-body font-medium tabular-nums">{value}</div>
    </div>
  );
}

function MetricRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-caption text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-body tabular-nums">{children}</dd>
    </>
  );
}

function ValueGroup({ children }: { children: ReactNode }) {
  return <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">{children}</span>;
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-baseline gap-1 whitespace-nowrap">
      <span className="text-caption text-muted-foreground">{label}</span>
      <span>{children}</span>
    </span>
  );
}

function percentWidth(value: number | null, max: number | null): number {
  if (value === null || max === null || max <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((value / max) * 100)));
}

/**
 * Project management module: one card per workspace, grouped by company, with
 * the workspace's members, task completion, agent use and project progress.
 */
export function ProjectManagementModule({ data }: { data: CompanyMemberActivity }) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  const groups = useMemo(() => groupWorkspacesByCompany(data.workspaces), [data.workspaces]);
  return (
    <section aria-label={t(($) => $.modules.projects)} data-section="projects" className="space-y-8">
      {groups.map((group) => (
        <div key={group.domain || "unknown"} data-company={group.domain || "unknown"}>
          <GroupHeading
            group={group}
            meta={t(($) => $.company_workspaces, { count: group.workspaces.length })}
          />
          <div className="mt-3 grid grid-cols-1 gap-4 @3xl/overview:grid-cols-2">
            {group.workspaces.map((row) => (
              <WorkspaceProjectCard
                key={row.id}
                row={row}
                locale={locale}
                isAdminWorkspace={row.id === data.admin_workspace.id}
              />
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

function WorkspaceProjectCard({
  row,
  locale,
  isAdminWorkspace,
}: {
  row: CompanyUsageWorkspace;
  locale: string;
  isAdminWorkspace: boolean;
}) {
  const { t } = useCompanyUsageT();
  const projects = row.projects;
  const projectTotal = projects.total ?? null;
  const projectRate = percentWidth(projects.done_issues ?? null, projects.issues ?? null);
  const hasProjectIssues = (projects.issues ?? 0) > 0;
  return (
    <article data-workspace={row.slug} className="rounded-lg border border-surface-border bg-card p-4 shadow-surface">
      <header className="flex items-center justify-between gap-2">
        <WorkspaceName row={row} isAdminWorkspace={isAdminWorkspace} />
        <span className="shrink-0 text-caption text-muted-foreground">
          {row.last_active_on ? row.last_active_on : t(($) => $.table.none)}
        </span>
      </header>
      <dl className="mt-3 grid grid-cols-[5.5rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2">
        <MetricRow label={t(($) => $.projects_module.members)}>
          <ValueGroup>
            <Item label={t(($) => $.projects_module.total_members)}>{row.members.toLocaleString(locale)}</Item>
            <Item label={t(($) => $.projects_module.active_members)}>
              <CountValue value={row.active_members} locale={locale} />
            </Item>
          </ValueGroup>
        </MetricRow>
        <MetricRow label={t(($) => $.projects_module.tasks)}>
          <ValueGroup>
            <Item label={t(($) => $.projects_module.created)}>
              <CountValue value={row.tasks.created} locale={locale} />
            </Item>
            <Item label={t(($) => $.tasks.table.done)}>
              <CountValue value={row.tasks.done} locale={locale} />
            </Item>
            <Item label={t(($) => $.projects_module.completed)}>
              <CountValue value={row.tasks.completed} locale={locale} />
            </Item>
            <Item label={t(($) => $.projects_module.completion_rate)}>
              <RateValue numerator={row.tasks.done} denominator={row.tasks.created} />
            </Item>
          </ValueGroup>
        </MetricRow>
        <MetricRow label={t(($) => $.projects_module.agents)}>
          <ValueGroup>
            <Item label={t(($) => $.projects_module.agent_count)}>
              <CountValue value={row.agents.total} locale={locale} />
            </Item>
            <Item label={t(($) => $.projects_module.runs)}>
              <CountValue value={row.agents.runs} locale={locale} />
            </Item>
            <Item label={t(($) => $.projects_module.success_rate)}>
              <RateValue
                numerator={row.agents.runs_succeeded}
                denominator={successDenominator(row.agents.runs_succeeded, row.agents.runs_failed)}
              />
            </Item>
          </ValueGroup>
        </MetricRow>
        <MetricRow label={t(($) => $.projects_module.projects)}>
          <div className="space-y-1.5">
            <ValueGroup>
              <Item label={t(($) => $.projects_module.project_count)}>
                <CountValue value={projectTotal} locale={locale} />
              </Item>
              <Item label={t(($) => $.projects_module.project_active)}>
                <CountValue value={projects.active ?? null} locale={locale} />
              </Item>
              <Item label={t(($) => $.projects_module.project_completed)}>
                <CountValue value={projects.completed ?? null} locale={locale} />
              </Item>
              <Item label={t(($) => $.projects_module.project_issues)}>
                <CountValue value={projects.done_issues ?? null} locale={locale} />
                {" / "}
                <CountValue value={projects.issues ?? null} locale={locale} />
                {projects.issues !== null && projects.done_issues !== null ? (
                  <span className="text-caption text-muted-foreground"> · {projectRate}%</span>
                ) : null}
              </Item>
            </ValueGroup>
            {hasProjectIssues ? (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                <div className="h-full rounded-full bg-info" style={{ width: `${projectRate}%` }} />
              </div>
            ) : null}
          </div>
        </MetricRow>
      </dl>
    </article>
  );
}

interface MemberModelRow {
  key: string;
  workspace: CompanyUsageWorkspace;
  summary: MemberModelSummary | null;
  cost: number;
}

function MemberModelTable({
  groups,
  locale,
}: {
  groups: CompanyWorkspaceGroup<CompanyUsageWorkspace>[];
  locale: string;
}) {
  const { t } = useCompanyUsageT();
  const head = "whitespace-nowrap px-3 py-2 text-left text-caption font-medium text-muted-foreground";
  const numHead = "whitespace-nowrap px-3 py-2 text-right text-caption font-medium text-muted-foreground";
  const cell = "whitespace-nowrap px-3 py-2 text-right tabular-nums";
  const leftCell = "whitespace-nowrap px-3 py-2 text-left";
  return (
    <table data-table="member-models" className="w-full min-w-max border-collapse text-body">
      <thead>
        <tr className="border-b">
          <th scope="col" className={head}>{t(($) => $.models_module.member)}</th>
          <th scope="col" className={head}>{t(($) => $.table.workspace)}</th>
          <th scope="col" className={numHead}>{t(($) => $.models_module.model_count)}</th>
          <th scope="col" className={numHead}>{t(($) => $.models_module.tokens)}</th>
          <th scope="col" className={numHead}>{t(($) => $.models_module.cost)}</th>
          <th scope="col" className={head}>{t(($) => $.models_module.used_models)}</th>
        </tr>
      </thead>
      <tbody>
        {groups.map((group) => {
          const rows: MemberModelRow[] = [];
          for (const workspace of group.workspaces) {
            if (workspace.member_models === null) {
              rows.push({ key: `${workspace.id}:unavailable`, workspace, summary: null, cost: 0 });
              continue;
            }
            for (const summary of foldMemberModels(workspace.member_models)) {
              rows.push({
                key: `${workspace.id}:${summary.userId || "unattributed"}`,
                workspace,
                summary,
                cost: summary.models.reduce((sum, model) => sum + modelCost(model), 0),
              });
            }
          }
          if (rows.length === 0) return null;
          return rows.map((row) => (
            <tr key={`${group.domain || "unknown"}:${row.key}`} data-workspace={row.workspace.slug} className="border-b last:border-b-0">
              {row.summary === null ? (
                <>
                  <td className={leftCell} colSpan={2}>
                    <WorkspaceName row={row.workspace} isAdminWorkspace={false} />
                  </td>
                  <td className={cell} colSpan={4}><Unavailable /></td>
                </>
              ) : (
                <>
                  <td className={leftCell}>
                    {row.summary.userId
                      ? row.summary.userName || t(($) => $.models_module.nameless)
                      : t(($) => $.models_module.unattributed)}
                  </td>
                  <td className={leftCell}>
                    <WorkspaceName row={row.workspace} isAdminWorkspace={false} />
                  </td>
                  <td className={cell}>{row.summary.modelCount.toLocaleString(locale)}</td>
                  <td className={cell}>{formatTokenCount(row.summary.tokens)}</td>
                  <td className={cell}>{formatUsd(row.cost)}</td>
                  <td className={cn(leftCell, "text-muted-foreground")} title={row.summary.models.map((model) => `${modelName(model)} ${formatTokenCount(modelTotalTokens(model))}`).join("\n")}>
                    {row.summary.models.slice(0, 3).map((model) => modelName(model)).join("、")}
                    {row.summary.models.length > 3 ? ` +${row.summary.models.length - 3}` : ""}
                  </td>
                </>
              )}
            </tr>
          ));
        })}
      </tbody>
    </table>
  );
}

/**
 * Model usage & cost module: one summary per company, then its workspaces'
 * usage and the usage of each accountable member inside them.
 */
export function ModelUsageModule({ data }: { data: CompanyMemberActivity }) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  // Rates depend on custom pricing: subscribing re-renders when one is saved.
  useCustomPricingStore((s) => s.pricings);
  const groups = useMemo(() => groupWorkspacesByCompany(data.workspaces), [data.workspaces]);
  const head = "whitespace-nowrap px-3 py-2 text-left text-caption font-medium text-muted-foreground";
  const numHead = "whitespace-nowrap px-3 py-2 text-right text-caption font-medium text-muted-foreground";
  const cell = "whitespace-nowrap px-3 py-2 text-right tabular-nums";
  const leftCell = "whitespace-nowrap px-3 py-2 text-left";

  return (
    <section aria-label={t(($) => $.modules.models)} data-section="models" className="space-y-8">
      {groups.map((group) => {
        let groupModels: number | null = null;
        let groupProviders: number | null = null;
        let groupTokens: number | null = null;
        let groupCost: number | null = null;
        if (group.workspaces.every((row) => row.models !== null)) {
          const modelKeys = new Set<string>();
          const providers = new Set<string>();
          let tokens = 0;
          let cost = 0;
          for (const row of group.workspaces) {
            for (const model of row.models ?? []) {
              modelKeys.add(`${model.provider}\u0000${model.model}`);
              providers.add(model.provider);
              tokens += modelTotalTokens(model);
              cost += modelCost(model);
            }
          }
          groupModels = modelKeys.size;
          groupProviders = providers.size;
          groupTokens = tokens;
          groupCost = cost;
        }
        return (
          <div key={group.domain || "unknown"} data-company={group.domain || "unknown"} className="space-y-4">
            <GroupHeading
              group={group}
              meta={t(($) => $.company_workspaces, { count: group.workspaces.length })}
            />
            <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-4">
              <SummaryTile
                label={t(($) => $.models_module.model_count)}
                value={groupModels === null ? <Unavailable /> : groupModels.toLocaleString(locale)}
              />
              <SummaryTile
                label={t(($) => $.models_module.providers)}
                value={groupProviders === null ? <Unavailable /> : groupProviders.toLocaleString(locale)}
              />
              <SummaryTile
                label={t(($) => $.models_module.tokens)}
                value={groupTokens === null ? <Unavailable /> : formatTokenCount(groupTokens)}
              />
              <SummaryTile
                label={t(($) => $.models_module.cost)}
                value={groupCost === null ? <Unavailable /> : formatUsd(groupCost)}
              />
            </div>

            <div>
              <h3 className="mb-2 text-caption font-medium text-muted-foreground">
                {t(($) => $.models_module.by_workspace)}
              </h3>
              <div className="overflow-x-auto rounded-lg border bg-card">
                <table data-table="workspace-models" className="w-full min-w-max border-collapse text-body">
                  <thead>
                    <tr className="border-b">
                      <th scope="col" className={head}>{t(($) => $.table.workspace)}</th>
                      <th scope="col" className={numHead}>{t(($) => $.models_module.model_count)}</th>
                      <th scope="col" className={numHead}>{t(($) => $.models_module.tokens)}</th>
                      <th scope="col" className={numHead}>{t(($) => $.models_module.cost)}</th>
                      <th scope="col" className={head}>{t(($) => $.models_module.used_models)}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.workspaces.map((row) => {
                      const summary = workspaceModelSummary(row.models);
                      const topModels = row.models === null
                        ? []
                        : [...row.models].sort((a, b) => modelTotalTokens(b) - modelTotalTokens(a)).slice(0, 3);
                      return (
                        <tr key={row.id} data-workspace={row.slug} className="border-b last:border-b-0">
                          <td className={leftCell}>
                            <WorkspaceName row={row} isAdminWorkspace={row.id === data.admin_workspace.id} />
                          </td>
                          <td className={cell}>{summary === null ? <Unavailable /> : summary.count.toLocaleString(locale)}</td>
                          <td className={cell}>{summary === null ? <Unavailable /> : formatTokenCount(summary.tokens)}</td>
                          <td className={cell}>{summary === null ? <Unavailable /> : formatUsd(summary.cost)}</td>
                          <td className={cn(leftCell, "text-muted-foreground")}>
                            {summary === null ? (
                              <Unavailable />
                            ) : topModels.length === 0 ? (
                              t(($) => $.models_module.empty)
                            ) : (
                              <>
                                {topModels.map((model) => modelName(model)).join("、")}
                                {row.models !== null && row.models.length > 3 ? ` +${row.models.length - 3}` : ""}
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h3 className="mb-2 text-caption font-medium text-muted-foreground">
                {t(($) => $.models_module.by_member)}
              </h3>
              <div className="overflow-x-auto rounded-lg border bg-card">
                <MemberModelTable groups={[group]} locale={locale} />
              </div>
            </div>
          </div>
        );
      })}
    </section>
  );
}

function sumNullable(values: readonly (number | null)[]): number | null {
  let total = 0;
  for (const value of values) {
    if (value === null) return null;
    total += value;
  }
  return total;
}

/** Code activity module: repositories, commits and committed lines per workspace. */
export function CodeActivityModule({ data }: { data: CompanyMemberActivity }) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  const groups = useMemo(() => groupWorkspacesByCompany(data.workspaces), [data.workspaces]);
  const head = "whitespace-nowrap px-3 py-2 text-left text-caption font-medium text-muted-foreground";
  const numHead = "whitespace-nowrap px-3 py-2 text-right text-caption font-medium text-muted-foreground";
  const cell = "whitespace-nowrap px-3 py-2 text-right tabular-nums";
  const leftCell = "whitespace-nowrap px-3 py-2 text-left";

  return (
    <section aria-label={t(($) => $.modules.code)} data-section="code" className="space-y-8">
      {groups.map((group) => {
        const repositories = sumNullable(group.workspaces.map((row) => row.code.repositories));
        const commits = sumNullable(group.workspaces.map((row) => row.code.commits));
        const additions = sumNullable(group.workspaces.map((row) => row.code.additions));
        const deletions = sumNullable(group.workspaces.map((row) => row.code.deletions));
        const peakAdditions = Math.max(
          1,
          ...group.workspaces.map((row) => row.code.additions ?? 0),
        );
        return (
          <div key={group.domain || "unknown"} data-company={group.domain || "unknown"} className="space-y-4">
            <GroupHeading
              group={group}
              meta={t(($) => $.company_workspaces, { count: group.workspaces.length })}
            />
            <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-4">
              <SummaryTile
                label={t(($) => $.code.repositories)}
                value={repositories === null ? <Unavailable /> : repositories.toLocaleString(locale)}
              />
              <SummaryTile
                label={t(($) => $.code.commits)}
                value={commits === null ? <Unavailable /> : commits.toLocaleString(locale)}
              />
              <SummaryTile
                label={t(($) => $.code.additions)}
                value={additions === null ? <Unavailable /> : additions.toLocaleString(locale)}
              />
              <SummaryTile
                label={t(($) => $.code.deletions)}
                value={deletions === null ? <Unavailable /> : deletions.toLocaleString(locale)}
              />
            </div>
            <div className="overflow-x-auto rounded-lg border bg-card">
              <table data-table="code-activity" className="w-full min-w-max border-collapse text-body">
                <thead>
                  <tr className="border-b">
                    <th scope="col" className={head}>{t(($) => $.table.workspace)}</th>
                    <th scope="col" className={numHead}>{t(($) => $.code.table.repositories)}</th>
                    <th scope="col" className={numHead}>{t(($) => $.code.table.commits)}</th>
                    <th scope="col" className={numHead}>{t(($) => $.code.table.additions)}</th>
                    <th scope="col" className={numHead}>{t(($) => $.code.table.deletions)}</th>
                    <th scope="col" className={head}>{t(($) => $.code_module.additions_share)}</th>
                  </tr>
                </thead>
                <tbody>
                  {group.workspaces.map((row) => (
                    <tr key={row.id} data-workspace={row.slug} className="border-b last:border-b-0">
                      <td className={leftCell}>
                        <WorkspaceName row={row} isAdminWorkspace={row.id === data.admin_workspace.id} />
                      </td>
                      <td className={cell}><CountValue value={row.code.repositories} locale={locale} /></td>
                      <td className={cell}><CountValue value={row.code.commits} locale={locale} /></td>
                      <td className={cell}><CountValue value={row.code.additions} locale={locale} /></td>
                      <td className={cell}><CountValue value={row.code.deletions} locale={locale} /></td>
                      <td className="px-3 py-2">
                        <div className="h-1.5 w-32 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                          <div
                            className="h-full rounded-full bg-info"
                            style={{ width: `${percentWidth(row.code.additions ?? null, peakAdditions)}%` }}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
    </section>
  );
}
