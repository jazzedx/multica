"use client";

import { PlatformBoardPage } from "@multica/custom-overview/platform-board";
import { BoardsPage } from "@multica/views/boards";

// VTX-380: the board route hands the platform management view to the custom
// package, so the upstream boards page stays free of custom imports.
export default function BoardsRoutePage() {
  return <BoardsPage platformView={<PlatformBoardPage />} />;
}
