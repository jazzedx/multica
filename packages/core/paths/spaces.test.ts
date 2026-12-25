// @vitest-environment node
import { describe, expect, it } from "vitest";
import { paths, type IssueRouteRef } from "./paths";
import { WORKSPACE_PAGES, type WorkspacePageKey } from "./route-icons";
import { spaceForPath } from "./spaces";

describe("spaceForPath", () => {
  const ws = paths.workspace("acme");

  it("groups every workspace nav page into a space", () => {
    const unassigned = (Object.keys(WORKSPACE_PAGES) as WorkspacePageKey[]).filter(
      (key) => spaceForPath(`/acme/${WORKSPACE_PAGES[key].segment}`) === null,
    );
    expect(unassigned).toEqual([]);
  });

  it.each([
    [ws.inbox(), "work"],
    [ws.myIssues(), "work"],
    [ws.issues(), "work"],
    [ws.issueDetail("MUL-1" as IssueRouteRef), "work"],
    [ws.projectDetail("p-1"), "work"],
    [ws.delivery(), "work"],
    ["/acme/omac", "work"],
    [ws.cockpit(), "cockpit"],
    [ws.cockpitResearch(), "cockpit"],
    [ws.cockpitRequirements(), "requirements"],
    ["/acme/cockpit/requirements?req=REQ-1", "requirements"],
    ["/acme/requirements/collab/x", "work"],
    ["/acme/requirements/new", "work"],
    [ws.overview(), "boards"],
    [ws.agentDetail("a-1"), "team"],
    [ws.squadDetail("s-1"), "team"],
    [ws.memberDetail("m-1"), "team"],
    [ws.runtimeDetail("r-1"), "team"],
    [ws.skills(), "team"],
    [ws.appDetail("gmail"), "team"],
    [ws.usage(), "team"],
    [ws.boards(), "boards"],
    [ws.overview(), "boards"],
    [ws.repositories(), "boards"],
    [ws.repositoryActivity("r1", "abc"), "boards"],
    [ws.servers(), "boards"],
    [ws.serverDetail("s1"), "boards"],
    [ws.chatSession("c-1"), "chat"],
    [ws.autopilotDetail("ap-1"), "autopilots"],
    [`${ws.settings()}?tab=members`, "settings"],
  ])("maps %s to %s", (path, space) => {
    expect(spaceForPath(path)).toBe(space);
  });

  it("returns null outside every space", () => {
    expect(spaceForPath(ws.feedback())).toBeNull();
    expect(spaceForPath(ws.attachmentPreview("f-1"))).toBeNull();
    expect(spaceForPath("/acme")).toBeNull();
    expect(spaceForPath("/")).toBeNull();
  });
});
