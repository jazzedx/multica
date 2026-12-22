"use client";

import { GitBranch, Rocket, Bot } from "@multica/ui/icons";
import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import { cn } from "@multica/ui/lib/utils";
import type { ReactNode } from "react";
import type { BuildDeployment } from "@multica/core/resources";
import { useBoardsT } from "../i18n";
import { EllipsisText } from "../ellipsis-text";
import { PipelineOriginHelp } from "./pipeline-origin-help";
import type { OriginShare } from "./pipeline-board-model";

export function deploymentStatusClass(status: BuildDeployment["status"]): string {
  switch (status) {
    case "succeeded":
      return "bg-success-soft text-success";
    case "failed":
      return "bg-destructive-soft text-destructive";
    case "building":
      return "bg-warning-soft text-warning";
    case "queued":
      return "bg-info-soft text-info";
    // Merged into a later build: quiet, never an error color.
    case "superseded":
      return "bg-surface-hover text-muted-foreground";
  }
}

type Props = {
  /** In-scope commits in the window: the ratio's denominator and the list's count. */
  commits: number;
  /** Show the version card; hidden when one non-multica repository is selected. */
  showVersion?: boolean;
  /** Heading of the version card; defaults to the generic "Current version". */
  versionTitle?: string;
  /** Newest deployment that is live, or the one still building; null when none is reported. */
  current: BuildDeployment | null;
  /** Deploy (or finish) time of `current`, already formatted for the workspace calendar. */
  currentVersionSub: string | null;
  share: OriginShare;
  /** Repositories are still loading: a zero is not a result yet and shows as "—". */
  loading?: boolean;
  onVersionFocus?: () => void;
};

const cell = "relative flex min-w-0 flex-col gap-1 px-4 py-3 text-left";
const label = "flex items-center gap-1.5 truncate text-label font-medium text-muted-foreground";
const figure = "text-[1.5rem] font-medium tabular-nums leading-none";

/**
 * The board's overview: three cards — total commits, deployed version, and the
 * share of commits produced through Multica. Every other figure lives on the
 * block it belongs to.
 */
export function PipelineSummaryStrip({
  commits,
  showVersion = true,
  versionTitle,
  current,
  currentVersionSub,
  share,
  loading,
  onVersionFocus,
}: Props) {
  const { t } = useBoardsT();
  const items: Array<{
    key: string;
    icon: ReactNode;
    title: string;
    value: ReactNode;
    sub?: string;
    onClick?: () => void;
  }> = [
    {
      key: "commits",
      icon: <GitBranch className="size-3.5 shrink-0" aria-hidden />,
      title: t(($) => $.pipeline.total_commits),
      value: loading && commits === 0 ? <span className={figure}>—</span> : <NumberFlow value={commits} />,
      sub: t(($) => $.pipeline.commits_sub_window),
    },
    ...(!showVersion
      ? []
      : [
          {
            key: "version",
            icon: <Rocket className="size-3.5 shrink-0" aria-hidden />,
            title: versionTitle ?? t(($) => $.pipeline.current_version),
            value: <span className={figure}>{current ? current.version : "—"}</span>,
            sub: currentVersionSub ?? "—",
            onClick: onVersionFocus,
          },
        ]),
    {
      key: "agent-ratio",
      icon: <Bot className="size-3.5 shrink-0" aria-hidden />,
      title: t(($) => $.pipeline.agent_commit_ratio),
      value: (
        <span className={figure}>{share.pct == null || (loading && share.pct === 0) ? "—" : `${share.pct}%`}</span>
      ),
    },
  ];

  return (
    <dl
      className={cn(
        "grid grid-cols-1 overflow-hidden rounded-xl border bg-card sm:divide-x sm:divide-border",
        showVersion ? "sm:grid-cols-3" : "sm:grid-cols-2",
      )}
    >
      {items.map((item, index) => {
        const inner = (
          <>
            <dt className={label}>
              {item.icon}
              <EllipsisText content={item.title} className="flex-1" />
            </dt>
            <dd className={cn(figure, "flex items-center gap-2")}>
              {item.value}
              {item.key === "agent-ratio" ? <PipelineOriginHelp /> : null}
            </dd>
            {item.sub ? (
              <dd className="text-caption text-muted-foreground">
                <EllipsisText content={item.sub} />
              </dd>
            ) : null}
          </>
        );
        return (
          <SummaryCell
            key={item.key}
            className={cn(cell, index > 0 && "sm:border-l sm:border-border", "max-sm:[&:not(:first-child)]:border-t max-sm:border-border")}
            onClick={item.onClick}
            asButton={Boolean(item.onClick)}
          >
            {inner}
          </SummaryCell>
        );
      })}
    </dl>
  );
}

function SummaryCell({
  children,
  className,
  onClick,
  asButton,
}: {
  children: ReactNode;
  className?: string;
  onClick?: () => void;
  asButton: boolean;
}) {
  if (!asButton) return <div className={className}>{children}</div>;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(className, "cursor-pointer transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none")}
    >
      {children}
    </button>
  );
}
