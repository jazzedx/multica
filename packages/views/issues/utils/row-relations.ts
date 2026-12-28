import type { Issue } from "@multica/core/types";
import { issueMatchesRelation, type IssueRelationContext } from "./filter";

/** Relations a My work row can explain, in display priority order. */
export type MyWorkRowRelation = "assigned" | "created" | "my_agents";

export interface MyWorkRowRelations {
  /** The one relation the row's fixed slot shows. */
  primary: MyWorkRowRelation;
  /** The remaining matches, folded into `+n` with the full list on hover. */
  extras: MyWorkRowRelation[];
}

export const MY_WORK_RELATION_PRIORITY: readonly MyWorkRowRelation[] = [
  "assigned",
  "created",
  "my_agents",
];

/**
 * Why a My work row is in the list: the relations that match, primary first.
 * Uses the same predicate as the relation filter, so the tag and the filter
 * can never disagree. `null` when no relation matches (or the viewer is not
 * loaded yet). Subscribed is never a row tag: rows carry no subscription field,
 * and every row in that segment is subscribed anyway.
 */
export function deriveMyWorkRowRelations(
  issue: Issue,
  context: IssueRelationContext | undefined,
): MyWorkRowRelations | null {
  if (!context) return null;
  const matched = MY_WORK_RELATION_PRIORITY.filter(
    (relation) => issueMatchesRelation(issue, relation, context) === true,
  );
  const [primary, ...extras] = matched;
  if (!primary) return null;
  return { primary, extras };
}
