"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, Brain, CalendarDays, CheckCircle2, Clock, Coins, GitBranch, Layers, MessageSquare, Wrench, X } from "@multica/ui/icons";
import { Avatar, AvatarFallback, AvatarImage } from "@multica/ui/components/ui/avatar";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Card } from "@multica/ui/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { issueRouteRef, paths } from "@multica/core/paths";
import { useWorkspaceId } from "@multica/core/hooks";
import { useViewingTimezone } from "@multica/views/common/use-viewing-timezone";
import { useNavigation } from "@multica/views/navigation";
import { useSiliconBoardT } from "./i18n";
import {
  dur,
  formatUsd,
  type SiliconAgent,
  type SiliconBoardViewModel,
  type SiliconKpi,
  type SiliconStageKey,
  type SiliconTask,
  type SiliconTrajectoryItem,
  type SiliconWorkspaceOption,
} from "./silicon-board-model";
import { createSiliconScene } from "./silicon-board-scene";
import { siliconAgentDetailOptions } from "./queries";
import "./silicon-board.css";

const KPI_ICONS: Record<SiliconKpi["id"], typeof Activity> = {
  working: Activity,
  review: Clock,
  runs: GitBranch,
  tokens: Coins,
  cost: Layers,
};

const REVIEW_STATUSES = new Set(["in_review", "started_5", "verify", "dai_ren_que_ren"]);

function cleanTrigger(text?: string): string {
  if (!text) return "";
  return text
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "[图片]")
    .replace(/\s+/g, " ")
    .trim();
}

function initials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "AI";
  const chars = [...trimmed];
  return chars.slice(0, 2).join("").toUpperCase();
}

function trajectoryIcon(type: string) {
  switch (type) {
    case "thinking":
      return Brain;
    case "tool_use":
      return Wrench;
    case "tool_result":
      return CheckCircle2;
    default:
      return MessageSquare;
  }
}

function taskStatusVariant(status: string): "success" | "info" | "warning" | "destructive" | "neutral" {
  switch (status) {
    case "running":
      return "info";
    case "completed":
      return "success";
    case "failed":
      return "destructive";
    case "queued":
      return "warning";
    default:
      return "neutral";
  }
}

const PERIOD_OPTIONS = [1, 7, 30, 90] as const;

export function SiliconBoardView({
  view,
  workspace,
  days,
  workspaces,
  onWorkspaceChange,
  onDaysChange,
}: {
  view: SiliconBoardViewModel;
  workspace: string;
  days: number;
  workspaces: SiliconWorkspaceOption[];
  onWorkspaceChange: (value: string) => void;
  onDaysChange: (value: number) => void;
}) {
  const { t } = useSiliconBoardT();
  const navigation = useNavigation();
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<ReturnType<typeof createSiliconScene> | null>(null);

  const wsId = useWorkspaceId() ?? "";
  const tz = useViewingTimezone();
  const [selectedAgent, setSelectedAgent] = useState<SiliconAgent | null>(null);
  const [selectedStage, setSelectedStage] = useState<SiliconStageKey | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const detailQuery = useQuery({
    ...siliconAgentDetailOptions(wsId, selectedAgent?.id ?? "", tz, days),
    enabled: !!selectedAgent && !!wsId,
  });
  const selectedDetail = detailQuery.data ?? selectedAgent;

  const closePanel = useCallback(() => {
    setSelectedAgent(null);
    setSelectedStage(null);
    setReviewOpen(false);
    sceneRef.current?.select(null);
    sceneRef.current?.setPanel(false);
    sceneRef.current?.focusOn({ kind: "all" });
  }, []);

  const openAgent = useCallback((agent: SiliconAgent) => {
    setSelectedAgent(agent);
    setSelectedStage(null);
    setReviewOpen(false);
    sceneRef.current?.select(agent.id);
    sceneRef.current?.setPanel(true);
    sceneRef.current?.focusOn({ kind: "agent", agentId: agent.id });
  }, []);

  const openStage = useCallback((stage: SiliconStageKey) => {
    setSelectedStage(stage);
    setSelectedAgent(null);
    setReviewOpen(false);
    sceneRef.current?.select(null);
    sceneRef.current?.setPanel(true);
    sceneRef.current?.focusOn({ kind: "stage", stage });
  }, []);

  const openReview = useCallback(() => {
    setReviewOpen(true);
    setSelectedAgent(null);
    setSelectedStage(null);
    sceneRef.current?.select(null);
    sceneRef.current?.setPanel(true);
    sceneRef.current?.focusOn({ kind: "all" });
  }, []);

  const openIssue = useCallback(
    (agent: SiliconAgent) => {
      const task = agent.task;
      if (!task?.issueId) return;
      const href = paths
        .workspace(agent.workspaceSlug)
        .issueDetail(issueRouteRef({ id: task.issueId, identifier: task.issueIdentifier ?? null }));
      navigation.push(href);
    },
    [navigation]
  );

  const handlersRef = useRef({ openAgent, openStage, openReview });
  useEffect(() => {
    handlersRef.current = { openAgent, openStage, openReview };
  }, [openAgent, openStage, openReview]);
  const sceneCallbacks = useMemo(
    () => ({
      onAgent: (agent: SiliconAgent) => handlersRef.current.openAgent(agent),
      onStage: (stage: SiliconStageKey) => handlersRef.current.openStage(stage),
    }),
    []
  );

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    const labels = labelsRef.current;
    if (!wrap || !canvas || !labels) return;
    labels.replaceChildren();
    const controller = createSiliconScene({ host: wrap, canvas, labels, view, ...sceneCallbacks });
    sceneRef.current = controller;
    return () => {
      controller.dispose();
      sceneRef.current = null;
    };
  }, [view, sceneCallbacks]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (selectedAgent || selectedStage || reviewOpen)) closePanel();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [closePanel, reviewOpen, selectedAgent, selectedStage]);

  const stageName = useCallback(
    (key: SiliconStageKey) => t(($) => $.stages[key]),
    [t]
  );

  const reviewAgents = useMemo(
    () => view.agents.filter((agent) => agent.task?.issueStatus && REVIEW_STATUSES.has(agent.task.issueStatus)),
    [view.agents]
  );

  const stageAgentsAll = useMemo(() => {
    if (!selectedStage) return [];
    return view.agents
      .filter((agent) => agent.stage === selectedStage)
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === "working" ? -1 : 1;
        return b.runsToday - a.runsToday;
      });
  }, [selectedStage, view.agents]);
  const stageAgents = stageAgentsAll.slice(0, 80);

  const panelOpen = !!(selectedAgent || selectedStage || reviewOpen);

  const taskStatusLabel = (status: string) => {
    switch (status) {
      case "running":
        return t(($) => $.panel.task_status_running);
      case "queued":
        return t(($) => $.panel.task_status_queued);
      case "completed":
        return t(($) => $.panel.task_status_completed);
      case "failed":
        return t(($) => $.panel.task_status_failed);
      case "cancelled":
        return t(($) => $.panel.task_status_cancelled);
      default:
        return status;
    }
  };

  const trajectoryTypeLabel = (type: string) => {
    switch (type) {
      case "thinking":
        return t(($) => $.panel.type_thinking);
      case "tool_use":
        return t(($) => $.panel.type_tool_use);
      case "tool_result":
        return t(($) => $.panel.type_tool_result);
      default:
        return t(($) => $.panel.type_text);
    }
  };

  const renderTask = (task: SiliconTask) => (
    <div className="silicon-task-card">
      <div className="silicon-task-head">
        <span className="silicon-task-label">{t(($) => $.panel.task)}</span>
        <Badge variant={taskStatusVariant(task.status)} size="sm" dot>
          {taskStatusLabel(task.status)}
        </Badge>
      </div>
      <div className="silicon-task-title">
        {task.issueIdentifier ? <span className="silicon-task-id">{task.issueIdentifier}</span> : null}
        <span>{task.issueTitle || cleanTrigger(task.triggerSummary) || t(($) => $.panel.no_task)}</span>
      </div>
      <div className="silicon-task-meta">
        <span>
          {t(($) => $.panel.duration)} {dur(task.durationMinutes)}
        </span>
        <span>{t(($) => $.panel.attempt, { n: task.attempt })}</span>
      </div>
      {task.triggerSummary && task.issueTitle ? (
        <p className="silicon-task-note">
          <span>{t(($) => $.panel.trigger)}</span>
          {cleanTrigger(task.triggerSummary)}
        </p>
      ) : null}
      {task.handoffNote ? (
        <p className="silicon-task-note">
          <span>{t(($) => $.panel.handoff)}</span>
          {task.handoffNote}
        </p>
      ) : null}
      {task.error ? (
        <p className="silicon-task-error">
          <span>{t(($) => $.panel.error)}</span>
          {task.error}
        </p>
      ) : null}
    </div>
  );

  const renderTrajectory = (items: SiliconTrajectoryItem[]) => (
    <div className="silicon-trajectory">
      <div className="silicon-section-title">{t(($) => $.panel.trajectory)}</div>
      {items.length === 0 ? (
        <p className="silicon-empty-note">{t(($) => $.panel.trajectory_empty)}</p>
      ) : (
        <ol className="silicon-trace-list">
          {items.map((item) => {
            const Icon = trajectoryIcon(item.type);
            const label = trajectoryTypeLabel(item.type);
            const time = item.createdAt
              ? new Date(item.createdAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" })
              : "";
            return (
              <li key={`${item.seq}-${item.createdAt}`} className={`silicon-trace-item is-${item.type}`}>
                <span className="silicon-trace-icon">
                  <Icon aria-hidden="true" className="size-3.5" />
                </span>
                <div className="silicon-trace-body">
                  <div className="silicon-trace-head">
                    <span className="silicon-trace-type">
                      {label}
                      {item.tool ? ` · ${item.tool}` : ""}
                    </span>
                    <span className="silicon-trace-time">{time}</span>
                  </div>
                  {item.content ? <p className="silicon-trace-content">{item.content}</p> : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );

  return (
    <>
      <div className="silicon-board">
        <div className="silicon-controls">
          <Select
            value={workspace}
            onValueChange={(next) => {
              if (next) onWorkspaceChange(next);
            }}
            items={[
              { value: "all", label: t(($) => $.workspace_all) },
              ...workspaces.map((item) => ({ value: item.id, label: item.name || item.id })),
            ]}
          >
            <SelectTrigger size="sm" className="h-8 min-w-0 max-w-72 gap-1.5" aria-label={t(($) => $.workspace_label)}>
              <Layers aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="shrink-0 text-muted-foreground">{t(($) => $.workspace_label)}</span>
              <SelectValue className="min-w-0">
                {(selected) => (
                  <span className="min-w-0 truncate font-medium text-foreground">
                    {selected === "all"
                      ? t(($) => $.workspace_all)
                      : workspaces.find((item) => item.id === selected)?.name ?? selected}
                  </span>
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="start" alignItemWithTrigger={false} side="bottom" width="content">
              <SelectItem value="all">{t(($) => $.workspace_all)}</SelectItem>
              {workspaces.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name || item.id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={String(days)}
            onValueChange={(next) => {
              if (next) onDaysChange(Number(next));
            }}
            items={PERIOD_OPTIONS.map((value) => ({
              value: String(value),
              label:
                value === 1
                  ? t(($) => $.period.today)
                  : value === 7
                    ? t(($) => $.period.d7)
                    : value === 30
                      ? t(($) => $.period.d30)
                      : t(($) => $.period.d90),
            }))}
          >
            <SelectTrigger size="sm" className="h-8 min-w-0 gap-1.5" aria-label={t(($) => $.period_label)}>
              <CalendarDays aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="shrink-0 text-muted-foreground">{t(($) => $.period_label)}</span>
              <SelectValue>
                {(selected) => (
                  <span className="font-medium text-foreground">
                    {selected === "1"
                      ? t(($) => $.period.today)
                      : selected === "7"
                        ? t(($) => $.period.d7)
                        : selected === "30"
                          ? t(($) => $.period.d30)
                          : t(($) => $.period.d90)}
                  </span>
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="start" alignItemWithTrigger={false} side="bottom" width="content">
              {PERIOD_OPTIONS.map((value) => (
                <SelectItem key={value} value={String(value)}>
                  {value === 1
                    ? t(($) => $.period.today)
                    : value === 7
                      ? t(($) => $.period.d7)
                      : value === 30
                        ? t(($) => $.period.d30)
                        : t(($) => $.period.d90)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <section className="silicon-stats" aria-label={t(($) => $.title)}>
          {view.kpis.map((kpi) => {
            const Icon = KPI_ICONS[kpi.id];
            const sub =
              kpi.id === "runs"
                ? t(($) => $.kpi.failed, { n: view.failedToday })
                : kpi.id === "tokens"
                  ? t(($) => (view.days === 7 ? $.period.d7 : view.days === 30 ? $.period.d30 : view.days === 90 ? $.period.d90 : $.period.today))
                  : kpi.id === "cost"
                    ? t(($) => $.kpi.official, { cost: formatUsd(view.officialCost) })
                    : null;
            const content = (
              <>
                <span className={`silicon-stat-icon${kpi.danger ? " is-danger" : ""}`}>
                  <Icon aria-hidden="true" className="size-4" />
                </span>
                <span className="silicon-stat-body">
                  <span className="silicon-stat-label">{t(($) => $.kpi[kpi.id])}</span>
                  <span className="silicon-stat-value-row">
                    <span className={`silicon-stat-value${kpi.danger ? " is-danger" : ""}`}>{kpi.value}</span>
                    {kpi.of ? <span className="silicon-stat-of">{kpi.of}</span> : null}
                    {sub ? <span className="silicon-stat-sub">{sub}</span> : null}
                  </span>
                </span>
              </>
            );
            return kpi.id === "review" ? (
              <button key={kpi.id} type="button" className="silicon-stat" onClick={openReview}>
                {content}
              </button>
            ) : (
              <div key={kpi.id} className="silicon-stat">
                {content}
              </div>
            );
          })}
        </section>

        <Card size="sm" className="silicon-scene-card">
          <div className="silicon-scene-wrap" ref={wrapRef} aria-label={t(($) => $.title)}>
            <canvas className="silicon-canvas" ref={canvasRef} aria-hidden="true" />
            <div className="silicon-labels" ref={labelsRef} />
            <div className="silicon-legend">
              <span className="silicon-legend-title">{t(($) => $.legend.title)}</span>
              <span className="silicon-legend-item">
                <i className="silicon-legend-dot is-working" />
                {t(($) => $.legend.working)}
              </span>
              <span className="silicon-legend-item">
                <i className="silicon-legend-dot is-idle" />
                {t(($) => $.legend.idle)}
              </span>
              <span className="silicon-legend-item">
                <i className="silicon-legend-dot is-offline" />
                {t(($) => $.legend.offline)}
              </span>
              <span className="silicon-legend-sep" />
              <span className="silicon-legend-item">
                <i className="silicon-legend-line is-handoff" />
                {t(($) => $.legend.handoff)}
              </span>
              <span className="silicon-legend-item">
                <i className="silicon-legend-line is-issue" />
                {t(($) => $.legend.issue)}
              </span>
              <span className="silicon-legend-item">
                <i className="silicon-legend-line is-squad" />
                {t(($) => $.legend.squad)}
              </span>
            </div>
          </div>
        </Card>
      </div>

      <aside className="silicon-panel" hidden={!panelOpen} aria-label={t(($) => $.title)}>
        {selectedDetail ? (
          <>
            <div className="silicon-panel-head">
              <Avatar size="lg">
                {selectedDetail.avatarUrl ? <AvatarImage src={selectedDetail.avatarUrl} alt="" /> : null}
                <AvatarFallback>{initials(selectedDetail.name)}</AvatarFallback>
              </Avatar>
              <div className="silicon-panel-identity">
                <h2>{selectedDetail.name}</h2>
                <div className="silicon-panel-badges">
                  <Badge
                    variant={
                      selectedDetail.status === "working"
                        ? "success"
                        : selectedDetail.status === "idle"
                          ? "warning"
                          : "neutral"
                    }
                    size="sm"
                    dot
                    live={selectedDetail.status === "working"}
                  >
                    {t(($) => $.status[selectedDetail.status])}
                  </Badge>
                  <Badge variant="outline" size="sm">
                    {stageName(selectedDetail.stage)}
                  </Badge>
                </div>
              </div>
              <Button variant="ghost" size="sm" aria-label={t(($) => $.close)} onClick={closePanel}>
                <X aria-hidden="true" className="size-4" />
              </Button>
            </div>

            {selectedDetail.role ? <p className="silicon-agent-role">{selectedDetail.role}</p> : null}

            <dl className="silicon-meta">
              {selectedDetail.squadName ? (
                <div>
                  <dt>{t(($) => $.panel.squad)}</dt>
                  <dd>{selectedDetail.squadName}</dd>
                </div>
              ) : null}
              <div>
                <dt>{t(($) => $.panel.workspace)}</dt>
                <dd>{selectedDetail.workspaceName}</dd>
              </div>
              {selectedDetail.model ? (
                <div>
                  <dt>{t(($) => $.panel.model)}</dt>
                  <dd>{selectedDetail.model}</dd>
                </div>
              ) : null}
              <div>
                <dt>{t(($) => $.panel.runs_today)}</dt>
                <dd>
                  {t(($) => $.panel.runs_value, {
                    total: selectedDetail.runsToday,
                    ok: selectedDetail.runsSucceededToday,
                    fail: selectedDetail.runsFailedToday,
                  })}
                </dd>
              </div>
            </dl>

            {selectedDetail.task ? (
              <>
                {renderTask(selectedDetail.task)}
                {selectedDetail.task.issueId ? (
                  <Button variant="outline" size="sm" className="silicon-open-issue" onClick={() => openIssue(selectedDetail)}>
                    {t(($) => $.panel.open_issue)}
                    {selectedDetail.task.issueIdentifier ? ` ${selectedDetail.task.issueIdentifier}` : ""}
                  </Button>
                ) : null}
                {detailQuery.isPending && selectedDetail.task.trajectory.length === 0 ? (
                  <p className="silicon-empty-note">{t(($) => $.panel.loading_detail)}</p>
                ) : (
                  renderTrajectory(selectedDetail.task.trajectory)
                )}
              </>
            ) : detailQuery.isPending ? (
              <p className="silicon-empty-note">{t(($) => $.panel.loading_detail)}</p>
            ) : (
              <p className="silicon-empty-note">{t(($) => $.panel.no_task)}</p>
            )}
          </>
        ) : null}

        {selectedStage ? (
          <>
            <div className="silicon-panel-head">
              <div className="silicon-panel-identity">
                <h2>
                  {t(($) => $.panel.stage_title, {
                    name: stageName(selectedStage),
                    count: stageAgentsAll.length,
                  })}
                </h2>
                <span className="silicon-panel-sub">
                  {t(($) => $.panel.stage_working, {
                    n: stageAgentsAll.filter((agent) => agent.status === "working").length,
                  })}
                </span>
              </div>
              <Button variant="ghost" size="sm" aria-label={t(($) => $.close)} onClick={closePanel}>
                <X aria-hidden="true" className="size-4" />
              </Button>
            </div>
            {stageAgents.length === 0 ? (
              <p className="silicon-empty-note">{t(($) => $.panel.stage_empty)}</p>
            ) : (
              <ul className="silicon-agent-list">
                {stageAgents.map((agent) => (
                  <li key={agent.id}>
                    <button type="button" onClick={() => openAgent(agent)}>
                      <Avatar size="sm">
                        {agent.avatarUrl ? <AvatarImage src={agent.avatarUrl} alt="" /> : null}
                        <AvatarFallback>{initials(agent.name)}</AvatarFallback>
                      </Avatar>
                      <span className="silicon-agent-list-body">
                        <b>{agent.name}</b>
                        <span>{agent.task?.issueTitle || cleanTrigger(agent.task?.triggerSummary) || agent.role}</span>
                      </span>
                      <Badge
                        variant={agent.status === "working" ? "success" : agent.status === "idle" ? "warning" : "neutral"}
                        size="sm"
                        dot
                      >
                        {t(($) => $.status[agent.status])}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : null}

        {reviewOpen ? (
          <>
            <div className="silicon-panel-head">
              <div className="silicon-panel-identity">
                <h2>{t(($) => $.panel.review_title)}</h2>
                <span className="silicon-panel-sub">{view.reviewIssues}</span>
              </div>
              <Button variant="ghost" size="sm" aria-label={t(($) => $.close)} onClick={closePanel}>
                <X aria-hidden="true" className="size-4" />
              </Button>
            </div>
            {reviewAgents.length === 0 ? (
              <p className="silicon-empty-note">{t(($) => $.panel.review_empty)}</p>
            ) : (
              <ul className="silicon-agent-list">
                {reviewAgents.map((agent) => (
                  <li key={agent.id}>
                    <button type="button" onClick={() => openAgent(agent)}>
                      <Avatar size="sm">
                        {agent.avatarUrl ? <AvatarImage src={agent.avatarUrl} alt="" /> : null}
                        <AvatarFallback>{initials(agent.name)}</AvatarFallback>
                      </Avatar>
                      <span className="silicon-agent-list-body">
                        <b>{agent.name}</b>
                        <span>{agent.task?.issueTitle || cleanTrigger(agent.task?.triggerSummary)}</span>
                      </span>
                      <Badge variant="warning" size="sm" dot>
                        {t(($) => $.panel.review_badge)}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : null}
      </aside>
    </>
  );
}
