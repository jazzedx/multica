/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
// These three live in the root devDependencies (the Playwright suite and the
// web app's CSS build); the layout check borrows them on purpose.
// eslint-disable-next-line import-x/no-extraneous-dependencies
import postcss from "postcss";
import type tailwindPlugin from "@tailwindcss/postcss";
import type * as playwright from "playwright-core";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BuildDeployment } from "@multica/core/resources";
import { renderWithI18n } from "../../test/i18n";
import { PipelineCicdPanel } from "./pipeline-cicd-panel";
import { PipelineCommitTable } from "./pipeline-commit-table";
import { PipelineMergeTable } from "./pipeline-merge-table";

vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({
    boards: () => "/acme/boards",
    repositoryActivity: (repo: string, sha: string) => `/acme/repositories/${repo}/activity/${sha}`,
  }),
}));

// jsdom has no layout, so class assertions cannot tell whether a column width
// binds or whether a title truncates. These cases render the real components to
// markup, load the app's compiled Tailwind CSS into Chromium, and measure the
// laid-out table: a long title must narrow its own column, not widen the table.

const HERE = dirname(fileURLToPath(import.meta.url));
const GLOBALS_CSS = join(HERE, "../../../../apps/web/app/globals.css");
const CONTAINER_WIDTH = 1200;

const LONG_TITLE = "Fix " + "x".repeat(200);
const LONG_REPO = "yf25006/a-very-long-repository-name-with-a-long-owner";
const LONG_SUBJECT = "Fix " + "y".repeat(200);
const LONG_AUTHOR = "Ada Lovelace with a very long display name that keeps going";

let css = "";
let browser: playwright.Browser | null = null;
let page: playwright.Page | null = null;

async function ensureBrowser(ctx: { skip: () => void }) {
  if (!browser || !page) {
    ctx.skip();
    throw new Error("browser unavailable");
  }
  return page;
}

async function layout(html: string, containerWidth = CONTAINER_WIDTH) {
  const target = page!;
  await target.setContent(
    `<!doctype html><html><body><div id="root">${html}</div></body></html>`,
  );
  await target.addStyleTag({ content: css });
  await target.addStyleTag({
    content: `#root { width: ${containerWidth}px; }`,
  });
  await target.evaluate(() => document.fonts?.ready);

  return target.evaluate((longTitle) => {
    // The header and body are separate tables that share a colgroup; the
    // body table is the one with rows to measure.
    const table = Array.from(document.querySelectorAll("table")).find((t) => t.querySelector("tbody"))!;
    const wrapper = table.parentElement!;
    const cells = Array.from(table.querySelectorAll("tbody > tr:first-child > td"));
    const spanFor = (cell: Element, needle: string) =>
      Array.from(cell.querySelectorAll("span")).find((span) =>
        span.textContent?.includes(needle),
      ) ?? null;
    const measure = (el: Element | null) => {
      if (!el) return null;
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        width: Math.round(rect.width),
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        overflowX: style.overflowX,
      };
    };
    return {
      tableLayout: getComputedStyle(table).tableLayout,
      tableWidth: Math.round(table.getBoundingClientRect().width),
      wrapperClientWidth: wrapper.clientWidth,
      wrapperScrollWidth: wrapper.scrollWidth,
      cellWidths: cells.map((cell) => Math.round(cell.getBoundingClientRect().width)),
      // A cell whose inline content is wider than the cell spills over the
      // next column; nothing in these tables may do that.
      overflowingCells: cells
        .filter((cell) => cell.scrollWidth > cell.clientWidth + 1)
        .map((cell) => Math.round(cell.getBoundingClientRect().width)),
      spans: cells.map((cell) => {
        const title = spanFor(cell, longTitle);
        const anyTruncate = cell.querySelector("span.truncate");
        return measure(title ?? anyTruncate);
      }),
    };
  }, LONG_TITLE);
}

/**
 * A Chromium binary to measure with, even when the Playwright build installed
 * on this machine is not the one this Playwright version expects. Returns
 * undefined when the default launch should be tried first.
 */
function localChromium(): string | undefined {
  const explicit = process.env.MULTICA_LAYOUT_CHROMIUM;
  if (explicit) return explicit;
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(root)) return undefined;
  const builders = readdirSync(root)
    .filter((name) => name.startsWith("chromium_headless_shell-") || name.startsWith("chromium-"))
    .sort()
    .reverse();
  for (const build of builders) {
    const candidates = build.startsWith("chromium_headless_shell")
      ? ["chrome-headless-shell-linux64/chrome-headless-shell"]
      : ["chrome-linux64/chrome", "chrome-linux/chrome", "chrome-mac/Chromium.app/Contents/MacOS/Chromium"];
    for (const relative of candidates) {
      const path = join(root, build, relative);
      if (existsSync(path)) return path;
    }
  }
  return undefined;
}

beforeAll(async () => {
  // Both tools need the native Node runtime. The jsdom VM lacks Web Streams
  // and Vitest module shims cannot install Tailwind's Node loader.
  const nodeRequire = process.getBuiltinModule("module").createRequire(import.meta.url);
  const { chromium }: typeof playwright = nodeRequire("playwright-core");
  const tailwindcss: typeof tailwindPlugin = nodeRequire("@tailwindcss/postcss");
  const source = readFileSync(GLOBALS_CSS, "utf8");
  const result = await postcss([tailwindcss()]).process(source, { from: GLOBALS_CSS });
  css = result.css;
  const executablePath = localChromium();
  for (const options of executablePath ? [{ executablePath }, {}] : [{}]) {
    try {
      browser = await chromium.launch(options);
      page = await browser.newPage({ viewport: { width: CONTAINER_WIDTH + 80, height: 900 } });
      break;
    } catch {
      browser = null;
      page = null;
    }
  }
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

afterEach(cleanup);

function renderHtml(ui: ReactElement) {
  return renderWithI18n(ui).container.innerHTML;
}

function mergeTableHtml() {
  return renderHtml(
    <PipelineMergeTable
      tab="merged"
      onTabChange={() => {}}
      mergedCount={1}
      openCount={0}
      merges={[
        {
          key: "m1",
          number: 12,
          title: LONG_TITLE,
          createdAt: null,
          mergedAt: "2026-12-18T10:00:00Z",
          author: "Ada",
          origin: "other",
          additions: 1,
          deletions: 1,
          taskId: null,
          waitHours: null,
          repositoryName: LONG_REPO,
          repositoryProvider: "gitlab",
        },
      ]}
      openRows={[]}
      tz="UTC"
      showRepository
      ambiguousNames={new Set()}
      collaborationIndex={null}
    />,
  );
}

function commitTableHtml() {
  return renderHtml(
    <PipelineCommitTable
      rows={[
        {
          key: "c1",
          sha: "a".repeat(40),
          shortSha: "aaaaaaa",
          subject: LONG_SUBJECT,
          author: LONG_AUTHOR,
          origin: "other",
          isMerge: false,
          upstream: false,
          additions: 1,
          deletions: 1,
          taskId: null,
          committedAt: "2026-12-18T10:00:00Z",
          repositoryName: LONG_REPO,
          repositoryProvider: "gitlab",
        },
      ]}
      origin={null}
      authors={[]}
      originFilter="all"
      onOriginFilterChange={() => {}}
      memberFilter={null}
      onMemberFilterChange={() => {}}
      page={1}
      perPage={10}
      onPageChange={() => {}}
      onPageSizeChange={() => {}}
      tz="UTC"
      showRepository
      ambiguousNames={new Set()}
      collaborationIndex={null}
    />,
  );
}

function cicdPanelHtml() {
  const build = {
    id: "b1",
    workspace_id: "ws",
    status: "succeeded",
    repository_id: null,
    version: "v0.12.40",
    year_offset: 0,
    month: 12,
    seq: 1,
    commit_sha: "a".repeat(40),
    commit_subject: LONG_SUBJECT,
    commit_author: LONG_AUTHOR,
    branch: "agent/agent/" + "b".repeat(120),
    started_at: "2026-12-18T11:00:00Z",
    finished_at: "2026-12-18T11:02:00Z",
    deployed_at: null,
    image: "registry.example.com/" + "c".repeat(120),
    environment: null,
    triggered_by: null,
    superseded_by: null,
    is_express: false,
    express_downgraded: false,
    queued_at: null,
    batch_head_sha: null,
    batch_commit_count: 0,
    created_at: null,
  } as BuildDeployment;
  return renderHtml(
    <PipelineCicdPanel deployments={[build]} tz="UTC" />,
  );
}

describe("pipeline tables lay out with fixed columns", () => {
  it("truncates a long merge request title and repository inside their columns", async (ctx) => {
    await ensureBrowser(ctx);
    const result = await layout(mergeTableHtml());

    expect(result.tableLayout).toBe("fixed");
    // The table is not widened by its content: it fits the 1200px container and
    // the horizontal scroller has nothing to scroll.
    expect(result.tableWidth).toBeLessThanOrEqual(CONTAINER_WIDTH + 1);
    expect(result.wrapperScrollWidth).toBeLessThanOrEqual(result.wrapperClientWidth + 1);
    // Colgroup widths: time, repository, [title takes the rest], origin,
    // handler, delta, task.
    expect(result.cellWidths[0]).toBe(176);
    expect(result.cellWidths[1]).toBe(160);
    expect(result.cellWidths[2]).toBe(
      result.tableWidth - 176 - 160 - 144 - 144 - 128 - 120,
    );
    expect(result.overflowingCells).toEqual([]);
    const repo = result.spans[1]!;
    expect(repo.scrollWidth).toBeGreaterThan(repo.clientWidth);
    const title = result.spans[2]!;
    expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
    // The truncating box actually clips (so TruncatedTooltip sees the overflow).
    expect(title.overflowX).toBe("hidden");
  });

  it("keeps the merge request column wide enough at the table's minimum width", async (ctx) => {
    await ensureBrowser(ctx);
    // Below the table's min-width the wrapper scrolls horizontally; the sized
    // columns hold and the title column keeps its floor instead of collapsing.
    const result = await layout(mergeTableHtml(), 900);

    expect(result.tableLayout).toBe("fixed");
    expect(result.tableWidth).toBe(1152);
    expect(result.wrapperScrollWidth).toBeGreaterThan(result.wrapperClientWidth);
    expect(result.cellWidths.slice(0, 2)).toEqual([176, 160]);
    expect(result.cellWidths[2]).toBe(1152 - 176 - 160 - 144 - 144 - 128 - 120);
    const title = result.spans[2]!;
    expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
  });

  it("truncates a long commit subject, author and repository inside their columns", async (ctx) => {
    await ensureBrowser(ctx);
    const result = await layout(commitTableHtml());

    expect(result.tableLayout).toBe("fixed");
    expect(result.tableWidth).toBeLessThanOrEqual(CONTAINER_WIDTH + 1);
    expect(result.wrapperScrollWidth).toBeLessThanOrEqual(result.wrapperClientWidth + 1);
    expect(result.cellWidths[0]).toBe(176);
    expect(result.cellWidths[1]).toBe(160);
    expect(result.cellWidths[2]).toBe(
      result.tableWidth - 176 - 160 - 144 - 144 - 128 - 120,
    );
    expect(result.cellWidths[3]).toBe(144);
    expect(result.overflowingCells).toEqual([]);
    expect(result.spans[1]!.scrollWidth).toBeGreaterThan(result.spans[1]!.clientWidth);
    expect(result.spans[2]!.scrollWidth).toBeGreaterThan(result.spans[2]!.clientWidth);
    expect(result.spans[3]!.scrollWidth).toBeGreaterThan(result.spans[3]!.clientWidth);
  });

  it("truncates long CI/CD commit, author, branch and image cells inside their columns", async (ctx) => {
    await ensureBrowser(ctx);
    const result = await layout(cicdPanelHtml());

    expect(result.tableLayout).toBe("fixed");
    expect(result.tableWidth).toBeLessThanOrEqual(CONTAINER_WIDTH + 1);
    expect(result.wrapperScrollWidth).toBeLessThanOrEqual(result.wrapperClientWidth + 1);
    // Colgroup widths: version (fits the version + its commits chip),
    // [commit takes the rest], status, author, branch, image, started-at, duration.
    expect(result.cellWidths[0]).toBe(176);
    expect(result.cellWidths[2]).toBe(112);
    expect(result.cellWidths[3]).toBe(120);
    expect(result.cellWidths[4]).toBe(120);
    expect(result.cellWidths[5]).toBe(160);
    expect(result.cellWidths[6]).toBe(144);
    expect(result.cellWidths[7]).toBe(80);
    expect(result.cellWidths[1]).toBe(
      result.tableWidth - 176 - 112 - 120 - 120 - 160 - 144 - 80,
    );
    expect(result.overflowingCells).toEqual([]);
    for (const index of [1, 3, 4, 5]) {
      const span = result.spans[index]!;
      expect(span.scrollWidth).toBeGreaterThan(span.clientWidth);
      expect(span.overflowX).toBe("hidden");
    }
  });
});
