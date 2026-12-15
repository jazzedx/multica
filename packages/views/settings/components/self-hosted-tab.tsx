"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "@multica/core/auth";
import { useWorkspaceId } from "@multica/core/hooks";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import { memberListOptions } from "@multica/core/workspace/queries";
import type { MemberWithUser } from "@multica/core/types";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { useT } from "../../i18n";
import {
  buildRuntimeMachines,
  partitionMachinesByKind,
  type RuntimeMachine,
} from "../../runtimes/components/runtime-machines";
import {
  MachineKindBadge,
  MachineKindSelect,
  MachineKindText,
  MachineLabelsEditor,
  MachineLabelsText,
  machineEditPermissions,
} from "../../runtimes/components/machine-kind";
import { machineIcon } from "../../runtimes/components/shared";
import { ServiceAccountSection } from "./service-account-section";
import {
  SettingsCard,
  SettingsReadOnlyNotice,
  SettingsRow,
  SettingsSection,
  SettingsTab,
} from "./settings-layout";

/**
 * Self-hosted cloud: owners and admins decide which machines are workspace
 * machines and label them. Every daemon machine of the workspace is listed,
 * self-hosted ones first.
 */
export function SelfHostedTab() {
  const wsId = useWorkspaceId();
  return <SelfHostedMachines key={wsId} wsId={wsId} />;
}

function SelfHostedMachines({ wsId }: { wsId: string }) {
  const { t } = useT("settings");
  const currentUserId = useAuthStore((state) => state.user?.id ?? null);
  const { data: runtimes = [], isLoading } = useQuery(runtimeListOptions(wsId));
  const { data: members = [] } = useQuery(memberListOptions(wsId));
  const role = members.find((member) => member.user_id === currentUserId)?.role;
  const isAdmin = role === "owner" || role === "admin";

  const machines = useMemo(() => {
    // Vendor-hosted cloud workers and daemon-less rows are not machines the
    // workspace can classify.
    const daemonMachines = buildRuntimeMachines(runtimes, {
      now: Date.now(),
      currentUserId,
    }).filter((machine) => machine.section !== "cloud" && machine.daemonId);
    const { selfHosted, personal } = partitionMachinesByKind(daemonMachines);
    return [...selfHosted, ...personal];
  }, [runtimes, currentUserId]);

  return (
    <SettingsTab
      title={t(($) => $.self_hosted.title)}
      description={t(($) => $.self_hosted.description)}
      scope="workspace"
    >
      {role && !isAdmin ? <SettingsReadOnlyNotice wsId={wsId} /> : null}
      {isAdmin ? <ServiceAccountSection wsId={wsId} /> : null}
      <SettingsSection title={t(($) => $.self_hosted.machines_title)}>
        <SettingsCard>
          {isLoading ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-5 w-1/2" />
              <Skeleton className="h-5 w-2/3" />
            </div>
          ) : machines.length === 0 ? (
            <p className="px-4 py-6 text-center text-caption text-muted-foreground">
              {t(($) => $.self_hosted.empty)}
            </p>
          ) : (
            machines.map((machine) => (
              <MachineRow
                key={machine.id}
                wsId={wsId}
                machine={machine}
                members={members}
                {...machineEditPermissions(machine, { isAdmin, currentUserId })}
              />
            ))
          )}
        </SettingsCard>
      </SettingsSection>
    </SettingsTab>
  );
}

function MachineRow({
  wsId,
  machine,
  members,
  canEditKind,
  canEditLabels,
}: {
  wsId: string;
  machine: RuntimeMachine;
  members: MemberWithUser[];
  canEditKind: boolean;
  canEditLabels: boolean;
}) {
  const { t } = useT("settings");
  const Icon = machineIcon(machine);
  const ownerId = machine.runtimes[0]?.owner_id ?? null;
  const owner = ownerId
    ? members.find((member) => member.user_id === ownerId)?.name ?? null
    : null;
  const description = [
    owner ? t(($) => $.self_hosted.owner, { name: owner }) : null,
    machine.deviceSummary,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <SettingsRow
      align="start"
      size="select-wide"
      label={
        <span className="flex min-w-0 items-center gap-1.5">
          <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{machine.title}</span>
          <MachineKindBadge machine={machine} />
        </span>
      }
      description={description || undefined}
    >
      <div className="flex flex-col gap-2">
        {canEditKind ? (
          <MachineKindSelect wsId={wsId} machine={machine} />
        ) : (
          <span className="text-caption">
            <MachineKindText machine={machine} />
          </span>
        )}
        <div className="text-caption">
          {canEditLabels ? (
            <MachineLabelsEditor wsId={wsId} machine={machine} />
          ) : (
            <MachineLabelsText labels={machine.labels} />
          )}
        </div>
      </div>
    </SettingsRow>
  );
}
