"use client";

import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Bot, Monitor, Search, SquarePen } from "@multica/ui/icons";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@multica/ui/components/ui/dialog";
import { Input } from "@multica/ui/components/ui/input";
import { openCreateIssueWithPreference } from "@multica/core/issues/stores";
import { useCurrentWorkspace, useWorkspacePaths } from "@multica/core/paths";
import { useIsGuest } from "@multica/core/permissions";
import { isImeComposing } from "@multica/core/utils";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { AppLink } from "../navigation";
import { featureSectionsInSpace } from "./registry";
import {
  groupFeatureEntries,
  useFeatureEntries,
  useFeatureLabel,
  type ResolvedFeatureEntry,
} from "./use-feature-entries";

/** Entries whose name, purpose or keywords (legacy names included) contain `query`. */
export function filterFeatureEntries(
  entries: readonly ResolvedFeatureEntry[],
  query: string,
): ResolvedFeatureEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...entries];
  return entries.filter(
    (item) =>
      item.name.toLowerCase().includes(q) ||
      item.purpose.toLowerCase().includes(q) ||
      // The headings the dialog shows (e.g. Integrations, Engineering & ops)
      // find every entry under them.
      item.sectionLabel.toLowerCase().includes(q) ||
      item.spaceLabel.toLowerCase().includes(q) ||
      item.keywords.some((keyword) => keyword.toLowerCase().includes(q)),
  );
}

const LINK_SELECTOR = "[data-feature-map-link]";

const ITEM_CLASS =
  "flex w-full items-start gap-2.5 rounded-menu-item px-2.5 py-1.5 text-left outline-none transition-colors duration-100 motion-reduce:transition-none hover:bg-menu-item-hover focus-visible:bg-menu-item-hover focus-visible:ring-2 focus-visible:ring-ring/50";

/**
 * "Feature map": every destination the viewer can open, grouped by space and
 * section, each with its one-line purpose, plus a three-step first-use strip.
 * Opened from Help and from the command palette.
 */
export function FeatureMapDialog({
  open,
  onOpenChange,
  onOpenChangeComplete,
  onNavigate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  /**
   * Called when a row or first-use step is chosen, before the dialog closes.
   * Lets the opener dismiss its own surface (the compact nav sheet), which
   * would otherwise stay open when only the query string changes.
   */
  onNavigate?: () => void;
}) {
  const { t } = useT("feature-map");
  // The body mounts on open and stays through the close animation, so the
  // popup does not collapse to its header while it fades out; it unmounts
  // once the close completes, which also resets the filter for the next open.
  const [bodyMounted, setBodyMounted] = useState(open);
  if (open && !bodyMounted) setBodyMounted(true);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(next) => {
        if (!next) setBodyMounted(false);
        onOpenChangeComplete?.(next);
      }}
    >
      <DialogContent
        data-testid="feature-map-dialog"
        className="flex max-h-[min(44rem,90%)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
      >
        <div className="flex shrink-0 flex-col gap-1 border-b px-4 pt-4 pb-3 pr-12">
          <DialogTitle>{t(($) => $.dialog.title)}</DialogTitle>
          <DialogDescription className="text-caption text-muted-foreground">
            {t(($) => $.dialog.description)}
          </DialogDescription>
        </div>
        {(open || bodyMounted) && (
          <FeatureMapBody
            onClose={() => {
              onNavigate?.();
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function FeatureMapBody({ onClose }: { onClose: () => void }) {
  const { t } = useT("feature-map");
  const entries = useFeatureEntries();
  const resolveLabel = useFeatureLabel();
  const guest = useIsGuest(useCurrentWorkspace()?.id);
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);

  const spaces = useMemo(
    () => groupFeatureEntries(filterFeatureEntries(entries, query), resolveLabel),
    [entries, query, resolveLabel],
  );

  const links = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>(LINK_SELECTOR) ?? []);

  // Arrow keys move between rows (and back up to the filter); Enter on a
  // non-empty filter opens the first match. Tab order works as usual.
  const onFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      links()[0]?.focus();
    } else if (event.key === "Enter" && query.trim()) {
      const first = links()[0];
      if (first) {
        event.preventDefault();
        first.click();
      }
    }
  };
  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const all = links();
    const index = all.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    event.preventDefault();
    const next = event.key === "ArrowDown" ? index + 1 : index - 1;
    if (next < 0) filterRef.current?.focus();
    else all[Math.min(next, all.length - 1)]?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-4 pt-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={filterRef}
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onFilterKeyDown}
            placeholder={t(($) => $.dialog.filter_placeholder)}
            aria-label={t(($) => $.dialog.filter_label)}
            className="h-8 pl-8"
          />
        </div>
      </div>
      <div ref={listRef} onKeyDown={onListKeyDown} className="min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-4">
        {!guest && !query.trim() && <FirstUseStrip onClose={onClose} />}
        {spaces.length === 0 ? (
          <p className="py-10 text-center text-body text-muted-foreground">
            {t(($) => $.dialog.empty, { query: query.trim() })}
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            {spaces.map((space) => (
              <section key={space.id} aria-labelledby={`feature-map-space-${space.id}`} data-space={space.id}>
                <h3 id={`feature-map-space-${space.id}`} className="mb-1 text-body font-medium">
                  {space.name}
                </h3>
                {space.sections.map((section) => (
                  <div key={section.id} data-section={section.id} className="not-first:mt-2">
                    {/* A space with a single section (Docs, Chat ...) needs no second
                        heading, nor does a section holding one entry of the same name. */}
                    {featureSectionsInSpace(space.id).length > 1 && !namesItsOnlyEntry(section) && (
                      <h4 className="px-2.5 pb-0.5 text-caption font-medium text-muted-foreground">{section.name}</h4>
                    )}
                    <ul className="flex flex-col">
                      {section.entries.map((item) => (
                        <li key={item.id}>
                          <FeatureMapRow entry={item} onClose={onClose} />
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** A section whose only entry carries the section's own name (智能体 over 智能体). */
function namesItsOnlyEntry(section: { name: string; entries: readonly ResolvedFeatureEntry[] }): boolean {
  return section.entries.length === 1 && section.entries[0]!.name === section.name;
}

function FeatureMapRow({ entry, onClose }: { entry: ResolvedFeatureEntry; onClose: () => void }) {
  const { t } = useT("feature-map");
  const Icon = entry.icon;
  return (
    <AppLink href={entry.href} data-feature-map-link="" data-feature-id={entry.id} onClick={onClose} className={ITEM_CLASS}>
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-body">{entry.name}</span>
          {entry.adminTag && (
            <span
              data-slot="admin-tag"
              className="shrink-0 rounded-full border px-1.5 text-caption leading-4 text-muted-foreground"
            >
              {t(($) => $.dialog.admin_tag)}
            </span>
          )}
        </span>
        <span className="text-caption text-muted-foreground">{entry.purpose}</span>
      </span>
    </AppLink>
  );
}

/** Connect a machine → create an agent → assign an issue, each one click away. */
function FirstUseStrip({ onClose }: { onClose: () => void }) {
  const { t } = useT("feature-map");
  const p = useWorkspacePaths();
  const stepClass = cn(ITEM_CLASS, "h-full rounded-lg border bg-surface-raised px-3 py-2");
  const body = (n: number, title: string, text: string) => (
    <span className="flex min-w-0 flex-col">
      <span className="text-body font-medium">
        <span className="mr-1.5 text-muted-foreground tabular-nums">{n}</span>
        {title}
      </span>
      <span className="text-caption text-muted-foreground">{text}</span>
    </span>
  );
  return (
    <section aria-labelledby="feature-map-first-use" data-testid="feature-map-first-use" className="mb-4">
      <h3 id="feature-map-first-use" className="mb-1.5 text-caption font-medium text-muted-foreground">
        {t(($) => $.dialog.first_use.title)}
      </h3>
      <ol className="grid gap-2 sm:grid-cols-3">
        <li>
          <AppLink href={p.runtimes()} data-feature-map-link="" onClick={onClose} className={stepClass}>
            <Monitor className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            {body(1, t(($) => $.dialog.first_use.connect_title), t(($) => $.dialog.first_use.connect_body))}
          </AppLink>
        </li>
        <li>
          <AppLink href={p.newAgent()} data-feature-map-link="" onClick={onClose} className={stepClass}>
            <Bot className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            {body(2, t(($) => $.dialog.first_use.agent_title), t(($) => $.dialog.first_use.agent_body))}
          </AppLink>
        </li>
        <li>
          <button
            type="button"
            data-feature-map-link=""
            onClick={() => {
              onClose();
              openCreateIssueWithPreference();
            }}
            className={stepClass}
          >
            <SquarePen className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            {body(3, t(($) => $.dialog.first_use.issue_title), t(($) => $.dialog.first_use.issue_body))}
          </button>
        </li>
      </ol>
    </section>
  );
}
