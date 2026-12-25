"use client";

import { useWorkspacePaths } from "@multica/core/paths";
import { BOARD_VIEW_PARAM } from "../../boards/board-views";
import {
  OVERVIEW_BOARD_PARAM,
  isFeatureActive,
  useFeatureSections,
  type ResolvedFeatureEntry,
} from "../../feature-map";
import { useNavigation } from "../../navigation";
import { PanelLink, PanelList, PanelSection } from "../panel-nav";

const OVERVIEW_SCOPE_PARAM = "scope";

/**
 * The Boards panel's labelled sections, rendered from the feature registry
 * in its order: overview boards, collaboration boards, Code activity and
 * Servers. Detail pages (`/repositories/<id>`, `/servers/<id>`) light their
 * row.
 */
export function BoardsPanelSections() {
  const sections = useFeatureSections("boards");
  const p = useWorkspacePaths();
  const navigation = useNavigation();
  const { pathname, searchParams } = navigation;
  // The overview boards share a workspace/global scope; switching boards
  // keeps it.
  const globalScope = searchParams.get(OVERVIEW_SCOPE_PARAM) === "global";

  const hrefFor = (item: ResolvedFeatureEntry) => {
    if (item.target.kind !== "overview" || !globalScope) return item.href;
    const params = new URLSearchParams();
    if (item.target.board) params.set(OVERVIEW_BOARD_PARAM, item.target.board);
    params.set(OVERVIEW_SCOPE_PARAM, "global");
    return `${p.overview()}?${params.toString()}`;
  };

  // The default board drops `?view=`, keeping the task board's own filters;
  // from the workbench it starts clean. It pushes like every other row so
  // Back returns to the board it came from.
  const openTaskBoard = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!navigation.searchParams.has(BOARD_VIEW_PARAM)) return;
    event.preventDefault();
    const boardsPath = p.boards();
    const params = new URLSearchParams(navigation.searchParams);
    if (params.get(BOARD_VIEW_PARAM) === "workbench") {
      navigation.push(boardsPath);
      return;
    }
    params.delete(BOARD_VIEW_PARAM);
    const search = params.toString();
    navigation.push(search ? `${boardsPath}?${search}` : boardsPath);
  };

  return (
    <>
      {sections.map((section) => (
        <PanelSection key={section.id} label={section.name} data-section={section.id}>
          <PanelList>
            {section.entries.map((item) => (
              <PanelLink
                key={item.id}
                href={hrefFor(item)}
                icon={<item.icon aria-hidden="true" className="size-4 shrink-0" />}
                label={item.name}
                active={isFeatureActive(item, p, pathname, searchParams)}
                onNavigate={
                  item.target.kind === "board-view" && item.target.view === "task" ? openTaskBoard : undefined
                }
              />
            ))}
          </PanelList>
        </PanelSection>
      ))}
    </>
  );
}
