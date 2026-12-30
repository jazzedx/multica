"use client";

import { Activity, Bot, ChartGantt, GitMerge, ListChecks, Package, Shield } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import type { BoardView } from "./board-views";

const BOARD_VIEW_ICON = {
  task: ChartGantt,
  pipeline: GitMerge,
  ops: Activity,
  delivery: Package,
  workbench: ListChecks,
  platform: Shield,
  "ai-delivery": Bot,
  silicon: Bot,
} as const;

/** Same icon as the board's row in the Boards panel (the feature registry). */
export function BoardViewIcon({ view, className }: { view: BoardView; className?: string }) {
  const Icon = BOARD_VIEW_ICON[view];
  return <Icon aria-hidden="true" className={cn("size-4 shrink-0", className)} />;
}