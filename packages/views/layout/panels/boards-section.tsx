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
 * in its order. Repository and server detail pages (`/repositories/<id>`,
 * `/servers/<id>`) light the pipeline and ops rows they belong to.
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

  // The task board keeps its own filters when opened from another board
  // view; it is not the default view, so name it explicitly. A legacy
  // workbench link starts clean. It pushes like every other row so Back
  // returns to the board it came from.
  const openTaskBoard = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!navigation.searchParams.has(BOARD_VIEW_PARAM)) return;
    event.preventDefault();
    const boardsPath = p.boards();
    if (navigation.searchParams.get(BOARD_VIEW_PARAM) === "workbench") {
      navigation.push(`${boardsPath}?${BOARD_VIEW_PARAM}=task`);
      return;
    }
    const params = new URLSearchParams(navigation.searchParams);
    params.set(BOARD_VIEW_PARAM, "task");
    navigation.push(`${boardsPath}?${params.toString()}`);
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
