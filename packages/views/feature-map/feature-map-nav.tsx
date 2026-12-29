"use client";

import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { ChevronRight, Compass } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { localVoiceAPI } from "../platform/local-voice";
import {
  FEATURE_SECTIONS,
  FEATURE_SPACES,
  featureSectionsInSpace,
  type FeatureLabelRef,
  type FeatureSectionId,
  type FeatureSpace,
  type FeatureSpaceId,
} from "./registry";

export type FeatureMapScope =
  | { kind: "all" }
  | { kind: "space"; space: FeatureSpaceId }
  | { kind: "section"; space: FeatureSpaceId; section: FeatureSectionId };

export const ALL_SCOPE: FeatureMapScope = { kind: "all" };

export type FeatureMapFlyoutPlacement = "down" | "up";

const NAV_ROW =
  "group/nav relative flex items-center rounded-lg text-muted-foreground transition-colors duration-150 ease-ui-out hover:bg-surface-hover hover:text-foreground data-[open=true]:bg-surface-hover data-[open=true]:text-foreground data-[selected=true]:bg-surface-selected data-[selected=true]:text-foreground data-[selected=true]:hover:bg-surface-selected data-[selected=true]:data-[open=true]:bg-surface-selected";
const NAV_MAIN =
  "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-transparent px-2 text-left text-body focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring data-[selected=true]:font-medium";
const NAV_TEXT = "flex min-w-0 items-center gap-1.5";
const NAV_ISLAND =
  "relative hidden w-42 shrink-0 flex-col gap-px self-start overflow-visible rounded-lg border border-surface-border bg-surface p-1.5 shadow-menu sm:flex";
const NAV_CHEVRON =
  "ml-auto mr-1 inline-flex size-4 items-center justify-center opacity-0 transition-opacity duration-150 ease-ui-out group-hover/nav:opacity-100 group-focus-within/nav:opacity-100 group-data-[open=true]/nav:opacity-100 group-data-[selected=true]/nav:opacity-100 motion-reduce:transition-none";
const NAV_FLYOUT =
  "absolute top-[-7px] left-full z-10 ml-2.5 flex w-40 flex-col gap-px rounded-lg border border-floating-border bg-surface-raised p-1 shadow-menu before:absolute before:inset-y-0 before:-left-3.5 before:w-3.5 before:content-['']";
const NAV_FLYOUT_UP = "data-[placement=up]:top-auto data-[placement=up]:bottom-[-7px]";
const FLYOUT_ITEM =
  "flex h-8 items-center gap-2 rounded-md border border-transparent px-2 text-left text-body text-muted-foreground transition-colors duration-150 ease-ui-out hover:bg-surface-hover hover:text-foreground aria-[current=true]:bg-surface-selected aria-[current=true]:font-medium aria-[current=true]:text-foreground aria-[current=true]:hover:bg-surface-selected focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none";

const CLOSE_DELAY_MS = 160;

interface FlyoutState {
  openSpace: FeatureSpaceId | null;
  pinned: boolean;
  placement: FeatureMapFlyoutPlacement;
}

interface FlyoutHandlers {
  onOpenFlyout: (
    space: FeatureSpaceId,
    options: { pinned: boolean; focusFirst?: boolean },
  ) => void;
  onCloseFlyout: (options?: { focusParent?: boolean }) => void;
}

function sectionName(section: { id: FeatureSectionId }, resolveLabel: (ref: FeatureLabelRef) => string) {
  const def = FEATURE_SECTIONS.find((item) => item.id === section.id);
  return def ? resolveLabel(def.label) : "";
}

/** Desktop category island: "All" plus the spaces, with section flyouts. */
export function FeatureMapNav({
  scope,
  resolveLabel,
  flyout,
  navRef,
  onSelectAll,
  onSelectSpace,
  onSelectSection,
  onOpenFlyout,
  onCloseFlyout,
}: {
  scope: FeatureMapScope;
  resolveLabel: (ref: FeatureLabelRef) => string;
  flyout: FlyoutState;
  navRef: RefObject<HTMLElement | null>;
} & FlyoutHandlers & {
    onSelectAll: () => void;
    onSelectSpace: (space: FeatureSpaceId, expandable: boolean) => void;
    onSelectSection: (space: FeatureSpaceId, section: FeatureSectionId) => void;
  }) {
  const { t } = useT("feature-map");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };
  useEffect(() => clearTimer, []);

  const allSelected = scope.kind === "all";

  const hoverEnter = (space: FeatureSpaceId) => {
    clearTimer();
    if (flyout.openSpace !== space || !flyout.pinned) {
      onOpenFlyout(space, { pinned: false });
    }
  };
  const hoverLeave = (space: FeatureSpaceId) => {
    if (flyout.openSpace !== space || flyout.pinned) return;
    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      onCloseFlyout();
    }, CLOSE_DELAY_MS);
  };

  const onFlyoutKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
    items: HTMLButtonElement[],
  ) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(index + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(index - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === "ArrowLeft" || event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCloseFlyout({ focusParent: true });
    }
  };

  const renderSpace = (space: FeatureSpace) => {
    const name = resolveLabel(space.label);
    const sections = featureSectionsInSpace(space.id).filter(
      (section) => section.id !== "settings_device" || localVoiceAPI() !== undefined,
    );
    const expandable = sections.length > 1;
    const selected = scope.kind !== "all" && scope.space === space.id;
    const currentSection = scope.kind === "section" && scope.space === space.id ? scope.section : null;
    const currentSectionName = currentSection
      ? sectionName({ id: currentSection }, resolveLabel)
      : "";
    const open = expandable && flyout.openSpace === space.id;
    const Icon = space.icon;
    const flyoutId = `nav-flyout-${space.id}`;

    return (
      <div
        key={space.id}
        data-nav-space={space.id}
        data-selected={selected}
        data-open={expandable ? open : undefined}
        className={NAV_ROW}
        onMouseEnter={expandable ? () => hoverEnter(space.id) : undefined}
        onMouseLeave={expandable ? () => hoverLeave(space.id) : undefined}
      >
        <button
          type="button"
          data-nav-main=""
          className={NAV_MAIN}
          data-selected={selected}
          aria-current={selected ? "true" : undefined}
          aria-haspopup={expandable ? "true" : undefined}
          aria-expanded={expandable ? open : undefined}
          aria-controls={expandable ? flyoutId : undefined}
          onClick={() => onSelectSpace(space.id, expandable)}
          onKeyDown={(event) => {
            if (expandable && event.key === "ArrowRight") {
              event.preventDefault();
              onOpenFlyout(space.id, { pinned: true, focusFirst: true });
            }
          }}
        >
          <Icon className="size-4 shrink-0" aria-hidden="true" />
          <span className={NAV_TEXT}>
            <span className="truncate">{name}</span>
            {currentSectionName && (
              <span className="shrink-0 text-caption text-muted-foreground">· {currentSectionName}</span>
            )}
          </span>
        </button>
        {expandable && (
          <>
            <span className={NAV_CHEVRON} aria-hidden="true">
              <ChevronRight className="size-4" />
            </span>
            <div
              id={flyoutId}
              role="group"
              aria-label={t(($) => $.dialog.sections, { name })}
              hidden={!open}
              data-placement={open ? flyout.placement : undefined}
              className={cn(NAV_FLYOUT, NAV_FLYOUT_UP)}
            >
              {sections.map((section, index) => {
                const label = resolveLabel(section.label);
                const sectionSelected =
                  scope.kind === "section" && scope.section === section.id;
                return (
                  <button
                    key={section.id}
                    type="button"
                    data-nav-section={section.id}
                    className={FLYOUT_ITEM}
                    aria-current={sectionSelected ? "true" : undefined}
                    onClick={() => onSelectSection(space.id, section.id)}
                    onKeyDown={(event) => {
                      const items = Array.from(
                        event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                          "[data-nav-section]",
                        ) ?? [],
                      );
                      if (items.length) onFlyoutKeyDown(event, index, items);
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-1 shrink-0 rounded-full bg-current",
                        sectionSelected ? "opacity-100" : "opacity-55",
                      )}
                    />
                    <span className="truncate">{label}</span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <nav
      ref={navRef}
      aria-label={t(($) => $.dialog.categories)}
      className={NAV_ISLAND}
    >
      <div data-selected={allSelected} className={NAV_ROW}>
        <button
          type="button"
          data-nav-main=""
          data-nav-all=""
          className={NAV_MAIN}
          data-selected={allSelected}
          aria-current={allSelected ? "true" : undefined}
          onClick={onSelectAll}
        >
          <Compass className="size-4 shrink-0" aria-hidden="true" />
          <span className={NAV_TEXT}>
            <span className="truncate">{t(($) => $.dialog.all)}</span>
          </span>
        </button>
      </div>
      {FEATURE_SPACES.map(renderSpace)}
    </nav>
  );
}

/** Narrow-screen category tabs: space level only, no counts. */
export function FeatureMapTabs({
  scope,
  resolveLabel,
  onSelect,
}: {
  scope: FeatureMapScope;
  resolveLabel: (ref: FeatureLabelRef) => string;
  onSelect: (space: FeatureSpaceId | null) => void;
}) {
  const { t } = useT("feature-map");
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const items: Array<{ id: FeatureSpaceId | null; name: string; icon: FeatureSpace["icon"] }> = [
    { id: null, name: t(($) => $.dialog.all), icon: Compass },
    ...FEATURE_SPACES.map((space) => ({
      id: space.id as FeatureSpaceId | null,
      name: resolveLabel(space.label),
      icon: space.icon,
    })),
  ];
  const activeSpace = scope.kind === "all" ? null : scope.space;
  const selectedIndex = Math.max(
    0,
    items.findIndex((item) => item.id === activeSpace),
  );

  useEffect(() => {
    const el = tabRefs.current[selectedIndex];
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selectedIndex]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = tabRefs.current.indexOf(event.target as HTMLButtonElement);
    const index = current >= 0 ? current : selectedIndex;
    let next = -1;
    if (event.key === "ArrowRight") next = (index + 1) % items.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    if (next < 0) return;
    event.preventDefault();
    const item = items[next]!;
    onSelect(item.id);
    tabRefs.current[next]?.focus();
    tabRefs.current[next]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  };

  return (
    <div
      role="tablist"
      aria-label={t(($) => $.dialog.categories)}
      onKeyDown={onKeyDown}
      className="no-scrollbar mx-3 mt-2 flex shrink-0 scroll-px-2 items-center gap-1 overflow-x-auto rounded-dialog border border-floating-border bg-surface-raised px-2 py-1.5 shadow-surface after:w-2 after:shrink-0 after:content-[''] sm:hidden"
    >
      {items.map((item, index) => {
        const selected = index === selectedIndex;
        const Icon = item.icon;
        return (
          <button
            key={item.id ?? "all"}
            ref={(node) => {
              tabRefs.current[index] = node;
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls="feature-map-list"
            data-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(item.id)}
            className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-transparent px-3 text-body whitespace-nowrap text-muted-foreground transition-colors duration-150 ease-ui-out hover:bg-surface-hover hover:text-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring data-[selected=true]:bg-surface-selected data-[selected=true]:font-medium data-[selected=true]:text-foreground data-[selected=true]:hover:bg-surface-selected motion-reduce:transition-none"
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            <span>{item.name}</span>
          </button>
        );
      })}
    </div>
  );
}
