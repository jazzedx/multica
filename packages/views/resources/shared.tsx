"use client";

import type { ReactNode } from "react";
import { ApiError } from "@multica/core/api/client";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Loader2,
} from "@multica/ui/icons";
import { Button, buttonVariants } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { PageHeader, PAGE_GUTTER, PAGE_RAIL } from "../layout/page-header";
import { AppLink, useNavigation } from "../navigation";
import { useT } from "../i18n";
import type settings from "../locales/en/settings.json";
import { useRestoredScrollRef } from "../platform/scroll-restoration";
import type { FeatureId } from "../feature-map/registry";
import { PageIntro } from "../explain";

export type ResourceTextKey = keyof typeof settings.resources;
export function useResourceText() {
  const { t } = useT("settings");
  return (key: ResourceTextKey) => t(($) => $.resources[key]);
}
export const panel = "rounded-xl border bg-card text-card-foreground";
export const selectClass =
  "h-8 max-w-full rounded-md border border-input bg-background px-2 text-body focus-visible:outline-ring";
export const rowClass =
  "flex min-w-0 items-center gap-3 px-4 py-3 hover:bg-surface-hover focus-visible:outline-ring";
export function ResourcePage({
  title,
  breadcrumb,
  actions,
  children,
  back,
  intro,
}: {
  title: string;
  breadcrumb?: string;
  /** Feature whose one-line purpose sits under the header (list pages only). */
  intro?: FeatureId;
  actions?: ReactNode;
  children: ReactNode;
  back?: { href: string; label: string };
}) {
  const { pathname } = useNavigation();
  const scrollRef = useRestoredScrollRef(pathname);
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-page-canvas">
      {/* A list page names itself once, in the header; a detail page keeps
          its section there and its own name above the content. */}
      <PageHeader>
        {breadcrumb ? (
          <span className="truncate text-body font-medium">{breadcrumb}</span>
        ) : (
          <h1 className="truncate text-body font-medium">{title}</h1>
        )}
      </PageHeader>
      {intro ? <PageIntro feature={intro} /> : null}
      <main
        className="min-h-0 flex-1 overflow-auto"
        ref={scrollRef}
        data-tab-scroll-root={pathname}
      >
        <div className={cn(PAGE_RAIL, PAGE_GUTTER, "space-y-6 py-6")}>
          {back && (
            <AppLink
              href={back.href}
              className={buttonVariants({ variant: "ghost", size: "sm" })}
            >
              <ArrowLeft />
              {back.label}
            </AppLink>
          )}
          {breadcrumb ? (
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="min-w-0 flex-1 break-words text-title font-semibold">
                {title}
              </h1>
              {actions}
            </div>
          ) : actions ? (
            <div className="flex flex-wrap items-center justify-end gap-3">
              {actions}
            </div>
          ) : null}
          {children}
        </div>
      </main>
    </div>
  );
}
export function Section({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-title-sm font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
export function QueryState({
  error,
  retry,
  loading,
  empty,
  children,
}: {
  error?: unknown;
  retry?: () => void;
  loading?: boolean;
  empty?: string;
  children?: ReactNode;
}) {
  const text = useResourceText();
  const denied =
    error instanceof ApiError && (error.status === 403 || error.status === 401);
  const missing = error instanceof ApiError && error.status === 404;
  const message = error
    ? text(denied ? "denied" : missing ? "missing" : "load_error")
    : loading
      ? text("loading")
      : empty;
  if (!message) return <>{children}</>;
  return (
    <div
      className={cn(
        panel,
        "flex flex-wrap items-center gap-3 p-4 text-body text-muted-foreground",
      )}
      role={error ? "alert" : "status"}
    >
      {loading && !error && (
        <Loader2
          aria-hidden="true"
          className="size-4 animate-spin motion-reduce:animate-none"
        />
      )}
      {message}
      {!!error && retry && !denied && (
        <Button variant="outline" size="xs" onClick={retry}>
          {text("retry")}
        </Button>
      )}
    </div>
  );
}
export function patchedParams(
  current: URLSearchParams,
  updates: Record<string, string | null>,
) {
  const next = new URLSearchParams(current);
  for (const [key, value] of Object.entries(updates)) {
    if (value) next.set(key, value);
    else next.delete(key);
  }
  return next;
}
export function withParams(
  path: string,
  current: URLSearchParams,
  updates: Record<string, string | null> = {},
) {
  const search = patchedParams(current, updates).toString();
  return search ? `${path}?${search}` : path;
}
export function pageNumber(value: string | null) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : 1;
}
export function Pager({
  page,
  more,
  change,
}: {
  page: number;
  more: boolean;
  change: (n: number) => void;
}) {
  const text = useResourceText();
  if (page === 1 && !more) return null;
  return (
    <div className="flex items-center justify-end gap-2 text-body tabular-nums">
      <Button
        variant="outline"
        size="xs"
        disabled={page <= 1}
        onClick={() => change(page - 1)}
      >
        <ChevronLeft />
        {text("previous")}
      </Button>
      {page}
      <Button
        variant="outline"
        size="xs"
        disabled={!more}
        onClick={() => change(page + 1)}
      >
        {text("next")}
        <ChevronRight />
      </Button>
    </div>
  );
}
export function Delta({
  added,
  removed,
}: {
  added: number | null;
  removed: number | null;
}) {
  const t = useResourceText();
  return (
    <span className="inline-flex gap-2 whitespace-nowrap font-mono text-caption tabular-nums">
      <span className="text-success" title={t("added")}>
        +{added?.toLocaleString() ?? "—"}
      </span>
      <span className="text-destructive" title={t("removed")}>
        −{removed?.toLocaleString() ?? "—"}
      </span>
    </span>
  );
}
