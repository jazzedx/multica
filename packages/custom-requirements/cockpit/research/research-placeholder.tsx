import type { ReactNode } from "react";
import { Button } from "@multica/ui/components/ui/button";

/**
 * Zone-level empty state: a short title, one line of guidance and a primary
 * action that leads to the zone where the content is created.
 */
export function ResearchZoneEmpty({
  title,
  hint,
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
  children,
}: {
  title: string;
  hint: string;
  actionLabel?: string;
  onAction?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  children?: ReactNode;
}) {
  return (
    <div
      data-zone-empty
      className="grid min-h-40 min-w-0 place-items-center rounded-xl border border-dashed border-surface-border p-6 text-center"
    >
      <div className="grid max-w-md min-w-0 justify-items-center gap-2">
        <p className="text-title-sm font-semibold text-foreground">{title}</p>
        <p className="text-caption text-muted-foreground">{hint}</p>
        {actionLabel && onAction ? (
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <Button type="button" size="sm" onClick={onAction}>
              {actionLabel}
            </Button>
            {secondaryLabel && onSecondary ? (
              <Button type="button" size="sm" variant="outline" onClick={onSecondary}>
                {secondaryLabel}
              </Button>
            ) : null}
          </div>
        ) : null}
        {children}
      </div>
    </div>
  );
}

/**
 * Placeholder for zones whose data pipeline lands in a later task. It states
 * what will appear there and offers a way back, instead of pretending to be an
 * empty data view.
 */
export function ResearchZonePlaceholder({
  title,
  hint,
  pending,
  onBack,
  backLabel,
}: {
  title: string;
  hint: string;
  pending: string;
  onBack?: () => void;
  backLabel?: string;
}) {
  return (
    <section
      aria-label={title}
      data-zone-placeholder
      className="grid min-h-0 min-w-0 flex-col gap-3 overflow-y-auto rounded-xl border border-dashed border-surface-border bg-background p-4"
    >
      <div className="grid max-w-xl min-w-0 gap-1.5">
        <h2 className="text-title-sm font-semibold text-foreground">{title}</h2>
        <p className="text-caption text-muted-foreground">{hint}</p>
        <p data-zone-placeholder-pending className="text-caption text-muted-foreground">
          {pending}
        </p>
        {onBack ? (
          <div>
            <Button type="button" size="sm" variant="outline" onClick={onBack}>
              {backLabel}
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
