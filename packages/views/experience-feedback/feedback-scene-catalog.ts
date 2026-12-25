"use client";

import { useMemo } from "react";
import { boardViewFromParam, BOARD_VIEW_PARAM } from "../boards/board-views";
import { useBoardsT } from "../boards/i18n";
import { useNavigation } from "../navigation";
import { useT } from "../i18n";
import { useWorkspacePaths } from "@multica/core/paths";

export type FeedbackSceneItem = { key: string; label: string };
export type FeedbackSceneGroup = { id: string; label: string; items: FeedbackSceneItem[] };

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

/**
 * Resolved from the same i18n keys as App Rail + secondary panels. The Boards
 * scenes follow the Boards panel sections; scene keys never change, because
 * stored feedback rows and the server catalog
 * (server/internal/handler/experience_feedback_detail.go) refer to them.
 */
export function useFeedbackSceneCatalog(): {
  groups: FeedbackSceneGroup[];
  labelFor: (sceneKey: string) => string;
  sceneLineFor: (sceneKey: string) => string;
  defaultSceneKey: string;
} {
  const { t } = useT("layout");
  const { t: tBoards } = useBoardsT();
  const { t: tOverview } = useT("overview");
  const { t: tFeatureMap } = useT("feature-map");
  const { t: tIssues } = useT("issues");
  const p = useWorkspacePaths();
  const { pathname, searchParams } = useNavigation();

  return useMemo(() => {
    const work = t(($) => $.spaces.work);
    const team = t(($) => $.spaces.team);
    const boards = t(($) => $.spaces.boards);
    const boardsSection = (label: string) => `${boards} · ${label}`;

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
      {
        id: "boards-overview",
        label: boardsSection(tFeatureMap(($) => $.sections.boards_overview)),
        items: [
          { key: "boards.overview", label: tOverview(($) => $.nav_overview) },
          { key: "boards.collab.workbench", label: tBoards(($) => $.nav.workbench) },
        ],
      },
      {
        id: "boards-delivery",
        label: boardsSection(tFeatureMap(($) => $.sections.boards_delivery)),
        items: [
          { key: "boards.collab.delivery", label: tBoards(($) => $.nav.delivery) },
          { key: "boards.collab.task", label: tBoards(($) => $.nav.task) },
          { key: "boards.overview.missions", label: tOverview(($) => $.view_missions) },
          // Workload is a tab of Project delivery; the key predates the move.
          { key: "boards.overview.workload", label: tOverview(($) => $.board_tab_workload) },
        ],
      },
      {
        id: "boards-collaboration",
        label: boardsSection(tFeatureMap(($) => $.sections.boards_collaboration)),
        items: [
          { key: "boards.overview.agents", label: tOverview(($) => $.board_tab_agents) },
          { key: "boards.overview.squads", label: tOverview(($) => $.board_tab_squads) },
          { key: "boards.overview.tasks", label: tOverview(($) => $.board_tab_tasks) },
        ],
      },
      {
        id: "boards-engineering",
        label: boardsSection(tFeatureMap(($) => $.sections.boards_engineering)),
        items: [
          { key: "boards.collab.pipeline", label: tBoards(($) => $.nav.pipeline) },
          { key: "repositories.hub", label: t(($) => $.nav.repositories) },
          { key: "boards.collab.ops", label: tBoards(($) => $.nav.ops) },
          { key: "servers.hub", label: t(($) => $.nav.servers) },
        ],
      },
      {
        id: "boards-usage",
        label: boardsSection(tFeatureMap(($) => $.sections.boards_usage)),
        items: [{ key: "boards.overview.usage", label: tOverview(($) => $.board_tab_usage) }],
      },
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
        label: tIssues(($) => $.feedback_ui.scene_misc_group),
        items: [
          { key: "docs.hub", label: t(($) => $.nav.docs) },
          { key: "chat.hub", label: t(($) => $.nav.chat) },
          { key: "autopilots.hub", label: t(($) => $.nav.autopilots) },
          { key: "settings.hub", label: t(($) => $.nav.settings) },
          { key: "feedback.hub", label: tIssues(($) => $.feedback_board.hub) },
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
  }, [t, tBoards, tOverview, tFeatureMap, tIssues, pathname, searchParams, p]);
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