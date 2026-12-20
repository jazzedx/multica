// @vitest-environment node
import { describe, expect, it } from "vitest";
import { serviceAccountBootstrapCommands } from "./commands";
import {
  ServiceAccountDaemonCredentialsSchema,
  WorkspaceServiceAccountSchema,
} from "./schema";

describe("serviceAccountBootstrapCommands", () => {
  it("names the self-hosted server and a dedicated profile", () => {
    expect(
      serviceAccountBootstrapCommands({
        token: "mul_x",
        target: "self_host",
        serverUrl: "https://multica.example.test/",
      }),
    ).toEqual({
      login: "multica login --token mul_x --profile self-hosted --server-url https://multica.example.test",
      start: "multica daemon start --profile self-hosted",
    });
  });

  it("uses the managed cloud URL there and omits an unknown server", () => {
    expect(serviceAccountBootstrapCommands({ token: "t", target: "cloud" }).login).toBe(
      "multica login --token t --profile self-hosted --server-url https://api.multica.ai",
    );
    expect(serviceAccountBootstrapCommands({ token: "t", target: "unknown", profile: "ci" })).toEqual({
      login: "multica login --token t --profile ci",
      start: "multica daemon start --profile ci",
    });
  });
});

describe("service account schemas", () => {
  it("reads a full response", () => {
    const parsed = WorkspaceServiceAccountSchema.parse({
      enabled: true,
      account: { user_id: "u", name: "n", email: "e", created_by: null, created_at: "t" },
      impact: { runtimes: 1, agents: 2, daemon_credentials: 3 },
    });
    expect(parsed.account?.user_id).toBe("u");
    expect(parsed.impact).toEqual({ runtimes: 1, agents: 2, daemon_credentials: 3, returned_runtimes: 0 });
  });

  it("reads the runtimes that go back to their member", () => {
    const parsed = WorkspaceServiceAccountSchema.parse({
      enabled: true,
      account: { user_id: "u", name: "n", email: "e", created_by: null, created_at: "t" },
      impact: { runtimes: 1, agents: 2, daemon_credentials: 3, returned_runtimes: 4 },
    });
    expect(parsed.impact?.returned_runtimes).toBe(4);
  });

  it("degrades malformed fields instead of failing", () => {
    const parsed = WorkspaceServiceAccountSchema.parse({
      enabled: "yes",
      account: { name: 1 },
      impact: { runtimes: -1 },
    });
    expect(parsed.enabled).toBe(false);
    expect(parsed.account).toBeNull();
    expect(parsed.impact).toEqual({ runtimes: 0, agents: 0, daemon_credentials: 0, returned_runtimes: 0 });
    expect(
      ServiceAccountDaemonCredentialsSchema.parse([
        { id: "c", daemon_id: "d", profile: null, device_name: "m", created_at: "t", last_used_at: 5 },
      ]),
    ).toEqual([{ id: "c", daemon_id: "d", profile: "", device_name: "m", created_at: "t", last_used_at: null }]);
  });
});
