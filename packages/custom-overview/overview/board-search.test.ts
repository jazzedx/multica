// @vitest-environment node
import { describe, expect, it } from "vitest";
import { scopeSearch } from "./board-search";

describe("scopeSearch", () => {
  it("drops the picked squad when the scope changes", () => {
    const global = scopeSearch(new URLSearchParams("board=squads&squad=sq-b"), "global");
    expect(global.get("scope")).toBe("global");
    expect(global.get("board")).toBe("squads");
    expect(global.has("squad")).toBe(false);
    const local = scopeSearch(new URLSearchParams("board=squads&scope=global&squad=sq-b"), "workspace");
    expect(local.toString()).toBe("board=squads");
  });
});
