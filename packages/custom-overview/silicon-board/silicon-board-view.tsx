"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Play, X } from "@multica/ui/icons";
import { issueRouteRef, paths } from "@multica/core/paths";
import { useNavigation } from "@multica/views/navigation";
import { useSiliconBoardT } from "./i18n";
import { dur, formatUsd, longestReviewWait, type SiliconBoardViewModel, type SiliconCluster, type SiliconReviewIssue } from "./silicon-board-model";
import { createSiliconScene } from "./silicon-board-scene";
import "./silicon-board.css";

type PanelState =
  | { kind: "cluster"; cluster: SiliconCluster }
  | { kind: "heart"; cluster: SiliconCluster }
  | { kind: "idle"; cluster: SiliconCluster }
  | { kind: "review" }
  | { kind: "done"; queue: "writing" | "merging" | "done" };

interface TourStep {
  area: "all" | "center" | "left" | "review" | "done";
  h: string;
  p: string;
}

const TABS = ["overview", "seats", "pipeline", "tasks", "agents", "delivery", "daily"] as const;

export function SiliconBoardView({ view }: { view: SiliconBoardViewModel }) {
  const { t } = useSiliconBoardT();
  const navigation = useNavigation();
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const panelsRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<ReturnType<typeof createSiliconScene> | null>(null);

  const [panel, setPanel] = useState<PanelState | null>(null);
  const [tourStep, setTourStep] = useState<number | null>(null);
  const [teamFocus, setTeamFocus] = useState<"center" | "left" | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const centerTeam = view.teams[0] ?? null;
  const leftTeam = view.teams[1] ?? null;

  const closePanel = useCallback(() => {
    setPanel(null);
    setTeamFocus(null);
    sceneRef.current?.select(null);
    sceneRef.current?.setPanel(false);
    sceneRef.current?.focusOn({ kind: "all" });
  }, []);

  const openCluster = useCallback((cluster: SiliconCluster) => {
    if (cluster.id === "heart") {
      setPanel({ kind: "heart", cluster });
      sceneRef.current?.select(null);
      sceneRef.current?.setPanel(true);
      sceneRef.current?.focusOn({ kind: "heart" });
      return;
    }
    if (cluster.id === "idle") {
      setPanel({ kind: "idle", cluster });
      sceneRef.current?.select(null);
      sceneRef.current?.setPanel(true);
      sceneRef.current?.focusOn({ kind: "heart" });
      return;
    }
    setPanel({ kind: "cluster", cluster });
    setTeamFocus(null);
    sceneRef.current?.select(cluster);
    sceneRef.current?.setPanel(true);
    sceneRef.current?.focusOn({ kind: "cluster", cluster });
  }, []);

  const openReview = useCallback(() => {
    setPanel({ kind: "review" });
    setTeamFocus(null);
    sceneRef.current?.select(null);
    sceneRef.current?.setPanel(true);
    sceneRef.current?.focusOn({ kind: "area", area: "review" });
  }, []);

  const openDone = useCallback((queue: "writing" | "merging" | "done") => {
    setPanel({ kind: "done", queue });
    setTeamFocus(null);
    sceneRef.current?.select(null);
    sceneRef.current?.setPanel(true);
    sceneRef.current?.focusOn({ kind: "area", area: "done" });
  }, []);

  const focusTeam = useCallback(
    (teamId: string) => {
      if (panel) closePanel();
      const kind = centerTeam?.id === teamId ? "center" : "left";
      const next = teamFocus === kind ? null : kind;
      setTeamFocus(next);
      sceneRef.current?.focusOn(next ? { kind: "team", team: next } : { kind: "all" });
    },
    [centerTeam, closePanel, panel, teamFocus]
  );

  const openIssue = useCallback(
    (issue: SiliconReviewIssue) => {
      const href = paths.workspace(issue.workspaceSlug).issueDetail(issueRouteRef({ id: issue.id, identifier: issue.identifier }));
      navigation.push(href);
    },
    [navigation]
  );

  const handlersRef = useRef({ openCluster, focusTeam, openReview, openDone });
  useEffect(() => {
    handlersRef.current = { openCluster, focusTeam, openReview, openDone };
  }, [openCluster, focusTeam, openReview, openDone]);
  const sceneCallbacks = useMemo(
    () => ({
      onCluster: (cluster: SiliconCluster) => handlersRef.current.openCluster(cluster),
      onTeam: (teamId: string) => handlersRef.current.focusTeam(teamId),
      onReview: () => handlersRef.current.openReview(),
      onDone: (queue: "writing" | "merging" | "done") => handlersRef.current.openDone(queue),
    }),
    []
  );

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    const labels = labelsRef.current;
    const panels = panelsRef.current;
    if (!wrap || !canvas || !labels || !panels) return;
    labels.replaceChildren();
    panels.replaceChildren();
    const controller = createSiliconScene({
      host: wrap,
      canvas,
      labels,
      panels,
      view,
      ...sceneCallbacks,
    });
    sceneRef.current = controller;
    return () => {
      controller.dispose();
      sceneRef.current = null;
    };
  }, [view, sceneCallbacks]);

  const steps = useMemo<TourStep[]>(() => {
    const topWait = longestReviewWait(view);
    const list: TourStep[] = [
      {
        area: "all",
        h: `今天交付 ${view.doneToday} 件，${view.reviewIssues} 件在等人复核，最久等了 ${dur(topWait)}`,
        p: `${view.workingAgents}/${view.totalAgents} 位硅基人在干活；${view.teams.length} 个小队`,
      },
    ];
    if (centerTeam) {
      const review = centerTeam.clusters.filter((c) => c.state === "review");
      list.push({
        area: "center",
        h: `${centerTeam.name} ${centerTeam.openCount} 件未完成，${centerTeam.agentCount} 位硅基人`,
        p: review.length
          ? `${review.length} 个任务类型在等复核，最久等了 ${dur(Math.max(...review.map((c) => c.waitMinutes)))}`
          : "当前没有积压的复核任务",
      });
    }
    if (leftTeam) {
      list.push({
        area: "left",
        h: `${leftTeam.name} ${leftTeam.openCount} 件未完成，${leftTeam.agentCount} 位硅基人`,
        p: `${leftTeam.clusters.length} 个任务类型，今天已交付 ${leftTeam.deliveredToday} 件`,
      });
    }
    list.push({
      area: "review",
      h: `${view.reviewIssues} 件做完了，在等人点头`,
      p: view.review.length
        ? `等得最久的：${view.review.slice(0, 3).map((i) => `${i.workspace} ${dur(i.waitMinutes)}`).join("，")}`
        : "当前没有等待复核的任务",
    });
    list.push({
      area: "done",
      h: `今天交付 ${view.doneToday} 件，今日运行 ${view.completedToday} 次`,
      p: `失败 ${view.failedToday} 次；折后价 ${view.costToday === null ? "—" : `$${Math.round(view.costToday).toLocaleString("en-US")}`}`,
    });
    return list;
  }, [centerTeam, leftTeam, view]);

  const goStep = useCallback(
    (index: number) => {
      if (index < 0 || index >= steps.length) return;
      setPanel(null);
      setTeamFocus(null);
      setTourStep(index);
      sceneRef.current?.select(null);
      sceneRef.current?.setPanel(false);
      sceneRef.current?.setTour(true);
      sceneRef.current?.focusOn({ kind: "area", area: steps[index]?.area ?? "all" });
    },
    [steps]
  );

  const quitTour = useCallback(() => {
    setTourStep(null);
    sceneRef.current?.setTour(false);
    sceneRef.current?.focusOn({ kind: "all" });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (panel) closePanel();
        else if (tourStep !== null) quitTour();
      } else if (tourStep !== null && ["ArrowRight", "PageDown"].includes(e.key)) {
        e.preventDefault();
        goStep(tourStep + 1);
      } else if (tourStep !== null && ["ArrowLeft", "PageUp"].includes(e.key)) {
        e.preventDefault();
        goStep(tourStep - 1);
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [closePanel, goStep, panel, quitTour, tourStep]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const stateLabel = (cluster: SiliconCluster) => {
    switch (cluster.state) {
      case "review":
        return `${t(($) => $.panel.state_review)} ${dur(cluster.waitMinutes)}`;
      case "blocked":
        return `${t(($) => $.panel.state_blocked)} ${dur(cluster.waitMinutes)}`;
      case "idle":
        return t(($) => $.panel.state_idle);
      default:
        return t(($) => $.panel.state_work);
    }
  };

  const reviewWait = longestReviewWait(view);

  return (
    <>
      <div className={`silicon-board${tourStep !== null ? " silicon-touring" : ""}`}>
        <div className="silicon-head">
          <nav className="silicon-tabs" aria-label={t(($) => $.title)}>
            {TABS.map((tab) => (
              <button
                key={tab}
                type="button"
                className={`silicon-tab${tab === "seats" ? " is-active" : ""}`}
                onClick={() => {
                  if (tab !== "seats") showToast(t(($) => $.tab_placeholder, { tab: t(($) => $.tabs[tab]) }));
                }}
              >
                {t(($) => $.tabs[tab])}
              </button>
            ))}
          </nav>
          <button type="button" className="silicon-primary" onClick={() => goStep(0)}>
            <Play aria-hidden="true" className="size-3.5" />
            {t(($) => $.tour_start)}
          </button>
        </div>

        <section className="silicon-kpis" aria-label={t(($) => $.title)}>
          {view.kpis.map((kpi) => {
            const body = (
              <>
                <span className="silicon-kpi-label">
                  {t(($) => $.kpi[kpi.id])}
                  {kpi.id === "runs" ? (
                    <span className="silicon-kpi-sub">{t(($) => $.kpi.failed, { n: view.failedToday })}</span>
                  ) : kpi.id === "tokens" ? (
                    <span className="silicon-kpi-sub">{t(($) => $.kpi.today)}</span>
                  ) : kpi.id === "cost" ? (
                    <span className="silicon-kpi-sub">{t(($) => $.kpi.official, { cost: formatUsd(view.officialCost) })}</span>
                  ) : null}
                </span>
                <span className={`silicon-kpi-value${kpi.danger ? " is-danger" : ""}`}>
                  {kpi.value}
                  {kpi.of ? <small>{kpi.of}</small> : null}
                  {kpi.unit ? <span className="silicon-kpi-unit">{kpi.unit}</span> : null}
                </span>
              </>
            );
            return kpi.click === "review" ? (
              <button key={kpi.id} type="button" className="silicon-kpi" onClick={openReview}>
                {body}
              </button>
            ) : (
              <div key={kpi.id} className="silicon-kpi">
                {body}
              </div>
            );
          })}
        </section>

        {tourStep !== null ? (
          <section className="silicon-tour-banner" aria-live="polite">
            <h1>{steps[tourStep]?.h}</h1>
            <p>{steps[tourStep]?.p}</p>
          </section>
        ) : null}

        <section className="silicon-scene-wrap" ref={wrapRef} aria-label={t(($) => $.title)}>
          <div className="silicon-panels" ref={panelsRef} />
          <canvas className="silicon-canvas" ref={canvasRef} aria-hidden="true" />
          <div className="silicon-labels" ref={labelsRef} />
        </section>

        {toast ? (
          <div className="silicon-toast" role="status">
            {toast}
          </div>
        ) : null}
      </div>

      <aside className="silicon-panel" hidden={!panel} aria-label={t(($) => $.title)}>
        {panel ? (
          <>
            <button type="button" className="silicon-panel-close" onClick={closePanel}>
              <X aria-hidden="true" className="size-3.5" />
              {t(($) => $.close)}
            </button>
            {panel.kind === "cluster" ? (
              <>
                <h2>{panel.cluster.name}</h2>
                <p className={`silicon-st ${panel.cluster.state}`}>{stateLabel(panel.cluster)}</p>
                <p className="silicon-task">
                  {panel.cluster.teamName} · {panel.cluster.name}
                </p>
                <table>
                  <tbody>
                    <tr>
                      <th>{t(($) => $.panel.team)}</th>
                      <td>{panel.cluster.teamName}</td>
                    </tr>
                    <tr>
                      <th>{t(($) => $.panel.workspace)}</th>
                      <td>{panel.cluster.workspace}</td>
                    </tr>
                    <tr>
                      <th>{t(($) => $.panel.agent)}</th>
                      <td>{panel.cluster.agent?.name ?? "—"}</td>
                    </tr>
                    <tr>
                      <th>{t(($) => $.panel.helpers)}</th>
                      <td>{panel.cluster.count}</td>
                    </tr>
                    {panel.cluster.state === "review" || panel.cluster.state === "blocked" ? (
                      <tr>
                        <th>{t(($) => $.panel.wait)}</th>
                        <td>{dur(panel.cluster.waitMinutes)}</td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </>
            ) : null}
            {panel.kind === "heart" ? (
              <>
                <h2>{view.heart.name}</h2>
                <p className="silicon-st work">{t(($) => $.panel.state_work)}</p>
                <p className="silicon-task">{t(($) => $.panel.heart_note)}</p>
                <table>
                  <tbody>
                    <tr>
                      <th>{t(($) => $.panel.agent)}</th>
                      <td>{view.heart.agent?.name ?? "—"}</td>
                    </tr>
                    <tr>
                      <th>{t(($) => $.panel.helpers)}</th>
                      <td>{view.heart.count}</td>
                    </tr>
                    <tr>
                      <th>{t(($) => $.panel.workspace)}</th>
                      <td>{t(($) => $.scope_line, { n: view.workspaceTotal })}</td>
                    </tr>
                  </tbody>
                </table>
              </>
            ) : null}
            {panel.kind === "idle" ? (
              <>
                <h2>{view.idle.name}</h2>
                <p className="silicon-st idle">{t(($) => $.panel.state_idle)}</p>
                <p className="silicon-task">{t(($) => $.panel.idle_note)}</p>
                <table>
                  <tbody>
                    <tr>
                      <th>{t(($) => $.panel.helpers)}</th>
                      <td>{view.idle.count}</td>
                    </tr>
                  </tbody>
                </table>
              </>
            ) : null}
            {panel.kind === "review" ? (
              <>
                <h2>{t(($) => $.panel.review_title, { n: view.reviewIssues })}</h2>
                <p className="silicon-st review">{t(($) => $.panel.review_sub, { wait: dur(reviewWait) })}</p>
                <p className="silicon-task">{t(($) => $.panel.review_hint, { n: view.review.length })}</p>
                <ul className="silicon-waits">
                  {view.review.map((issue) => (
                    <li key={issue.id}>
                      <button type="button" onClick={() => openIssue(issue)}>
                        <b>
                          {issue.workspace}
                          {issue.squad ? ` · ${issue.squad}` : ""}
                        </b>
                        <strong>{dur(issue.waitMinutes)}</strong>
                        <span>
                          {issue.identifier} {issue.title}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {panel.kind === "done" ? (
              <>
                <h2>
                  {panel.queue === "writing"
                    ? t(($) => $.panel.queue_title_writing, { n: view.queue.writing })
                    : panel.queue === "merging"
                      ? t(($) => $.panel.queue_title_merging, { n: view.queue.merging })
                      : t(($) => $.panel.queue_title_done, { n: view.queue.done })}
                </h2>
                <p className="silicon-st work">{t(($) => $.panel.state_work)}</p>
                <p className="silicon-task">
                  {panel.queue === "writing"
                    ? t(($) => $.panel.queue_note_writing)
                    : panel.queue === "merging"
                      ? t(($) => $.panel.queue_note_merging)
                      : t(($) => $.panel.queue_note_done)}
                </p>
                <table>
                  <tbody>
                    <tr>
                      <th>{t(($) => $.panel.writing)}</th>
                      <td>{view.queue.writing}</td>
                    </tr>
                    <tr>
                      <th>{t(($) => $.panel.merging)}</th>
                      <td>{view.queue.merging}</td>
                    </tr>
                    <tr>
                      <th>{t(($) => $.panel.done)}</th>
                      <td>{view.queue.done}</td>
                    </tr>
                  </tbody>
                </table>
              </>
            ) : null}
          </>
        ) : null}
      </aside>

      {tourStep !== null ? (
        <div className="silicon-tour" role="dialog" aria-label={t(($) => $.tour_start)}>
          <button type="button" onClick={() => goStep(tourStep - 1)} disabled={tourStep === 0}>
            <ChevronLeft aria-hidden="true" className="size-4" />
            {t(($) => $.tour_prev)}
          </button>
          <span>
            {tourStep + 1} / {steps.length}
          </span>
          <button type="button" className="silicon-primary" onClick={() => goStep(tourStep + 1)} disabled={tourStep === steps.length - 1}>
            {t(($) => $.tour_next)}
            <ChevronRight aria-hidden="true" className="size-4" />
          </button>
          <button type="button" onClick={quitTour}>
            {t(($) => $.tour_quit)}
          </button>
        </div>
      ) : null}
    </>
  );
}
