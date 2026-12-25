// dnd-kit ids for issue rows dragged onto a project row in the Projects tree.
// Projects, folders and the "No project" row keep their own ids, so the
// prefix tells the two kinds of drag apart in one DndContext.
export const ISSUE_DRAG_PREFIX = "issue:";

export function issueDragId(issueId: string): string {
  return `${ISSUE_DRAG_PREFIX}${issueId}`;
}

export function isIssueDragId(id: string): boolean {
  return id.startsWith(ISSUE_DRAG_PREFIX);
}

export function issueIdFromDragId(id: string): string {
  return id.slice(ISSUE_DRAG_PREFIX.length);
}
