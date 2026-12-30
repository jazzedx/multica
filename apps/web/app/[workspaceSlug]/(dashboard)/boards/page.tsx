"use client";

import { AiDeliveryBoardPage } from "@multica/custom-overview/ai-delivery-board";
import { PlatformBoardPage } from "@multica/custom-overview/platform-board";
import { SiliconBoardPage } from "@multica/custom-overview/silicon-board";
import { BoardsPage } from "@multica/views/boards";

// VTX-380 / VTX-529: the board route hands the custom views (platform
// management, AI delivery) to the custom package, so the upstream boards
// page stays free of custom imports.
export default function BoardsRoutePage() {
  return (
    <BoardsPage
      platformView={<PlatformBoardPage />}
      aiDeliveryView={<AiDeliveryBoardPage />}
      siliconView={<SiliconBoardPage />}
    />
  );
}
