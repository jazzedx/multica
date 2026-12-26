"use client";

import { useMemo } from "react";
import { keepPreviousData, useQueries } from "@tanstack/react-query";
import { ChevronDown } from "@multica/ui/icons";
import { Tabs, TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { useWorkspaceId } from "@multica/core/hooks";
import { issueTableFacetsOptions } from "@multica/core/issues/queries";
import { sidebarCountRequest } from "@multica/core/issues/sidebar-list";
import type { IssueStatus, IssueTableQuerySpec } from "@multica/core/types";
import {
  MY_WORK_PRIMARY_SEGMENTS,
  MY_WORK_SEGMENT_ORDER,
  MY_WORK_SEGMENT_RELATIONS,
  type MyWorkSegment,
} from "@multica/core/issue-views/builtin-issue-views";
import {
  setMyWorkSegment,
  useMyWorkSegment,
} from "@multica/core/issue-views/my-work-segment-store";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../../i18n";
import type { IssueSurfaceController } from "../../issues/surface/use-issue-surface-controller";

const MORE_SEGMENTS: readonly MyWorkSegment[] = ["my_agents", "subscribed"];

export type MyWorkSegmentCounts = Partial<Record<MyWorkSegment, number>>;

/**
 * How many issues each My work segment lists under the surface's current
 * filters. Every segment uses the same request shape (one facet plus total)
 * as the sidebar count, so a segment's number always matches the rows it
 * opens.
 */
export function useMyWorkSegmentCounts(
  wsId: string,
  query: IssueTableQuerySpec,
  visibleStatuses: readonly IssueStatus[],
): MyWorkSegmentCounts {
  const requests = useMemo(
    () =>
      MY_WORK_SEGMENT_ORDER.map((segment) =>
        sidebarCountRequest({
          table: {
            ...query,
            filters: {
              ...query.filters,
              ...(visibleStatuses.length > 0 ? { statuses: [...visibleStatuses] } : {}),
              relations: MY_WORK_SEGMENT_RELATIONS[segment],
            },
          },
        }),
      ),
    [query, visibleStatuses],
  );
  const results = useQueries({
    queries: requests.map((request) => ({
      ...issueTableFacetsOptions(wsId, request),
      placeholderData: keepPreviousData,
    })),
  });
  const counts: MyWorkSegmentCounts = {};
  MY_WORK_SEGMENT_ORDER.forEach((segment, index) => {
    const total = results[index]?.data?.total;
    if (total !== undefined) counts[segment] = total;
  });
  return counts;
}

function SegmentCount({ count }: { count: number | undefined }) {
  if (count === undefined) return null;
  return (
    <span className="text-caption tabular-nums text-muted-foreground">{count}</span>
  );
}

/**
 * My work's relation segments: the three primary tabs plus a More menu for
 * the segments the user rarely needs. Switching a segment only replaces the
 * relation baseline; the status and other filters stay as they are.
 */
export function MyWorkSegmentBar({ controller }: { controller: IssueSurfaceController }) {
  const { t } = useT("issues");
  const wsId = useWorkspaceId();
  const segment = useMyWorkSegment(wsId);
  const counts = useMyWorkSegmentCounts(wsId, controller.tableQuerySpec, controller.visibleStatuses);

  const labels = useMemo<Record<MyWorkSegment, string>>(
    () => ({
      all: t(($) => $.views.my_work_segment_all),
      assigned: t(($) => $.views.my_work_segment_assigned),
      created: t(($) => $.views.my_work_segment_created),
      my_agents: t(($) => $.views.my_work_segment_my_agents),
      subscribed: t(($) => $.views.my_work_segment_subscribed),
    }),
    [t],
  );

  const select = (next: MyWorkSegment) => {
    if (next !== segment) setMyWorkSegment(wsId, next);
  };

  const activeMoreSegment = MORE_SEGMENTS.includes(segment) ? segment : null;

  return (
    <div
      data-testid="my-work-segment-bar"
      className="flex shrink-0 items-center gap-1 overflow-x-auto px-4 pt-2"
    >
      <Tabs
        value={segment}
        onValueChange={(next) => {
          if (typeof next === "string" && next in MY_WORK_SEGMENT_RELATIONS) {
            select(next as MyWorkSegment);
          }
        }}
        className="shrink-0"
      >
        <TabsList variant="line" className="w-auto shrink-0">
          {MY_WORK_PRIMARY_SEGMENTS.map((value) => (
            <TabsTrigger key={value} value={value} className="shrink-0">
              {labels[value]}
              <SegmentCount count={counts[value]} />
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              data-testid="my-work-segment-more"
              className={cn(
                "inline-flex h-7 shrink-0 items-center gap-1 rounded-sm px-2 text-body font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
                activeMoreSegment && "text-foreground",
              )}
            />
          }
        >
          {activeMoreSegment ? labels[activeMoreSegment] : t(($) => $.views.my_work_more)}
          {activeMoreSegment && <SegmentCount count={counts[activeMoreSegment]} />}
          <ChevronDown className="size-3 shrink-0" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-auto min-w-40">
          {MORE_SEGMENTS.map((value) => (
            <DropdownMenuItem key={value} onClick={() => select(value)}>
              {labels[value]}
              <SegmentCount count={counts[value]} />
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
