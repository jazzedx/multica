// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  connectionReady,
  docSyncProfile,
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
    expect(wizardSteps("confluence", true)).toEqual(["connect", "space", "pages"]);
    expect(wizardSteps("dingtalk", true)).toEqual(["connect", "space", "pages"]);
  });

  it("walks the platform's step list, never past either end", () => {
    expect(nextStep("ones", "connect")).toBe("space");
    expect(nextStep("ones", "space")).toBe("pages");
    expect(nextStep("ones", "pages")).toBe("pages");
    expect(previousStep("feishu", "pages")).toBe("space");
    expect(previousStep("feishu", "connect")).toBe("connect");
  });
});

describe("doc sync connect form", () => {
  it("offers each platform the credentials it actually takes", () => {
    expect(docSyncProfile("ones").credentials).toEqual(["token", "team"]);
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

  it("needs a station only for a relay connection", () => {
    const base = { provider: "ones" as const, token: "tok", appId: "", team: "T1" };
    expect(connectionReady({ ...base, connection: "direct", relayId: "" })).toBe(true);
    expect(connectionReady({ ...base, connection: "relay", relayId: "" })).toBe(false);
    expect(connectionReady({ ...base, connection: "relay", relayId: "relay-1" })).toBe(true);
  });

  it("needs an application id and secret for a hosted platform", () => {
    expect(
      connectionReady({
        provider: "feishu",
        connection: "direct",
        relayId: "",
        token: "secret",
        appId: "",
        team: "",
      }),
    ).toBe(false);
    expect(
      connectionReady({
        provider: "feishu",
        connection: "direct",
        relayId: "",
        token: "secret",
        appId: "cli_abc",
        team: "",
      }),
    ).toBe(true);
  });

  it("will not try a connection without a secret", () => {
    expect(
      connectionReady({
        provider: "dingtalk",
        connection: "direct",
        relayId: "",
        token: "",
        appId: "dingkey",
        team: "",
      }),
    ).toBe(false);
  });
});
