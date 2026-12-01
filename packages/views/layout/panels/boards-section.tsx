"use client";

import { ChartGantt, Network, Users } from "@multica/ui/icons";
import { useWorkspacePaths } from "@multica/core/paths";
import {
  BOARD_VIEWS,
  BOARD_VIEW_PARAM,
  boardViewFromParam,
  boardViewSearch,
  type BoardView,
} from "../../boards/board-views";
import { useBoardsT } from "../../boards/i18n";
import { PanelLink, PanelList, PanelSection, isPathWithin } from "../panel-nav";

const BOARD_ICONS: Record<BoardView, React.ReactNode> = {
  agents: <Network />,
  squads: <Users />,
  tasks: <ChartGantt />,
};

/**
 * The workspace boards, one row each. They share a route; the row of the
 * board the URL names is the lit one.
 */
export function BoardsSection({ pathname, searchParams }: { pathname: string; searchParams: URLSearchParams }) {
  const { t } = useBoardsT();
  const p = useWorkspacePaths();
  const open = isPathWithin(pathname, p.boards()) ? boardViewFromParam(searchParams.get(BOARD_VIEW_PARAM)) : null;
  return (
    <PanelSection label={t(($) => $.nav.section)}>
      <PanelList>
        {BOARD_VIEWS.map((view) => (
          <PanelLink
            key={view}
            href={`${p.boards()}${boardViewSearch(view)}`}
            icon={BOARD_ICONS[view]}
            label={t(($) => $.nav[view])}
            active={open === view}
          />
        ))}
      </PanelList>
    </PanelSection>
  );
}
