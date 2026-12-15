"use client";

import { useWorkspacePaths } from "@multica/core/paths";
import {
  BOARD_VIEWS,
  BOARD_VIEW_PARAM,
  boardViewFromParam,
  boardViewSearch,
} from "../../boards/board-views";
import { BoardViewIcon } from "../../boards/board-view-icon";
import { useBoardsT } from "../../boards/i18n";
import { useNavigation } from "../../navigation";
import { PanelLink, isPathWithin } from "../panel-nav";

/** Task and pipeline boards under the boards-space panel (below overview entries). */
export function CollabBoardLinks({
  pathname,
  searchParams,
}: {
  pathname: string;
  searchParams: URLSearchParams;
}) {
  const { t } = useBoardsT();
  const p = useWorkspacePaths();
  const navigation = useNavigation();
  const boardsPath = p.boards();
  const open = isPathWithin(pathname, boardsPath)
    ? boardViewFromParam(searchParams.get(BOARD_VIEW_PARAM))
    : null;

  return (
    <>
      {BOARD_VIEWS.map((view) => (
        <PanelLink
          key={view}
          href={`${boardsPath}${boardViewSearch(view)}`}
          icon={<BoardViewIcon view={view} />}
          label={t(($) => $.nav[view])}
          active={open === view}
          onNavigate={(event) => {
            if (view !== "task") return;
            if (!navigation.searchParams.has(BOARD_VIEW_PARAM)) return;
            event.preventDefault();
            const params = new URLSearchParams(navigation.searchParams);
            if (params.get(BOARD_VIEW_PARAM) === "workbench") {
              navigation.replace(boardsPath);
              return;
            }
            params.delete(BOARD_VIEW_PARAM);
            const search = params.toString();
            navigation.replace(search ? `${boardsPath}?${search}` : boardsPath);
          }}
        />
      ))}
    </>
  );
}