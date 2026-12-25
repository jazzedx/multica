"use client";

import { useMemo } from "react";
import { humanMembers, isServiceAccountMember } from "@multica/core/workspace/members";
import type { MemberWithUser } from "@multica/core/types";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentMember } from "@multica/core/permissions";
import { Badge } from "@multica/ui/components/ui/badge";
import { buttonVariants } from "@multica/ui/components/ui/button";
import { ActorAvatar } from "../../common/actor-avatar";
import { useT } from "../../i18n";
import { AppLink, useOptionalNavigation } from "../../navigation";
import { SettingsCard, SettingsSection } from "./settings-layout";
import { settingsHref } from "./settings-navigation";

/** Anchor of the service account section on the self-hosted cloud page. */
export const SERVICE_ACCOUNT_ANCHOR = "service-account";

const EMPTY: MemberWithUser[] = [];

/** Splits the member list into people and the workspace service account. */
export function useSplitServiceAccountMembers(all: MemberWithUser[] | undefined) {
  return useMemo(() => {
    const list = all ?? EMPTY;
    return {
      members: humanMembers(list),
      serviceMembers: list.filter(isServiceAccountMember),
    };
  }, [all]);
}

/**
 * The workspace service account, listed apart from the people. It has no
 * role or remove actions: the self-hosted cloud setting adds and removes it,
 * so for owners and admins (the only ones who see that section) each row
 * links there.
 */
export function ServiceAccountMembers({ members }: { members: MemberWithUser[] }) {
  const { t } = useT("settings");
  const nav = useOptionalNavigation();
  const { role } = useCurrentMember(useWorkspaceId());
  if (members.length === 0) return null;
  const canManage = role === "owner" || role === "admin";
  const manageHref =
    canManage &&
    nav &&
    settingsHref(nav.pathname, nav.searchParams, "self-hosted", {
      section: SERVICE_ACCOUNT_ANCHOR,
    });
  return (
    <SettingsSection
      title={t(($) => $.members.service_accounts_title)}
      description={t(($) => $.members.service_accounts_description)}
      className="mt-6"
    >
      <SettingsCard>
        {members.map((member) => (
          <div key={member.id} className="flex items-center gap-3 px-4 py-3">
            <ActorAvatar actorType="member" actorId={member.user_id} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-body font-medium">{member.name}</span>
                <Badge variant="secondary" className="shrink-0">
                  {t(($) => $.members.service_account_badge)}
                </Badge>
              </div>
              <div className="truncate text-caption text-muted-foreground">{member.email}</div>
            </div>
            {manageHref ? (
              <AppLink
                href={manageHref}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                {t(($) => $.members.service_account_manage)}
              </AppLink>
            ) : null}
          </div>
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
