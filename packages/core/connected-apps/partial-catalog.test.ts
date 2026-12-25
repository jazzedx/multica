import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppCatalogResponse } from "../types";
import { AppCatalogResponseSchema } from "../api/schemas";
import { catalogStaleTime } from "./partial-catalog";
import { appCatalogOptions } from "./queries";

const listAppCatalog = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({ api: { listAppCatalog } }));

const app = (slug: string) => ({ slug, name: slug, curated: false });
const catalog = (slugs: string[], partial?: boolean): AppCatalogResponse =>
  ({ catalog_mode: "all", apps: slugs.map(app), ...(partial ? { partial } : {}) });

describe("a partial app catalog", () => {
  beforeEach(() => listAppCatalog.mockReset());

  it("keeps the apps already loaded, and drops them once a full answer omits them", async () => {
    const client = new QueryClient();
    const options = { ...appCatalogOptions("ws"), staleTime: 0 };
    const slugs = async () => (await client.fetchQuery(options)).apps.map((a) => a.slug);
    const loaded = () => client.getQueryData(options.queryKey)?.apps.map((a) => a.slug);
    listAppCatalog.mockResolvedValueOnce(catalog(["notion", "ones"]));
    await slugs();
    listAppCatalog.mockResolvedValueOnce(catalog(["ones"], true));
    await slugs();
    expect(loaded()).toEqual(["ones", "notion"]);
    expect(client.getQueryData(options.queryKey)?.partial).toBe(true);
    listAppCatalog.mockResolvedValueOnce(catalog(["ones"]));
    await slugs();
    expect(loaded()).toEqual(["ones"]);
  });

  it("is asked for again sooner", () => {
    expect(catalogStaleTime(catalog([], true))).toBeLessThan(catalogStaleTime(catalog([])));
  });

  it("reads the flag leniently", () => {
    const parse = (partial: unknown) => AppCatalogResponseSchema.parse({ catalog_mode: "all", apps: [], partial }).partial;
    expect([parse(true), parse(undefined), parse("yes")]).toEqual([true, undefined, undefined]);
  });
});
