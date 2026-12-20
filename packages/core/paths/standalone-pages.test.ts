// @vitest-environment node
import { describe, expect, it } from "vitest";
import { standalonePageIcon } from "./standalone-pages";

describe("standalonePageIcon", () => {
  it("names the standalone page a workspace URL opens", () => {
    expect(standalonePageIcon("/acme/feedback")).toBe("Megaphone");
    expect(standalonePageIcon("/acme/feedback/abc?tab=x#y")).toBe("Megaphone");
  });

  it("ignores shared-navigation pages and unknown or short URLs", () => {
    expect(standalonePageIcon("/acme/issues")).toBeNull();
    expect(standalonePageIcon("/acme/nope")).toBeNull();
    expect(standalonePageIcon("/acme")).toBeNull();
    expect(standalonePageIcon("")).toBeNull();
    expect(standalonePageIcon("/acme/toString")).toBeNull();
  });
});
