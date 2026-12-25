"use client";

import { useT } from "../../i18n";
import { PanelBody, PanelHeader } from "../panel-nav";
import { BoardsPanelSections } from "./boards-section";

/** The Boards space: overview and collaboration boards, Code activity and Servers, in labelled sections. */
export function BoardsPanel() {
  const { t } = useT("overview");
  return (
    <>
      <PanelHeader title={t(($) => $.boards_panel)} />
      <PanelBody>
        <BoardsPanelSections />
      </PanelBody>
    </>
  );
}
