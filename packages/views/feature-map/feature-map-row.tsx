"use client";

import { ArrowRight, Lock } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { AppLink } from "../navigation";
import type { ResolvedFeatureEntry } from "./use-feature-entries";

const ROW_CLASS =
  "group/row flex w-full items-start gap-3 rounded-menu-item border border-transparent p-3 text-left outline-none transition-colors duration-150 ease-ui-out motion-reduce:transition-none hover:bg-surface-hover focus-visible:border-ring focus-visible:bg-surface-selected focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring";
const ROW_DISABLED_CLASS =
  "group/row flex w-full cursor-not-allowed items-start gap-3 rounded-menu-item border border-transparent p-3 text-left outline-none transition-colors duration-150 ease-ui-out motion-reduce:transition-none focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring";
const ICON_CLASS =
  "mt-0.5 size-4 shrink-0 text-muted-foreground transition-colors group-hover/row:text-foreground group-focus-visible/row:text-foreground";
const ICON_DISABLED_CLASS = "mt-0.5 size-4 shrink-0 text-muted-foreground";
const TITLE_CLASS = "truncate text-body font-medium text-foreground";
const TITLE_DISABLED_CLASS = "truncate text-body font-medium text-muted-foreground";
const PURPOSE_CLASS = "line-clamp-2 text-caption text-muted-foreground";
const TRAIL_CLASS =
  "size-4 shrink-0 self-center text-muted-foreground opacity-0 transition-opacity duration-150 ease-ui-out group-hover/row:opacity-100 group-focus-visible/row:opacity-100 motion-reduce:transition-none";

/**
 * One feature entry. Available entries are links; entries the registry marks
 * unavailable render as a focusable `aria-disabled` button that explains why
 * instead of navigating.
 */
export function FeatureMapRow({
  entry,
  tabIndex,
  onNavigate,
  onFocus,
  onUnavailable,
}: {
  entry: ResolvedFeatureEntry;
  tabIndex: number;
  onNavigate: () => void;
  onFocus: () => void;
  onUnavailable: (entry: ResolvedFeatureEntry, reason: string) => void;
}) {
  const { t } = useT("feature-map");
  const Icon = entry.icon;
  const reason = entry.unavailableReason;

  const head = (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className={reason ? TITLE_DISABLED_CLASS : TITLE_CLASS}>{entry.name}</span>
      {entry.adminTag && (
        <span
          data-slot="admin-tag"
          className="shrink-0 rounded-full border border-border px-1.5 text-caption leading-4 text-muted-foreground"
        >
          {t(($) => $.dialog.admin_tag)}
        </span>
      )}
    </span>
  );

  if (reason) {
    const reasonId = `fm-reason-${entry.id}`;
    return (
      <button
        type="button"
        data-feature-id={entry.id}
        aria-disabled="true"
        aria-describedby={reasonId}
        tabIndex={tabIndex}
        onFocus={onFocus}
        onClick={() => onUnavailable(entry, reason)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onUnavailable(entry, reason);
          }
        }}
        className={ROW_DISABLED_CLASS}
      >
        <Icon className={ICON_DISABLED_CLASS} aria-hidden="true" />
        <span className="flex min-w-0 flex-1 flex-col">
          {head}
          <span className={PURPOSE_CLASS}>{entry.purpose}</span>
          <span
            id={reasonId}
            className="mt-0.5 flex items-center gap-1 text-caption text-muted-foreground"
          >
            <Lock className="size-3 shrink-0" aria-hidden="true" />
            <span>{reason}</span>
          </span>
        </span>
        <Lock className="size-4 shrink-0 self-center text-muted-foreground" aria-hidden="true" />
      </button>
    );
  }

  return (
    <AppLink
      href={entry.href}
      data-feature-id={entry.id}
      tabIndex={tabIndex}
      onFocus={onFocus}
      onClick={onNavigate}
      className={ROW_CLASS}
    >
      <Icon className={ICON_CLASS} aria-hidden="true" />
      <span className="flex min-w-0 flex-1 flex-col">
        {head}
        <span className={cn(PURPOSE_CLASS)}>{entry.purpose}</span>
      </span>
      <ArrowRight className={TRAIL_CLASS} aria-hidden="true" />
    </AppLink>
  );
}
