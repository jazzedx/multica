// @vitest-environment node
import { describe, expect, it } from "vitest";
import { companyRoleKey, companyWorkspaceIsOpenable } from "./company-usage-model";

describe("company usage model", () => {
  it("opens only workspaces the viewer belongs to", () => {
    expect(companyWorkspaceIsOpenable({ slug: "vertex-ai", viewer_role: "owner" })).toBe(true);
    expect(companyWorkspaceIsOpenable({ slug: "other", viewer_role: "member" })).toBe(true);
    expect(companyWorkspaceIsOpenable({ slug: "other", viewer_role: null })).toBe(false);
    expect(companyWorkspaceIsOpenable({ slug: "", viewer_role: "owner" })).toBe(false);
  });

  it("names the roles it knows and ignores others", () => {
    expect(companyRoleKey("owner")).toBe("owner");
    expect(companyRoleKey("admin")).toBe("admin");
    expect(companyRoleKey("member")).toBe("member");
    expect(companyRoleKey("guest")).toBe("guest");
    expect(companyRoleKey("robot")).toBeNull();
    expect(companyRoleKey(null)).toBeNull();
  });
});
