/**
 * Workspace "spaces": the top-level groups the app rail switches between.
 *
 * Every workspace page belongs to at most one space, keyed by its route
 * segment (`/{slug}/{segment}/...`). The rail highlights the space of the
 * current route, and the shell decides from the space which panel to show.
 */

export type AppSpaceId =
  | "work"
  | "boards"
  | "docs"
  | "team"
  | "chat"
  | "autopilots"
  | "cockpit"
  | "requirements"
  | "settings";

/** Settings lives in the rail footer rather than the space list. */
export type RailSpaceId = Exclude<AppSpaceId, "settings">;

/** Spaces in rail order. */
export const RAIL_SPACES: readonly RailSpaceId[] = [
  "work",
  "boards",
  "docs",
  "team",
  "chat",
  "autopilots",
  "cockpit",
  "requirements",
];

const SPACE_BY_SEGMENT: Record<string, AppSpaceId> = {
  // The full notification list; its sidebar section heads the Work panel.
  inbox: "work",
  "my-issues": "work",
  issues: "work",
  projects: "work",
  views: "work",
  boards: "boards",
  // The `requirements` segment owns the collaboration workbench and the
  // requirement start page.
  requirements: "work",
  delivery: "work",
  // Retired OMAC path: the redirect route still resolves inside the Work shell.
  omac: "work",
  // Top-level cockpit menu (custom, MULT-60).
  cockpit: "cockpit",
  // The workspace overview boards (agent relationships / squads / tasks).
  overview: "boards",
  agents: "team",
  squads: "team",
  members: "team",
  skills: "team",
  docs: "docs",
  apps: "team",
  runtimes: "team",
  usage: "team",
  chat: "chat",
  autopilots: "autopilots",
  // Code activity and servers are rows of the Boards panel, so their pages
  // keep it on screen.
  repositories: "boards",
  servers: "boards",
  // Feedback is a full-width hub (no Work panel); rail entry is separate from spaces.
  settings: "settings",
};

/**
 * The space a workspace-scoped path or full URL belongs to, or null for
 * routes outside every space (attachment previews, unknown segments).
 */
export function spaceForPath(path: string): AppSpaceId | null {
  const pathname = path.split(/[?#]/)[0] ?? "";
  const segments = pathname.split("/").filter(Boolean);
  // The requirement management ledger is a read-only cross-workbench record,
  // not one of the three cockpit workbenches, so it owns its own rail space.
  if (segments[1] === "cockpit" && segments[2] === "requirements") return "requirements";
  const segment = segments[1] ?? "";
  return SPACE_BY_SEGMENT[segment] ?? null;
}
