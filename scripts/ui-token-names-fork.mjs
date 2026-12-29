/**
 * Fork-owned half of `check-ui-visual-tokens.mjs`: finds classes and colour
 * variables that name a token nobody defines. Tailwind emits nothing for an
 * unknown class, so `bg-danger/15` or `text-heading` fails silently and the
 * element keeps whatever it inherits.
 *
 * Defined names are read from the stylesheets (`--color-*`, `--text-*`), so a
 * new token needs no change here. The lists below hold only Tailwind's own
 * non-token values for the same utility prefixes.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { repoRoot } from "./ui-class-groups.mjs";

const styleRoots = [
  "packages/ui/styles",
  "packages/custom-overview/overview",
  "apps/web/app",
  "apps/desktop/src/renderer/src",
];

function readStyles(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".css"))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"));
}

/** Token names declared by a stylesheet source. */
export function definedTokens(css) {
  const names = (re) => new Set([...css.matchAll(re)].map((match) => match[1]));
  return {
    colors: names(/--color-([a-z0-9-]+)\s*:/g),
    textSizes: names(/--text-([a-z0-9-]+)\s*:/g),
    utilities: names(/@utility\s+([a-z0-9-]+)\s*\{/g),
    variables: names(/(--[a-zA-Z0-9-]+)\s*:/g),
  };
}

let shared;
function repoTokens() {
  shared ??= definedTokens(styleRoots.flatMap((root) => readStyles(join(repoRoot, root))).join("\n"));
  return shared;
}

const colorKeywords = /^(?:transparent|current|inherit|black|white|none)$/;

const lineStyles = "solid|dashed|dotted|double|hidden|none";

/** Values each prefix accepts besides a colour. */
const otherValues = {
  bg: /^(?:fixed|local|scroll|auto|cover|contain|center|top|bottom|left|right|(?:top|bottom|left|right)-(?:left|right|top|bottom)|repeat(?:-(?:x|y|round|space))?|no-repeat|(?:clip|origin)-(?:border|padding|content|text)|blend-[a-z-]+|(?:gradient|linear)-to-(?:t|tr|r|br|b|bl|l|tl)|radial|conic)$/,
  text: /^(?:left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip|base|(?:shadow|box)(?:-[a-z0-9]+)?)$/,
  border: new RegExp(`^(?:[trblxyse]|[trblxyse]-\\d+|${lineStyles}|collapse|separate|spacing(?:-[xy])?-[a-z0-9.]+)$`),
  outline: new RegExp(`^(?:${lineStyles}|offset-\\d+)$`),
  decoration: /^(?:solid|double|dotted|dashed|wavy|auto|from-font|clone|slice)$/,
  divide: new RegExp(`^(?:[xy]|[xy]-(?:\\d+|reverse)|${lineStyles})$`),
  ring: /^(?:inset|offset-\d+)$/,
  // Animation utilities share the prefix with SVG fill.
  fill: /^(?:mode-[a-z]+|box)$/,
  accent: /^auto$/,
  caret: /^auto$/,
};

const colorUtilityRe =
  /^(bg|text|border(?:-[trblxyse])?|ring(?:-offset)?|inset-ring|fill|stroke|from|via|to|outline|decoration|accent|caret|divide|placeholder)-([a-z][a-z0-9-]*)(?:\/(?:[\d.]+|\[[^\]]+\]|\([^)]+\)))?$/;

/** Strings that look like a colour utility but are CSS properties or element ids. */
const notClasses = new Set([
  "border-beam-light",
  "border-beam-ring",
  "border-top-left-radius",
  "ring-w", // tailwind-merge class group in packages/ui/lib/utils.ts
  "text-avatar-input",
  "text-overflow",
]);

const variableRe = /(?:var|-)\((--[a-zA-Z0-9-]+)/g;
// Most custom properties are set at run time or by a theme, so only names with
// a palette suffix are known to belong to the token files.
const paletteVariableRe = /-(?:foreground|fg|soft|strong)$/;
/** Set inline on the element that reads it (`label-chip.tsx`). */
const inlineVariables = new Set(["--label-foreground"]);

/** Whether `utility` (a class without its variants) names an undefined token. */
export function namesUnknownToken(utility, tokens = repoTokens()) {
  for (const [, name] of utility.matchAll(variableRe)) {
    if (!paletteVariableRe.test(name) || inlineVariables.has(name)) continue;
    if (!tokens.variables.has(name)) return true;
  }
  if (notClasses.has(utility) || tokens.utilities?.has(utility)) return false;
  const match = colorUtilityRe.exec(utility);
  if (!match) return false;
  const [, prefix, value] = match;
  if (tokens.colors.has(value) || colorKeywords.test(value)) return false;
  if (prefix === "text" && tokens.textSizes.has(value)) return false;
  return !otherValues[prefix.replace(/^border-.$/, "border")]?.test(value);
}
