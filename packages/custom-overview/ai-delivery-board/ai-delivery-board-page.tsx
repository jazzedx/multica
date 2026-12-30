"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import { Bot, Maximize2, Minimize2, RefreshCw, Shield } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { BoardLiveSync } from "@multica/views/boards/board-live-sync";
import { useViewingTimezone } from "@multica/views/common/use-viewing-timezone";
import { CollectionPageState } from "@multica/views/layout/collection-page";
import { PageHeader } from "@multica/views/layout/page-header";
import { useNavigation } from "@multica/views/navigation";
import { AI_DELIVERY_AUTO_REFRESH_MS } from "./ai-delivery-board-model";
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
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (access.ready && !access.allowed) {
      navigation.replace(paths.boards());
    }
  }, [access.ready, access.allowed, navigation, paths]);

  const query = useQuery({
    ...aiDeliveryBoardOptions(wsId, timezone),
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

  const header = (
    <PageHeader>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 self-stretch">
        <h1 className="flex min-w-0 items-center gap-2 text-body font-medium">
          <Bot aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{t(($) => $.title)}</span>
        </h1>
        <span className="live-pill">
          <span className="dot" />
          {t(($) => $.live)}
        </span>
        {data ? (
          <span className="hidden truncate text-caption text-muted-foreground sm:inline">
            {t(($) => $.scope_line, { n: data.workspaceTotal })}
          </span>
        ) : null}
        <span className="hidden text-caption text-muted-foreground md:inline">
          {t(($) => $.permission_hint)}
        </span>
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
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <span className="hidden text-caption text-muted-foreground lg:inline">
            {t(($) => $.refresh_hint)}
          </span>
          <Button data-testid="ai-refresh" variant="outline" size="sm" onClick={refresh} disabled={query.isFetching}>
            <RefreshCw aria-hidden="true" className="size-3.5" />
            {t(($) => $.refresh)}
          </Button>
          <Button
            data-testid="ai-auto-refresh"
            variant={autoRefresh ? "brand" : "outline"}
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
      <div data-testid="board-error">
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
      <div data-testid="board-forbidden">
        <CollectionPageState
          icon={Shield}
          title={t(($) => $.forbidden_title)}
          description={t(($) => $.forbidden_description)}
        />
      </div>
    );
  } else if (!data || data.kpis.length === 0) {
    body = (
      <div data-testid="board-empty">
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
          className="ai-board-canvas mx-auto w-full max-w-400"
        >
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

function BoardLoading({ label }: { label: string }) {
  return (
    <div
      className="ai-board-canvas mx-auto w-full max-w-400"
      data-testid="board-loading"
      role="status"
      aria-label={label}
    >
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, index) => (
          <Skeleton key={index} className="h-24 rounded-lg" />
        ))}
      </div>
      <Skeleton className="h-12 rounded-lg" />
      <div className="grid gap-4 lg:grid-cols-3">
        <Skeleton className="h-80 rounded-lg" />
        <Skeleton className="h-80 rounded-lg" />
        <Skeleton className="h-80 rounded-lg" />
      </div>
    </div>
  );
}
