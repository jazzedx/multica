/**
 * Task board column layout. Status keys are placeholders until VERT-33046
 * publishes the workspace workflow mapping; keep all mapping here.
 */

export type TaskBoardColumnDef = {
  id: string;
  /** i18n key under task.columns.* */
  labelKey: string;
  statusKeys: readonly string[];
  /** Pinned rows render outside the main grid on mid-width breakpoints. */
  pinned?: "top" | "bottom";
  optional?: boolean;
};

export const TASK_BOARD_COLUMNS: readonly TaskBoardColumnDef[] = [
  { id: "inbox", labelKey: "inbox", statusKeys: ["backlog"], pinned: "top" },
  { id: "req", labelKey: "req", statusKeys: ["req_analysis", "requirements"] },
  { id: "design", labelKey: "design", statusKeys: ["solution_design", "design"] },
  { id: "dev", labelKey: "dev", statusKeys: ["development", "in_progress", "started"] },
  { id: "test", labelKey: "test", statusKeys: ["acceptance", "testing"] },
  { id: "audit", labelKey: "audit", statusKeys: ["code_audit"], optional: true },
  { id: "merge", labelKey: "merge", statusKeys: ["gitea_merge"] },
  { id: "sync", labelKey: "sync", statusKeys: ["gitlab_sync"] },
  { id: "confirm", labelKey: "confirm", statusKeys: ["in_review"], pinned: "bottom" },
] as const;

const statusToColumn = new Map<string, string>();
for (const col of TASK_BOARD_COLUMNS) {
  for (const key of col.statusKeys) statusToColumn.set(key, col.id);
}

export function columnIdForStatus(status: string): string {
  return statusToColumn.get(status) ?? TASK_BOARD_COLUMNS[0]!.id;
}

export function columnDef(id: string): TaskBoardColumnDef {
  return TASK_BOARD_COLUMNS.find((c) => c.id === id) ?? TASK_BOARD_COLUMNS[0]!;
}