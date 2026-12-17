// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  connectionReady,
  syncServiceItems,
  docSyncProfile,
  documentTokenOf,
  endpointFor,
  nextStep,
  previousStep,
  wizardSteps,
} from "./doc-sync-wizard";

describe("doc sync wizard steps", () => {
  it("hides every step after the connection until it is verified", () => {
    expect(wizardSteps("ones", false)).toEqual(["connect"]);
    expect(wizardSteps("feishu", false)).toEqual(["connect"]);
  });

  it("reveals the platform's own steps once connected", () => {
    expect(wizardSteps("ones", true)).toEqual(["connect", "team", "space", "pages"]);
    expect(wizardSteps("confluence", true)).toEqual(["connect", "space", "pages"]);
    expect(wizardSteps("dingtalk", true)).toEqual(["connect", "space", "pages"]);
  });

  it("walks the platform's step list, never past either end", () => {
    expect(nextStep("ones", "connect")).toBe("team");
    expect(nextStep("ones", "team")).toBe("space");
    expect(nextStep("ones", "space")).toBe("pages");
    expect(nextStep("ones", "pages")).toBe("pages");
    expect(previousStep("feishu", "pages")).toBe("space");
    expect(previousStep("feishu", "connect")).toBe("connect");
  });
});

describe("doc sync connect form", () => {
  it("offers each platform the credentials it actually takes", () => {
    expect(docSyncProfile("ones").credentials).toEqual(["token"]);
    expect(docSyncProfile("confluence").credentials).toEqual(["token"]);
    expect(docSyncProfile("feishu").credentials).toEqual(["appId", "token"]);
    expect(docSyncProfile("dingtalk").credentials).toEqual(["appId", "token"]);
    expect(docSyncProfile("feishu").hosted).toBe(true);
    expect(docSyncProfile("ones").hosted).toBe(false);
  });

  it("keeps the platform default out of the request so the server resolves it", () => {
    expect(endpointFor("ones", "")).toBe("");
    expect(endpointFor("ones", " https://ones.poissonsoft.com/ ")).toBe("");
    expect(endpointFor("ones", "https://ones.internal.example/")).toBe(
      "https://ones.internal.example",
    );
  });

  it("keeps the selected service when it moves to another relay", () => {
    const wiki = {
      id: "service",
      name: "Wiki",
      workspace_id: "workspace",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      transport: "relay-adapter",
      adapter: "ones-wiki",
      relay_id: "original",
      personal_auth: true,
    } as const;
    for (const station of ["original", "replacement"]) {
      expect(syncServiceItems("ones", [
        { ...wiki, relay_id: station },
        { ...wiki, id: "wrong-provider", adapter: "confluence" },
        { ...wiki, id: "shared", personal_auth: false },
        { ...wiki, id: "unbound", relay_id: null },
        { ...wiki, id: "url", transport: "http" },
      ])).toEqual([{ value: "service", label: "Wiki" }]);
    }
  });

  it("needs a service only for a relay connection", () => {
    const base = { provider: "ones" as const, token: "tok", appId: "" };
    expect(connectionReady({ ...base, connection: "direct", mcpServerId: "" })).toBe(true);
    expect(connectionReady({ ...base, connection: "relay", mcpServerId: "" })).toBe(false);
    expect(connectionReady({ ...base, connection: "relay", mcpServerId: "service-1" })).toBe(true);
  });

  it("needs an application id and secret for a hosted platform", () => {
    expect(
      connectionReady({
        provider: "feishu",
        connection: "direct",
        mcpServerId: "",
        token: "secret",
        appId: "",
      }),
    ).toBe(false);
    expect(
      connectionReady({
        provider: "feishu",
        connection: "direct",
        mcpServerId: "",
        token: "secret",
        appId: "cli_abc",
      }),
    ).toBe(true);
  });

  it("will not try a connection without a secret", () => {
    expect(
      connectionReady({
        provider: "dingtalk",
        connection: "direct",
        mcpServerId: "",
        token: "",
        appId: "dingkey",
      }),
    ).toBe(false);
  });
});

describe("document link resolution", () => {
  it("takes the token out of a cloud document link", () => {
    expect(documentTokenOf("https://acme.feishu.cn/docx/doxcnABC123")).toBe("doxcnABC123");
    expect(documentTokenOf("https://acme.feishu.cn/docx/doxcnABC123?from=share")).toBe("doxcnABC123");
    expect(documentTokenOf("  doxcnABC123  ")).toBe("doxcnABC123");
  });

  it("refuses what cannot be a document token", () => {
    expect(documentTokenOf("")).toBe("");
    expect(documentTokenOf("https://acme.feishu.cn/drive/folder/")).toBe("");
    expect(documentTokenOf("not a token")).toBe("");
  });
});
