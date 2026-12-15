import { describe, expect, it } from "vitest";
import { buildDocSyncSourceRequest } from "./doc-sync-request";

describe("buildDocSyncSourceRequest", () => {
  it("keeps the token and team the wizard verified", () => {
    const request = buildDocSyncSourceRequest({
      name: "  Vertex AI  ",
      provider: "ones",
      connection: "relay",
      baseUrl: "",
      appId: "",
      mcpServerId: "server-1",
      spaceId: "RspKmMRA",
      spaceName: "Vertex AI",
      rootId: "Vapajpsy",
      selection: ["AFWkCiVq", "DUCtxwsY"],
      targetFolderId: null,
      token: "  pat-abc  ",
      team: "YM4DjGQY",
    });

    expect(request.token).toBe("pat-abc");
    expect(request.team).toBe("YM4DjGQY");
    expect(request.name).toBe("Vertex AI");
  });

  it("carries the chosen pages and folder through unchanged", () => {
    const selection = ["AFWkCiVq"];
    const request = buildDocSyncSourceRequest({
      name: "Vertex AI",
      provider: "ones",
      connection: "direct",
      baseUrl: "https://ones.poissonsoft.com",
      appId: "",
      mcpServerId: "server-1",
      spaceId: "RspKmMRA",
      spaceName: "Vertex AI",
      rootId: "Vapajpsy",
      selection,
      targetFolderId: "folder-1",
      token: "pat-abc",
      team: "YM4DjGQY",
    });

    expect(request.remoteSelection).toEqual(["AFWkCiVq"]);
    expect(request.remoteSelection).not.toBe(selection);
    expect(request.remoteSpace).toBe("RspKmMRA");
    expect(request.remoteSpaceName).toBe("Vertex AI");
    expect(request.remoteRootId).toBe("Vapajpsy");
    expect(request.targetFolderId).toBe("folder-1");
  });

  it("keeps a direct connection's endpoint and drops the station", () => {
    const request = buildDocSyncSourceRequest({
      name: "ONES",
      provider: "ones",
      connection: "direct",
      baseUrl: " https://ones.poissonsoft.com ",
      appId: "",
      mcpServerId: "server-1",
      spaceId: "s1",
      spaceName: "研发",
      rootId: "p1",
      selection: ["p2"],
      targetFolderId: null,
      token: "pat-abc",
      team: "YM4DjGQY",
    });

    expect(request.connection).toBe("direct");
    expect(request.baseUrl).toBe("https://ones.poissonsoft.com");
    // A direct connection has no station, so one left over from the picker
    // must not be stored with it.
    expect(request.mcpServerId).toBe("");
  });

  it("carries an application's id and secret for a hosted platform", () => {
    const request = buildDocSyncSourceRequest({
      name: "飞书知识库",
      provider: "feishu",
      connection: "direct",
      baseUrl: "",
      appId: " cli_abc ",
      mcpServerId: "",
      spaceId: "space-1",
      spaceName: "产品知识库",
      rootId: "",
      selection: ["n1"],
      targetFolderId: null,
      token: " app-secret ",
      team: "",
    });

    expect(request.appId).toBe("cli_abc");
    expect(request.token).toBe("app-secret");
    expect(request.baseUrl).toBe("");
  });

  it("keeps the station a relay connection was verified with", () => {
    const request = buildDocSyncSourceRequest({
      name: "Confluence",
      provider: "confluence",
      connection: "relay",
      baseUrl: "",
      appId: "",
      mcpServerId: "server-1",
      spaceId: "RD",
      spaceName: "R&D",
      rootId: "",
      selection: ["10"],
      targetFolderId: null,
      token: "pat-abc",
      team: "",
    });

    expect(request.connection).toBe("relay");
    expect(request.mcpServerId).toBe("server-1");
  });
});
