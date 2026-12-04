"use client";

import { GitBranch, Network, Users } from "@multica/ui/icons";
import { useWorkspacePaths } from "@multica/core/paths";
import { useNavigation } from "../../navigation";
import { useT } from "../../i18n";
import { PanelBody, PanelHeader, PanelLink, PanelList } from "../panel-nav";

/** The workspace overview boards: agent relationships, squads and tasks. */
export function BoardsPanel() {
  const { t } = useT("overview");
  const p = useWorkspacePaths();
  const { pathname, searchParams } = useNavigation();
  const onOverview = pathname === p.overview();
  const current = onOverview ? searchParams.get("board") : null;
  const rows = [
    { key: "agents", label: t(($) => $.board_tab_agents), icon: <Network className="size-4" /> },
    { key: "squads", label: t(($) => $.board_tab_squads), icon: <Users className="size-4" /> },
    { key: "tasks", label: t(($) => $.board_tab_tasks), icon: <GitBranch className="size-4" /> },
  ];
  return (
    <>
      <PanelHeader title={t(($) => $.boards_panel)} />
      <PanelBody>
        <PanelList>
          {rows.map((row) => (
            <PanelLink
              key={row.key}
              href={`${p.overview()}?board=${row.key}`}
              icon={row.icon}
              label={row.label}
              active={current === row.key}
            />
          ))}
        </PanelList>
      </PanelBody>
    </>
  );
}
