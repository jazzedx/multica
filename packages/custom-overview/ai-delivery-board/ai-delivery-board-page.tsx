"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import { Bot, Layers, Maximize2, Minimize2, RefreshCw, Shield } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { BoardLiveSync } from "@multica/views/boards/board-live-sync";
import { useViewingTimezone } from "@multica/views/common/use-viewing-timezone";
import { CollectionPageState } from "@multica/views/layout/collection-page";
import { PageHeader } from "@multica/views/layout/page-header";
import { useNavigation } from "@multica/views/navigation";
import { AI_DELIVERY_AUTO_REFRESH_MS, type AiDeliveryWorkspaceOption } from "./ai-delivery-board-model";
import { AiDeliveryBoardView } from "./ai-delivery-board-view";
import { useAiDeliveryBoardT } from "./i18n";
import { aiDeliveryBoardOptions } from "./queries";
import { usePlatformBoardAccess } from "../platform-board/use-platform-board-access";
import "./ai-delivery-board.css";

export function AiDeliveryBoardPage() {
  const { t } = useAiDeliveryBoardT();
  const wsId = useWorkspaceId() ?? "";
  const timezone = useViewingTimezone();
  const navigation = useNavigation();
  const paths = useWorkspacePaths();
  const access = usePlatformBoardAccess();
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [workspace, setWorkspace] = useState("all");
  const [period, setPeriod] = useState("today");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (access.ready && !access.allowed) {
      navigation.replace(paths.boards());
    }
  }, [access.ready, access.allowed, navigation, paths]);

  const query = useQuery({
    ...aiDeliveryBoardOptions(wsId, timezone, workspace, period),
    enabled: access.allowed && !!wsId,
  });
  const data = query.data;
  const refresh = useCallback(() => {
    void query.refetch();
  }, [query]);

  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => setFullscreen(document.fullscreenElement === el));
      return;
    }
    if (document.fullscreenEnabled && el.requestFullscreen) {
      try {
        await el.requestFullscreen();
      } catch {
        setFullscreen(document.fullscreenElement === el);
      }
    }
  }, []);

  const selectedWorkspace = data?.workspaces?.find((item) => item.id === workspace);
  const scopeLine =
    workspace === "all"
      ? data
        ? t(($) => $.scope_line, { n: data.workspaceTotal })
        : ""
      : selectedWorkspace
        ? t(($) => $.workspace_scope_line, { name: selectedWorkspace.name })
        : "";

  const header = (
    <PageHeader>
      <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
        <h1 className="flex min-w-0 items-center gap-2 text-body font-medium">
          <Bot aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{t(($) => $.title)}</span>
        </h1>
        {data ? (
          <span className="truncate text-caption text-muted-foreground" data-testid="scope-line">
            {scopeLine}
          </span>
        ) : null}
        {access.allowed && data ? (
          <BoardLiveSync
            variant="ai-delivery"
            layout="title"
            updatedAt={query.dataUpdatedAt}
            syncing={query.isFetching}
            onRefresh={refresh}
            autoRefresh={autoRefresh}
            intervalMs={AI_DELIVERY_AUTO_REFRESH_MS}
            intervalLabel={t(($) => $.refresh_hint)}
          />
        ) : null}
      </div>
    </PageHeader>
  );

  let body;
  if (!access.allowed) {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <Skeleton className="h-24 w-64 rounded-lg" />
      </div>
    );
  } else if (query.isPending) {
    body = <BoardLoading label={t(($) => $.loading)} />;
  } else if (query.isError && !(query.error instanceof ApiError && query.error.status === 403)) {
    body = (
      <div data-testid="board-error" className="p-5">
        <CollectionPageState
          role="alert"
          icon={Shield}
          title={t(($) => $.error_title)}
          description={t(($) => $.error_description)}
          actions={
            <Button variant="outline" size="sm" onClick={refresh}>
              {t(($) => $.retry)}
            </Button>
          }
        />
      </div>
    );
  } else if (query.isError) {
    body = (
      <div data-testid="board-forbidden" className="p-5">
        <CollectionPageState
          icon={Shield}
          title={t(($) => $.forbidden_title)}
          description={t(($) => $.forbidden_description)}
        />
      </div>
    );
  } else if (!data || data.kpis.length === 0) {
    body = (
      <div data-testid="board-empty" className="p-5">
        <CollectionPageState
          icon={Bot}
          title={t(($) => $.empty_title)}
          description={t(($) => $.empty_description)}
        />
      </div>
    );
  } else {
    body = (
      <div
        data-testid="board-scroll"
        className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
      >
        <div
          data-testid="board-content"
          className="ai-board-canvas mx-auto flex w-full flex-col gap-3 p-5"
        >
          <div className="flex flex-wrap items-center gap-2" data-testid="board-controls">
            <WorkspaceControl
              value={workspace}
              workspaces={data.workspaces ?? []}
              onChange={setWorkspace}
            />
            <PeriodControl value={period} onChange={setPeriod} />
            {data.summary ? (
              <span
                className="min-w-0 flex-1 truncate text-caption text-muted-foreground"
                data-testid="board-summary"
              >
                {data.summary}
              </span>
            ) : null}
            <Button
              data-testid="ai-refresh"
              variant="outline"
              size="sm"
              onClick={refresh}
              disabled={query.isFetching}
            >
              <RefreshCw aria-hidden="true" className="size-3.5" />
              {t(($) => $.refresh)}
            </Button>
            <Button
              data-testid="ai-auto-refresh"
              variant={autoRefresh ? "secondary" : "outline"}
              size="sm"
              aria-pressed={autoRefresh}
              onClick={() => setAutoRefresh((value) => !value)}
            >
              {t(($) => $.auto_refresh)}
            </Button>
            <Button
              data-testid="ai-fullscreen"
              variant="outline"
              size="sm"
              aria-pressed={fullscreen}
              onClick={() => void toggleFullscreen()}
            >
              {fullscreen ? (
                <Minimize2 aria-hidden="true" className="size-3.5" />
              ) : (
                <Maximize2 aria-hidden="true" className="size-3.5" />
              )}
              {fullscreen ? t(($) => $.exit_fullscreen) : t(($) => $.fullscreen)}
            </Button>
          </div>
          <AiDeliveryBoardView snapshot={data} />
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="ai-delivery-board flex h-full min-h-0 flex-col bg-page-canvas">
      {header}
      {body}
    </div>
  );
}

function WorkspaceControl({
  value,
  workspaces,
  onChange,
}: {
  value: string;
  workspaces: AiDeliveryWorkspaceOption[];
  onChange: (value: string) => void;
}) {
  const { t } = useAiDeliveryBoardT();
  const items = [
    { value: "all", label: t(($) => $.workspace_all) },
    ...workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name || workspace.id })),
  ];
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next) onChange(next);
      }}
      items={items}
    >
      <SelectTrigger
        size="sm"
        className="h-8 min-w-0 max-w-72 gap-1.5"
        aria-label={t(($) => $.workspace_label)}
        data-testid="workspace-select"
      >
        <Layers aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 text-muted-foreground">{t(($) => $.workspace_label)}</span>
        <SelectValue className="min-w-0">
          {(selected) => {
            const label = items.find((item) => item.value === selected)?.label ?? "";
            return (
              <span className="min-w-0 truncate font-medium text-foreground" title={label}>
                {label}
              </span>
            );
          }}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false} side="bottom" width="content">
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const PERIOD_OPTIONS = [
  { value: "today", key: "period_today" },
  { value: "7d", key: "period_7" },
  { value: "30d", key: "period_30" },
  { value: "90d", key: "period_90" },
] as const;

function PeriodControl({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useAiDeliveryBoardT();
  return (
    <div
      role="group"
      aria-label={t(($) => $.period_label)}
      className="inline-flex rounded-md bg-muted p-0.5"
    >
      {PERIOD_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          data-testid={`period-${option.value}`}
          onClick={() => onChange(option.value)}
          className={cn(
            "h-7 rounded-sm px-2.5 text-caption transition-colors outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
            value === option.value
              ? "bg-card font-medium text-foreground shadow-surface"
              : "text-muted-foreground",
          )}
        >
          {t(($) => $[option.key])}
        </button>
      ))}
    </div>
  );
}

function BoardLoading({ label }: { label: string }) {
  return (
    <div
      className="ai-board-canvas mx-auto flex w-full flex-col gap-3 p-5"
      data-testid="board-loading"
      role="status"
      aria-label={label}
    >
      <Skeleton className="h-8 w-72 rounded-lg" />
      <Skeleton className="h-24 rounded-lg" />
      <Skeleton className="h-[560px] rounded-lg" />
    </div>
  );
}
