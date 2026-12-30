import type { SelectorParam } from "i18next";
import type { WorkspacePaths } from "@multica/core/paths";
import type { MemberRole } from "@multica/core/types";
import {
  BILLING_WORKSPACE_SUBSCRIPTIONS_FLAG,
  EXPERIENCE_FEEDBACK_V1_FLAG,
  PLATFORM_ADMIN_GATE_FLAG,
  PLUGINS_V1_FLAG,
} from "@multica/core/feature-flags";
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Bell,
  BellRing,
  Blocks,
  BookOpenText,
  Bot,
  ChartGantt,
  Cloud,
  CircleUser,
  Coins,
  CreditCard,
  FileText,
  FolderGit2,
  FolderKanban,
  GitBranch,
  GitMerge,
  History,
  Inbox,
  Keyboard,
  Layers,
  LayoutDashboard,
  ListChecks,
  ListTodo,
  Lock,
  Megaphone,
  MessageSquare,
  MessagesSquare,
  Mic,
  Monitor,
  Network,
  Package,
  Palette,
  Plug,
  Server,
  Settings,
  Shield,
  SlidersHorizontal,
  SquareTerminal,
  Tags,
  User,
  Users,
  Workflow,
  Zap,
  type IconComponent,
} from "@multica/ui/icons";
import { BOARD_VIEW_PARAM, boardViewFromParam, type BoardView } from "../boards/board-views";
import { resolveSettingsLocation } from "../settings/components/settings-navigation";

/**
 * The feature registry: every destination a user can navigate to, with the
 * space and section it belongs to, where it leads, its icon, the existing
 * label key that names it, and who may see it. Purpose lines and search
 * keywords live in the `feature-map` locale namespace under
 * `entries.<id>`; section headings that have no other home live under
 * `sections.<id>`.
 *
 * The Boards panel renders from this list. The command palette, the feature
 * map dialog and page intros read it through `useFeatureEntries`.
 */

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/** Namespaces an entry or section may borrow its label from. */
export type FeatureLabelNamespace =
  | "layout"
  | "overview"
  | "boards"
  | "settings"
  | "auth"
  | "issues"
  | "chat"
  | "feature-map";

/**
 * A label that already exists elsewhere, named by namespace and selector, so
 * the registry never copies a display string.
 */
export type FeatureLabelRef = {
  [NS in FeatureLabelNamespace]: { ns: NS; key: SelectorParam<NS> };
}[FeatureLabelNamespace];

const label = <NS extends FeatureLabelNamespace>(ns: NS, key: SelectorParam<NS>): FeatureLabelRef =>
  ({ ns, key }) as FeatureLabelRef;

// ---------------------------------------------------------------------------
// Spaces and sections
// ---------------------------------------------------------------------------

/**
 * Where an entry lives in the shell: the six rail spaces, the rail footer's
 * feedback hub, and Settings.
 */
export type FeatureSpaceId =
  | "work"
  | "boards"
  | "docs"
  | "team"
  | "chat"
  | "autopilots"
  | "feedback"
  | "settings";

export interface FeatureSpace {
  id: FeatureSpaceId;
  label: FeatureLabelRef;
  icon: IconComponent;
}

/** Spaces in display order (rail order, then the footer). */
export const FEATURE_SPACES: readonly FeatureSpace[] = [
  { id: "work", label: label("layout", ($) => $.spaces.work), icon: ListTodo },
  { id: "boards", label: label("layout", ($) => $.spaces.boards), icon: LayoutDashboard },
  { id: "docs", label: label("layout", ($) => $.nav.docs), icon: FileText },
  { id: "team", label: label("layout", ($) => $.spaces.team), icon: Users },
  { id: "chat", label: label("layout", ($) => $.nav.chat), icon: MessageSquare },
  { id: "autopilots", label: label("layout", ($) => $.nav.autopilots), icon: Zap },
  { id: "feedback", label: label("issues", ($) => $.feedback_board.hub), icon: Megaphone },
  { id: "settings", label: label("layout", ($) => $.nav.settings), icon: Settings },
];

export type FeatureSectionId =
  | "work"
  | "boards_platform"
  | "boards_overview"
  | "boards_delivery"
  | "boards_collaboration"
  | "boards_engineering"
  | "boards_usage"
  | "docs"
  | "team_agents"
  | "team_squads"
  | "team_resources"
  | "chat"
  | "autopilots"
  | "feedback"
  | "settings_personal"
  | "settings_workspace"
  | "settings_issues"
  | "settings_integrations"
  | "settings_infrastructure"
  | "settings_device";

export interface FeatureSection {
  id: FeatureSectionId;
  space: FeatureSpaceId;
  label: FeatureLabelRef;
}

/** Sections in display order; within a space, the panel's top-to-bottom order. */
export const FEATURE_SECTIONS: readonly FeatureSection[] = [
  { id: "work", space: "work", label: label("layout", ($) => $.spaces.work) },
  { id: "boards_platform", space: "boards", label: label("feature-map", ($) => $.sections.boards_platform) },
  { id: "boards_overview", space: "boards", label: label("feature-map", ($) => $.sections.boards_overview) },
  { id: "boards_delivery", space: "boards", label: label("feature-map", ($) => $.sections.boards_delivery) },
  {
    id: "boards_collaboration",
    space: "boards",
    label: label("feature-map", ($) => $.sections.boards_collaboration),
  },
  {
    id: "boards_engineering",
    space: "boards",
    label: label("feature-map", ($) => $.sections.boards_engineering),
  },
  { id: "boards_usage", space: "boards", label: label("feature-map", ($) => $.sections.boards_usage) },
  { id: "docs", space: "docs", label: label("layout", ($) => $.nav.docs) },
  { id: "team_agents", space: "team", label: label("layout", ($) => $.nav.agents) },
  { id: "team_squads", space: "team", label: label("layout", ($) => $.panels.team.squads_and_members) },
  { id: "team_resources", space: "team", label: label("layout", ($) => $.panels.team.resources) },
  { id: "chat", space: "chat", label: label("layout", ($) => $.nav.chat) },
  { id: "autopilots", space: "autopilots", label: label("layout", ($) => $.nav.autopilots) },
  { id: "feedback", space: "feedback", label: label("issues", ($) => $.feedback_board.hub) },
  { id: "settings_personal", space: "settings", label: label("settings", ($) => $.page.groups.personal) },
  { id: "settings_workspace", space: "settings", label: label("settings", ($) => $.page.groups.workspace) },
  { id: "settings_issues", space: "settings", label: label("settings", ($) => $.page.groups.issues) },
  {
    id: "settings_integrations",
    space: "settings",
    label: label("settings", ($) => $.page.groups.connections),
  },
  {
    id: "settings_infrastructure",
    space: "settings",
    label: label("settings", ($) => $.page.groups.infrastructure),
  },
  { id: "settings_device", space: "settings", label: label("settings", ($) => $.page.groups.device) },
];

// ---------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------

/** `?board=` values of the overview page; `null` is the overview itself. */
export type OverviewBoardKey = "agents" | "squads" | "tasks" | "usage" | "missions";
export const OVERVIEW_BOARD_KEYS: readonly OverviewBoardKey[] = ["agents", "squads", "tasks", "usage", "missions"];
export const OVERVIEW_BOARD_PARAM = "board";

/**
 * Where an entry leads. The kind decides both the href and when the entry is
 * the page on screen, so active state never depends on display text.
 */
export type FeatureTarget =
  /** A workspace page; `nested` keeps it active on its detail routes. */
  | { kind: "page"; path: (paths: WorkspacePaths) => string; nested: boolean }
  /** `/overview` or `/overview?board=<key>`. */
  | { kind: "overview"; board: OverviewBoardKey | null }
  /**
   * `/boards` or `/boards?view=<view>`; `nestedPaths` are detail routes that
   * belong to the board and keep its row active (e.g. a repository page).
   */
  | { kind: "board-view"; view: BoardView; nestedPaths?: Array<(paths: WorkspacePaths) => string> }
  /** `/settings?tab=<tab>`; the value is the Settings page's tab value. */
  | { kind: "settings"; tab: string };

// ---------------------------------------------------------------------------
// Visibility
// ---------------------------------------------------------------------------

/**
 * Environment conditions beyond role and flags:
 * - `boards`: the overview and collaboration boards (hidden in the desktop shell);
 * - `password-auth`: the deployment signs in with passwords;
 * - `voice-input`: the platform offers local voice input;
 * - `connected-apps`: the deployment offers connected apps.
 */
export type FeatureCapability = "boards" | "password-auth" | "voice-input" | "connected-apps";

/**
 * Who sees an entry. `everyone` is every member (owners, admins, members);
 * `admin` is owners and admins only.
 */
export type FeatureAudience = "everyone" | "admin";

export type FeatureId =
  | "work_inbox"
  | "work_my_issues"
  | "work_issues"
  | "work_views"
  | "work_projects"
  | "boards_platform_admin"
  | "boards_ai_delivery"
  | "boards_silicon"
  | "boards_overview"
  | "boards_workbench"
  | "boards_delivery"
  | "boards_efficiency"
  | "boards_missions"
  | "boards_agents"
  | "boards_squads"
  | "boards_tasks"
  | "boards_pipeline"
  | "boards_ops"
  | "boards_usage"
  | "docs"
  | "team_agents"
  | "team_squads"
  | "team_skills"
  | "team_apps"
  | "team_runtimes"
  | "team_usage"
  | "chat"
  | "chat_history"
  | "autopilots"
  | "feedback"
  | "settings_profile"
  | "settings_preferences"
  | "settings_appearance"
  | "settings_notifications"
  | "settings_shortcuts"
  | "settings_change_password"
  | "settings_access"
  | "settings_workspace"
  | "settings_members"
  | "settings_billing"
  | "settings_workflows"
  | "settings_taxonomy"
  | "settings_quick_actions"
  | "settings_code"
  | "settings_channels"
  | "settings_welink_notify"
  | "settings_mcp"
  | "settings_plugins"
  | "settings_self_hosted"
  | "settings_relays"
  | "settings_servers"
  | "settings_voice_input";

export interface FeatureEntry {
  /** Stable id; also the key of its copy under `feature-map:entries`. */
  id: FeatureId;
  space: FeatureSpaceId;
  section: FeatureSectionId;
  target: FeatureTarget;
  icon: IconComponent;
  /** The label the destination already has elsewhere. */
  label: FeatureLabelRef;
  audience: FeatureAudience;
  /**
   * Members can open it but only owners and admins change it (Settings shows
   * a lock and a read-only page). Feature maps tag these "Admin".
   */
  adminManaged?: boolean;
  /** Guests (MUL-9420) can open it too. Guests see nothing else. */
  guest?: boolean;
  /** Feature flag that must be on (missing flags read as off). */
  flag?: string;
  /**
   * Platform administrators only while platform_admin_gate is on (VTX-380);
   * with the gate off anyone signed in may open it.
   */
  platformAdmin?: boolean;
  requires?: FeatureCapability;
  /**
   * Why the entry cannot be opened for this viewer, even though it is listed.
   * Shown with a lock in the feature map; the row does not navigate.
   */
  unavailableReason?: FeatureLabelRef;
}

type EntryOptions = Pick<FeatureEntry, "adminManaged" | "guest" | "flag" | "requires" | "platformAdmin"> & {
  audience?: FeatureAudience;
};

const entry = (
  id: FeatureId,
  section: FeatureSectionId,
  target: FeatureTarget,
  icon: IconComponent,
  labelRef: FeatureLabelRef,
  options: EntryOptions = {},
): FeatureEntry => {
  const space = FEATURE_SECTIONS.find((item) => item.id === section)!.space;
  const { audience = "everyone", ...rest } = options;
  return { id, space, section, target, icon, label: labelRef, audience, ...rest };
};

const page = (path: (paths: WorkspacePaths) => string, nested = true): FeatureTarget => ({
  kind: "page",
  path,
  nested,
});
const overview = (board: OverviewBoardKey | null): FeatureTarget => ({ kind: "overview", board });
const boardView = (
  view: BoardView,
  nestedPaths?: Array<(paths: WorkspacePaths) => string>,
): FeatureTarget => ({ kind: "board-view", view, nestedPaths });
const settingsTab = (tab: string): FeatureTarget => ({ kind: "settings", tab });

const BOARDS = { requires: "boards" } as const;
const ADMIN_MANAGED = { adminManaged: true } as const;

/**
 * Every destination, in display order: spaces in rail order, then sections
 * and rows top to bottom as their panel or page lists them. The Boards rows
 * follow the Boards panel's order.
 */
export const FEATURE_ENTRIES: readonly FeatureEntry[] = [
  // Work
  entry("work_inbox", "work", page((p) => p.inbox()), Inbox, label("layout", ($) => $.nav.inbox), { guest: true }),
  entry("work_my_issues", "work", page((p) => p.myIssues()), CircleUser, label("layout", ($) => $.nav.my_issues), {
    guest: true,
  }),
  entry("work_issues", "work", page((p) => p.issues(), false), ListTodo, label("layout", ($) => $.nav.issues), {
    guest: true,
  }),
  entry("work_views", "work", page((p) => p.views()), Layers, label("layout", ($) => $.nav.views)),
  entry("work_projects", "work", page((p) => p.projects()), FolderKanban, label("layout", ($) => $.nav.projects), {
    guest: true,
  }),

  // Boards
  entry(
    "boards_platform_admin",
    "boards_platform",
    boardView("platform"),
    Shield,
    label("boards", ($) => $.nav.platform),
    { ...BOARDS, platformAdmin: true },
  ),
  entry(
    "boards_ai_delivery",
    "boards_platform",
    boardView("ai-delivery"),
    Bot,
    label("boards", ($) => $.nav.ai_delivery),
    { ...BOARDS, platformAdmin: true },
  ),
  entry(
    "boards_silicon",
    "boards_platform",
    boardView("silicon"),
    Bot,
    label("boards", ($) => $.nav.silicon),
    { ...BOARDS, platformAdmin: true },
  ),
  entry("boards_overview", "boards_overview", overview(null), LayoutDashboard, label("overview", ($) => $.nav_overview), BOARDS),
  entry("boards_workbench", "boards_overview", boardView("workbench"), ListChecks, label("boards", ($) => $.nav.workbench), BOARDS),
  entry("boards_delivery", "boards_delivery", boardView("delivery"), Package, label("boards", ($) => $.nav.delivery), BOARDS),
  entry("boards_efficiency", "boards_delivery", boardView("task"), ChartGantt, label("boards", ($) => $.nav.task), BOARDS),
  entry("boards_missions", "boards_delivery", overview("missions"), Workflow, label("overview", ($) => $.view_missions), BOARDS),
  entry("boards_agents", "boards_collaboration", overview("agents"), Network, label("overview", ($) => $.board_tab_agents), BOARDS),
  entry("boards_squads", "boards_collaboration", overview("squads"), Users, label("overview", ($) => $.board_tab_squads), BOARDS),
  entry("boards_tasks", "boards_collaboration", overview("tasks"), GitBranch, label("overview", ($) => $.board_tab_tasks), BOARDS),
  entry(
    "boards_pipeline",
    "boards_engineering",
    boardView("pipeline", [(p) => p.repositories()]),
    GitMerge,
    label("boards", ($) => $.nav.pipeline),
    BOARDS,
  ),
  entry(
    "boards_ops",
    "boards_engineering",
    boardView("ops", [(p) => p.servers()]),
    Activity,
    label("boards", ($) => $.nav.ops),
    BOARDS,
  ),
  entry("boards_usage", "boards_usage", overview("usage"), Coins, label("overview", ($) => $.board_tab_usage), BOARDS),

  // Docs
  entry("docs", "docs", page((p) => p.docs()), FileText, label("layout", ($) => $.nav.docs)),

  // Team
  entry("team_agents", "team_agents", page((p) => p.agents()), Bot, label("layout", ($) => $.nav.agents)),
  entry("team_squads", "team_squads", page((p) => p.squads()), Users, label("layout", ($) => $.nav.squads)),
  entry("team_skills", "team_resources", page((p) => p.skills()), BookOpenText, label("layout", ($) => $.nav.skills)),
  entry("team_apps", "team_resources", page((p) => p.apps()), Plug, label("layout", ($) => $.nav.apps), {
    requires: "connected-apps",
  }),
  entry("team_runtimes", "team_resources", page((p) => p.runtimes()), Monitor, label("layout", ($) => $.nav.runtimes)),
  entry("team_usage", "team_resources", page((p) => p.usage()), BarChart3, label("layout", ($) => $.nav.usage)),

  // Chat
  entry("chat", "chat", page((p) => p.chat(), false), MessageSquare, label("layout", ($) => $.nav.chat)),
  entry("chat_history", "chat", page((p) => p.chatHistory()), History, label("chat", ($) => $.history.open), {
    audience: "admin",
  }),

  // Autopilots
  entry("autopilots", "autopilots", page((p) => p.autopilots()), Zap, label("layout", ($) => $.nav.autopilots)),

  // Feedback hub (rail footer)
  entry("feedback", "feedback", page((p) => p.feedback()), Megaphone, label("issues", ($) => $.feedback_board.hub), {
    flag: EXPERIENCE_FEEDBACK_V1_FLAG,
  }),

  // Settings: personal
  entry("settings_profile", "settings_personal", settingsTab("profile"), User, label("settings", ($) => $.page.tabs.profile), {
    guest: true,
  }),
  entry(
    "settings_preferences",
    "settings_personal",
    settingsTab("preferences"),
    SlidersHorizontal,
    label("settings", ($) => $.page.tabs.preferences),
    { guest: true },
  ),
  entry(
    "settings_appearance",
    "settings_personal",
    settingsTab("appearance"),
    Palette,
    label("settings", ($) => $.page.tabs.appearance),
    { guest: true },
  ),
  entry(
    "settings_notifications",
    "settings_personal",
    settingsTab("notifications"),
    Bell,
    label("settings", ($) => $.page.tabs.notifications),
    { guest: true },
  ),
  entry(
    "settings_shortcuts",
    "settings_personal",
    settingsTab("shortcuts"),
    Keyboard,
    label("settings", ($) => $.page.tabs.shortcuts),
    { guest: true },
  ),
  entry(
    "settings_change_password",
    "settings_personal",
    settingsTab("change-password"),
    Lock,
    label("auth", ($) => $.member.change),
    { guest: true, requires: "password-auth" },
  ),
  entry("settings_access", "settings_personal", settingsTab("access"), Plug, label("settings", ($) => $.page.tabs.access), {
    guest: true,
  }),

  // Settings: workspace
  entry(
    "settings_workspace",
    "settings_workspace",
    settingsTab("workspace"),
    Settings,
    label("settings", ($) => $.page.tabs.general),
    ADMIN_MANAGED,
  ),
  entry(
    "settings_members",
    "settings_workspace",
    settingsTab("members"),
    Users,
    label("settings", ($) => $.page.tabs.members),
    ADMIN_MANAGED,
  ),
  entry(
    "settings_billing",
    "settings_workspace",
    settingsTab("billing"),
    CreditCard,
    label("settings", ($) => $.page.tabs.billing),
    { flag: BILLING_WORKSPACE_SUBSCRIPTIONS_FLAG },
  ),

  // Settings: issues
  entry("settings_workflows", "settings_issues", settingsTab("workflows"), Workflow, label("settings", ($) => $.page.tabs.workflows)),
  entry("settings_taxonomy", "settings_issues", settingsTab("taxonomy"), Tags, label("settings", ($) => $.page.tabs.taxonomy)),
  entry(
    "settings_quick_actions",
    "settings_issues",
    settingsTab("quick-actions"),
    Zap,
    label("settings", ($) => $.page.tabs.quick_actions),
  ),

  // Settings: integrations
  entry(
    "settings_code",
    "settings_integrations",
    settingsTab("code"),
    FolderGit2,
    label("settings", ($) => $.page.tabs.code),
    ADMIN_MANAGED,
  ),
  entry(
    "settings_channels",
    "settings_integrations",
    settingsTab("channels"),
    MessagesSquare,
    label("settings", ($) => $.page.tabs.channels),
  ),
  // Owners and admins always see it; a platform administrator who is only a
  // member is shown it by the page once the server grants access.
  entry(
    "settings_welink_notify",
    "settings_integrations",
    settingsTab("welink-notify"),
    BellRing,
    label("settings", ($) => $.page.tabs.welink_notify),
    { audience: "admin" },
  ),
  entry("settings_mcp", "settings_integrations", settingsTab("mcp"), Server, label("settings", ($) => $.page.tabs.mcp), ADMIN_MANAGED),
  entry("settings_plugins", "settings_integrations", settingsTab("plugins"), Blocks, label("settings", ($) => $.page.tabs.plugins), {
    flag: PLUGINS_V1_FLAG,
    adminManaged: true,
  }),

  // Settings: infrastructure
  entry(
    "settings_self_hosted",
    "settings_infrastructure",
    settingsTab("self-hosted"),
    Cloud,
    label("settings", ($) => $.self_hosted.title),
    ADMIN_MANAGED,
  ),
  entry(
    "settings_relays",
    "settings_infrastructure",
    settingsTab("relays"),
    ArrowLeftRight,
    label("settings", ($) => $.relays.title),
    ADMIN_MANAGED,
  ),
  entry(
    "settings_servers",
    "settings_infrastructure",
    settingsTab("servers"),
    SquareTerminal,
    label("settings", ($) => $.page.tabs.servers),
    ADMIN_MANAGED,
  ),

  // Settings: this device
  entry(
    "settings_voice_input",
    "settings_device",
    settingsTab("voice-input"),
    Mic,
    label("settings", ($) => $.page.tabs.voice_input),
    { guest: true, requires: "voice-input" },
  ),
];

const ENTRY_BY_ID = new Map(FEATURE_ENTRIES.map((item) => [item.id, item]));

/** The entry with `id`; every `FeatureId` has one. */
export function featureEntry(id: FeatureId): FeatureEntry {
  return ENTRY_BY_ID.get(id)!;
}

/** Entries of one section, in display order. */
export function featureEntriesInSection(
  section: FeatureSectionId,
  entries: readonly FeatureEntry[] = FEATURE_ENTRIES,
): FeatureEntry[] {
  return entries.filter((item) => item.section === section);
}

/** Sections of one space, in display order. */
export function featureSectionsInSpace(space: FeatureSpaceId): FeatureSection[] {
  return FEATURE_SECTIONS.filter((item) => item.space === space);
}

// ---------------------------------------------------------------------------
// Viewer filtering
// ---------------------------------------------------------------------------

export interface FeatureViewer {
  /** The viewer's workspace role; `null` while unknown reads as a member. */
  role: MemberRole | null;
  /** Server feature flags; a missing key reads as off. */
  flags: Readonly<Record<string, boolean>>;
  capabilities: ReadonlySet<FeatureCapability>;
  /** Whether the viewer is a platform administrator (VTX-345). */
  platformAdmin?: boolean;
}

export function isWorkspaceAdmin(role: MemberRole | null): boolean {
  return role === "owner" || role === "admin";
}

/** Whether `viewer` may see `item` (role, guest access, flag and capability). */
export function isFeatureVisible(item: FeatureEntry, viewer: FeatureViewer): boolean {
  if (viewer.role === "guest" && !item.guest) return false;
  if (item.audience === "admin" && !isWorkspaceAdmin(viewer.role)) return false;
  if (item.flag && !(viewer.flags[item.flag] ?? false)) return false;
  if (item.requires && !viewer.capabilities.has(item.requires)) return false;
  if (item.platformAdmin) {
    const gate = viewer.flags[PLATFORM_ADMIN_GATE_FLAG] ?? false;
    if (gate && !viewer.platformAdmin) return false;
  }
  return true;
}

export function visibleFeatures(
  viewer: FeatureViewer,
  entries: readonly FeatureEntry[] = FEATURE_ENTRIES,
): FeatureEntry[] {
  return entries.filter((item) => isFeatureVisible(item, viewer));
}

/** Members see these read-only; feature maps tag them "Admin". */
export function isAdminFeature(item: FeatureEntry): boolean {
  return item.audience === "admin" || item.adminManaged === true;
}

// ---------------------------------------------------------------------------
// Hrefs and active state
// ---------------------------------------------------------------------------

export function featureHref(item: FeatureEntry, paths: WorkspacePaths): string {
  const target = item.target;
  switch (target.kind) {
    case "page":
      return target.path(paths);
    case "overview":
      return target.board ? `${paths.overview()}?${OVERVIEW_BOARD_PARAM}=${target.board}` : paths.overview();
    case "board-view":
      // Bare `/boards` opens the default (task) board.
      return target.view === "task" ? paths.boards() : `${paths.boards()}?${BOARD_VIEW_PARAM}=${target.view}`;
    case "settings":
      return `${paths.settings()}?tab=${encodeURIComponent(target.tab)}`;
  }
}

function isPathWithin(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(href + "/");
}

/** The overview board a URL shows; unknown `?board=` values show the overview. */
export function overviewBoardFromParam(value: string | null): OverviewBoardKey | null {
  return OVERVIEW_BOARD_KEYS.find((key) => key === value) ?? null;
}

/**
 * Whether `item` is the page on screen. Detail routes light their page
 * (`/repositories/<id>` lights Code activity) when the target is nested.
 */
export function isFeatureActive(
  item: Pick<FeatureEntry, "target">,
  paths: WorkspacePaths,
  pathname: string,
  searchParams: URLSearchParams,
): boolean {
  const target = item.target;
  switch (target.kind) {
    case "page": {
      const path = target.path(paths);
      return target.nested ? isPathWithin(pathname, path) : pathname === path;
    }
    case "overview":
      return (
        pathname === paths.overview() &&
        overviewBoardFromParam(searchParams.get(OVERVIEW_BOARD_PARAM)) === target.board
      );
    case "board-view":
      return (
        (isPathWithin(pathname, paths.boards()) &&
          boardViewFromParam(searchParams.get(BOARD_VIEW_PARAM)) === target.view) ||
        (target.nestedPaths?.some((path) => isPathWithin(pathname, path(paths))) ?? false)
      );
    case "settings":
      return (
        isPathWithin(pathname, paths.settings()) &&
        resolveSettingsLocation(searchParams, pathname).tab === target.tab
      );
  }
}

/** The visible entry for the page on screen, if any. */
export function activeFeature(
  entries: readonly FeatureEntry[],
  paths: WorkspacePaths,
  pathname: string,
  searchParams: URLSearchParams,
): FeatureEntry | null {
  return entries.find((item) => isFeatureActive(item, paths, pathname, searchParams)) ?? null;
}
