"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  Layers,
  ListTree,
  LocateFixed,
  Users,
  Workflow,
} from "@multica/ui/icons";
import { ActorAvatar } from "@multica/ui/components/common/actor-avatar";
import { Card, CardTitle } from "@multica/ui/components/ui/card";
import { useWorkspaceId } from "@multica/core/hooks";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import type { Agent, Issue } from "@multica/core/types";
import { AppLink } from "@multica/views/navigation";
import { useT } from "@multica/views/i18n";
import { PlotFrame, PlotButton } from "@multica/views/common/plot-frame";
import { useStatusLabel } from "@multica/views/issues/utils/status-label";
import { buildMissionForest, type MissionForest } from "./mission-model";
import { buildForestOwners, type ForestOwners } from "./forest-owners";
import { issueOwner, useOwnerNames, type OwnerLabels, type OwnerNames } from "./owner";
import { ink, issueGroup, statusTone } from "./visual/overview-series";
import { PlotSearch } from "./visual/plot-controls";
import { MapViewport } from "./visual/map-viewport";
import {
  branchBounds,
  forestConnector,
  forestLayout,
  inFrame,
  traceForest,
  FOREST_AXIS,
  type ForestLayout,
  type ForestPoint,
} from "./visual/forest-layout";
import type { ViewBounds } from "./visual/camera";

interface MissionForestProps {
  issues: Issue[];
  agents: Agent[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}

const FOCUS_FLOOR = 0.02;
const DEFAULT_SCALE = 0.38;
const DETAIL_SCALE = 0.55;

function ownerKindLabel(issue: Issue, t: ReturnType<typeof useT<"overview">>["t"]) {
  if (!issue.assignee_id) return t(($) => $.unassigned);
  if (issue.assignee_type === "member") return t(($) => $.member);
  if (issue.assignee_type === "squad") return t(($) => $.viz_squad);
  return t(($) => $.viz_agent);
}

function OwnerMark({
  issue,
  color,
  label,
  names,
  labels,
  agentsById,
  t,
}: {
  issue: Issue;
  color: string;
  label: string;
  names: OwnerNames;
  labels: OwnerLabels;
  agentsById: ReadonlyMap<string, Agent>;
  t: ReturnType<typeof useT<"overview">>["t"];
}) {
  const agent =
    issue.assignee_type === "agent" && issue.assignee_id
      ? agentsById.get(issue.assignee_id)
      : undefined;
  const resolved = issueOwner(issue, names, labels);
  return (
    <span className="viz-forest-owner" title={`${resolved.label} · ${ownerKindLabel(issue, t)}`}>
      {agent ? (
        <ActorAvatar
          name={agent.name}
          initials={agent.name.slice(0, 2).toUpperCase()}
          avatarUrl={agent.avatar_url}
          isAgent
          size="xs"
          className="size-4 shrink-0"
        />
      ) : (
        <span className="viz-swatch shrink-0" style={{ color }} />
      )}
      <span>{label}</span>
    </span>
  );
}

function ForestAside({
  forest,
  layout,
  owners,
  selected,
  ownerFilter,
  setOwnerFilter,
  onSelect,
  onFocus,
  agentsById,
}: {
  forest: MissionForest;
  layout: ForestLayout;
  owners: ForestOwners;
  selected: ForestPoint | undefined;
  ownerFilter: string | null;
  setOwnerFilter: (next: string | null) => void;
  onSelect: (id: string | null) => void;
  onFocus: (point: ForestPoint) => void;
  agentsById: ReadonlyMap<string, Agent>;
}) {
  const { t } = useT("overview");
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const statusLabel = useStatusLabel(wsId);
  const names = useOwnerNames(wsId);
  const labels = useMemo<OwnerLabels>(
    () => ({
      unassigned: t(($) => $.unassigned),
      member: t(($) => $.member),
      agent: t(($) => $.owner_hidden),
      squad: t(($) => $.owner_hidden),
    }),
    [t],
  );
  const ownerColor = (issue: Issue) => owners.colorOf(owners.bucketOf(issue));
  const ownerLabel = (issue: Issue) => issueOwner(issue, names, labels).label;

  if (selected) {
    const { issue } = selected;
    const chain: ForestPoint[] = [];
    let cursor: ForestPoint | undefined = selected;
    while (cursor) {
      chain.unshift(cursor);
      cursor = cursor.parentId ? layout.points.get(cursor.parentId) : undefined;
    }
    const children = selected.childIds
      .map((id) => layout.points.get(id))
      .filter((point): point is ForestPoint => !!point);
    const status = statusLabel(issue.status);
    return (
      <aside className="viz-aside viz-forest-detail" aria-label={t(($) => $.mission_detail)}>
        <button type="button" className="viz-forest-back" onClick={() => onSelect(null)}>
          <ArrowLeft />
          {t(($) => $.mission_back_overview)}
        </button>
        <div className="viz-forest-crumbs" aria-label={t(($) => $.mission_path)}>
          {chain.map((point, index) =>
            index === chain.length - 1 ? (
              <span key={point.issue.id}>{point.issue.identifier}</span>
            ) : (
              <span key={point.issue.id} className="viz-row gap-1">
                <button type="button" onClick={() => onSelect(point.issue.id)}>
                  {point.issue.identifier}
                </button>
                <ChevronRight aria-hidden="true" />
              </span>
            ),
          )}
        </div>
        <div className="viz-forest-status">
          <span className="viz-swatch" style={{ color: ink(statusTone[issueGroup(issue)]) }} />
          <span>{issue.identifier}</span>
          <span className="ml-auto">{status}</span>
        </div>
        <div className="viz-forest-detail-title">{issue.title}</div>
        <div className="viz-forest-meta-row">
          <span className="viz-forest-chip">
            <ListTree aria-hidden="true" />
            {selected.isStandalone
              ? t(($) => $.mission_standalone_tag)
              : t(($) => $.hierarchy_level, { count: selected.depth + 1 })}
          </span>
          {issue.stage !== null && issue.stage !== undefined && (
            <span className="viz-forest-chip">{t(($) => $.stage, { count: issue.stage })}</span>
          )}
          {children.length > 0 && (
            <>
              <span className="viz-forest-chip">
                {t(($) => $.mission_subtree_count, { count: selected.subtreeSize })}
              </span>
              <span className="viz-forest-chip">
                {t(($) => $.mission_subtree_depth, { depth: selected.subtreeDepth })}
              </span>
            </>
          )}
        </div>
        <div className="viz-forest-owner-row-static">
          <OwnerMark
            issue={issue}
            color={ownerColor(issue)}
            label={ownerLabel(issue)}
            names={names}
            labels={labels}
            agentsById={agentsById}
            t={t}
          />
          <span className="viz-note">{ownerKindLabel(issue, t)}</span>
        </div>
        {selected.parentId && (
          <button
            type="button"
            className="viz-forest-parent"
            onClick={() => onSelect(selected.parentId!)}
          >
            <GitBranch aria-hidden="true" />
            {t(($) => $.split_from)}
            <b>{layout.points.get(selected.parentId)?.issue.identifier}</b>
          </button>
        )}
        {selected.externalBlockers.length > 0 && (
          <div className="viz-forest-blockers">
            {t(($) => $.external_blockers, { identifiers: selected.externalBlockers.join(", ") })}
          </div>
        )}
        {children.length > 0 ? (
          <section className="viz-forest-aside-section">
            <h3>{t(($) => $.mission_direct_children, { count: children.length })}</h3>
            <div className="viz-forest-children">
              {children.map((child) => (
                <button
                  type="button"
                  key={child.issue.id}
                  className="viz-forest-child"
                  onClick={() => onSelect(child.issue.id)}
                >
                  <span
                    className="viz-swatch"
                    style={{ color: ink(statusTone[issueGroup(child.issue)]) }}
                  />
                  <span className="min-w-0 truncate">
                    <b>{child.issue.identifier}</b> <span className="viz-note">{child.issue.title}</span>
                  </span>
                  <span className="viz-forest-child-owner">
                    <span className="viz-swatch" style={{ color: child.color }} />
                    <span>{ownerLabel(child.issue)}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : (
          <p className="viz-note">{t(($) => $.mission_no_children)}</p>
        )}
        <div className="viz-forest-actions">
          <button type="button" className="viz-forest-action" onClick={() => onFocus(selected)}>
            {children.length > 0 ? <Layers aria-hidden="true" /> : <LocateFixed aria-hidden="true" />}
            {children.length > 0 ? t(($) => $.mission_focus_branch) : t(($) => $.mission_locate_task)}
          </button>
          <AppLink href={paths.issueDetail(issueRouteRef(issue))} className="viz-forest-action">
            {t(($) => $.open_root)}
            <ArrowUpRight aria-hidden="true" />
          </AppLink>
        </div>
      </aside>
    );
  }

  const depthRows = forest.missionDepthCounts
    .map((count, depth) => ({ depth, count }))
    .filter((row) => row.depth > 0 && row.count > 0);
  const depthPeak = Math.max(1, ...depthRows.map((row) => row.count));
  const ownerPeak = Math.max(1, ...owners.buckets.map((bucket) => bucket.count));
  return (
    <aside className="viz-aside viz-forest-detail" aria-label={t(($) => $.mission_aside_title)}>
      <div>
        <h3 className="viz-forest-aside-title">{t(($) => $.mission_aside_title)}</h3>
        <p className="viz-note mt-1">{t(($) => $.mission_forest_hint)}</p>
      </div>
      {depthRows.length > 0 && (
        <section className="viz-forest-aside-section">
          <h3>{t(($) => $.mission_depth_distribution)}</h3>
          {depthRows.map((row) => (
            <div className="viz-forest-dist" key={row.depth}>
              <span>{t(($) => $.mission_depth_layers, { depth: row.depth + 1 })}</span>
              <span className="viz-forest-bar">
                <span style={{ transform: `scaleX(${row.count / depthPeak})` }} />
              </span>
              <b>{row.count}</b>
            </div>
          ))}
        </section>
      )}
      <section className="viz-forest-aside-section">
        <div className="viz-row justify-between gap-2">
          <h3>{t(($) => $.mission_owner_distribution)}</h3>
          {ownerFilter && (
            <button type="button" className="viz-forest-clear" onClick={() => setOwnerFilter(null)}>
              {t(($) => $.mission_clear_filters)}
            </button>
          )}
        </div>
        <div className="viz-forest-owners">
          {owners.buckets.map((bucket) => (
            <button
              type="button"
              key={bucket.id}
              className="viz-forest-owner-row"
              aria-pressed={ownerFilter === bucket.id}
              onClick={() => setOwnerFilter(ownerFilter === bucket.id ? null : bucket.id)}
            >
              <span className="viz-swatch" style={{ color: owners.colorOf(bucket.id) }} />
              <span className="truncate">{bucket.label}</span>
              <b>{bucket.count}</b>
              <span className="viz-track">
                <span style={{ transform: `scaleX(${bucket.count / ownerPeak})` }} />
              </span>
            </button>
          ))}
        </div>
      </section>
    </aside>
  );
}

export function MissionForest({
  issues,
  agents,
  selectedId,
  onSelect,
}: MissionForestProps) {
  const { t } = useT("overview");
  const wsId = useWorkspaceId();
  const statusLabel = useStatusLabel(wsId);
  const names = useOwnerNames(wsId);
  const [query, setQuery] = useState("");
  const [hit, setHit] = useState(0);
  const [ownerFilter, setOwnerFilter] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [focusSeq, setFocusSeq] = useState(0);
  const [frameFocus, setFrameFocus] = useState<{ key: string; bounds: ViewBounds } | null>(null);
  const initialized = useRef(false);
  const forest = useMemo(() => buildMissionForest(issues), [issues]);
  const labels = useMemo<OwnerLabels>(
    () => ({
      unassigned: t(($) => $.unassigned),
      member: t(($) => $.member),
      agent: t(($) => $.owner_hidden),
      squad: t(($) => $.owner_hidden),
    }),
    [t],
  );
  const owners = useMemo(
    () =>
      buildForestOwners(
        issues,
        (issue) => issueOwner(issue, names, labels),
        (count) => t(($) => $.mission_other_owners, { count }),
      ),
    [issues, names, labels, t],
  );
  const colorOf = useCallback(
    (issue: Issue) => owners.colorOf(owners.bucketOf(issue)),
    [owners],
  );
  const layout = useMemo(() => forestLayout(forest, colorOf), [forest, colorOf]);
  const markers = useMemo(
    () => layout.pointList.map((point) => ({ x: point.x, y: point.y, color: point.color })),
    [layout],
  );
  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const selected = selectedId ? layout.points.get(selectedId) : undefined;
  const traced = useMemo(
    () => (selected ? traceForest(layout, selected.issue.id) : null),
    [layout, selected],
  );
  const hovered = hoverId ? layout.points.get(hoverId) : undefined;
  const hoverTrace = useMemo(
    () => (hovered ? traceForest(layout, hovered.issue.id) : null),
    [layout, hovered],
  );
  const term = query.trim().toLowerCase();
  const matches = useMemo(
    () =>
      term
        ? layout.pointList.filter((point) =>
            (point.issue.identifier + " " + point.issue.title).toLowerCase().includes(term),
          )
        : [],
    [layout, term],
  );
  const currentMatch = matches.length ? matches[hit % matches.length] : undefined;
  const target = useMemo(
    () =>
      currentMatch
        ? {
            x: currentMatch.x,
            y: currentMatch.y,
            key: `${currentMatch.issue.id}:${term}:${hit}`,
            minimum: 0.9,
          }
        : null,
    [currentMatch, term, hit],
  );
  const matchIds = useMemo(
    () => (term ? new Set(matches.map((point) => point.issue.id)) : null),
    [term, matches],
  );
  const ownerMatches = useMemo(
    () =>
      ownerFilter
        ? new Set(
            layout.pointList
              .filter((point) => owners.bucketOf(point.issue) === ownerFilter)
              .map((point) => point.issue.id),
          )
        : null,
    [ownerFilter, layout, owners],
  );
  const focusIds = hoverTrace ?? traced ?? matchIds ?? ownerMatches;

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    if (!selected) return;
    const bounds = branchBounds(layout, selected.issue.id);
    if (bounds) setFrameFocus({ key: `initial:${selected.issue.id}`, bounds });
  }, [selected, layout]);

  const clear = () => {
    if (selected) {
      onSelect(null);
      return;
    }
    if (ownerFilter) {
      setOwnerFilter(null);
      return;
    }
    if (query) {
      setQuery("");
      setHit(0);
      return;
    }
    setFrameFocus(null);
  };
  const focusPoint = (point: ForestPoint) => {
    const bounds = branchBounds(layout, point.issue.id);
    if (!bounds) return;
    setQuery("");
    setHit(0);
    setFocusSeq((value) => value + 1);
    setFrameFocus({ key: `${point.issue.id}:${focusSeq + 1}`, bounds });
  };
  const chooseOwner = (next: string | null) => {
    setOwnerFilter(next);
    setQuery("");
    setHit(0);
    setFrameFocus(null);
    if (selectedId) onSelect(null);
  };
  const changeQuery = (next: string) => {
    setQuery(next);
    setHit(0);
    setFrameFocus(null);
  };

  if (forest.totals.tasks === 0) {
    return (
      <Card className="min-h-96 items-center justify-center gap-3 text-center shadow-none">
        <Workflow className="size-8 text-muted-foreground" aria-hidden="true" />
        <CardTitle>{t(($) => $.no_missions)}</CardTitle>
        <p className="max-w-md text-body text-muted-foreground">{t(($) => $.no_missions_hint)}</p>
      </Card>
    );
  }

  const maxLevel = forest.totals.maxDepth + 1;
  return (
    <PlotFrame
      id="missions"
      icon={<ListTree />}
      title={t(($) => $.mission_forest_title)}
      caption={
        <span className="viz-note viz-date">
          {t(($) => $.mission_forest_caption, {
            missions: forest.totals.trees,
            tasks: forest.totals.tasks,
            depth: maxLevel,
          })}
        </span>
      }
      tools={
        <>
          <select
            className="viz-select"
            aria-label={t(($) => $.mission_owner_filter)}
            value={ownerFilter ?? ""}
            onChange={(event) => chooseOwner(event.target.value || null)}
          >
            <option value="">{t(($) => $.mission_all_owners)} · {owners.buckets.length}</option>
            {owners.buckets.map((bucket) => (
              <option key={bucket.id} value={bucket.id}>
                {bucket.other ? bucket.label : `${bucket.label} · ${bucket.count}`}
              </option>
            ))}
          </select>
          <PlotSearch
            query={query}
            onChange={changeQuery}
            label={t(($) => $.viz_search)}
            className="viz-forest-search"
          />
          {term ? (
            <div className="viz-row gap-1">
              <span className="viz-note">
                {matches.length
                  ? (hit % matches.length) + 1 + " / " + matches.length
                  : t(($) => $.viz_none)}
              </span>
              {matches.length > 1 && (
                <>
                  <PlotButton
                    title={t(($) => $.viz_previous)}
                    onClick={() => setHit((hit + matches.length - 1) % matches.length)}
                  >
                    <ChevronLeft />
                  </PlotButton>
                  <PlotButton
                    title={t(($) => $.viz_next)}
                    onClick={() => setHit((hit + 1) % matches.length)}
                  >
                    <ChevronRight />
                  </PlotButton>
                </>
              )}
            </div>
          ) : null}
        </>
      }
    >
      <div className="viz-kpis">
        {[
          {
            label: t(($) => $.mission_kpi_missions),
            value: forest.totals.trees,
            hint: t(($) => $.mission_kpi_missions_hint),
          },
          {
            label: t(($) => $.mission_kpi_subtasks),
            value: forest.totals.subtasks,
            hint: t(($) => $.mission_kpi_subtasks_hint),
          },
          {
            label: t(($) => $.mission_kpi_standalone),
            value: forest.totals.standalone,
            hint: t(($) => $.mission_kpi_standalone_hint),
          },
          {
            label: t(($) => $.mission_kpi_depth),
            value: maxLevel,
            hint: t(($) => $.mission_kpi_depth_hint),
          },
          {
            label: t(($) => $.mission_kpi_owners),
            value: owners.ownerCount,
            hint:
              owners.unassignedCount > 0
                ? t(($) => $.mission_kpi_unassigned, { count: owners.unassignedCount })
                : t(($) => $.mission_kpi_owners_hint),
          },
        ].map((item) => (
          <div className="viz-kpi" key={item.label}>
            <span>{item.label}</span>
            <b>{item.value}</b>
            <small>{item.hint}</small>
          </div>
        ))}
      </div>
      <div className="viz-stage viz-mission-stage">
        <MapViewport
          scene={layout.scene}
          target={target}
          frame={frameFocus}
          initialScale={DEFAULT_SCALE}
          markers={markers}
          title={t(($) => $.mission_forest_title)}
          minScale={FOCUS_FLOOR}
          maxScale={1.1}
          minZoom={FOCUS_FLOOR}
          maxZoom={1.8}
          onClear={clear}
          overlay={(camera) => (
            <div className="viz-forest-sticky-axis" aria-hidden="true">
              {layout.axis.map((item) => {
                const left = camera.x + item.x * camera.scale;
                return (
                  <span key={item.level} style={{ left }}>
                    {t(($) => $.hierarchy_level, { count: item.level })}
                  </span>
                );
              })}
            </div>
          )}
        >
          {(bounds, scale) => {
            const { points, links, groups } = inFrame(layout, bounds);
            const detailed = scale >= DETAIL_SCALE;
            const dotRadius = Math.min(48, Math.max(4, 5 / scale));
            const hitRadius = Math.min(60, Math.max(8, 8 / scale));
            const linkWidth = detailed
              ? 1.5
              : Math.max(1.1, 1.3 / scale);
            const guideTop = Math.max(FOREST_AXIS, bounds.top - 80);
            const guideBottom = Math.min(layout.scene.height, bounds.bottom + 80);
            return (
              <>
                {guideBottom > guideTop &&
                  layout.axis.map((item) => (
                    <span
                      key={item.level}
                      className="viz-forest-guide"
                      aria-hidden="true"
                      style={{
                        left: item.x,
                        top: guideTop,
                        height: guideBottom - guideTop,
                      }}
                    />
                  ))}
                {groups.map((group) => (
                  <div
                    key={group.key}
                    className="viz-forest-row"
                    data-alt={group.index % 2 === 1 || undefined}
                    data-standalone={group.standalone || undefined}
                    data-header={group.header || undefined}
                    style={{
                      left: group.x,
                      top: group.y,
                      width: group.width,
                      height: group.height,
                    }}
                  >
                    {group.header ? (
                      <span className="viz-forest-standalone-title">
                        {t(($) => $.mission_standalone_title, { count: group.count })}
                      </span>
                    ) : !group.standalone ? (
                      <span className="viz-forest-meta">
                        {t(($) => $.mission_tree_meta, {
                          depth: group.levels,
                          count: group.count,
                        })}
                      </span>
                    ) : null}
                  </div>
                ))}
                <svg className="viz-wires" width="1" height="1" aria-hidden="true">
                  {links.map(({ a, b, color }) => {
                    const active = focusIds
                      ? focusIds.has(a.issue.id) && focusIds.has(b.issue.id)
                      : false;
                    const dimmed = !!focusIds;
                    return (
                      <path
                        key={a.issue.id + "-" + b.issue.id}
                        className="viz-wire"
                        d={forestConnector(a, b)}
                        stroke={color}
                        strokeWidth={active ? linkWidth * 1.6 : linkWidth}
                        fill="none"
                        style={{ opacity: active ? 0.95 : dimmed ? 0.06 : 0.42 }}
                      />
                    );
                  })}
                </svg>
                {points.map((point) => {
                  const { issue } = point;
                  const status = statusLabel(issue.status);
                  const owner = issueOwner(issue, names, labels);
                  const agent =
                    issue.assignee_type === "agent" && issue.assignee_id
                      ? agentsById.get(issue.assignee_id)
                      : undefined;
                  const shown = !focusIds || focusIds.has(issue.id);
                  const hover = hoverId === issue.id;
                  const current =
                    currentMatch?.issue.id === issue.id ||
                    (ownerFilter !== null && !!ownerMatches?.has(issue.id));
                  const label = `${issue.identifier} · ${issue.title} · ${owner.label} · ${status}`;
                  const trace = !!focusIds?.has(issue.id) && !hover;
                  const hoverProps = {
                    onPointerEnter: (event: ReactPointerEvent) => {
                      if (event.pointerType !== "touch" && !event.buttons) setHoverId(issue.id);
                    },
                    onPointerLeave: () => setHoverId((value) => (value === issue.id ? null : value)),
                    onFocus: () => setHoverId(issue.id),
                    onBlur: () => setHoverId((value) => (value === issue.id ? null : value)),
                  };
                  if (!detailed) {
                    const mark = point.isRoot ? dotRadius * 2.5 : point.isStandalone ? dotRadius * 1.7 : dotRadius * 2;
                    const ring = Math.max(1.5, 2.2 / scale);
                    const markShadow =
                      hover || selected?.issue.id === issue.id
                        ? `0 0 0 ${ring * 2}px var(--viz-bg), 0 0 0 ${ring * 4}px currentColor, 0 0 ${ring * 10}px color-mix(in srgb, currentColor 55%, transparent)`
                        : point.isRoot
                          ? `0 0 0 ${ring}px color-mix(in srgb, currentColor 24%, transparent), 0 0 0 ${ring * 2.2}px color-mix(in srgb, currentColor 42%, transparent)`
                          : trace
                            ? `0 0 0 ${ring}px color-mix(in srgb, currentColor 35%, transparent)`
                            : undefined;
                    return (
                      <button
                        type="button"
                        key={issue.id}
                        className="viz-forest-dot"
                        data-root={point.isRoot || undefined}
                        data-standalone={point.isStandalone || undefined}
                        data-trace={trace || undefined}
                        data-hover={hover || undefined}
                        data-current={current || undefined}
                        aria-pressed={selected?.issue.id === issue.id}
                        aria-label={label}
                        title={label}
                        style={{
                          left: point.x - hitRadius,
                          top: point.y - hitRadius,
                          width: hitRadius * 2,
                          height: hitRadius * 2,
                          opacity: shown ? 1 : 0.18,
                        }}
                        {...hoverProps}
                        onClick={() => onSelect(issue.id)}
                        onDoubleClick={() => focusPoint(point)}
                      >
                        <span
                          className="viz-forest-dot-mark"
                          style={{
                            width: mark,
                            height: mark,
                            color: point.color,
                            boxShadow: markShadow,
                          }}
                        />
                      </button>
                    );
                  }
                  return (
                    <button
                      type="button"
                      key={issue.id}
                      className="viz-forest-node"
                      data-root={point.isRoot || undefined}
                      data-standalone={point.isStandalone || undefined}
                      data-trace={trace || undefined}
                      data-hover={hover || undefined}
                      data-current={current || undefined}
                      aria-pressed={selected?.issue.id === issue.id}
                      aria-label={label}
                      title={label}
                      style={{
                        left: point.x - point.width / 2,
                        top: point.y - point.height / 2,
                        width: point.width,
                        height: point.height,
                        color: point.color,
                        opacity: shown ? 1 : 0.16,
                      }}
                      {...hoverProps}
                      onClick={() => onSelect(issue.id)}
                      onDoubleClick={() => focusPoint(point)}
                    >
                      <span className="viz-forest-status">
                        <span
                          className="viz-swatch"
                          style={{ color: ink(statusTone[issueGroup(issue)]) }}
                        />
                        <span>{issue.identifier}</span>
                        {point.isStandalone ? (
                          <span className="viz-forest-owner-inline">{owner.label}</span>
                        ) : (
                          <span className="ml-auto truncate">{status}</span>
                        )}
                      </span>
                      <b className={point.isRoot ? "line-clamp-2" : "truncate"}>{issue.title}</b>
                      {!point.isStandalone && (
                        <span className="viz-forest-owner">
                          {agent ? (
                            <ActorAvatar
                              name={agent.name}
                              initials={agent.name.slice(0, 2).toUpperCase()}
                              avatarUrl={agent.avatar_url}
                              isAgent
                              size="xs"
                              className="size-4 shrink-0"
                            />
                          ) : (
                            <Users aria-hidden="true" />
                          )}
                          <span>{owner.label}</span>
                          {point.externalBlockers.length > 0 && (
                            <span className="ml-auto shrink-0">{point.externalBlockers.length}</span>
                          )}
                        </span>
                      )}
                    </button>
                  );
                })}
              </>
            );
          }}
        </MapViewport>
        <ForestAside
          forest={forest}
          layout={layout}
          owners={owners}
          selected={selected}
          ownerFilter={ownerFilter}
          setOwnerFilter={chooseOwner}
          onSelect={onSelect}
          onFocus={focusPoint}
          agentsById={agentsById}
        />
      </div>
    </PlotFrame>
  );
}
