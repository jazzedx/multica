"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CompositionEvent,
  type KeyboardEvent,
} from "react";
import { Search, X } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Input } from "@multica/ui/components/ui/input";
import { configStore, useConfigStore } from "@multica/core/config";
import { createShortcutChord } from "@multica/core/shortcuts";
import { useCurrentWorkspace } from "@multica/core/paths";
import { useIsGuest } from "@multica/core/permissions";
import { isImeComposing } from "@multica/core/utils";
import { ShortcutKeycaps } from "../common/shortcut-keycaps";
import { useDialogReturnFocus } from "../common/use-dialog-return-focus";
import { useT } from "../i18n";
import {
  ALL_SCOPE,
  FeatureMapNav,
  FeatureMapTabs,
  type FeatureMapFlyoutPlacement,
  type FeatureMapScope,
} from "./feature-map-nav";
import { FeatureMapOnboarding } from "./feature-map-onboarding";
import { FeatureMapRow } from "./feature-map-row";
import {
  FeatureMapEmptyCategory,
  FeatureMapLoadError,
  FeatureMapLoading,
  FeatureMapNoResults,
} from "./feature-map-states";
import {
  featureSectionsInSpace,
  type FeatureSectionId,
  type FeatureSpaceId,
} from "./registry";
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

const SEARCH_DEBOUNCE_MS = 150;

const KEY_UP = createShortcutChord("Up");
const KEY_DOWN = createShortcutChord("Down");
const KEY_ENTER = createShortcutChord("Enter");
const KEY_ESCAPE = createShortcutChord("Escape");

/**
 * "Feature map": every destination the viewer can open, grouped by space and
 * section, each with its one-line purpose, a category island with section
 * flyouts, and a collapsible three-step first-use card.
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

  const navigatedRef = useRef(false);
  const prevOpenRef = useRef(false);
  if (open && !prevOpenRef.current) navigatedRef.current = false;
  prevOpenRef.current = open;
  // Navigating away closes the dialog for a route change; returning focus to
  // the old trigger would land on a page that is no longer there.
  const finalFocus = useDialogReturnFocus(open, { suppress: () => navigatedRef.current });

  const navigateAway = () => {
    navigatedRef.current = true;
    onNavigate?.();
    onOpenChange(false);
  };

  const description = t(($) => $.dialog.description);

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
        showCloseButton={false}
        finalFocus={finalFocus}
        className="flex h-[min(44rem,calc(100%-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
      >
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="relative flex shrink-0 flex-col gap-0.5 border-b border-border px-5 pt-4 pb-3 pr-14">
            <DialogTitle className="leading-6">{t(($) => $.dialog.title)}</DialogTitle>
            <DialogDescription
              className="truncate text-body text-muted-foreground"
              title={description}
            >
              {description}
            </DialogDescription>
            <DialogClose
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute top-3 right-3"
                  aria-label={t(($) => $.dialog.close)}
                />
              }
            >
              <X className="size-4" aria-hidden="true" />
            </DialogClose>
          </div>
          {(open || bodyMounted) && <FeatureMapBody onNavigate={navigateAway} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FeatureMapBody({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useT("feature-map");
  const entries = useFeatureEntries();
  const resolveLabel = useFeatureLabel();
  const guest = useIsGuest(useCurrentWorkspace()?.id);
  const configStatus = useConfigStore((state) => state.configStatus);
  const loading = configStatus === "loading";
  const error = configStatus === "error";

  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [scope, setScope] = useState<FeatureMapScope>(ALL_SCOPE);
  const [guideOpen, setGuideOpen] = useState(true);
  const [openSpace, setOpenSpace] = useState<FeatureSpaceId | null>(null);
  const [pinned, setPinned] = useState(false);
  const [placement, setPlacement] = useState<FeatureMapFlyoutPlacement>("down");
  const [rovingId, setRovingId] = useState<string | null>(null);
  const [liveMessage, setLiveMessage] = useState("");
  const [unavailableNotice, setUnavailableNotice] = useState("");

  const filterRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const composingRef = useRef(false);
  const queryRef = useRef(query);
  queryRef.current = query;
  const appliedRef = useRef(appliedQuery);
  appliedRef.current = appliedQuery;
  const openSpaceRef = useRef<FeatureSpaceId | null>(openSpace);
  openSpaceRef.current = openSpace;
  const pendingActionRef = useRef<"focus-first" | "open-first" | null>(null);
  const pendingFlyoutFocusRef = useRef<FeatureSpaceId | null>(null);
  const retryingRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);
  useEffect(() => clearTimer, [clearTimer]);

  const scrollListToTop = () => {
    if (listRef.current) listRef.current.scrollTop = 0;
  };

  const closeFlyout = useCallback((options?: { focusParent?: boolean }) => {
    const space = openSpaceRef.current;
    setOpenSpace(null);
    setPinned(false);
    setPlacement("down");
    if (options?.focusParent && space) {
      navRef.current
        ?.querySelector<HTMLElement>(`[data-nav-space="${space}"] [data-nav-main]`)
        ?.focus();
    }
  }, []);

  const openFlyout = (space: FeatureSpaceId, options: { pinned: boolean; focusFirst?: boolean }) => {
    setOpenSpace(space);
    setPinned(options.pinned);
    if (options.focusFirst) pendingFlyoutFocusRef.current = space;
  };

  const applyQuery = useCallback(
    (value: string) => {
      clearTimer();
      setAppliedQuery(value);
      if (value.trim() !== "") {
        setScope(ALL_SCOPE);
        setOpenSpace(null);
        setPinned(false);
        setPlacement("down");
      }
      setRovingId(null);
      scrollListToTop();
    },
    [clearTimer],
  );

  const scheduleQuery = (value: string) => {
    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      applyQuery(value);
    }, SEARCH_DEBOUNCE_MS);
  };

  /** Commit a pending debounce now; returns whether the applied query changed. */
  const flushQuery = (): boolean => {
    if (timerRef.current === null) return false;
    clearTimer();
    const value = queryRef.current;
    if (value === appliedRef.current) return false;
    applyQuery(value);
    return true;
  };

  const clearQuery = (refocus = true) => {
    clearTimer();
    setQuery("");
    setAppliedQuery("");
    setScope(ALL_SCOPE);
    setRovingId(null);
    setOpenSpace(null);
    setPinned(false);
    setPlacement("down");
    scrollListToTop();
    if (refocus) filterRef.current?.focus();
  };

  const selectScope = (next: FeatureMapScope) => {
    clearTimer();
    setQuery("");
    setAppliedQuery("");
    setScope(next);
    setRovingId(null);
    setOpenSpace(null);
    setPinned(false);
    setPlacement("down");
    scrollListToTop();
  };

  const handleSelectAll = () => {
    selectScope(ALL_SCOPE);
    navRef.current?.querySelector<HTMLElement>("[data-nav-all]")?.focus();
  };

  const handleSelectSpace = (space: FeatureSpaceId, expandable: boolean) => {
    selectScope({ kind: "space", space });
    if (expandable) openFlyout(space, { pinned: true });
  };

  const handleSelectSection = (space: FeatureSpaceId, section: FeatureSectionId) => {
    selectScope({ kind: "section", space, section });
    navRef.current
      ?.querySelector<HTMLElement>(`[data-nav-space="${space}"] [data-nav-main]`)
      ?.focus();
  };

  const handleSelectTab = (space: FeatureSpaceId | null) => {
    selectScope(space === null ? ALL_SCOPE : { kind: "space", space });
  };

  const handleQueryChange = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    setQuery(value);
    if (composingRef.current) return;
    scheduleQuery(value);
  };

  const handleCompositionStart = () => {
    composingRef.current = true;
    clearTimer();
  };

  const handleCompositionEnd = (event: CompositionEvent<HTMLInputElement>) => {
    composingRef.current = false;
    const value = event.currentTarget.value;
    setQuery(value);
    scheduleQuery(value);
  };

  const retry = () => {
    retryingRef.current = true;
    configStore.getState().setConfigStatus("loading");
    window.dispatchEvent(new Event("online"));
  };

  useEffect(() => {
    if (configStatus === "loading" || !retryingRef.current) return;
    retryingRef.current = false;
    if (configStatus === "ready") filterRef.current?.focus();
  }, [configStatus]);

  const searching = appliedQuery.trim() !== "";

  const scopedEntries = useMemo(() => {
    if (searching) return filterFeatureEntries(entries, appliedQuery);
    if (scope.kind === "all") return entries;
    if (scope.kind === "space") return entries.filter((item) => item.space === scope.space);
    return entries.filter((item) => item.section === scope.section);
  }, [entries, appliedQuery, searching, scope]);

  const spaces = useMemo(
    () => groupFeatureEntries(scopedEntries, resolveLabel),
    [scopedEntries, resolveLabel],
  );
  const rows = useMemo(
    () => spaces.flatMap((space) => space.sections.flatMap((section) => section.entries)),
    [spaces],
  );
  const total = rows.length;
  const emptyCategory = !loading && !error && !searching && scope.kind !== "all" && total === 0;
  const effectiveRovingId = rows.some((item) => item.id === rovingId)
    ? rovingId
    : (rows[0]?.id ?? null);

  useEffect(() => {
    if (loading) setLiveMessage(t(($) => $.dialog.loading));
    else if (error) setLiveMessage(t(($) => $.dialog.load_error.title));
    else if (searching) {
      setLiveMessage(
        total === 0
          ? t(($) => $.dialog.no_results.title)
          : t(($) => $.dialog.search_summary, { count: total }),
      );
    } else if (emptyCategory) setLiveMessage(t(($) => $.dialog.empty_category.title));
    else setLiveMessage("");
  }, [loading, error, searching, total, emptyCategory, t]);

  // Measure the open flyout against the content area; flip it up when its
  // bottom would cross the area's lower edge.
  useLayoutEffect(() => {
    if (!openSpace) return;
    const flyoutEl = navRef.current?.querySelector<HTMLElement>(`#nav-flyout-${openSpace}`);
    const contentEl = contentRef.current;
    if (!flyoutEl || !contentEl) return;
    const flyoutRect = flyoutEl.getBoundingClientRect();
    const contentRect = contentEl.getBoundingClientRect();
    const next: FeatureMapFlyoutPlacement =
      flyoutRect.height > 0 && flyoutRect.bottom > contentRect.bottom - 4 ? "up" : "down";
    setPlacement((current) => (current === next ? current : next));
  }, [openSpace]);

  useEffect(() => {
    if (!openSpace || pendingFlyoutFocusRef.current !== openSpace) return;
    pendingFlyoutFocusRef.current = null;
    navRef.current
      ?.querySelector<HTMLElement>(`#nav-flyout-${openSpace} [data-nav-section]`)
      ?.focus();
  }, [openSpace]);

  useEffect(() => {
    if (!openSpace || !pinned) return;
    const onPointerDown = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && target.closest(`[data-nav-space="${openSpace}"]`)) return;
      closeFlyout();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [openSpace, pinned, closeFlyout]);

  const rowElements = () =>
    Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-feature-id]") ?? []);

  const focusRow = (el: HTMLElement | undefined) => {
    if (!el) return;
    setRovingId(el.dataset.featureId ?? null);
    el.focus();
    el.scrollIntoView?.({ block: "nearest" });
  };

  const activateRow = (el: HTMLElement) => {
    el.click();
  };

  useEffect(() => {
    const action = pendingActionRef.current;
    if (!action) return;
    pendingActionRef.current = null;
    const first = listRef.current?.querySelector<HTMLElement>("[data-feature-id]");
    if (!first) return;
    if (action === "focus-first") focusRow(first);
    else activateRow(first);
    // Only runs after a flushed query/scope update; helpers read the DOM.
  }, [appliedQuery, loading, error, scope]);

  const onFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const changed = flushQuery();
      if (loading) return;
      if (changed) pendingActionRef.current = "focus-first";
      else focusRow(rowElements()[0]);
    } else if (event.key === "Enter") {
      if (error) {
        event.preventDefault();
        retry();
        return;
      }
      if (queryRef.current.trim() === "") return;
      event.preventDefault();
      const changed = flushQuery();
      if (loading) return;
      if (changed) pendingActionRef.current = "open-first";
      else {
        const first = rowElements()[0];
        if (first) activateRow(first);
      }
    }
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>("[data-feature-id]");
    if (!row) return;
    const all = rowElements();
    const index = all.indexOf(row);
    if (index < 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusRow(all[Math.min(index + 1, all.length - 1)]);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (index <= 0) filterRef.current?.focus();
      else focusRow(all[index - 1]);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusRow(all[0]);
    } else if (event.key === "End") {
      event.preventDefault();
      focusRow(all[all.length - 1]);
    }
  };

  const onDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
    if (isImeComposing(event)) return;
    if (openSpace && (pinned || navRef.current?.contains(document.activeElement))) {
      event.preventDefault();
      event.stopPropagation();
      closeFlyout({ focusParent: true });
    }
  };

  const handleUnavailable = (_entry: ResolvedFeatureEntry, reason: string) => {
    setUnavailableNotice(t(($) => $.dialog.unavailable_toast, { reason }));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onDialogKeyDown}>
      {!guest && !searching && (
        <FeatureMapOnboarding
          open={guideOpen}
          onToggle={() => setGuideOpen((value) => !value)}
          onNavigate={onNavigate}
        />
      )}
      <div className="shrink-0 border-b border-border px-5 py-3">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            ref={filterRef}
            autoFocus
            value={query}
            onChange={handleQueryChange}
            onCompositionStart={handleCompositionStart}
            onCompositionEnd={handleCompositionEnd}
            onKeyDown={onFilterKeyDown}
            placeholder={t(($) => $.dialog.filter_placeholder)}
            aria-label={t(($) => $.dialog.filter_label)}
            aria-controls="feature-map-list"
            className="h-8 pr-8 pl-8 text-body focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring"
          />
          {query !== "" && (
            <button
              type="button"
              onClick={() => clearQuery(true)}
              aria-label={t(($) => $.dialog.clear_search)}
              className="absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center rounded-md border border-transparent text-muted-foreground transition-colors duration-150 ease-ui-out hover:bg-surface-hover hover:text-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col bg-page-canvas">
        <FeatureMapTabs scope={scope} resolveLabel={resolveLabel} onSelect={handleSelectTab} />
        <div ref={contentRef} data-testid="feature-map-content" className="flex min-h-0 flex-1 gap-2 p-3 pb-0">
          <FeatureMapNav
            scope={scope}
            resolveLabel={resolveLabel}
            flyout={{ openSpace, pinned, placement }}
            navRef={navRef}
            onSelectAll={handleSelectAll}
            onSelectSpace={handleSelectSpace}
            onSelectSection={handleSelectSection}
            onOpenFlyout={openFlyout}
            onCloseFlyout={closeFlyout}
          />
          <div
            ref={listRef}
            id="feature-map-list"
            role="region"
            aria-label={t(($) => $.dialog.entries)}
            onKeyDown={onListKeyDown}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-0.5 pt-0.5 pb-3"
          >
            {loading ? (
              <FeatureMapLoading />
            ) : error ? (
              <FeatureMapLoadError onRetry={retry} />
            ) : emptyCategory ? (
              <FeatureMapEmptyCategory onShowAll={handleSelectAll} />
            ) : searching && total === 0 ? (
              <FeatureMapNoResults query={appliedQuery.trim()} onClear={() => clearQuery(true)} />
            ) : (
              <>
                {searching && (
                  <p
                    aria-hidden="true"
                    className="px-3 pt-2 pb-0.5 text-caption text-muted-foreground"
                  >
                    {t(($) => $.dialog.search_summary, { count: total })}
                  </p>
                )}
                {spaces.map((space) => (
                  <section
                    key={space.id}
                    data-space={space.id}
                    aria-labelledby={`feature-map-space-${space.id}`}
                    className="not-first:mt-6"
                  >
                    <div className="px-3 pt-2 pb-1">
                      <h3
                        id={`feature-map-space-${space.id}`}
                        className="text-body font-medium text-foreground"
                      >
                        {space.name}
                      </h3>
                    </div>
                    {space.sections.map((section) => (
                      <div key={section.id} data-section={section.id}>
                        {featureSectionsInSpace(space.id).length > 1 &&
                          !namesItsOnlyEntry(section) && (
                            <h4 className="px-3 pt-1.5 pb-0.5 text-caption font-medium text-muted-foreground">
                              {section.name}
                            </h4>
                          )}
                        <ul className="flex flex-col">
                          {section.entries.map((item) => (
                            <li key={item.id}>
                              <FeatureMapRow
                                entry={item}
                                tabIndex={item.id === effectiveRovingId ? 0 : -1}
                                onNavigate={onNavigate}
                                onFocus={() => setRovingId(item.id)}
                                onUnavailable={handleUnavailable}
                              />
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </section>
                ))}
              </>
            )}
          </div>
        </div>
      </div>
      <footer className="hidden shrink-0 items-center gap-2 border-t border-border px-5 py-2 text-caption text-muted-foreground sm:flex">
        <span className="inline-flex items-center gap-1">
          <span className="inline-flex gap-0.5">
            <ShortcutKeycaps shortcut={KEY_UP} decorative />
            <ShortcutKeycaps shortcut={KEY_DOWN} decorative />
          </span>
          <span>{t(($) => $.dialog.footer.select)}</span>
        </span>
        <span aria-hidden="true" className="text-faint-foreground">
          ·
        </span>
        <span className="inline-flex items-center gap-1">
          <ShortcutKeycaps shortcut={KEY_ENTER} decorative />
          <span>{t(($) => $.dialog.footer.go)}</span>
        </span>
        <span aria-hidden="true" className="text-faint-foreground">
          ·
        </span>
        <span className="inline-flex items-center gap-1">
          <ShortcutKeycaps shortcut={KEY_ESCAPE} decorative />
          <span>{t(($) => $.dialog.footer.close)}</span>
        </span>
      </footer>
      <div className="sr-only" role="status" aria-live="polite">
        {liveMessage}
      </div>
      <div className="sr-only" role="status">
        {unavailableNotice}
      </div>
    </div>
  );
}

/** A section whose only entry carries the section's own name (智能体 over 智能体). */
function namesItsOnlyEntry(section: {
  name: string;
  entries: readonly ResolvedFeatureEntry[];
}): boolean {
  return section.entries.length === 1 && section.entries[0]!.name === section.name;
}
