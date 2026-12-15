"use client";

import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentMember } from "@multica/core/permissions";
import { useWorkspacePaths } from "@multica/core/paths";
import type { Project } from "@multica/core/types";
import { workbenchOptions } from "@multica/core/workbench";
import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { ArrowRight } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { AppLink } from "../../navigation";
import type { TaskRow } from "../boards-model";
import { useBoardDay } from "../use-board-day";
import { useBoardsT } from "../i18n";
import { formatWorkbenchAge, WorkbenchRows } from "../workbench/workbench-rows";
import { workbenchSearch } from "../workbench/workbench-route";
import { columnIdForStatus } from "./columns";
import type { TaskBoardEntry } from "./task-board-data";

const links = ["mine", "review", "waiting", "unassigned", "all"] as const;

export function TaskMineSection({
  rows,
  projects,
  onOpenEntry,
}: {
  rows: readonly TaskRow[];
  projects: readonly Project[] | undefined;
  onOpenEntry: (entry: TaskBoardEntry) => void;
}) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const { userId } = useCurrentMember(wsId);
  const { today } = useBoardDay();
  const query = useQuery(
    workbenchOptions(wsId, userId ?? "", { scope: "mine", owner: "all", offset: 0, limit: 3, today }),
  );
  const data = query.data;

  return (
    <section className="space-y-2.5" aria-label={t(($) => $.task.mine.aria)}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-title-sm font-semibold">{t(($) => $.task.mine.title)}</h2>
        {data?.oldest_wait ? (
          <span className="text-caption tabular-nums text-muted-foreground">
            {t(($) => $.workbench.longest, {
              age: formatWorkbenchAge(t, data.oldest_wait, data.generated_at),
            })}
          </span>
        ) : null}
        <AppLink
          href={paths.boards() + workbenchSearch()}
          className="ml-auto inline-flex items-center gap-1 text-caption font-medium text-brand hover:underline"
        >
          {t(($) => $.workbench.title)}
          <ArrowRight className="size-3.5" aria-hidden />
        </AppLink>
      </div>
      {query.isError ? (
        <div role="alert" className="flex items-center gap-2 text-caption text-warning">
          {t(($) => $.workbench.failed)}
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            {t(($) => $.retry)}
          </Button>
        </div>
      ) : null}
      {data ? (
        <div className="overflow-hidden rounded-xl border bg-card">
          <div className="grid grid-cols-2 gap-px bg-border @2xl:grid-cols-5">
            {links.map((key) => (
              <AppLink
                key={key}
                href={paths.boards() + workbenchSearch({ scope: key })}
                className={cn(
                  "flex items-center justify-between gap-1 bg-card px-3 py-2.5 text-caption text-muted-foreground transition-colors hover:bg-surface-hover motion-reduce:transition-none",
                  key === "all" && "col-span-full @2xl:col-span-1",
                )}
              >
                {t(($) => $.workbench.scopes[key])}
                <span
                  className={cn(
                    "text-title-sm font-semibold tabular-nums text-foreground",
                    (key === "mine" || key === "review") && "text-brand",
                    key === "waiting" && data.counts.waiting > 0 && "text-warning",
                  )}
                >
                  <NumberFlow value={data.counts[key]} />
                </span>
              </AppLink>
            ))}
          </div>
          <div className="border-t">
            {data.items.length ? (
              <WorkbenchRows
                compact
                items={data.items}
                now={data.generated_at}
                projects={projects}
                onOpen={(item) =>
                  onOpenEntry({
                    issueId: item.id,
                    identifier: item.identifier,
                    title: item.title,
                    status: item.status,
                    columnId: columnIdForStatus(item.status),
                    row: rows.find((r) => r.id === item.id) ?? null,
                  })
                }
              />
            ) : (
              <p className="px-4 py-3 text-caption text-muted-foreground">{t(($) => $.task.mine.empty)}</p>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2 text-caption">
            {data.counts.risk ? (
              <AppLink
                href={paths.boards() + workbenchSearch({ scope: "risk" })}
                className="font-medium text-warning hover:underline"
              >
                {t(($) => $.workbench.scopes.risk)} {data.counts.risk}
              </AppLink>
            ) : null}
            <AppLink href={paths.inbox()} className="text-muted-foreground hover:text-foreground">
              {t(($) => $.workbench.inbox)}
            </AppLink>
            <AppLink
              href={paths.boards() + workbenchSearch()}
              className="font-medium text-brand hover:underline"
            >
              {t(($) => $.workbench.mine_link, { count: data.total })}
            </AppLink>
          </div>
        </div>
      ) : query.isPending ? (
        <Skeleton className="h-32 rounded-xl" />
      ) : null}
    </section>
  );
}
