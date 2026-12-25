"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Shield } from "@multica/ui/icons";
import { ActorAvatar } from "@multica/ui/components/common/actor-avatar";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@multica/ui/components/ui/alert-dialog";
import { cn } from "@multica/ui/lib/utils";
import { ApiError } from "@multica/core/api";
import { resolvePublicFileUrl } from "@multica/core/workspace/avatar-url";
import { toast } from "sonner";
import { CollectionPageState } from "@multica/views/layout/collection-page";
import { PAGE_GUTTER, PageHeader } from "@multica/views/layout/page-header";
import { usePlatformT } from "./i18n";
import {
  appointPlatformAdmin,
  platformAdminsOptions,
  platformUsersOptions,
  removePlatformAdmin,
} from "./queries";
import type { PlatformAdmin } from "./queries";
import { canRemove, mergeCandidates } from "./platform-admins-model";

const SEARCH_DEBOUNCE_MS = 250;

function initialsOf(admin: { name: string; email: string }): string {
  return (admin.name || admin.email || "?").charAt(0).toUpperCase();
}

/**
 * Platform administrators (VTX-345): an instance-wide role decoupled from
 * every workspace. The page lists the configured roots and the people they
 * appointed, and — for a root — lets them search any account in the instance
 * and appoint or remove it. Every workspace shows the same list.
 *
 * `embedded` drops the page header and its own scroll container when the page
 * is mounted as a Settings tab (VTX-427); the data and actions stay the same.
 */
export function PlatformAdminsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { t } = usePlatformT();
  const queryClient = useQueryClient();
  const adminsQuery = useQuery(platformAdminsOptions());
  const data = adminsQuery.data;

  const [searchText, setSearchText] = useState("");
  const [pendingRemove, setPendingRemove] = useState<PlatformAdmin | null>(null);
  const [term, setTerm] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(searchText.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const usersQuery = useQuery(platformUsersOptions(term));
  const candidates = mergeCandidates(usersQuery.data ?? []);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["platform-admins"] });
    void queryClient.invalidateQueries({ queryKey: ["global-admins"] });
  };

  const appoint = useMutation({
    mutationFn: (userId: string) => appointPlatformAdmin(userId),
    onSuccess: () => {
      toast.success(t(($) => $.appointed_toast));
      setSearchText("");
      setTerm("");
      invalidate();
    },
    onError: () => toast.error(t(($) => $.action_failed)),
  });

  const remove = useMutation({
    mutationFn: (userId: string) => removePlatformAdmin(userId),
    onSuccess: () => {
      toast.success(t(($) => $.removed_toast));
      setPendingRemove(null);
      invalidate();
    },
    onError: () => {
      toast.error(t(($) => $.action_failed));
      setPendingRemove(null);
    },
  });

  const header = (
    <PageHeader>
      <h1 className="flex min-w-0 items-center gap-2 text-body font-medium">
        <Shield aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{t(($) => $.title)}</span>
      </h1>
    </PageHeader>
  );

  let body: ReactNode;
  if (adminsQuery.isPending) {
    body = (
      <div
        className="space-y-3 rounded-lg border border-border bg-card p-4"
        data-testid="platform-admins-loading"
      >
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  } else if (adminsQuery.isError && !(adminsQuery.error instanceof ApiError && adminsQuery.error.status === 403)) {
    body = (
      <div data-testid="platform-admins-error">
        <CollectionPageState
          role="alert"
          icon={Shield}
          title={t(($) => $.load_error)}
          actions={
            <Button variant="outline" size="sm" onClick={() => void adminsQuery.refetch()}>
              {t(($) => $.retry)}
            </Button>
          }
        />
      </div>
    );
  } else if (adminsQuery.isError || !data || !data.is_platform_admin) {
    body = (
      <div data-testid="platform-admins-forbidden">
        <CollectionPageState
          icon={Shield}
          title={t(($) => $.forbidden_title)}
          description={t(($) => $.forbidden_description)}
        />
      </div>
    );
  } else {
    const canManage = data.can_manage;
    const searching = term.length > 0 && usersQuery.isFetching;
    body = (
      <div className="space-y-4">
        {!canManage ? (
          <p className="text-label text-muted-foreground" data-testid="platform-admins-readonly">
            {t(($) => $.readonly_notice)}
          </p>
        ) : null}

        <section
          className="rounded-lg border border-border bg-card"
          data-testid="platform-admins-list"
        >
          {data.admins.length === 0 ? (
            <p className="px-4 py-6 text-center text-label text-muted-foreground" data-testid="platform-admins-empty">
              {t(($) => $.empty)}
            </p>
          ) : (
            data.admins.map((admin, index) => (
              <div key={admin.user_id}>
                {index > 0 ? <div className="border-t border-border" /> : null}
                <div
                  className="flex items-center gap-3 px-4 py-3"
                  data-testid={`platform-admin-${admin.user_id}`}
                >
                  <ActorAvatar
                    name={admin.name || admin.email}
                    initials={initialsOf(admin)}
                    avatarUrl={resolvePublicFileUrl(admin.avatar_url)}
                    size="lg"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-body font-medium">
                        {admin.name || admin.email}
                      </span>
                      <Badge
                        variant="outline"
                        className="shrink-0"
                        data-testid={`platform-admin-source-${admin.user_id}`}
                      >
                        {admin.source === "root"
                          ? t(($) => $.root_badge)
                          : t(($) => $.appointed_badge)}
                      </Badge>
                    </div>
                    <div className="truncate text-caption text-muted-foreground">{admin.email}</div>
                    {admin.source === "root" ? (
                      <p className="text-caption text-muted-foreground">{t(($) => $.root_hint)}</p>
                    ) : null}
                  </div>
                  {canRemove(admin, canManage) ? (
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={t(($) => $.remove_aria, {
                        name: admin.name || admin.email,
                      })}
                      aria-busy={remove.isPending && remove.variables === admin.user_id ? true : undefined}
                      data-testid={`platform-admin-remove-${admin.user_id}`}
                      onClick={() => setPendingRemove(admin)}
                    >
                      {t(($) => $.remove)}
                    </Button>
                  ) : null}
                </div>
              </div>
            ))
          )}
        </section>

        {canManage ? (
          <section
            className="space-y-3 rounded-lg border border-border bg-card p-4"
            data-testid="platform-admins-appoint"
          >
            <Input
              type="search"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder={t(($) => $.appoint_placeholder)}
              aria-label={t(($) => $.appoint_placeholder)}
              data-testid="platform-admins-search"
            />
            {searching ? (
              <p
                className="flex items-center gap-2 text-label text-muted-foreground"
                data-testid="platform-admins-searching"
              >
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />
                {t(($) => $.searching)}
              </p>
            ) : null}
            {!searching && term.length > 0 && candidates.length === 0 ? (
              <p className="text-label text-muted-foreground" data-testid="platform-admins-no-match">
                {t(($) => $.no_match)}
              </p>
            ) : null}
            {!searching && candidates.length > 0 ? (
              <div className="rounded-md border border-border" data-testid="platform-admins-results">
                {candidates.map((candidate, index) => (
                  <div key={candidate.id}>
                    {index > 0 ? <div className="border-t border-border" /> : null}
                    <div
                      className="flex items-center gap-3 px-3 py-2"
                      data-testid={`platform-user-${candidate.id}`}
                    >
                      <ActorAvatar
                        name={candidate.name || candidate.email}
                        initials={initialsOf(candidate)}
                        avatarUrl={resolvePublicFileUrl(candidate.avatar_url)}
                        size="md"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-body font-medium">
                          {candidate.name || candidate.email}
                        </div>
                        <div className="truncate text-caption text-muted-foreground">
                          {candidate.email}
                        </div>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={candidate.is_platform_admin || appoint.isPending}
                        aria-busy={appoint.isPending && appoint.variables === candidate.id ? true : undefined}
                        data-testid={`platform-user-appoint-${candidate.id}`}
                        onClick={() => appoint.mutate(candidate.id)}
                      >
                        {candidate.is_platform_admin
                          ? t(($) => $.already_admin)
                          : t(($) => $.appoint_action)}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    );
  }

  const content = (
    <>
      <p className="text-label text-muted-foreground" data-testid="platform-admins-subtitle">
        {t(($) => $.subtitle)}
      </p>
      {body}
    </>
  );

  const dialog = pendingRemove ? (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !remove.isPending) setPendingRemove(null);
      }}
    >
      <AlertDialogContent data-testid="platform-admin-remove-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{t(($) => $.remove_confirm_title)}</AlertDialogTitle>
          <AlertDialogDescription>
            {t(($) => $.remove_confirm_description, {
              name: pendingRemove.name || pendingRemove.email,
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>
            {t(($) => $.remove_confirm_cancel)}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={remove.isPending}
            aria-busy={remove.isPending || undefined}
            data-testid="platform-admin-remove-confirm"
            onClick={() => remove.mutate(pendingRemove.user_id)}
          >
            {t(($) => $.remove_confirm_action)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  ) : null;

  if (embedded) {
    return (
      <div className="space-y-4" data-testid="platform-admins-page">
        {content}
        {dialog}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="platform-admins-page">
      {header}
      <div className={cn("min-h-0 flex-1 space-y-4 overflow-y-auto pt-4 pb-6", PAGE_GUTTER)}>
        {content}
      </div>
      {dialog}
    </div>
  );
}
