"use client";

import type { ReactNode } from "react";
import { cn } from "@multica/ui/lib/utils";
import type { CompanyUsageModel, CompanyUsageWorkspace } from "@multica/core/company-usage";
import { useCompanyUsageT } from "./i18n";
import { PlotFrame } from "../common/plot-frame";
import { estimateCost } from "../runtimes/utils";
import {
  companyRoleKey,
  modelTotalTokens,
  type CompanyWorkspaceGroup,
  type KnownCompany,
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

/**
 * The display name of a workspace and its viewer role badge. With `onOpen`
 * it is a button that opens the workspace's in-page detail; otherwise a span.
 */
export function WorkspaceName({
  row,
  isAdminWorkspace,
  onOpen,
}: {
  row: Pick<CompanyUsageWorkspace, "name" | "slug" | "viewer_role">;
  isAdminWorkspace: boolean;
  onOpen?: () => void;
}) {
  const { t } = useCompanyUsageT();
  const roleKey = companyRoleKey(row.viewer_role);
  const name = row.name || row.slug;
  const tag = isAdminWorkspace ? (
    <span className="rounded-md bg-muted px-1.5 py-0.5 text-caption font-normal text-muted-foreground">
      {t(($) => $.table.admin_tag)}
    </span>
  ) : roleKey ? (
    <span className="rounded-md bg-muted px-1.5 py-0.5 text-caption font-normal text-muted-foreground">
      {t(($) => $.table.roles[roleKey])}
    </span>
  ) : null;
  const content = (
    <>
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-caption font-medium">
        {name.slice(0, 1).toUpperCase()}
      </span>
      <span className="truncate" title={name}>{name}</span>
      {tag}
    </>
  );
  if (onOpen) {
    return (
      <button
        type="button"
        onClick={onOpen}
        title={name}
        className="flex min-w-0 items-center gap-2 rounded-md text-left text-foreground outline-none hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
      >
        {content}
      </button>
    );
  }
  return <span className="flex min-w-0 items-center gap-2">{content}</span>;
}

/** The company name for a workspace group, from the owner email domain. */
export function useCompanyLabel() {
  const { t } = useCompanyUsageT();
  return (group: Pick<CompanyWorkspaceGroup<unknown>, "domain" | "company">): string => {
    if (group.company) return companyLabelFor(group.company, t);
    if (!group.domain) return t(($) => $.companies.unknown);
    return group.domain;
  };
}

function companyLabelFor(company: KnownCompany, t: ReturnType<typeof useCompanyUsageT>["t"]): string {
  if (company === "hustcad") return t(($) => $.companies.hustcad);
  return t(($) => $.companies.poissonsoft);
}

/**
 * A card-bound section in the visual language of the overview board: the
 * plot frame with its icon, title, caption and full-screen control.
 */
export function SectionFrame({
  title,
  icon,
  description,
  tools,
  className,
  children,
}: {
  title: string;
  icon: ReactNode;
  description?: string;
  tools?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <PlotFrame
      id="company"
      title={title}
      icon={icon}
      tools={tools}
      caption={description ? <span className="viz-note hidden @[30rem]/plot:inline">{description}</span> : undefined}
      className={className}
    >
      {children}
    </PlotFrame>
  );
}

const KPI_GRID_COLUMNS = {
  2: "grid-cols-2",
  3: "grid-cols-1 @[28rem]/plot:grid-cols-3",
  4: "grid-cols-2 @[34rem]/plot:grid-cols-4",
  5: "grid-cols-2 @[34rem]/plot:grid-cols-3 @[44rem]/plot:grid-cols-5",
  6: "grid-cols-2 @[34rem]/plot:grid-cols-3 @[44rem]/plot:grid-cols-6",
} as const;

export function VizKpis({
  columns = 4,
  className,
  children,
}: {
  columns?: keyof typeof KPI_GRID_COLUMNS;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("viz-kpis last:border-b-0", KPI_GRID_COLUMNS[columns], className)}>
      {children}
    </div>
  );
}

/** One headline number inside a VizKpis strip: icon, label, value and hint. */
export function VizKpi({
  measure,
  icon,
  label,
  value,
  hint,
  className,
}: {
  measure?: string;
  icon?: ReactNode;
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <div data-measure={measure} role="group" aria-label={label} className={cn("viz-kpi", className)}>
      <span>
        {icon}
        <span className="truncate">{label}</span>
      </span>
      <b>{value}</b>
      {hint != null ? <small>{hint}</small> : null}
    </div>
  );
}
