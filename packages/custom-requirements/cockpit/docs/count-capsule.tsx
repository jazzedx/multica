"use client";

import type { ReactNode } from "react";
import { Info } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { cn } from "@multica/ui/lib/utils";
import { DOCS_COPY } from "./copy";

/**
 * MULT-254 shared count capsule for the docs workbench:
 * one accessible trigger per number (title / aria-label / data-count-hint)
 * plus a Tooltip body that spells out the denominator, source and scope.
 */

export type CountScope = "requirement" | "extra" | "project" | "workshop_basis";

export interface CountCapsuleProps {
  /** Keeps existing test selectors: context -> data-context-capsule; workshop -> data-workshop-capsule. */
  capsuleAttr: "context" | "workshop";
  capsuleKey: string;
  scope: CountScope;
  label: string;
  value: string | number;
  hint: string;
  modeBadge?: string | null;
  materialMode?: "default_all" | "manual";
  onClick?: () => void;
  tone?: "default" | "muted" | "active";
  children?: ReactNode;
}

export function CountCapsule({
  capsuleAttr,
  capsuleKey,
  scope,
  label,
  value,
  hint,
  modeBadge,
  materialMode,
  onClick,
  tone = "default",
  children,
}: CountCapsuleProps) {
  const interactive = Boolean(onClick);
  const className = cn(
    "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-caption",
    tone === "active"
      ? "border-primary/40 bg-primary/5 text-foreground"
      : "bg-background text-muted-foreground",
    interactive &&
      "transition-colors duration-150 hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
  );
  const ariaLabel = `${label ? `${label} ` : ""}${value}${modeBadge ? `（${modeBadge}）` : ""}。${hint}`;
  const capsuleData =
    capsuleAttr === "context"
      ? { "data-context-capsule": capsuleKey }
      : { "data-workshop-capsule": capsuleKey };
  const modeData =
    capsuleAttr === "workshop" && materialMode
      ? { "data-workshop-material-mode": materialMode }
      : {};
  const sharedProps = {
    "data-count-scope": scope,
    "data-count-hint": hint,
    "aria-label": ariaLabel,
    ...capsuleData,
    ...modeData,
  };

  const content = (
    <>
      <span className="tabular-nums">{label ? `${label} ${value}` : `${value}`}</span>
      {modeBadge ? (
        <Badge variant="outline" className="shrink-0" data-count-mode-badge>
          {modeBadge}
        </Badge>
      ) : null}
      {children}
      {interactive ? <Info className="size-3 opacity-60" aria-hidden="true" /> : null}
    </>
  );

  const trigger = interactive ? (
    <button type="button" onClick={onClick} className={className} {...sharedProps}>
      {content}
    </button>
  ) : (
    <span className={className} {...sharedProps}>
      {content}
    </span>
  );

  return (
    <Tooltip>
      <TooltipTrigger render={trigger} />
      <TooltipContent
        data-count-tooltip={capsuleKey}
        className="max-w-sm whitespace-normal text-left leading-snug"
      >
        {hint}
      </TooltipContent>
    </Tooltip>
  );
}

export function CountGlossary({
  scope,
}: {
  scope: "studio" | "workshop" | "both";
}): ReactNode {
  const glossary = DOCS_COPY.countGlossary;
  return (
    <details
      data-count-glossary={scope}
      className="basis-full rounded-lg border bg-background px-2.5 py-1.5 text-caption text-muted-foreground"
    >
      <summary className="cursor-pointer select-none text-primary">{glossary.summary}</summary>
      <div className="mt-2 grid gap-2" data-count-glossary-body>
        <div className="grid gap-1">
          <p className="font-medium text-foreground">{glossary.termsTitle}</p>
          <ul className="grid gap-1">
            {glossary.terms.map((item) => (
              <li key={item.term}>
                <span className="font-medium text-foreground">{item.term}</span>
                {"："}
                {item.definition}
                {"；"}
                {item.status}
              </li>
            ))}
          </ul>
        </div>
        <div className="grid gap-1">
          <p className="font-medium text-foreground">{glossary.scopesTitle}</p>
          <ul className="grid gap-1">
            {glossary.scopes.map((item) => (
              <li key={item.scope}>
                <span className="font-medium text-foreground">{item.scope}</span>
                {"："}
                {item.source}
                {"；"}
                {item.counting}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </details>
  );
}
