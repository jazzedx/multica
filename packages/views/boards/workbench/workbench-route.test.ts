// @vitest-environment node
import { describe, it, expect } from "vitest";
import { parseWorkbenchView, workbenchSearch } from "./workbench-route";

describe("workbench links", () => {
  it("restores only this board's project and owner filters", () => {
    const filter = {
      scope: "waiting",
      owner: "agent",
      projectId: "fd1ff045-b841-438f-a531-a00b141abcb6",
    } as const;
    expect(parseWorkbenchView(new URLSearchParams(workbenchSearch(filter)))).toEqual(filter);
  });
  it("preserves the personal default and ignores bad links", () => {
    expect(parseWorkbenchView(new URLSearchParams(workbenchSearch({ scope: "risk" }))).scope).toBe("risk");
    expect(workbenchSearch()).toBe("?view=workbench");
    expect(parseWorkbenchView(new URLSearchParams("scope=future&owner=X&project=bad&q=private"))).toEqual({
      scope: "mine",
      owner: "all",
      projectId: undefined,
    });
  });
});
