"use client";

import { useMemo } from "react";
import { boardViewFromParam, BOARD_VIEW_PARAM, BOARD_VIEWS } from "../boards/board-views";
import { useBoardsT } from "../boards/i18n";
import { useNavigation } from "../navigation";
import { useT } from "../i18n";
import { useWorkspacePaths } from "@multica/core/paths";

export type FeedbackSceneItem = { key: string; label: string };
export type FeedbackSceneGroup = { id: string; label: string; items: FeedbackSceneItem[] };

const BOARD_OVERVIEW_KEYS = [
  "overview",
  "agents",
  "squads",
  "tasks",
  "usage",
  "workload",
  "missions",
] as const;

/** Older rows / seeds before catalog keys were normalized. */
const LEGACY_SCENE_KEY: Record<string, string> = {
  "boards.task": "boards.collab.task",
  "boards.delivery": "boards.collab.delivery",
  delivery: "boards.collab.delivery",
  "delivery.overview": "boards.overview.delivery",
  feedback: "feedback.hub",
  "feedback.workflow": "feedback.hub",
  "work.sidebar": "work.projects",
};

export function normalizeFeedbackSceneKey(sceneKey: string): string {
  return LEGACY_SCENE_KEY[sceneKey] ?? sceneKey;
}

function findSceneEntry(groups: FeedbackSceneGroup[], sceneKey: string) {
  const normalized = normalizeFeedbackSceneKey(sceneKey);
  for (const group of groups) {
    const item = group.items.find((row) => row.key === normalized);
    if (item) return { group, item };
  }
  return null;
}

/** Resolved from the same i18n keys as App Rail + secondary panels. */
export function useFeedbackSceneCatalog(): {
  groups: FeedbackSceneGroup[];
  labelFor: (sceneKey: string) => string;
  sceneLineFor: (sceneKey: string) => string;
  defaultSceneKey: string;
} {
  const { t } = useT("layout");
  const { t: tBoards } = useBoardsT();
  const { t: tOverview } = useT("overview");
  const p = useWorkspacePaths();
  const { pathname, searchParams } = useNavigation();

  return useMemo(() => {
    const work = t(($) => $.spaces.work);
    const team = t(($) => $.spaces.team);
    const boardsPanel = tOverview(($) => $.boards_panel);
    const collabTitle = tBoards(($) => $.title);

    const overviewSecondary: Record<string, string> = {
      overview: tOverview(($) => $.nav_overview),
      agents: tOverview(($) => $.board_tab_agents),
      squads: tOverview(($) => $.board_tab_squads),
      tasks: tOverview(($) => $.board_tab_tasks),
      usage: tOverview(($) => $.board_tab_usage),
      workload: tOverview(($) => $.board_tab_workload),
      missions: tOverview(($) => $.view_missions),
    };

    const overviewItems: FeedbackSceneItem[] = BOARD_OVERVIEW_KEYS.map((boardKey) => ({
      key: boardKey === "overview" ? "boards.overview" : `boards.overview.${boardKey}`,
      label: overviewSecondary[boardKey] ?? boardKey,
    }));

    const collabItems: FeedbackSceneItem[] = BOARD_VIEWS.map((view) => ({
      key: `boards.collab.${view}`,
      label: tBoards(($) => $.nav[view]),
    }));

    const groups: FeedbackSceneGroup[] = [
      {
        id: "work",
        label: work,
        items: [
          { key: "work.inbox", label: t(($) => $.nav.inbox) },
          { key: "work.my_issues", label: t(($) => $.nav.my_issues) },
          { key: "work.views", label: t(($) => $.nav.views) },
          { key: "work.projects", label: t(($) => $.nav.projects) },
        ],
      },
      { id: "boards-overview", label: boardsPanel, items: overviewItems },
      { id: "boards-collab", label: collabTitle, items: collabItems },
      {
        id: "team",
        label: team,
        items: [
          { key: "team.agents", label: t(($) => $.nav.agents) },
          { key: "team.squads", label: t(($) => $.nav.squads) },
          { key: "team.skills", label: t(($) => $.nav.skills) },
          { key: "team.runtimes", label: t(($) => $.nav.runtimes) },
          { key: "team.usage", label: t(($) => $.nav.usage) },
        ],
      },
      {
        id: "other",
        label: "体验反馈与其它",
        items: [
          { key: "docs.hub", label: t(($) => $.nav.docs) },
          { key: "chat.hub", label: t(($) => $.nav.chat) },
          { key: "repositories.hub", label: t(($) => $.nav.repositories) },
          { key: "servers.hub", label: t(($) => $.nav.servers) },
          { key: "autopilots.hub", label: t(($) => $.nav.autopilots) },
          { key: "settings.hub", label: t(($) => $.nav.settings) },
          { key: "feedback.hub", label: "反馈列表" },
        ],
      },
    ];

    const labelFor = (sceneKey: string) => {
      const hit = findSceneEntry(groups, sceneKey);
      return hit ? hit.item.label : sceneKey;
    };

    const sceneLineFor = (sceneKey: string) => {
      const hit = findSceneEntry(groups, sceneKey);
      if (!hit) return sceneKey;
      return `${hit.group.label} / ${hit.item.label}`;
    };

    const defaultSceneKey =
      sceneKeyFromLocation(pathname, searchParams, p) ??
      groups[1]?.items[0]?.key ??
      "boards.collab.task";

    return { groups, labelFor, sceneLineFor, defaultSceneKey };
  }, [t, tBoards, tOverview, pathname, searchParams, p]);
}

function sceneKeyFromLocation(
  pathname: string,
  searchParams: URLSearchParams,
  p: ReturnType<typeof useWorkspacePaths>,
): string | null {
  if (pathname === p.feedback() || pathname.startsWith(`${p.feedback()}/`)) {
    return "feedback.hub";
  }
  if (pathname === p.inbox() || pathname.startsWith(`${p.inbox()}/`)) return "work.inbox";
  if (pathname.startsWith(p.issues())) return "work.my_issues";
  if (pathname.startsWith(p.projects())) return "work.projects";
  if (pathname.startsWith(p.views())) return "work.views";
  if (pathname === p.overview() || pathname.startsWith(`${p.overview()}?`)) {
    const board = searchParams.get("board");
    if (board && board !== "overview") {
      return `boards.overview.${board}`;
    }
    return "boards.overview";
  }
  if (pathname.startsWith(p.boards())) {
    const view = boardViewFromParam(searchParams.get(BOARD_VIEW_PARAM));
    return `boards.collab.${view}`;
  }
  if (pathname.startsWith(p.agents())) return "team.agents";
  if (pathname.startsWith(p.squads())) return "team.squads";
  if (pathname.startsWith(p.skills())) return "team.skills";
  if (pathname.startsWith(p.runtimes())) return "team.runtimes";
  if (pathname.startsWith(p.usage())) return "team.usage";
  if (pathname.startsWith(p.docs())) return "docs.hub";
  if (pathname.startsWith(p.chat())) return "chat.hub";
  if (pathname.startsWith(p.repositories())) return "repositories.hub";
  if (pathname.startsWith(p.servers())) return "servers.hub";
  if (pathname.startsWith(p.autopilots())) return "autopilots.hub";
  if (pathname.startsWith(p.settings())) return "settings.hub";
  return null;
}