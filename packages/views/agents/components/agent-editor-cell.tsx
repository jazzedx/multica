"use client";

import type { Agent, MemberWithUser } from "@multica/core/types";
import { useWorkspacePaths } from "@multica/core/paths";
import { Button } from "@multica/ui/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@multica/ui/components/ui/popover";
import { ChevronDown, Users } from "@multica/ui/icons";
import { ActorAvatar } from "../../common/actor-avatar";
import { useT } from "../../i18n";
import { useNavigation } from "../../navigation";

function nameOf(person: MemberWithUser) {
  return person.name || person.email;
}

function People({ label, people, empty }: { label: string; people: MemberWithUser[]; empty?: string }) {
  return (
    <section className="space-y-1">
      <h3 className="text-caption font-medium text-muted-foreground">{label}</h3>
      {people.length === 0 && <p>{empty || "—"}</p>}
      {people.map((person) => (
        <div key={person.user_id} className="flex items-center gap-2 py-0.5">
          <ActorAvatar actorType="member" actorId={person.user_id} size="sm" />
          <span className="min-w-0 wrap-anywhere">{nameOf(person)}</span>
        </div>
      ))}
    </section>
  );
}

export function AgentEditorCell({
  agent, owner, managers, editors, retry, compact,
}: {
  agent: Agent;
  owner: MemberWithUser | null;
  managers: MemberWithUser[];
  editors: MemberWithUser[] | undefined;
  retry?: () => void;
  compact: boolean;
}) {
  const { t } = useT("agents");
  const paths = useWorkspacePaths();
  const navigation = useNavigation();
  const label = t(($) => $.editor_roster.show, { name: agent.name });
  if (retry) {
    return (
      <Button
        variant="ghost" size="sm" className="min-w-0 max-w-full px-1"
        aria-label={t(($) => $.editors.retry)}
        onClick={(event) => { event.stopPropagation(); retry(); }}
      >
        <span className="truncate">{t(($) => $.editor_roster.retry)}</span>
      </Button>
    );
  }
  if (!editors || !owner) return <span aria-busy="true">…</span>;

  return (
    <Popover>
      <PopoverTrigger
        aria-label={label}
        className="flex min-w-0 max-w-full items-center gap-1 rounded-sm py-1 text-caption hover:text-foreground"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {compact ? (
          <><Users className="size-3.5" />{editors.length}</>
        ) : (
          <>
            <span className={editors.length ? "truncate text-foreground" : "truncate"}>
              {editors[0] ? nameOf(editors[0]) : t(($) => $.editor_roster.empty)}
            </span>
            {editors.length > 1 && <span className="shrink-0">+{editors.length - 1}</span>}
            <ChevronDown className="size-3 shrink-0" />
          </>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[min(80dvh,var(--available-height))] max-w-[calc(100vw-2rem)] p-3">
        <PopoverTitle className="wrap-anywhere">{label}</PopoverTitle>
        <div className="min-h-0 space-y-3 overflow-y-auto">
          <People label={t(($) => $.editor_roster.owner)} people={[owner]} />
          <People label={t(($) => $.editor_roster.admins)} people={managers} />
          <People label={t(($) => $.editor_roster.explicit)} people={editors} empty={t(($) => $.editor_roster.empty)} />
        </div>
        <Button
          variant="outline" size="sm"
          onClick={(event) => {
            event.stopPropagation();
            navigation.push(paths.agentDetail(agent.id) + "?view=access");
          }}
        >
          {t(($) => $.editor_roster.manage)}
        </Button>
      </PopoverContent>
    </Popover>
  );
}
