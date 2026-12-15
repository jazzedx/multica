"use client";

import { useMemo } from "react";
import { humanMembers, isServiceAccountMember } from "@multica/core/workspace/members";
import type { MemberWithUser } from "@multica/core/types";
import { Badge } from "@multica/ui/components/ui/badge";
import { ActorAvatar } from "../../common/actor-avatar";
import { useT } from "../../i18n";
import { SettingsCard, SettingsSection } from "./settings-layout";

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
 * role or remove actions: the self-hosted cloud setting adds and removes it.
 */
export function ServiceAccountMembers({ members }: { members: MemberWithUser[] }) {
  const { t } = useT("settings");
  if (members.length === 0) return null;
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
          </div>
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
