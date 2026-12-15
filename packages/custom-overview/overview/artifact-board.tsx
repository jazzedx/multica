"use client";

import { useCallback, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "@multica/core/auth";
import { useReducedMotion } from "@multica/core/appearance";
import { useBoardDay } from "@multica/views/boards/use-board-day";
import { useWorkspaceId } from "@multica/core/hooks";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { useT } from "@multica/views/i18n";
import { artifactOptions } from "../queries";

interface ArtifactBoardProps {
  src: string;
  title: string;
  emptyMessage?: string;
}

export function ArtifactBoard({ src, title, emptyMessage }: ArtifactBoardProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const wsId = useWorkspaceId() ?? "";
  const viewer = useAuthStore((s) => s.user?.id ?? "");
  const { calendar, today } = useBoardDay();
  const still = useReducedMotion();
  const query = new URLSearchParams({ tz: calendar.timeZone, today, still: still ? "1" : "0" });
  const board = useQuery(artifactOptions(wsId, viewer, src + "&" + query));
  const { t } = useT("overview");

  const syncTheme = useCallback(() => {
    // A sandboxed srcDoc has an opaque origin. Send only a colour preference.
    const theme = document.documentElement.classList.contains("dark") ? "dark" : "light";
    frameRef.current?.contentWindow?.postMessage({ type: "board-theme", theme }, "*");
  }, []);

  useEffect(() => {
    const themeObserver = new MutationObserver(syncTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => themeObserver.disconnect();
  }, [syncTheme]);

  const retry = (
    <Button size="sm" variant="outline" disabled={board.isFetching} onClick={() => void board.refetch()}>
      {t(($) => $.retry)}
    </Button>
  );
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card">
      {board.isError ? (
        <div
          role="alert"
          className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center text-body text-muted-foreground"
        >
          {t(($) => $.graph_error)}
          {retry}
        </div>
      ) : board.isPending ? (
        <Skeleton className="absolute inset-0 rounded-none" aria-label={t(($) => $.loading)} />
      ) : (
        <>
          {board.data.partial && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-center gap-2 border-b p-2 text-label text-warning"
            >
              {t(($) => $.graph_partial)}
              {retry}
            </div>
          )}
          {!board.data.html ? (
            <p className="m-auto text-label text-muted-foreground">{emptyMessage ?? t(($) => $.graph_empty)}</p>
          ) : (
            <iframe
              key={src}
              ref={frameRef}
              sandbox="allow-scripts"
              srcDoc={board.data.html}
              title={title}
              onLoad={syncTheme}
              className="block min-h-0 w-full flex-1 border-0 bg-card"
            />
          )}
        </>
      )}
    </div>
  );
}
