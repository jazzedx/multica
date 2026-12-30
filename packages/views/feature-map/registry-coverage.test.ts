// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { paths } from "@multica/core/paths";
import { FEATURE_ENTRIES, featureHref } from "./registry";

// The registry is the single source of feature names and purposes. These
// checks compare it with what the app actually offers, so a settings tab or a
// workspace page that an upstream merge adds cannot slip past it.

const SETTINGS_PAGE = join(import.meta.dirname, "../settings/components/use-settings-tabs.ts");
const DASHBOARD_ROUTES = join(import.meta.dirname, "../../../apps/web/app/[workspaceSlug]/(dashboard)");

/**
 * Workspace pages deliberately not in the registry, each with the reason.
 * A new route directory must either get a registry entry or be listed here.
 */
const UNLISTED_DASHBOARD_ROUTES: Record<string, string> = {
  members: "only member detail pages (/members/<id>), reached from the members list in Settings",
  platform:
    "retired platform administrators route (/platform/admins, VTX-345); redirects into Settings › Platform (VTX-427)",
  cockpit: "legacy FDE workbench entry that redirects into the research workbench (VTX-330)",
  delivery: "retired delivery console that redirects into the research workbench (VTX-330)",
  omac: "retired OMAC entry that redirects into the research workbench (VTX-330)",
  requirements: "requirement detail routes reached from the research workbench (VTX-330)",
  "company-usage":
    "retired company usage page that redirects to /boards?view=platform (VTX-380)",
  repositories:
    "retired code activity list page; redirects into the Code pipeline board (VTX-571). Detail routes stay reachable from the board",
  servers:
    "retired servers list page; redirects into the Ops board (VTX-571). Detail routes stay reachable from the board",
};

/**
 * Tab values of the Settings page, in nav order, read from its source:
 * every `entry("<value>", ...)` call, including the ones behind a flag or a
 * capability. Tabs contributed at runtime (desktop device tabs, extensions)
 * are not listed there and not checked.
 */
function settingsPageTabs(): string[] {
  const source = readFileSync(SETTINGS_PAGE, "utf8");
  // The device entries are prepared before the groups but rendered last.
  const groupStart = source.indexOf("const scopeGroups:");
  const entries = (text: string) =>
    [...text.matchAll(/\bentry\(\s*"([a-z0-9-]+)"/g)].map((match) => match[1]!);
  return [...entries(source.slice(groupStart)), ...entries(source.slice(0, groupStart))];
}

function dashboardRouteDirs(): string[] {
  return readdirSync(DASHBOARD_ROUTES, { withFileTypes: true })
    .filter((item) => item.isDirectory() && !item.name.startsWith("(") && !item.name.startsWith("_"))
    .map((item) => item.name)
    .sort();
}

describe("feature registry coverage", () => {
  it("lists exactly the Settings page's tabs, in its order", () => {
    const pageTabs = settingsPageTabs();
    // Guard against the source pattern changing under the parser.
    expect(pageTabs.length).toBeGreaterThan(10);
    expect(pageTabs).toContain("profile");

    const registryTabs = FEATURE_ENTRIES.flatMap((item) =>
      item.target.kind === "settings" ? [item.target.tab] : [],
    );
    expect(registryTabs).toEqual(pageTabs);
  });

  it("has an entry or a stated reason for every workspace page", () => {
    const ws = paths.workspace("ws");
    const covered = new Set(
      FEATURE_ENTRIES.map((item) => featureHref(item, ws).replace(/^\/ws\//, "").split(/[/?]/)[0]),
    );
    const missing = dashboardRouteDirs().filter(
      (dir) => !covered.has(dir) && !Object.hasOwn(UNLISTED_DASHBOARD_ROUTES, dir),
    );
    expect(missing).toEqual([]);
  });

  it("keeps the unlisted routes current", () => {
    const dirs = new Set(dashboardRouteDirs());
    const ws = paths.workspace("ws");
    const covered = new Set(
      FEATURE_ENTRIES.map((item) => featureHref(item, ws).replace(/^\/ws\//, "").split(/[/?]/)[0]),
    );
    for (const dir of Object.keys(UNLISTED_DASHBOARD_ROUTES)) {
      expect(dirs.has(dir), `${dir} no longer exists`).toBe(true);
      expect(covered.has(dir), `${dir} now has a registry entry`).toBe(false);
    }
  });
});
