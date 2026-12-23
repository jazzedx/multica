// @vitest-environment node
import { describe, expect, it } from "vitest";
import { SiteAppConnectResponseSchema, SiteAppInfoSchema } from "./site-app-schemas";

describe("site app schemas", () => {
  it("keeps the relay binding and tolerates damaged optional fields", () => {
    const parsed = SiteAppInfoSchema.parse({
      slug: "ones", name: 7, default_site: null,
      existing: { id: "c", toolkit_slug: "ones", metadata: { relay_id: "r", site_url: 3 } },
    });
    expect(parsed).toMatchObject({ name: "", default_site: "", existing: { status: "active", metadata: { relay_id: "r" } } });
    expect(parsed.existing?.metadata?.site_url).toBeUndefined();
    expect(SiteAppInfoSchema.parse({ slug: "ones", existing: "bad" }).existing).toBeNull();
    expect(SiteAppInfoSchema.parse({ slug: "ones", personal_account: "bad" }).personal_account).toBeNull();
    expect(SiteAppInfoSchema.parse({
      slug: "ones",
      personal_account: { configured: true, username: "domain-user", password: "leak" },
    }).personal_account).toEqual({ configured: true, username: "domain-user" });
  });

  it("refuses a reply without its identity", () => {
    expect(SiteAppInfoSchema.safeParse({ name: "Ones" }).success).toBe(false);
    expect(SiteAppConnectResponseSchema.safeParse({}).success).toBe(false);
  });
});
