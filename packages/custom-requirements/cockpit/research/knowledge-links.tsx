"use client";

import { Fragment, type ReactNode } from "react";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import { parseWikiLinks, resolveWikiLink, type PageRef } from "./knowledge-model";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/**
 * Renders text with `[[page]]` wiki links as buttons. Unresolved links stay
 * visible with `data-unresolved="true"` and ask the parent for a create hint;
 * nothing is rendered through `dangerouslySetInnerHTML`.
 */
export function KnowledgeLinksText({
  text,
  pages,
  onSelectPage,
  onCreateHint,
  className,
}: {
  text: string;
  pages: readonly PageRef[];
  onSelectPage: (entryId: string) => void;
  onCreateHint?: (title: string) => void;
  className?: string;
}) {
  const links = parseWikiLinks(text);
  if (links.length === 0) return <span className={className}>{text}</span>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  links.forEach((link, index) => {
    if (link.index > cursor) parts.push(<Fragment key={`text-${index}`}>{text.slice(cursor, link.index)}</Fragment>);
    const target = resolveWikiLink(link, pages);
    if (target) {
      parts.push(
        <button
          key={`link-${index}`}
          type="button"
          data-wiki-link={target.id}
          onClick={() => onSelectPage(target.id)}
          className={cn("inline rounded-sm font-medium text-primary underline underline-offset-2", focusRing)}
        >
          {link.title}
        </button>,
      );
    } else {
      parts.push(
        <button
          key={`link-${index}`}
          type="button"
          data-unresolved="true"
          title={RESEARCH_COPY.knowledge.linksUnresolved}
          onClick={() => onCreateHint?.(link.title)}
          className={cn(
            "inline rounded-sm border border-dashed border-surface-border px-1 text-muted-foreground",
            focusRing,
          )}
        >
          {link.title}
          <span className="ml-1 text-caption">{RESEARCH_COPY.knowledge.linksUnresolved}</span>
        </button>,
      );
    }
    cursor = link.index + link.raw.length;
  });
  if (cursor < text.length) parts.push(<Fragment key="text-tail">{text.slice(cursor)}</Fragment>);
  return <span className={className}>{parts}</span>;
}
