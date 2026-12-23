import { describe, expect, it } from "vitest";
import {
  isMulticaDispatchConfigured,
  loadConfig,
  resolveMulticaAssignee,
} from "./config.ts";

function multicaEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    MULTICA_API_URL: "http://multica.test/",
    MULTICA_TOKEN: "token",
    MULTICA_WORKSPACE_SLUG: "demo",
    ...extra,
  };
}

describe("bridge config", () => {
  it("reads role agent mappings and falls back to the default agent", () => {
    const config = loadConfig(multicaEnv({
      MULTICA_AGENT_WORKER: "agent-worker",
      MULTICA_AGENT_REVIEWER: "agent-reviewer",
      MULTICA_AGENT_DEFAULT: "agent-default",
    }));

    expect(config.multicaApiUrl).toBe("http://multica.test");
    expect(config.multicaAgents).toEqual({
      Worker: "agent-worker",
      Reviewer: "agent-reviewer",
    });
    expect(resolveMulticaAssignee(config, "Worker")).toBe("agent-worker");
    expect(resolveMulticaAssignee(config, "Planner")).toBe("agent-default");
    expect(isMulticaDispatchConfigured(config)).toBe(true);
  });

  it("requires both Multica credentials and an agent mapping for built-in dispatch", () => {
    const withoutAgents = loadConfig(multicaEnv());
    expect(withoutAgents.multicaAgents).toBeUndefined();
    expect(withoutAgents.multicaDefaultAgentId).toBeUndefined();
    expect(isMulticaDispatchConfigured(withoutAgents)).toBe(false);

    const withoutCredentials = loadConfig({ MULTICA_AGENT_DEFAULT: "agent-default" });
    expect(isMulticaDispatchConfigured(withoutCredentials)).toBe(false);

    const configured = loadConfig(multicaEnv({ MULTICA_AGENT_DEFAULT: "agent-default" }));
    expect(resolveMulticaAssignee(configured, "Orchestrator")).toBe("agent-default");
    expect(isMulticaDispatchConfigured(configured)).toBe(true);
  });
});
