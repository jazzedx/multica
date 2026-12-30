"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import { Bot, RefreshCw, Shield } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { BoardLiveSync } from "@multica/views/boards/board-live-sync";
import { useViewingTimezone } from "@multica/views/common/use-viewing-timezone";
import { CollectionPageState } from "@multica/views/layout/collection-page";
import { PageHeader } from "@multica/views/layout/page-header";
import { useNavigation } from "@multica/views/navigation";
import { usePlatformBoardAccess } from "../platform-board/use-platform-board-access";
import { useSiliconBoardT } from "./i18n";
import { siliconBoardOptions, SILICON_BOARD_AUTO_REFRESH_MS } from "./queries";
import { buildSiliconBoardView } from "./silicon-board-model";
import { SiliconBoardView } from "./silicon-board-view";
import "./silicon-board.css";

export function SiliconBoardPage() {
  const { t } = useSiliconBoardT();
  const wsId = useWorkspaceId() ?? "";
  const timezone = useViewingTimezone();
  const navigation = useNavigation();
  const paths = useWorkspacePaths();
  const access = usePlatformBoardAccess();
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [workspace, setWorkspace] = useState("all");
  const [days, setDays] = useState(1);

  useEffect(() => {
    if (access.ready && !access.allowed) {
      navigation.replace(paths.boards());
    }
  }, [access.ready, access.allowed, navigation, paths]);

  const query = useQuery({
    ...siliconBoardOptions(wsId, timezone, workspace, days),
    enabled: access.allowed && !!wsId,
  });
  const refresh = useCallback(() => {
    void query.refetch();
  }, [query]);

  const view = useMemo(() => (query.data ? buildSiliconBoardView(query.data) : null), [query.data]);

  const header = (
    <PageHeader>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 self-stretch">
        <h1 className="flex min-w-0 items-center gap-2 text-title font-medium">
          <Bot aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
          <span className="truncate">{t(($) => $.title)}</span>
        </h1>
        <span className="silicon-live-pill">
          <span className="dot" />
          {t(($) => $.live)}
        </span>
        {view ? (
          <span className="hidden truncate text-caption text-muted-foreground sm:inline">
            {view.workspace === "all"
              ? t(($) => $.scope_line, { n: view.workspaceTotal })
              : view.workspaceName}
          </span>
        ) : null}
        <span className="hidden text-caption text-muted-foreground md:inline">{t(($) => $.permission_hint)}</span>
        {access.allowed && query.data ? (
          <BoardLiveSync
            variant="silicon"
            layout="title"
            updatedAt={query.dataUpdatedAt}
            syncing={query.isFetching}
            onRefresh={refresh}
            autoRefresh={autoRefresh}
            intervalMs={SILICON_BOARD_AUTO_REFRESH_MS}
            intervalLabel={t(($) => $.refresh_hint)}
          />
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button variant="outline" size="sm" onClick={refresh} disabled={query.isFetching}>
            <RefreshCw aria-hidden="true" className="size-3.5" />
            {t(($) => $.refresh)}
          </Button>
          <Button
            variant={autoRefresh ? "brand" : "outline"}
            size="sm"
            aria-pressed={autoRefresh}
            onClick={() => setAutoRefresh((value) => !value)}
          >
            {t(($) => $.auto_refresh)}
          </Button>
        </div>
      </div>
    </PageHeader>
  );

  if (!access.allowed) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {header}
        <div className="flex flex-1 items-center justify-center">
          <Skeleton className="h-24 w-64 rounded-lg" />
        </div>
      </div>
    );
  }

  let body: ReactNode;
  if (query.isPending) {
    body = (
      <div className="flex flex-1 flex-col gap-3 p-5" role="status" aria-label={t(($) => $.loading)}>
        <Skeleton className="h-24 rounded-lg" />
        <Skeleton className="h-96 rounded-lg" />
      </div>
    );
  } else if (query.isError && !(query.error instanceof ApiError && query.error.status === 403)) {
    body = (
      <CollectionPageState
        role="alert"
        icon={Bot}
        title={t(($) => $.error_title)}
        description={t(($) => $.error_description)}
        actions={
          <Button variant="outline" size="sm" onClick={refresh}>
            {t(($) => $.retry)}
          </Button>
        }
      />
    );
  } else if (query.isError || !view) {
    body = <CollectionPageState icon={Shield} title={t(($) => $.forbidden_title)} description={t(($) => $.forbidden_description)} />;
  } else if (view.agents.length === 0) {
    body = <CollectionPageState icon={Bot} title={t(($) => $.empty_title)} description={t(($) => $.empty_description)} />;
  } else {
    body = (
      <SiliconBoardView
        view={view}
        workspace={workspace}
        days={days}
        workspaces={view.workspaces}
        onWorkspaceChange={setWorkspace}
        onDaysChange={setDays}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {header}
      {body}
    </div>
  );
}
