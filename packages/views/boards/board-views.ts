// The boards and how the URL names them. Apart from the page so the sidebar
// can link to a board without loading one.

export const BOARD_VIEWS = ["agents", "squads", "tasks"] as const;
export type BoardView = (typeof BOARD_VIEWS)[number];

export const BOARD_VIEW_PARAM = "view";
/** The board a bare `/boards` opens; it carries no param. */
export const DEFAULT_BOARD_VIEW: BoardView = "agents";

/** The board a `?view=` value names; anything else is the default board. */
export function boardViewFromParam(value: string | null): BoardView {
  return BOARD_VIEWS.find((view) => view === value) ?? DEFAULT_BOARD_VIEW;
}

/** `?view=` for a board, empty for the default one. */
export function boardViewSearch(view: BoardView): string {
  return view === DEFAULT_BOARD_VIEW ? "" : `?${BOARD_VIEW_PARAM}=${view}`;
}

/** Names the squad whose run graph is open on the squads board. */
export const BOARD_SQUAD_PARAM = "squad";

/** The search string for the squads board with `squadId`'s run graph open. */
export function squadBoardSearch(squadId: string): string {
  return `?${new URLSearchParams({ [BOARD_VIEW_PARAM]: "squads" satisfies BoardView, [BOARD_SQUAD_PARAM]: squadId })}`;
}
