"use client";

import { ChartGantt, GitMerge, ListChecks, Package, Server } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import type { BoardView } from "./board-views";

const BOARD_VIEW_ICON = {
  task: ChartGantt,
  pipeline: GitMerge,
  ops: Server,
  delivery: Package,
  workbench: ListChecks,
} as const;

/** Same icon as the boards item in the space sidebar (`CollabBoardLinks`). */
export function BoardViewIcon({ view, className }: { view: BoardView; className?: string }) {
  const Icon = BOARD_VIEW_ICON[view];
  return <Icon aria-hidden="true" className={cn("size-4 shrink-0", className)} />;
}