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

const globalCssPath = resolve(root, "apps/web/app/globals.css");
const compiled = await postcss([tailwindcss({ base: resolve(root, "apps/web") })])
  .process(await readFile(globalCssPath, "utf8"), { from: globalCssPath });

await writeFile(resolve(outputDir, "delivery-control.css"), compiled.css);

for (const [name, props] of [
  ["delivery-control", {}],
  ["delivery-requirements", { tab: "requirements" }],
]) {
  const markup = renderToStaticMarkup(createElement(DeliveryControlPage, props));
  await writeFile(
    resolve(outputDir, `${name}.html`),
    `<!doctype html><html lang="zh" class="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="delivery-control.css"></head><body>${markup}</body></html>`,
  );
  console.log(`rendered ${resolve(outputDir, `${name}.html`)}`);
}
