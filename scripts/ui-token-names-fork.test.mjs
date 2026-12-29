import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";

import { visualTokenViolations } from "./check-ui-visual-tokens.mjs";
import { definedTokens, namesUnknownToken } from "./ui-token-names-fork.mjs";

const probe = resolve("packages/views/zz-token-name-probe.tsx");
const findings = (source) =>
  visualTokenViolations(source, probe).map(({ kind, token }) => `${kind}:${token}`);

test("rejects classes and variables that name an undefined token", () => {
  assert.deepEqual(
    findings(`
      const el = (
        <g className={cn("bg-danger/15 text-danger", failed && "hover:bg-danger/5", "text-faint text-heading border-b-danger text-destructive-foreground bg-(--info-foreground)/20")}>
          <text fill="var(--info-foreground)" stroke="var(--border-strong,var(--border))" />
        </g>
      );
    `),
    [
      "unknown-token:bg-danger/15",
      "unknown-token:text-danger",
      "unknown-token:hover:bg-danger/5",
      "unknown-token:text-faint",
      "unknown-token:text-heading",
      "unknown-token:border-b-danger",
      "unknown-token:text-destructive-foreground",
      "unknown-token:bg-(--info-foreground)/20",
      "unknown-token:var(--info-foreground)",
      "unknown-token:var(--border-strong,var(--border))",
    ],
  );
});

test("accepts defined tokens and Tailwind's own values for the same prefixes", () => {
  assert.deepEqual(
    findings(`
      const el = (
        <div
          className="bg-warning-soft text-category text-faint-foreground/80 bg-status-done text-(--state-paused-fg) bg-transparent text-current border-t border-b-0 border-x-transparent border-dashed divide-y divide-border ring-inset ring-offset-2 ring-offset-surface outline-none outline-ring text-center text-pretty text-body-lg text-body/none bg-gradient-to-t from-page-canvas/60 to-transparent bg-clip-padding bg-black/40 fill-none stroke-brand decoration-dotted h-(--anchor-width) text-[var(--avatar-color)]"
        />
      );
    `),
    [],
  );
});

test("follows the stylesheets, so a new token needs no change to the check", () => {
  const tokens = definedTokens("@theme { --color-danger: red; --text-hero: 40px; } :root { --danger-foreground: #fff; }");
  assert.equal(namesUnknownToken("bg-danger", tokens), false);
  assert.equal(namesUnknownToken("text-hero", tokens), false);
  assert.equal(namesUnknownToken("var(--danger-foreground)", tokens), false);
  assert.equal(namesUnknownToken("bg-hero", tokens), true);
});

test("accepts only declared custom utilities and the ring width group", () => {
  const tokens = definedTokens("@utility text-sidebar-label { font-size: 12px; }");
  assert.equal(namesUnknownToken("text-sidebar-label", tokens), false);
  assert.equal(namesUnknownToken("text-sidebar-labl", tokens), true);
  assert.equal(namesUnknownToken("ring-w", tokens), false);
  assert.equal(namesUnknownToken("ring-undeclared", tokens), true);
});
