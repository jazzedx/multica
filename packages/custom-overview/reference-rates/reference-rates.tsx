"use client";

import { useMemo, useState } from "react";
import { CircleHelp } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Input } from "@multica/ui/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { cn } from "@multica/ui/lib/utils";
import { useCustomPricingStore } from "@multica/core/runtimes/custom-pricing-store";
import { listReferenceRates } from "@multica/views/runtimes/utils";
import { useReferenceRatesT } from "./i18n";

function formatRate(value: number): string {
  if (value === 0) return "0";
  return value.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

interface RateRow {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  custom: boolean;
}

/**
 * The reference rate table behind every estimated cost figure on the boards.
 * Built-in rates come from the shared pricing table; local custom prices for
 * models without a built-in rate are listed beside them and marked Custom.
 */
export function ReferenceRateDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useReferenceRatesT();
  const custom = useCustomPricingStore((s) => s.pricings);
  const [query, setQuery] = useState("");

  const rows = useMemo<RateRow[]>(() => {
    const builtIn = listReferenceRates().map((row) => ({ ...row, custom: false }));
    const known = new Set(builtIn.map((row) => row.model));
    const customRows = Object.entries(custom)
      .filter(([model]) => !known.has(model))
      .map(([model, rate]) => ({ model, ...rate, custom: true }));
    return [...builtIn, ...customRows].sort((a, b) =>
      a.model < b.model ? -1 : a.model > b.model ? 1 : 0,
    );
  }, [custom]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((row) => row.model.toLowerCase().includes(needle));
  }, [query, rows]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t(($) => $.title)}</DialogTitle>
          <DialogDescription>{t(($) => $.description)}</DialogDescription>
        </DialogHeader>

        <div className="space-y-2 text-caption text-muted-foreground">
          <p>{t(($) => $.formula)}</p>
          <p>{t(($) => $.unit)}</p>
        </div>

        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t(($) => $.search_placeholder)}
          aria-label={t(($) => $.search_placeholder)}
          data-testid="reference-rate-search"
        />

        <div className="max-h-[52vh] overflow-auto rounded-md border border-border">
          {filtered.length === 0 ? (
            <p className="p-4 text-center text-caption text-muted-foreground">{t(($) => $.empty)}</p>
          ) : (
            <table className="w-full border-collapse text-caption" data-testid="reference-rate-table">
              <thead className="sticky top-0 bg-surface-raised text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 text-left font-medium">
                    {t(($) => $.col_model)}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    {t(($) => $.col_input)}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    {t(($) => $.col_output)}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    {t(($) => $.col_cache_read)}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    {t(($) => $.col_cache_write)}
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => (
                  <tr key={row.model} className="border-t border-border">
                    <td className="px-3 py-1.5 font-mono text-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <span>{row.model}</span>
                        {row.custom ? (
                          <span className="rounded-sm bg-muted px-1.5 py-0.5 font-sans text-caption text-muted-foreground">
                            {t(($) => $.custom_badge)}
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-foreground">{formatRate(row.input)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-foreground">{formatRate(row.output)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-foreground">{formatRate(row.cacheRead)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-foreground">{formatRate(row.cacheWrite)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {Object.keys(custom).length > 0 ? (
          <p className="text-caption text-muted-foreground">{t(($) => $.custom_note)}</p>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t(($) => $.close)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The `?` help bubble for estimated cost KPIs. Hovering shows the board's
 * explanation plus a link that opens the reference rate table.
 */
export function CostHelpTip({
  text,
  className,
  testId = "cost-help-tip",
}: {
  text: string;
  className?: string;
  testId?: string;
}) {
  const { t } = useReferenceRatesT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip disableHoverablePopup={false}>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={text}
              data-testid={testId}
              className={cn(
                "inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                className,
              )}
            >
              <CircleHelp aria-hidden="true" className="size-3.5" />
            </button>
          }
        />
        <TooltipContent side="top" align="start" className="max-w-xs text-left text-caption">
          <div className="space-y-1.5">
            <p>{text}</p>
            <button
              type="button"
              data-testid="open-reference-rates"
              onClick={() => setOpen(true)}
              className="font-medium text-info underline underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
            >
              {t(($) => $.open_rate_table)}
            </button>
          </div>
        </TooltipContent>
      </Tooltip>
      <ReferenceRateDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
