"use client";

import { BarChart3, Coins, GitBranch, LayoutDashboard, Network, Users, Workflow } from "@multica/ui/icons";
import { useWorkspacePaths } from "@multica/core/paths";
import { useNavigation } from "../../navigation";
import { useT } from "../../i18n";
import { PanelBody, PanelHeader, PanelLink, PanelList } from "../panel-nav";
import { CollabBoardLinks } from "./boards-section";

const BOARD_KEYS = ["agents", "squads", "tasks", "usage", "workload", "missions"] as const;

/** Workspace overview boards plus collab task/pipeline links. */
export function BoardsPanel() {
  const { t } = useT("overview");
  const p = useWorkspacePaths();
  const { pathname, searchParams } = useNavigation();
  const onOverview = pathname === p.overview();
  const current = onOverview ? searchParams.get("board") : null;
  const activeKey =
    current && (BOARD_KEYS as readonly string[]).includes(current)
      ? current
      : onOverview
        ? "overview"
        : null;
  const global = searchParams.get("scope") === "global";
  const hrefFor = (key: string | null) => {
    const params = new URLSearchParams();
    if (key) params.set("board", key);
    if (global) params.set("scope", "global");
    const query = params.toString();
    return query ? `${p.overview()}?${query}` : p.overview();
  };
  const rows = [
    {
      key: "overview",
      label: t(($) => $.nav_overview),
      icon: <LayoutDashboard className="size-4 shrink-0" />,
      href: hrefFor(null),
    },
    {
      key: "agents",
      label: t(($) => $.board_tab_agents),
      icon: <Network className="size-4 shrink-0" />,
      href: hrefFor("agents"),
    },
    {
      key: "squads",
      label: t(($) => $.board_tab_squads),
      icon: <Users className="size-4 shrink-0" />,
      href: hrefFor("squads"),
    },
    {
      key: "tasks",
      label: t(($) => $.board_tab_tasks),
      icon: <GitBranch className="size-4 shrink-0" />,
      href: hrefFor("tasks"),
    },
    {
      key: "usage",
      label: t(($) => $.board_tab_usage),
      icon: <Coins className="size-4 shrink-0" />,
      href: hrefFor("usage"),
    },
    {
      key: "workload",
      label: t(($) => $.board_tab_workload),
      icon: <BarChart3 className="size-4 shrink-0" />,
      href: hrefFor("workload"),
    },
    {
      key: "missions",
      label: t(($) => $.view_missions),
      icon: <Workflow className="size-4 shrink-0" />,
      href: hrefFor("missions"),
    },
  ];

  return (
    <>
      <PanelHeader title={t(($) => $.boards_panel)} />
      <PanelBody>
        <PanelList>
          {rows.map((row) => (
            <PanelLink
              key={row.key}
              href={row.href}
              icon={row.icon}
              label={row.label}
              active={activeKey === row.key}
            />
          ))}
          <li
            role="separator"
            aria-hidden
            className="my-2 list-none border-t border-border"
          />
          <CollabBoardLinks pathname={pathname} searchParams={searchParams} />
        </PanelList>
      </PanelBody>
    </>
  );
}