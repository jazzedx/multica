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
  entryPoints: [resolve(packageDir, "delivery-view.tsx")],
  outfile: bundlePath,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  jsx: "automatic",
  external: ["react", "react-dom", "react/jsx-runtime"],
  logLevel: "error",
});

const { DeliveryControlView } = await import(pathToFileURL(bundlePath).href);

const globalCssPath = resolve(root, "apps/web/app/globals.css");
const compiled = await postcss([tailwindcss({ base: resolve(root, "apps/web") })])
  .process(await readFile(globalCssPath, "utf8"), { from: globalCssPath });

await writeFile(resolve(outputDir, "delivery-control.css"), compiled.css);

const sampleRequirements = [
  { id: "REQ-0241", title: "跨端消息已读同步", group: "human", status: "待基线确认", priority: "必达" },
  { id: "REQ-0235", title: "需求池字段与看板筛选对齐", group: "ai", status: "研发中", priority: "期望" },
  { id: "REQ-0221", title: "需求覆盖率统计接入", group: "milestone", status: "上线确认", priority: "必达" },
];
const samplePhases = [
  { id: "discovery", label: "需求", detail: "等待人类 / 需求池", count: "1", icon: "check", color: "#52e0ad", active: true },
  { id: "development", label: "研发", detail: "AI 执行中", count: "1", icon: "code", color: "#47d7ff", active: false },
  { id: "release", label: "上线", detail: "结果里程碑", count: "1", icon: "launch", color: "#f7bf65", active: false },
  { id: "archive", label: "归档", detail: "异常 / 终态", count: "—", icon: "report", color: "#a78bfa", active: false },
];

for (const [name, props] of [
  [
    "delivery-control",
    {
      activeTab: "overview",
      phases: samplePhases,
      requirements: sampleRequirements,
      loading: false,
      listError: false,
      onRetry: () => {},
      onNew: () => {},
      newPending: false,
      newError: null,
      onOpen: () => {},
    },
  ],
  [
    "delivery-requirements",
    {
      activeTab: "requirements",
      phases: samplePhases,
      requirements: sampleRequirements,
      loading: false,
      listError: false,
      onRetry: () => {},
      onNew: () => {},
      newPending: false,
      newError: null,
      onOpen: () => {},
    },
  ],
]) {
  const markup = renderToStaticMarkup(createElement(DeliveryControlView, props));
  await writeFile(
    resolve(outputDir, `${name}.html`),
    `<!doctype html><html lang="zh" class="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="delivery-control.css"></head><body>${markup}</body></html>`,
  );
  console.log(`rendered ${resolve(outputDir, `${name}.html`)}`);
}
