"use client";
import { useMemo, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  Bot,
  CheckCheck,
  GitBranch,
  Layers,
  ListChecks,
  Network,
  Pin,
  X,
} from "@multica/ui/icons";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import type { Issue } from "@multica/core/types";
import { useStatusLabel } from "@multica/views/issues/utils/status-label";
import { AppLink } from "@multica/views/navigation";
import { useT } from "@multica/views/i18n";
import type { WorkspaceOverview } from "../model";
import type { Mission } from "../mission-model";
import { PlotButton, PlotFrame } from "@multica/views/common/plot-frame";
import { PlotPager, PlotSearch } from "./plot-controls";
import { FlowMap } from "./flow-map";
import { matchesFlow, type FlowSelection } from "./flow-layout";
import { distribution, ink, missionMap, statusTone, type Destination } from "./overview-series";

type Mode = "owners" | "roots";
const PAGE = 6;

export function OverviewPlot({
  wsId,
  issues,
  missions,
  model,
  online,
  onOpen,
}: {
  wsId: string;
  issues: Issue[];
  missions: Mission[];
  model: WorkspaceOverview;
  online: number;
  onOpen: (view: "agents" | "squads" | "tasks") => void;
}) {
  const { t } = useT("overview");
  const paths = useWorkspacePaths();
  const status = useStatusLabel(wsId);
  const [mode, setMode] = useState<Mode>("owners");
  const [preview, setPreview] = useState<FlowSelection | null>(null);
  const [pinned, setPinned] = useState<FlowSelection | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const { summary } = model;
  const roots = useMemo(() => missionMap(missions), [missions]);
  const owner = useMemo(() => {
    const names = new Map<string, string>([
      ...model.agents.map(({ agent }) => ["agent/" + agent.id, agent.name] as const),
      ...model.squads.map(({ squad }) => ["squad/" + squad.id, squad.name] as const),
    ]);
    return (issue: Issue) => {
      if (!issue.assignee_id) return { id: "unassigned", label: t(($) => $.unassigned) };
      if (issue.assignee_type === "member") return { id: "users", label: t(($) => $.member) };
      const id = issue.assignee_type + "/" + issue.assignee_id;
      const label = names.get(id);
      return label ? { id, label } : { id: "unresolved", label: t(($) => $.wl_others) };
    };
  }, [model.agents, model.squads, t]);
  const flow = useMemo(
    () =>
      distribution(
        issues,
        (issue) => {
          if (mode === "owners") return owner(issue);
          const root = roots.get(issue.id);
          return root
            ? { id: root.id, label: root.title }
            : { id: "solo", label: t(($) => $.viz_independent) };
        },
        t(($) => $.wl_others),
      ),
    [mode, owner, issues, roots, t],
  );
  const targets = useMemo(() => {
    const labels: Record<Destination, string> = {
      blocked: t(($) => $.blocked),
      started: t(($) => $.viz_working),
      unstarted: t(($) => $.viz_on_hold),
      done: t(($) => $.done),
      closed: t(($) => $.closed),
      unknown: t(($) => $.viz_detached),
    };
    return flow.destinations.map((id) => ({ id, label: labels[id], color: ink(statusTone[id]) }));
  }, [flow, t]);
  const active = pinned ?? preview;
  const focusName = active?.open
    ? t(($) => $.open_issues)
    : [flow.left.find((n) => n.id === active?.from)?.label, targets.find((n) => n.id === active?.to)?.label]
        .filter(Boolean)
        .join(" → ");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return flow.rows.filter(
      (row) =>
        matchesFlow(row, active) &&
        (!q || (row.issue.identifier + " " + row.issue.title).toLowerCase().includes(q)),
    );
  }, [flow, active, query]);
  const pages = Math.ceil(filtered.length / PAGE);
  const cursor = preview && !pinned ? 0 : Math.max(0, Math.min(pages - 1, page));
  const change = (next: FlowSelection | null) => {
    setPinned(next);
    setPreview(null);
    setPage(0);
  };
  const matches = (next: FlowSelection) =>
    !!pinned && next.from === pinned.from && next.to === pinned.to && next.open === pinned.open;
  const choose = (next: FlowSelection) => change(matches(next) ? null : next);
  const scope = mode === "owners" ? t(($) => $.viz_by_owner) : t(($) => $.viz_by_root);
  const kpis = [
    {
      label: t(($) => $.completion),
      Icon: CheckCheck,
      value: summary.total > summary.closed ? summary.completion + "%" : "—",
      hint: t(($) => $.done_count, { count: summary.done }),
      tone: "aqua",
      filter: { to: "done" },
    },
    {
      label: t(($) => $.open_issues),
      Icon: ListChecks,
      value: summary.unstarted + summary.started,
      hint: t(($) => $.total_issues, { count: summary.total }),
      tone: "blue",
      filter: { open: true },
    },
    {
      label: t(($) => $.blocked),
      Icon: GitBranch,
      value: summary.blocked,
      hint: t(($) => $.viz_working) + " · " + (flow.totals.get("started") ?? 0),
      tone: "red",
      filter: { to: "blocked" },
    },
    {
      label: t(($) => $.viz_relationships),
      Icon: Network,
      value: model.edges.reduce((sum, e) => sum + e.count, 0),
      hint: t(($) => $.connected_pairs, { count: model.edges.length }),
      tone: "iris",
      go: () => onOpen("agents"),
    },
    {
      label: t(($) => $.agents),
      Icon: Bot,
      value: online + " / " + model.agents.length,
      hint: t(($) => $.squad_count, { count: model.squads.length }),
      tone: "amber",
      go: () => onOpen("squads"),
    },
  ];
  return (
    <PlotFrame
      id="overview"
      icon={<Activity />}
      title={t(($) => $.viz_distribution)}
      caption={<span className="viz-note viz-date">{t(($) => $.viz_share_hint)}</span>}
      tools={
        <div className="viz-switch">
          <PlotButton
            title={t(($) => $.viz_by_owner)}
            active={mode === "owners"}
            onClick={() => {
              change(null);
              setMode("owners");
            }}
          >
            <Bot />
            {t(($) => $.viz_by_owner)}
          </PlotButton>
          <PlotButton
            title={t(($) => $.viz_by_root)}
            active={mode === "roots"}
            onClick={() => {
              change(null);
              setMode("roots");
            }}
          >
            <Layers />
            {t(($) => $.viz_by_root)}
          </PlotButton>
        </div>
      }
    >
      <div className="viz-kpis viz-overview-metrics">
        {kpis.map(({ Icon, label, value, hint, tone, filter, go }) => (
          <button
            type="button"
            key={label}
            className="viz-kpi"
            aria-label={label}
            title={Icon === Network ? t(($) => $.collaboration_hint) : hint}
            style={{ color: ink(tone) }}
            aria-pressed={filter ? matches(filter) : undefined}
            onClick={() => (filter ? choose(filter) : go?.())}
          >
            <span>
              <Icon />
              {label}
              {go && <ArrowUpRight />}
            </span>
            <b>{value}</b>
            <small>{hint}</small>
          </button>
        ))}
      </div>
      <div
        className="viz-overview-body"
        onKeyDown={(e) => {
          if (e.key === "Escape" && pinned) {
            e.stopPropagation();
            e.preventDefault();
            change(null);
          }
        }}
      >
        <div className="viz-flow-wrap">
          {issues.length ? (
            <FlowMap
              key={mode}
              left={flow.left}
              right={targets}
              links={flow.links}
              selected={pinned}
              preview={pinned ? null : preview}
              choose={choose}
              hover={setPreview}
            />
          ) : (
            <p className="viz-note m-auto">{t(($) => $.viz_none)}</p>
          )}
          <div className="viz-plot-hint viz-note">
            <span>{t(($) => $.viz_focus_hint)}</span>
            <span>{t(($) => $.viz_flow_note)}</span>
          </div>
        </div>
        <div className="viz-task-preview">
          <div className="viz-row gap-2">
            {pinned && <Pin className="size-3.5 shrink-0" />}
            <h3 className="truncate font-medium" title={focusName || scope}>
              {focusName || t(($) => $.tasks)}
            </h3>
            <span className="viz-note">{filtered.length}</span>
            {pinned && (
              <PlotButton title={t(($) => $.viz_close)} className="ml-auto" onClick={() => change(null)}>
                <X />
              </PlotButton>
            )}
          </div>
          <PlotSearch
            label={t(($) => $.viz_search)}
            query={query}
            onChange={(s) => {
              setQuery(s);
              setPage(0);
            }}
          />
          <ul className="viz-task-items">
            {!filtered.length && <li className="viz-note m-auto">{t(($) => $.viz_none)}</li>}
            {filtered.slice(cursor * PAGE, (cursor + 1) * PAGE).map(({ issue, to }) => {
              const item = owner(issue);
              const info = [issue.identifier, status(issue.status), item.label].join(" · ");
              return (
                <li key={issue.id}>
                  <AppLink
                    href={paths.issueDetail(issueRouteRef(issue))}
                    className="viz-task-item"
                    title={issue.title + " · " + info}
                  >
                    <span className="viz-swatch" style={{ color: ink(statusTone[to]) }} />
                    <span className="min-w-0">
                      <span className="block truncate">{issue.title}</span>
                      <span className="viz-note block truncate">{info}</span>
                    </span>
                    <ArrowUpRight />
                  </AppLink>
                </li>
              );
            })}
          </ul>
          <div className="viz-row flex-wrap justify-between gap-1">
            <PlotPager page={cursor} total={pages} onPage={setPage} />
            <PlotButton
              title={t(($) => $.board_tab_tasks)}
              className="ml-auto"
              onClick={() => onOpen("tasks")}
            >
              {t(($) => $.board_tab_tasks)}
              <ArrowUpRight />
            </PlotButton>
          </div>
        </div>
      </div>
    </PlotFrame>
  );
}
