"use client";

import type { ReactNode } from "react";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "./i18n";

/**
 * Shared loading shell for the three boards. Every board renders the same
 * placeholder geometry so a cold load never flashes an empty page and the
 * layout does not jump when data arrives.
 */
export function BoardSkeletonFrame({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const { t } = useBoardsT();
  return (
    <div role="status" aria-busy="true" className={cn("space-y-3", className)}>
      <span className="sr-only">{t(($) => $.loading)}</span>
      <div aria-hidden="true" className="space-y-3">
        {children}
      </div>
    </div>
  );
}

/** Filter bar placeholder: repo select, range pill and an optional hint line. */
export function BoardSkeletonToolbar() {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
      <Skeleton className="h-7 w-40 rounded-input" />
      <Skeleton className="h-7 w-24 rounded-full" />
      <Skeleton className="ml-1 h-3.5 w-28 rounded-sm" />
    </div>
  );
}

/** Horizontal summary strip, e.g. the task board's KPI row. */
export function BoardSkeletonStatStrip({
  cells = 5,
  className,
}: {
  cells?: number;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border bg-card sm:flex-row sm:divide-x sm:divide-border",
        className,
      )}
    >
      {Array.from({ length: cells }, (_, index) => (
        <div key={index} className="flex min-w-0 flex-1 flex-col gap-2 px-4 py-3">
          <Skeleton className="h-3.5 w-20 rounded-sm" />
          <Skeleton className="h-6 w-12 rounded-sm" />
          <Skeleton className="h-3 w-28 rounded-sm" />
        </div>
      ))}
    </div>
  );
}

/** Framed card placeholder with optional header line and body rows. */
export function BoardSkeletonCard({
  className,
  headerClassName,
  rows = 3,
}: {
  className?: string;
  headerClassName?: string;
  rows?: number;
}) {
  return (
    <div className={cn("rounded-xl border bg-card p-4", className)}>
      <Skeleton className={cn("h-4 w-32 rounded-sm", headerClassName)} />
      <div className="mt-3 space-y-2">
        {rows > 0
          ? Array.from({ length: rows }, (_, index) => (
              <div key={index} className="flex items-center gap-3">
                <Skeleton className="h-3 flex-1 rounded-sm" />
                <Skeleton className="h-3 w-12 rounded-sm" />
              </div>
            ))
          : null}
      </div>
    </div>
  );
}

function SkeletonServerCard() {
  return (
    <div className="rounded-xl border bg-card p-3.5">
      <div className="flex items-center gap-2">
        <Skeleton className="size-8 rounded-lg" />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Skeleton className="h-3.5 w-32 rounded-sm" />
          <Skeleton className="h-3 w-20 rounded-sm" />
        </div>
      </div>
      <div className="mt-3 grid grid-cols-4 gap-2 rounded-lg bg-surface-hover/60 px-1 py-3">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="mx-auto h-6 w-10 rounded-sm" />
        ))}
      </div>
      <div className="mt-3 flex gap-1.5">
        <Skeleton className="h-5 w-16 rounded-full" />
        <Skeleton className="h-5 w-12 rounded-full" />
      </div>
    </div>
  );
}

/** Matches PipelineBoardView: toolbar, one-line overview, CI/CD, commits, merges, daily chart. */
export function PipelineBoardSkeleton() {
  return (
    <BoardSkeletonFrame>
      <BoardSkeletonToolbar />
      <div className="flex items-center gap-3 rounded-xl border bg-card px-4 py-3">
        <Skeleton className="size-8 rounded-md" />
        <div className="flex flex-col gap-1.5">
          <Skeleton className="h-3 w-16 rounded-sm" />
          <Skeleton className="h-4 w-48 rounded-sm" />
        </div>
        <div className="ml-auto flex flex-col items-end gap-1.5">
          <Skeleton className="h-3 w-36 rounded-sm" />
          <Skeleton className="h-6 w-16 rounded-sm" />
          <Skeleton className="h-3 w-28 rounded-sm" />
        </div>
      </div>
      <BoardSkeletonCard className="h-[220px]" rows={3} />
      <BoardSkeletonCard className="h-[280px]" rows={6} />
      <BoardSkeletonCard className="h-[220px]" rows={3} />
      <BoardSkeletonCard className="h-[180px]" rows={2} />
    </BoardSkeletonFrame>
  );
}

/** Matches OpsBoardView: fleet summary, alert groups, then the server card grid. */
export function OpsBoardSkeleton() {
  return (
    <BoardSkeletonFrame className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-3">
        {Array.from({ length: 3 }, (_, index) => (
          <div
            key={index}
            className="flex items-center gap-3 rounded-lg border bg-card px-3 py-2"
          >
            <Skeleton className="size-8 rounded-md" />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Skeleton className="h-3 w-20 rounded-sm" />
              <Skeleton className="h-3.5 w-14 rounded-sm" />
            </div>
          </div>
        ))}
      </div>
      <BoardSkeletonCard className="h-28" rows={2} />
      <div className="flex items-baseline justify-between gap-2">
        <Skeleton className="h-4 w-20 rounded-sm" />
        <Skeleton className="h-3 w-32 rounded-sm" />
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => (
          <SkeletonServerCard key={index} />
        ))}
      </div>
    </BoardSkeletonFrame>
  );
}

/** Matches the task board tabs: summary + filter bar + workflow columns / list rows. */
export function TaskBoardSkeleton({ tab }: { tab: "panel" | "list" | "stats" }) {
  if (tab === "stats") {
    return (
      <BoardSkeletonFrame>
        <BoardSkeletonToolbar />
        <BoardSkeletonCard className="h-64" rows={2} />
        <BoardSkeletonCard className="h-80" rows={4} />
      </BoardSkeletonFrame>
    );
  }

  if (tab === "list") {
    return (
      <BoardSkeletonFrame>
        <BoardSkeletonToolbar />
        <BoardSkeletonCard className="h-[420px]" rows={8} />
      </BoardSkeletonFrame>
    );
  }

  return (
    <BoardSkeletonFrame>
      <BoardSkeletonStatStrip cells={5} />
      <BoardSkeletonToolbar />
      <div className="grid gap-2.5 pt-2 min-[1280px]:grid-cols-7 max-[1279px]:grid-cols-[repeat(auto-fill,minmax(13.75rem,1fr))]">
        {Array.from({ length: 7 }, (_, index) => (
          <div key={index} className="min-w-0 space-y-2">
            <div className="flex items-center gap-2">
              <Skeleton className="h-4 w-16 rounded-sm" />
              <Skeleton className="size-4 rounded-full" />
            </div>
            <Skeleton className="h-16 rounded-lg" />
            <Skeleton className="h-16 rounded-lg" />
          </div>
        ))}
      </div>
    </BoardSkeletonFrame>
  );
}

/** Delivery board: filter bar, five KPI cells, then the total table's rows. */
export function DeliveryBoardSkeleton() {
  return (
    <BoardSkeletonFrame className="space-y-3">
      <BoardSkeletonStatStrip cells={4} />
      <BoardSkeletonToolbar />
      <div className="overflow-hidden rounded-xl border bg-card">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex items-center gap-3 border-b border-border px-3 py-3 last:border-b-0">
            <Skeleton className="size-4 shrink-0 rounded-sm" />
            <Skeleton className="h-3.5 w-48 rounded-sm" />
            <Skeleton className="h-3.5 w-20 rounded-sm" />
            <Skeleton className="h-3.5 w-28 rounded-sm" />
            <Skeleton className="ml-auto h-3.5 w-24 rounded-sm" />
          </div>
        ))}
      </div>
    </BoardSkeletonFrame>
  );
}
