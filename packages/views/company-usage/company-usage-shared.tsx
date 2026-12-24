"use client";

import type { ReactNode } from "react";
import { paths } from "@multica/core/paths";
import type { CompanyUsageModel, CompanyUsageWorkspace } from "@multica/core/company-usage";
import { useCompanyUsageT } from "./i18n";
import { AppLink } from "../navigation";
import { estimateCost } from "../runtimes/utils";
import {
  companyRoleKey,
  companyWorkspaceIsOpenable,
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
    if (group.company) return companyLabelFor(group.company, t);
    if (!group.domain) return t(($) => $.companies.unknown);
    return group.domain;
  };
}

function companyLabelFor(company: KnownCompany, t: ReturnType<typeof useCompanyUsageT>["t"]): string {
  if (company === "hustcad") return t(($) => $.companies.hustcad);
  return t(($) => $.companies.poissonsoft);
}

/** One statistic tile of a grouped summary grid. */
export function SummaryTile({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="bg-card px-4 py-3">
      <div className="text-caption text-muted-foreground">{label}</div>
      <div className="mt-1 text-body font-medium tabular-nums">{value}</div>
    </div>
  );
}

/** A card-bound section with a heading, description and padded body. */
export function SectionPanel({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col overflow-hidden rounded-lg border bg-card">
      <div className="space-y-1 border-b px-4 py-3">
        <h2 className="text-body font-medium">{title}</h2>
        {description ? <p className="text-caption text-muted-foreground">{description}</p> : null}
      </div>
      <div className="min-w-0 p-4">{children}</div>
    </section>
  );
}
