import type { BoardView } from "../boards/board-views";
import {
  FEATURE_ENTRIES,
  type FeatureId,
  type OverviewBoardKey,
} from "../feature-map/registry";

/**
 * The registry entry a Boards view or an overview board introduces itself
 * with, found by the entry's own target so a page never keeps a second copy
 * of the mapping. Every view and board has one; the tests enforce it.
 */
export function boardViewFeature(view: BoardView): FeatureId {
  const entry = FEATURE_ENTRIES.find(
    (item) => item.target.kind === "board-view" && item.target.view === view,
  );
  if (!entry) throw new Error(`No feature entry for board view ${view}`);
  return entry.id;
}

/** `null` was the retired workspace overview dashboard; every live overview board has an entry. */
export function overviewBoardFeature(board: OverviewBoardKey | null): FeatureId {
  // The agent/squad/task collaboration views moved into the silicon board.
  if (board === "agents" || board === "squads" || board === "tasks") return "boards_silicon";
  const entry = FEATURE_ENTRIES.find(
    (item) => item.target.kind === "overview" && item.target.board === board,
  );
  if (!entry) throw new Error(`No feature entry for overview board ${board}`);
  return entry.id;
}
