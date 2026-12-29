import { Badge } from "@multica/ui/components/ui/badge";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import { RESEARCH_ZONES, type ResearchZoneId } from "./zones";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

const railRowClass =
  "flex h-8 min-w-0 shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2 text-left text-caption transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40";
const railRowActive = "bg-primary/10 font-medium text-primary";

const LAYER_ZONE_IDS = RESEARCH_ZONES.filter((zone) => zone.group === "layers").map(
  (zone) => zone.id,
);

/**
 * The six research zones: 概览 / 资料 / 知识 / 候选需求 / 缺口与追问 / 交付物.
 * Vertical in the workbench's left column on wide screens; a horizontally
 * scrollable strip on narrow screens.
 */
export function ResearchZoneRail({
  zone,
  counts,
  onSelect,
}: {
  zone: ResearchZoneId;
  /** Badge counts per zone; zones without a count omit the badge. */
  counts?: Partial<Record<ResearchZoneId, number>>;
  onSelect: (zone: ResearchZoneId) => void;
}) {
  return (
    <nav
      aria-label={RESEARCH_COPY.zoneRailLabel}
      data-zone-rail
      data-surface="rail"
      className="flex min-w-0 max-w-full flex-row gap-0.5 overflow-x-auto rounded-xl border border-sidebar-border bg-app-shell p-1.5 lg:min-h-0 lg:flex-col lg:overflow-x-visible lg:overflow-y-auto"
    >
      {RESEARCH_ZONES.map((definition, index) => {
        const active = definition.id === zone;
        const count = counts?.[definition.id];
        const prev = RESEARCH_ZONES[index - 1];
        const showSeparator = prev ? prev.group !== definition.group : false;
        const layerStep = LAYER_ZONE_IDS.indexOf(definition.id);
        const isLayer = layerStep >= 0;
        return (
          <div key={definition.id} className="contents">
            {showSeparator ? (
              <span
                data-zone-separator={definition.group}
                aria-hidden="true"
                className="mx-0.5 h-4 w-px shrink-0 self-center bg-sidebar-border lg:mx-0 lg:my-1 lg:h-px lg:w-full"
              />
            ) : null}
            <button
              type="button"
              data-zone={definition.id}
              aria-current={active ? "page" : undefined}
              title={isLayer ? RESEARCH_COPY.layerTooltip : undefined}
              onClick={() => onSelect(definition.id)}
              className={cn(railRowClass, active && railRowActive, focusRing)}
            >
              {isLayer ? (
                <span
                  data-zone-step={layerStep + 1}
                  aria-hidden="true"
                  className={cn(
                    "flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] leading-none font-semibold tabular-nums text-muted-foreground",
                    active && "bg-primary/10 text-primary",
                  )}
                >
                  {layerStep + 1}
                </span>
              ) : null}
              <span className="min-w-0 flex-1 truncate">{RESEARCH_COPY.zoneLabels[definition.id]}</span>
              {typeof count === "number" ? (
                <Badge variant="outline" className="shrink-0 tabular-nums">
                  {count}
                </Badge>
              ) : null}
            </button>
          </div>
        );
      })}
    </nav>
  );
}
