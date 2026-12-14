// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  canvasRunsOptions,
  canvasSquadStatusOptions,
  canvasSquadsOptions,
  canvasTaskMessagesOptions,
  canvasTimelineOptions,
} from "./queries";

const TASK_ID = "0f1e2d3c-4b5a-6789-abcd-ef0123456789";

describe("canvas queries", () => {
  it("hangs every canvas query under a core prefix the websocket invalidates", () => {
    expect(canvasRunsOptions("issue-1").queryKey[0]).toBe("issues");
    expect(canvasTimelineOptions("issue-1").queryKey[0]).toBe("issues");
    expect(canvasSquadsOptions("ws-1").queryKey[0]).toBe("workspaces");
    expect(canvasSquadStatusOptions("ws-1", "squad-1").queryKey).toEqual([
      "workspaces",
      "ws-1",
      "squads",
      "squad-1",
      "members-status",
    ]);
    expect(canvasTaskMessagesOptions(TASK_ID).queryKey[0]).toBe("task-messages");
  });

  it("asks for nothing while there is no issue or run to read", () => {
    expect(canvasRunsOptions("").enabled).toBe(false);
    expect(canvasTimelineOptions("").enabled).toBe(false);
    expect(canvasTaskMessagesOptions(null).enabled).toBe(false);
  });
});
