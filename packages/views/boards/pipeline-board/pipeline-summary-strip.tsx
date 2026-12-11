"use client";

import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import { cn } from "@multica/ui/lib/utils";
import { GitBranch, GitMerge, Clock, CirclePause, Unlink } from "@multica/ui/icons";
import type { ReactNode } from "react";
import { useBoardsT } from "../i18n";
import { EllipsisText } from "../ellipsis-text";

type Props = {
  commits: number;
  merges: number;
  agentMerges: number;
  unlinked: number;
  openCount: number;
  avgWaitLabel: string | null;
  avgWaitSub: string;
  openSub: string;
  onOpenFocus?: () => void;
  onUnlinkedFocus?: () => void;
};

export function PipelineSummaryStrip({
  commits,
  merges,
  agentMerges,
  unlinked,
  openCount,
  avgWaitLabel,
  avgWaitSub,
  openSub,
  onOpenFocus,
  onUnlinkedFocus,
}: Props) {
  const { t } = useBoardsT();
  const cell = "relative flex min-w-0 flex-col gap-1 px-4 py-3 text-left";
  const label = "flex items-center gap-1.5 truncate text-label font-medium text-muted-foreground";
  const figure = "font-mono text-[1.5rem] font-semibold tabular-nums leading-none";

  const items: Array<{
    key: string;
    icon: ReactNode;
    title: string;
    value: ReactNode;
    sub: string;
    warn?: boolean;
    onClick?: () => void;
  }> = [
    {
      key: "commits",
      icon: <GitBranch className="size-3.5 shrink-0" aria-hidden />,
      title: t(($) => $.pipeline.commits),
      value: <NumberFlow value={commits} />,
      sub: t(($) => $.pipeline.commits_sub_window),
    },
    {
      key: "merges",
      icon: <GitMerge className="size-3.5 shrink-0" aria-hidden />,
      title: t(($) => $.pipeline.merges),
      value: <NumberFlow value={merges} />,
      sub: t(($) => $.pipeline.merges_sub, { count: agentMerges }),
    },
    {
      key: "avg",
      icon: <Clock className="size-3.5 shrink-0" aria-hidden />,
      title: t(($) => $.pipeline.avg_wait),
      value: <span className={figure}>{avgWaitLabel ?? "—"}</span>,
      sub: avgWaitSub,
    },
    {
      key: "open",
      icon: <CirclePause className="size-3.5 shrink-0" aria-hidden />,
      title: t(($) => $.pipeline.open_mrs),
      value: (
        <span className={figure}>
          <NumberFlow value={openCount} />
        </span>
      ),
      sub: openSub,
      warn: openCount > 0,
      onClick: openCount > 0 ? onOpenFocus : undefined,
    },
    {
      key: "unlinked",
      icon: <Unlink className="size-3.5 shrink-0" aria-hidden />,
      title: t(($) => $.pipeline.unlinked),
      value: (
        <span className={figure}>
          <NumberFlow value={unlinked} />
        </span>
      ),
      sub: unlinked > 0 ? t(($) => $.pipeline.unlinked_hint) : t(($) => $.pipeline.unlinked_all),
      warn: unlinked > 0,
      onClick: unlinked > 0 ? onUnlinkedFocus : undefined,
    },
  ];

  return (
    <dl className="grid grid-cols-2 overflow-hidden rounded-xl border bg-card max-lg:[&>*:nth-child(odd)]:border-r max-lg:[&>*:nth-child(n+3)]:border-t max-lg:[&>*]:border-border lg:grid-cols-5 lg:divide-x lg:divide-border">
      {items.map((item, index) => {
        const inner = (
          <>
            <dt className={label}>
              {item.icon}
              <EllipsisText content={item.title} className="flex-1" />
            </dt>
            <dd className={cn(figure, item.warn && "text-warning")}>{item.value}</dd>
            <dd className="text-caption text-muted-foreground">
              <EllipsisText content={item.sub} />
            </dd>
          </>
        );
        return (
          <SummaryCell
            key={item.key}
            className={cn(
              cell,
              index > 0 &&
                "border-l border-border max-lg:[&:nth-child(odd)]:border-l-0 max-lg:[&:nth-child(n+3)]:border-t",
              item.onClick && "cursor-pointer transition-colors hover:bg-surface-hover",
            )}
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
  if (asButton && onClick) {
    return (
      <button type="button" className={className} onClick={onClick}>
        {children}
      </button>
    );
  }
  return <div className={className}>{children}</div>;
}