import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(packageDir, "../..");
const outputDir = resolve(root, "node_modules/.cache/custom-delivery-control-preview");
const bundlePath = resolve(outputDir, "page.mjs");

await mkdir(outputDir, { recursive: true });

await build({
  entryPoints: [resolve(packageDir, "control-page.tsx")],
  outfile: bundlePath,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  jsx: "automatic",
  external: ["react", "react-dom", "react/jsx-runtime"],
  logLevel: "error",
});

const { DeliveryControlPage } = await import(pathToFileURL(bundlePath).href);
const markup = renderToStaticMarkup(createElement(DeliveryControlPage));

const globalCssPath = resolve(root, "apps/web/app/globals.css");
const compiled = await postcss([tailwindcss({ base: resolve(root, "apps/web") })])
  .process(await readFile(globalCssPath, "utf8"), { from: globalCssPath });

const htmlPath = resolve(outputDir, "delivery-control.html");
const screenshotPath = resolve(packageDir, "delivery-control.png");
const narrowScreenshotPath = resolve(outputDir, "delivery-control-narrow.png");
await writeFile(resolve(outputDir, "delivery-control.css"), compiled.css);
await writeFile(
  htmlPath,
  `<!doctype html><html lang="zh" class="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="delivery-control.css"></head><body>${markup}</body></html>`,
);

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
  });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "load" });

  const expectedText = [
    "跨端消息已读同步",
    "需求",
    "研发",
    "上线",
    "复盘",
    "Leader",
    "Architect",
    "Developer",
    "Reviewer",
    "QA",
    "双重门禁",
    "候选构建",
    "等待 QA 质量签名",
    "交付产物 · 3",
    "代码",
    "验收标准 · 2",
    "证据链",
    "关联运行",
    "run-dev-2439",
  ];
  for (const text of expectedText) {
    await page.getByText(text, { exact: true }).first().waitFor({ state: "visible" });
  }
  assert.equal(await page.locator('svg path[stroke-dasharray="6 7"]').count(), 2);
  await page.getByRole("button", { name: "关闭主路径高亮", exact: true }).waitFor({ state: "visible" });
  assert.equal(
    await page.getByRole("heading", { name: "Developer", exact: true }).evaluate((element) => element.scrollWidth <= element.clientWidth),
    true,
    "Developer evidence heading must not be truncated",
  );
  const desktopLayout = await page.evaluate(() => {
    const graph = document.querySelector("main > section")?.getBoundingClientRect();
    const evidence = document.querySelector('aside[aria-label="节点证据"]')?.getBoundingClientRect();
    const run = document.querySelector("aside footer")?.getBoundingClientRect();
    return {
      graphRight: graph?.right ?? 0,
      evidenceLeft: evidence?.left ?? 0,
      evidenceBottom: evidence?.bottom ?? 0,
      runBottom: run?.bottom ?? 0,
      pageWidth: document.documentElement.scrollWidth,
      pageHeight: document.documentElement.scrollHeight,
    };
  });
  assert.ok(desktopLayout.graphRight <= desktopLayout.evidenceLeft, "Graph and evidence must not overlap");
  assert.ok(desktopLayout.evidenceBottom <= 900 && desktopLayout.runBottom <= 900, `Evidence footer must not be clipped: ${JSON.stringify(desktopLayout)}`);
  assert.equal(desktopLayout.pageWidth, 1440, "Desktop preview must not overflow horizontally");
  assert.equal(desktopLayout.pageHeight, 900, "Desktop preview must not overflow vertically");
  assert.equal(
    await page.getByRole("button", { name: "QA，执行中", exact: true }).locator(".motion-safe\\:animate-pulse").evaluate((element) => getComputedStyle(element).animationName),
    "none",
    "Reduced motion must disable the running pulse",
  );

  const screenshot = await page.screenshot({ path: screenshotPath });
  assert.equal(screenshot.readUInt32BE(16), 1440);
  assert.equal(screenshot.readUInt32BE(20), 900);

  await page.setViewportSize({ width: 900, height: 900 });
  const narrowLayout = await page.evaluate(() => {
    const graph = document.querySelector("main > section > div:nth-child(2) > div");
    const candidate = document.querySelector('button[aria-label="候选构建，未解锁"]');
    const leader = document.querySelector('button[aria-label="Leader，已完成"]');
    if (!(graph instanceof HTMLElement) || !(candidate instanceof HTMLElement) || !(leader instanceof HTMLElement)) {
      throw new Error("Preview graph is missing");
    }
    const graphRect = graph.getBoundingClientRect();
    graph.scrollLeft = 0;
    const leaderRect = leader.getBoundingClientRect();
    const leaderReachable = leaderRect.left >= graphRect.left && leaderRect.right <= graphRect.right + 1;
    graph.scrollLeft = graph.scrollWidth;
    const candidateRect = candidate.getBoundingClientRect();
    return {
      clientWidth: graph.clientWidth,
      scrollWidth: graph.scrollWidth,
      scrollLeft: graph.scrollLeft,
      leaderReachable,
      candidateReachable: candidateRect.left >= graphRect.left && candidateRect.right <= graphRect.right + 1,
    };
  });
  assert.ok(narrowLayout.scrollWidth > narrowLayout.clientWidth, "Narrow preview must allow horizontal graph scrolling");
  assert.ok(narrowLayout.scrollLeft > 0, "Narrow graph must scroll horizontally");
  assert.ok(narrowLayout.leaderReachable, "Leader must be reachable at the left scroll boundary");
  assert.ok(narrowLayout.candidateReachable, "Candidate build must be reachable at the right scroll boundary");
  await page.screenshot({ path: narrowScreenshotPath });
  assert.deepEqual(pageErrors, [], "Preview must not produce page errors");

  console.log(`rendered ${htmlPath}`);
  console.log(`captured ${screenshotPath} (1440x900)`);
  console.log(`narrow graph: ${narrowLayout.clientWidth}px client, ${narrowLayout.scrollWidth}px content, scrollLeft=${narrowLayout.scrollLeft}px`);
} finally {
  await browser.close();
}
